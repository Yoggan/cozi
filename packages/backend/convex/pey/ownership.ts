import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import { listScopeAccounts, pickActiveAccount, setScopeDefault } from "../lib/bankAccounts";
import {
  assertClabeNotFrozen,
  claimClabeFingerprint,
  findFrozenFingerprint,
  releaseClabeFreeze,
} from "../lib/bankOwnership";
import { clabeFingerprint, OWNERSHIP_CHECK_AMOUNT_CENTS } from "../lib/clabeOwnership";
import {
  BANK_ACCOUNT_TRANSITIONS,
  canTransition,
  isTerminal,
  WEBHOOK_EVENT_TRANSITIONS,
} from "../lib/stateMachines";
import { CODI_PUSH_WINDOW_MS, isMockMode, pey } from "./client";

const QR_REUSE_MS = 10 * 60 * 1000;
const PUSH_REUSE_MS = CODI_PUSH_WINDOW_MS;
const BACKFILL_BATCH = 20;

function reuseWindowMs(method: "push" | "qr"): number {
  return method === "push" ? PUSH_REUSE_MS : QR_REUSE_MS;
}

async function findViewer(ctx: QueryCtx, authUserId: string) {
  return await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
    .unique();
}

/**
 * Una cuenta pertenece al usuario si es personal suya o si es de un negocio que él posee.
 * La usan las acciones para no dejar comprobar ni consultar cuentas ajenas.
 */
export const getOwnershipTarget = internalQuery({
  args: { bankAccountId: v.id("bankAccounts"), authUserId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await findViewer(ctx, args.authUserId);

    if (!viewer) {
      throw new ConvexError("Completa tu perfil");
    }

    const account = await ctx.db.get(args.bankAccountId);

    if (!account) {
      throw new ConvexError("Cuenta bancaria no encontrada");
    }

    const business = account.businessId ? await ctx.db.get(account.businessId) : null;

    if (account.businessId ? business?.ownerId !== viewer._id : account.userId !== viewer._id) {
      throw new ConvexError("No tienes acceso a esta cuenta");
    }

    const latestCheck = await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
      .order("desc")
      .first();

    return { viewer, account, latestCheck };
  },
});

/** Estado de vinculación por huella: congelada o ya vinculada en el mismo alcance. */
export const getClabeLinkState = internalQuery({
  args: {
    fingerprint: v.string(),
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
  },
  handler: async (ctx, args) => {
    const frozen = Boolean(await findFrozenFingerprint(ctx.db, args.fingerprint));

    const accounts = await ctx.db
      .query("bankAccounts")
      .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
      .collect();

    const existing =
      accounts.find(
        (account) =>
          account.userId === args.userId &&
          account.businessId === args.businessId &&
          account.status !== "disabled" &&
          account.status !== "rejected",
      ) ?? null;

    return {
      frozen,
      existing: existing
        ? {
            bankAccountId: existing._id,
            status: existing.status,
            ownership: existing.ownership ?? null,
          }
        : null,
    };
  },
});

/** Resuelve el intento de comprobación de un webhook por id explícito o por referencia. */
export const getOwnershipCheckForWebhook = internalQuery({
  args: {
    references: v.array(v.string()),
    checkId: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    let check: Doc<"bankOwnershipChecks"> | null = null;

    const explicitId = args.checkId
      ? ctx.db.normalizeId("bankOwnershipChecks", args.checkId)
      : null;

    if (explicitId) {
      check = await ctx.db.get(explicitId);
    }

    for (const reference of args.references) {
      if (check) {
        break;
      }

      check =
        (await ctx.db
          .query("bankOwnershipChecks")
          .withIndex("by_pey_reference", (q) => q.eq("peyReference", reference))
          .first()) ??
        (await ctx.db
          .query("bankOwnershipChecks")
          .withIndex("by_pey_transaction_id", (q) => q.eq("peyTransactionId", reference))
          .first());
    }

    if (!check) {
      return null;
    }

    const account = await ctx.db.get(check.bankAccountId);

    return {
      check,
      peyBankAccountId: account?.peyBankAccountId ?? null,
      ownership: account?.ownership ?? null,
    };
  },
});

