import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import {
  disableAccountForProfile,
  freezeClabeFingerprint,
  openClabeSupportCase,
} from "./lib/bankOwnership";

async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity) {
    throw new ConvexError("Inicia sesión para continuar");
  }

  const user = await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", identity.subject))
    .unique();

  if (!user) {
    throw new ConvexError("Completa tu perfil antes de continuar");
  }

  return user;
}

async function requireOwnAlert(ctx: MutationCtx, alertId: Id<"securityAlerts">) {
  const user = await requireUser(ctx);
  const alert = await ctx.db.get(alertId);

  if (!alert || alert.userId !== user._id) {
    throw new ConvexError("Aviso no encontrado");
  }

  if (alert.handledAt !== undefined) {
    throw new ConvexError("Este aviso ya se atendió");
  }

  return { user, alert };
}

function copy(alert: Doc<"securityAlerts">) {
  if (alert.kind === "account_linked") {
    return {
      title: "Se vinculó una cuenta a tu perfil",
      body: `Se vinculó la cuenta ${alert.masked} a tu perfil. Si no fuiste tú, quítala ahora.`,
      actionLabel: "No fui yo",
    };
  }

  return {
    title: "Quitamos una cuenta de tu perfil",
    body: `Quitamos la cuenta ${alert.masked} porque se vinculó desde otro perfil. Agrega otra para seguir recibiendo.`,
    actionLabel: "No lo reconozco",
  };
}

/**
 * Cierra las OTRAS sesiones de Better Auth y conserva la actual. Si la identidad no trae
 * sesión (p. ej. pruebas) no se puede hacer; el aviso y el bloqueo ya quedaron aplicados.
 */
async function revokeOtherSessions(ctx: MutationCtx): Promise<boolean> {
  try {
    const { auth, headers } = await authComponent.getAuth(createAuth, ctx);
    await auth.api.revokeOtherSessions({ headers });

    return true;
  } catch (error) {
    console.warn("No se pudieron cerrar las otras sesiones", {
      reason: error instanceof Error ? error.name : "unknown",
    });

    return false;
  }
}

/** Avisos de seguridad del usuario, sin los descartados, del más nuevo al más viejo. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);

    const alerts = await ctx.db
      .query("securityAlerts")
      .withIndex("by_user_created", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(50);

    return await Promise.all(
      alerts
        .filter((alert) => alert.dismissedAt === undefined)
        .map(async (alert) => {
          const account = await ctx.db.get(alert.bankAccountId);
          const text = copy(alert);

          return {
            _id: alert._id,
            kind: alert.kind,
            masked: alert.masked,
            createdAt: alert.createdAt,
            handled: alert.handledAt !== undefined,
            handledAction: alert.handledAction ?? null,
            supportCaseId: alert.supportCaseId ?? null,
            accountStatus: account?.status ?? null,
            ownership: account?.ownership ?? null,
            removedReason: account?.removedReason ?? null,
            frozen: account?.frozenAt !== undefined,
            ...text,
          };
        }),
    );
  },
});

/** El usuario vio el aviso y no quiere volver a verlo. */
export const dismiss = mutation({
  args: { alertId: v.id("securityAlerts") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const alert = await ctx.db.get(args.alertId);

    if (!alert || alert.userId !== user._id) {
      throw new ConvexError("Aviso no encontrado");
    }

    if (alert.dismissedAt === undefined) {
      await ctx.db.patch(alert._id, { dismissedAt: Date.now() });
    }

    return { ok: true as const };
  },
});

/**
 * "No fui yo": no vinculé esta cuenta. Se desactiva, se congela la huella para que nadie
 * la use, se abre un caso de soporte y se cierran las otras sesiones.
 */
export const markAccountLinkedNotMe = mutation({
  args: { alertId: v.id("securityAlerts") },
  handler: async (ctx, args) => {
    const { user, alert } = await requireOwnAlert(ctx, args.alertId);

    if (alert.kind !== "account_linked") {
      throw new ConvexError("Este aviso no es de una cuenta vinculada");
    }

    const account = await ctx.db.get(alert.bankAccountId);

    if (!account) {
      throw new ConvexError("Cuenta no encontrada");
    }

    const now = Date.now();
    let supportCaseId: Id<"clabeSupportCases"> | null = null;
    let frozen = false;

    if (account.clabeFingerprint) {
      const freezeId = await freezeClabeFingerprint(ctx, {
        fingerprint: account.clabeFingerprint,
        userId: user._id,
        reason: "not_me",
        now,
      });

      supportCaseId = await openClabeSupportCase(ctx, {
        fingerprint: account.clabeFingerprint,
        openedByAction: "not_me",
        claimantUserId: account.userId,
        claimantBankAccountId: account._id,
        freezeId,
        now,
      });
      frozen = true;
    } else {
      await disableAccountForProfile(ctx, account, "not_me", now);
    }

    await ctx.db.patch(alert._id, {
      handledAt: now,
      handledAction: "not_me",
      supportCaseId: supportCaseId ?? undefined,
    });

    const sessionsRevoked = await revokeOtherSessions(ctx);

    return { ok: true as const, frozen, supportCaseId, sessionsRevoked };
  },
});

/**
 * "No lo reconozco": la CLABE que teníamos se vinculó desde otro perfil. Se congela la
 * huella para todos, se abre un caso con las dos partes y soporte decide.
 */
export const markAccountRemovedNotRecognized = mutation({
  args: { alertId: v.id("securityAlerts") },
  handler: async (ctx, args) => {
    const { user, alert } = await requireOwnAlert(ctx, args.alertId);

    if (alert.kind !== "account_removed") {
      throw new ConvexError("Este aviso no es de una cuenta quitada");
    }

    const account = await ctx.db.get(alert.bankAccountId);

    if (!account || !account.clabeFingerprint) {
      throw new ConvexError("No pudimos identificar esta CLABE. Contacta a soporte.");
    }

    const now = Date.now();

    const accounts = await ctx.db
      .query("bankAccounts")
      .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", account.clabeFingerprint))
      .collect();

    // La parte que comprobó la CLABE (el otro perfil) queda como claimant del caso.
    // Se busca antes de congelar, porque congelar desactiva también al ganador.
    const claimant =
      accounts.find(
        (other) =>
          other._id !== account._id && other.userId !== user._id && other.status !== "disabled",
      ) ?? null;

    const freezeId = await freezeClabeFingerprint(ctx, {
      fingerprint: account.clabeFingerprint,
      userId: user._id,
      reason: "not_recognized",
      now,
    });

    const supportCaseId = await openClabeSupportCase(ctx, {
      fingerprint: account.clabeFingerprint,
      openedByAction: "not_recognized",
      claimantUserId: claimant?.userId ?? user._id,
      claimantBankAccountId: claimant?._id ?? account._id,
      disputedUserId: user._id,
      disputedBankAccountId: account._id,
      freezeId,
      now,
    });

    await ctx.db.patch(alert._id, {
      handledAt: now,
      handledAction: "not_recognized",
      supportCaseId,
    });

    return { ok: true as const, frozen: true, supportCaseId };
  },
});