/**
 * Crea o reutiliza el intento de microcobro. Solo reutiliza uno del mismo método que sigue
 * dentro de su ventana; cambiar de push a QR abandona el anterior (su QR/push pudo no llegar).
 */
export const beginOwnershipCheck = internalMutation({
  args: {
    bankAccountId: v.id("bankAccounts"),
    userId: v.id("users"),
    method: v.union(v.literal("push"), v.literal("qr")),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.bankAccountId);

    if (!account || account.userId !== args.userId) {
      throw new ConvexError("No tienes acceso a esta cuenta");
    }

    if (account.accountType !== "clabe") {
      throw new ConvexError("Esta cuenta no se comprueba con CoDi");
    }

    if (account.status === "disabled" || account.removedReason) {
      throw new ConvexError("Esta cuenta ya no está activa en tu perfil");
    }

    if (account.ownership === "confirmed" || account.ownership === undefined) {
      throw new ConvexError("Esta cuenta ya está comprobada");
    }

    if (account.ownership === "rejected") {
      throw new ConvexError("No pudimos comprobar esta cuenta. Captúrala de nuevo.");
    }

    if (account.frozenAt !== undefined) {
      throw new ConvexError("Esta CLABE está bloqueada por seguridad. Contacta a soporte.");
    }

    if (account.clabeFingerprint) {
      await assertClabeNotFrozen(ctx.db, account.clabeFingerprint);
    }

    const now = Date.now();

    const checks = await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
      .order("desc")
      .collect();

    for (const check of checks) {
      if (check.status !== "pending") {
        continue;
      }

      const live = (check.expiresAt ?? check.createdAt + reuseWindowMs(check.method)) > now;
      // Sin referencia de Pey el código nunca se mostró o el push no consta enviado:
      // se abandona en lugar de devolver un intento vacío.
      const reachable = Boolean(check.peyReference || check.peyTransactionId);

      if (check.method === args.method && live && reachable) {
        return { existing: true as const, check };
      }

      await ctx.db.patch(check._id, {
        status: "abandoned",
        failureReason: "Reemplazado por un intento nuevo",
        settledAt: now,
        updatedAt: now,
      });
    }

    const checkId = await ctx.db.insert("bankOwnershipChecks", {
      bankAccountId: account._id,
      userId: account.userId,
      businessId: account.businessId,
      method: args.method,
      status: "pending",
      amountCents: OWNERSHIP_CHECK_AMOUNT_CENTS,
      createdAt: now,
      updatedAt: now,
    });

    const check = await ctx.db.get(checkId);

    if (!check) {
      throw new Error("No se pudo crear el intento de comprobación");
    }

    return { existing: false as const, check };
  },
});

/** Adjunta la referencia de Pey del microcobro. */
export const attachOwnershipProvider = internalMutation({
  args: {
    checkId: v.id("bankOwnershipChecks"),
    peyReference: v.string(),
    peyTransactionId: v.optional(v.string()),
    qrString: v.optional(v.string()),
    deepLink: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);

    if (!check || check.status !== "pending") {
      return null;
    }

    await ctx.db.patch(check._id, {
      peyReference: args.peyReference,
      peyTransactionId: args.peyTransactionId,
      qrString: args.qrString,
      deepLink: args.deepLink,
      expiresAt: args.expiresAt,
      failureReason: undefined,
      updatedAt: Date.now(),
    });

    return await ctx.db.get(check._id);
  },
});

/**
 * Un push con respuesta ambigua pudo salir al banco: se deja vivo hasta que cierre la
 * ventana de CoDi. Un QR sin respuesta nunca se mostró y se abandona para poder reintentar.
 */
export const failOwnershipCheck = internalMutation({
  args: {
    checkId: v.id("bankOwnershipChecks"),
    reason: v.string(),
    keepPending: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);

    if (!check || check.status !== "pending") {
      return null;
    }

    const now = Date.now();

    if (args.keepPending) {
      await ctx.db.patch(check._id, {
        expiresAt: now + CODI_PUSH_WINDOW_MS,
        failureReason: args.reason,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(check._id, {
        status: "abandoned",
        failureReason: args.reason,
        settledAt: now,
        updatedAt: now,
      });
    }

    return await ctx.db.get(check._id);
  },
});

function settlementOutcome(checkStatus: Doc<"bankOwnershipChecks">["status"]) {
  return checkStatus === "matched" ? ("matched" as const) : ("mismatched" as const);
}

/**
 * Efecto único de un pago del microcobro. Idempotente:
 * - un evento terminal de `peyWebhookEvents` ya no se vuelve a aplicar;
 * - el intento solo se liquida si sigue `pending` en esta misma transacción;
 * - una cuenta ya comprobada no vuelve a reclamar la CLABE ni suma fallos.
 */
export const settleOwnershipCheck = internalMutation({
  args: {
    eventId: v.optional(v.string()),
    type: v.optional(v.string()),
    payloadHash: v.optional(v.string()),
    references: v.optional(v.array(v.string())),
    checkId: v.optional(v.id("bankOwnershipChecks")),
    matched: v.boolean(),
    compareResolved: v.boolean(),
    amountCents: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    transactionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let eventDocumentId: Id<"peyWebhookEvents"> | null = null;

    if (args.eventId) {
      const existing = await ctx.db
        .query("peyWebhookEvents")
        .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId ?? ""))
        .unique();

      if (existing && isTerminal(WEBHOOK_EVENT_TRANSITIONS, existing.status)) {
        return { outcome: "duplicate" as const };
      }

      if (existing) {
        await ctx.db.patch(existing._id, {
          type: args.type ?? existing.type,
          payloadHash: args.payloadHash ?? existing.payloadHash,
          reference: args.references?.[0],
          status: "received",
          error: undefined,
          attempts: existing.attempts + 1,
          processedAt: undefined,
        });
        eventDocumentId = existing._id;
      } else {
        eventDocumentId = await ctx.db.insert("peyWebhookEvents", {
          eventId: args.eventId,
          type: args.type ?? "codi.payment_received",
          payloadHash: args.payloadHash ?? "",
          reference: args.references?.[0],
          status: "received",
          attempts: 1,
          receivedAt: now,
        });
      }
    }

    const finish = async (
      status: "processed" | "ignored" | "failed",
      outcome: "matched" | "mismatched" | "ignored" | "mismatch" | "frozen",
      error?: string,
      extra: Record<string, unknown> = {},
    ) => {
      if (eventDocumentId) {
        await ctx.db.patch(eventDocumentId, { status, error, processedAt: now });
      }

      return { outcome, ...extra };
    };

    if (args.amountCents !== undefined && args.amountCents !== OWNERSHIP_CHECK_AMOUNT_CENTS) {
      return await finish("failed", "mismatch", "amount_mismatch");
    }

    // Sin CLABE del pagador o sin la CLABE de Pey no se puede comparar. El evento queda
    // "received" (no terminal) para que "ya pagué" o una entrega posterior lo resuelvan.
    if (!args.compareResolved) {
      return { outcome: "retry_later" as const };
    }

    const check = args.checkId ? await ctx.db.get(args.checkId) : null;

    if (!check) {
      return await finish("ignored", "ignored", "ownership_check_not_found");
    }

    if (check.status !== "pending") {
      return await finish(
        "ignored",
        settlementOutcome(check.status),
        "ownership_check_not_pending",
      );
    }

    const account = await ctx.db.get(check.bankAccountId);

    if (!account) {
      return await finish("ignored", "ignored", "bank_account_not_found");
    }

    const checkPatch = {
      status: args.matched ? ("matched" as const) : ("mismatched" as const),
      settledAt: now,
      eventId: args.eventId,
      updatedAt: now,
    };

    if (args.matched) {
      const frozen = account.clabeFingerprint
        ? await findFrozenFingerprint(ctx.db, account.clabeFingerprint)
        : null;

      await ctx.db.patch(check._id, checkPatch);

      // La cuenta se desactivó o su CLABE quedó congelada: el pago no la rescata.
      if (frozen || account.status === "disabled" || account.ownership === "rejected") {
        return await finish("ignored", "frozen", "ownership_check_account_unavailable", {
          ownership: account.ownership ?? null,
        });
      }

      if (account.ownership !== "confirmed") {
        await ctx.db.patch(account._id, {
          ownership: "confirmed",
          ownershipFailedAttempts: 0,
          ownershipLastMismatchAt: undefined,
          verifiedAt: account.verifiedAt ?? now,
          updatedAt: now,
        });

        const confirmed = await ctx.db.get(account._id);

        if (confirmed) {
          const business = confirmed.businessId ? await ctx.db.get(confirmed.businessId) : null;
          const accounts = await listScopeAccounts(ctx.db, confirmed.userId, confirmed.businessId);
          const receiving = pickActiveAccount(accounts, business?.defaultBankAccountId);

          // Si nadie más recibe, esta cuenta toma el relevo como default del alcance.
          if (!receiving) {
            await setScopeDefault(ctx.db, accounts, confirmed._id, business, now);
          }

          await claimClabeFingerprint(ctx, confirmed, now);
        }
      }

      return await finish("processed", "matched", undefined, {
        ownership: "confirmed" as const,
        attempts: 0,
      });
    }

    await ctx.db.patch(check._id, checkPatch);

    // Una cuenta ya comprobada no pierde su comprobación por un pago de otra CLABE.
    if (account.ownership === "confirmed") {
      return await finish("processed", "mismatched", "ownership_mismatch", {
        ownership: "confirmed" as const,
        attempts: account.ownershipFailedAttempts ?? 0,
      });
    }

    const attempts = (account.ownershipFailedAttempts ?? 0) + 1;
    const rejected = attempts >= 3;

    await ctx.db.patch(account._id, {
      ownership: rejected ? "rejected" : "pending",
      ownershipFailedAttempts: attempts,
      ownershipLastMismatchAt: now,
      status:
        rejected && canTransition(BANK_ACCOUNT_TRANSITIONS, account.status, "rejected")
          ? "rejected"
          : account.status,
      updatedAt: now,
    });

    return await finish("processed", "mismatched", "ownership_mismatch", {
      ownership: rejected ? ("rejected" as const) : ("pending" as const),
      attempts,
    });
  },
});

/** Soporte resuelve una CLABE disputada desde el dashboard de Convex. */
export const resolveClabeSupportCase = internalMutation({
  args: {
    caseId: v.id("clabeSupportCases"),
    decision: v.union(v.literal("claimant"), v.literal("disputed"), v.literal("none")),
    resolvedBy: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const supportCase = await ctx.db.get(args.caseId);

    if (!supportCase) {
      throw new ConvexError("Caso de soporte no encontrado");
    }

    if (supportCase.status === "resolved") {
      return { resolved: false as const, reason: "already_resolved" as const };
    }

    const now = Date.now();

    const target =
      args.decision === "claimant"
        ? {
            userId: supportCase.claimantUserId,
            bankAccountId: supportCase.claimantBankAccountId,
          }
        : args.decision === "disputed"
          ? supportCase.disputedUserId && supportCase.disputedBankAccountId
            ? {
                userId: supportCase.disputedUserId,
                bankAccountId: supportCase.disputedBankAccountId,
              }
            : null
          : null;

    if (args.decision !== "none" && !target) {
      throw new ConvexError("La decisión requiere una parte con cuenta en el caso");
    }

    if (target) {
      const account = await ctx.db.get(target.bankAccountId);

      if (!account) {
        throw new ConvexError("La cuenta elegida ya no existe");
      }

      await ctx.db.patch(account._id, {
        status: "verified",
        ownership: "confirmed",
        removedReason: undefined,
        frozenAt: undefined,
        updatedAt: now,
      });

      await releaseClabeFreeze(ctx, supportCase.fingerprint, now);

      const business = account.businessId ? await ctx.db.get(account.businessId) : null;
      const accounts = await listScopeAccounts(ctx.db, account.userId, account.businessId);
      const receiving = pickActiveAccount(accounts, business?.defaultBankAccountId);

      if (receiving) {
        await setScopeDefault(ctx.db, accounts, receiving._id, business, now);
      }
    }

    const openCases = await ctx.db
      .query("clabeSupportCases")
      .withIndex("by_fingerprint_status", (q) =>
        q.eq("fingerprint", supportCase.fingerprint).eq("status", "open"),
      )
      .collect();

    for (const openCase of openCases) {
      await ctx.db.patch(openCase._id, {
        status: "resolved",
        decision: args.decision,
        resolvedAt: now,
        resolvedBy: args.resolvedBy,
      });
    }

    return {
      resolved: true as const,
      userId: target?.userId ?? null,
      bankAccountId: target?.bankAccountId ?? null,
    };
  },
});

/** Guarda la huella calculada por el backfill; idempotente. */
export const storeClabeFingerprint = internalMutation({
  args: { bankAccountId: v.id("bankAccounts"), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.bankAccountId);

    if (!account || account.clabeFingerprint !== undefined) {
      return { stored: false as const };
    }

    await ctx.db.patch(account._id, {
      clabeFingerprint: args.fingerprint,
      updatedAt: Date.now(),
    });

    return { stored: true as const };
  },
});

/**
 * Backfill resumible de huellas para cuentas CLABE anteriores al microcobro. Pagina,
 * lee la CLABE de Pey (nunca se guarda), calcula la huella y se reagenda hasta terminar.
 *
 * `npx convex run pey/ownership:backfillClabeFingerprints`
 */
export const backfillClabeFingerprints = internalAction({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    // Sin Pey real no hay CLABE que leer; el modo mock no tiene cuentas heredadas reales.
    if (isMockMode()) {
      return { done: true, updated: 0, failed: 0, skippedMock: true };
    }

    const batch: {
      page: Array<Doc<"bankAccounts">>;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.pey.ownership.listBankAccountsPage, {
      cursor: args.cursor,
      numItems: BACKFILL_BATCH,
    });

    let updated = 0;
    let failed = 0;

    for (const account of batch.page) {
      if (
        account.accountType !== "clabe" ||
        !account.peyBankAccountId ||
        account.clabeFingerprint
      ) {
        continue;
      }

      try {
        const remote = await pey.getBankAccount(account.peyBankAccountId);

        if (!remote.clabe) {
          failed += 1;
          continue;
        }

        const fingerprint = await clabeFingerprint(remote.clabe);

        await ctx.runMutation(internal.pey.ownership.storeClabeFingerprint, {
          bankAccountId: account._id,
          fingerprint,
        });
        updated += 1;
      } catch (error) {
        failed += 1;
        console.warn("No se pudo calcular la huella de una cuenta", {
          bankAccountId: account._id,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    }

    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.pey.ownership.backfillClabeFingerprints, {
        cursor: batch.continueCursor,
      });
    }

    return { done: batch.isDone, updated, failed };
  },
});

/** Página interna del backfill (las acciones no tienen `ctx.db`). */
export const listBankAccountsPage = internalQuery({
  args: { cursor: v.optional(v.string()), numItems: v.number() },
  handler: async (ctx, args) => {
    return await ctx.db.query("bankAccounts").paginate({
      cursor: args.cursor ?? null,
      numItems: args.numItems,
    });
  },
});
