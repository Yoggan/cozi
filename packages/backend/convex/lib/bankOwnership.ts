import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "../_generated/server";
import { authComponent } from "../auth";
import { enqueueMobileNotification } from "../mobileNotifications";
import { expireUnpublishedAttemptsForAccount } from "../pey/mutations";
import { listScopeAccounts, pickActiveAccount, setScopeDefault } from "./bankAccounts";

export type BankAccountRemovedReason = NonNullable<Doc<"bankAccounts">["removedReason"]>;

/** La huella congelada bloquea vincular y comprobar esa CLABE en todo Cozi. */
export async function findFrozenFingerprint(
  db: DatabaseReader,
  fingerprint: string,
): Promise<Doc<"clabeFreezes"> | null> {
  const freezes = await db
    .query("clabeFreezes")
    .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
    .collect();

  return freezes.find((freeze) => freeze.status === "frozen") ?? null;
}

export async function assertClabeNotFrozen(db: DatabaseReader, fingerprint: string): Promise<void> {
  if (await findFrozenFingerprint(db, fingerprint)) {
    throw new ConvexError("Esta CLABE está bloqueada por seguridad. Contacta a soporte.");
  }
}

async function scheduleAlertEmail(
  ctx: MutationCtx,
  userId: Id<"users">,
  kind: "account_linked" | "account_removed",
  masked: string,
) {
  const user = await ctx.db.get(userId);

  if (!user) {
    return;
  }

  try {
    const authUser = await authComponent.getAnyUserById(ctx, user.authUserId);

    if (authUser?.email) {
      await ctx.scheduler.runAfter(0, internal.securityAlertEmail.deliver, {
        email: authUser.email,
        kind,
        masked,
      });
    }
  } catch {
    // El aviso en la app y el push ya quedaron; el correo es un extra.
    console.warn("No se pudo resolver el correo del aviso de seguridad", { userId });
  }
}

/** Aviso dentro de la app + push + correo. Solo el dueño puede leerlo después. */
export async function createSecurityAlert(
  ctx: MutationCtx,
  args: {
    userId: Id<"users">;
    kind: "account_linked" | "account_removed";
    bankAccountId: Id<"bankAccounts">;
    masked: string;
    now: number;
  },
): Promise<Id<"securityAlerts">> {
  const alertId = await ctx.db.insert("securityAlerts", {
    userId: args.userId,
    kind: args.kind,
    bankAccountId: args.bankAccountId,
    masked: args.masked,
    createdAt: args.now,
  });

  await enqueueMobileNotification(ctx, args.userId, { kind: "securityAlert", id: alertId });
  await scheduleAlertEmail(ctx, args.userId, args.kind, args.masked);

  return alertId;
}

/**
 * Quita una cuenta del perfil: la desactiva, reajusta el default de su alcance y cierra
 * los intentos de cobro que todavía no se publicaron a Pey. Un QR/push ya publicado no se
 * puede anular (Pey no ofrece cancelación); queda conciliándose y se documenta en soporte.
 */
export async function disableAccountForProfile(
  ctx: MutationCtx,
  account: Doc<"bankAccounts">,
  reason: BankAccountRemovedReason,
  now: number,
): Promise<boolean> {
  if (account.status === "disabled" && account.removedReason === reason) {
    return false;
  }

  await ctx.db.patch(account._id, {
    status: "disabled",
    removedReason: reason,
    isDefault: false,
    frozenAt: reason === "frozen" ? (account.frozenAt ?? now) : account.frozenAt,
    updatedAt: now,
  });

  const business = account.businessId ? await ctx.db.get(account.businessId) : null;
  const accounts = await listScopeAccounts(ctx.db, account.userId, account.businessId);
  const replacement = pickActiveAccount(accounts, business?.defaultBankAccountId);

  if (replacement) {
    await setScopeDefault(ctx.db, accounts, replacement._id, business, now);
  } else if (business?.defaultBankAccountId !== undefined) {
    await ctx.db.patch(business._id, { defaultBankAccountId: undefined, updatedAt: now });
  }

  await expireUnpublishedAttemptsForAccount(ctx, account._id);

  return true;
}

/**
 * Gana quien comprueba: las cuentas de otros perfiles con la misma huella dejan de recibir.
 * Sus dueños reciben un aviso "No lo reconozco".
 */
export async function claimClabeFingerprint(
  ctx: MutationCtx,
  winner: Doc<"bankAccounts">,
  now: number,
): Promise<number> {
  if (!winner.clabeFingerprint) {
    return 0;
  }

  const accounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", winner.clabeFingerprint))
    .collect();

  let removed = 0;

  for (const account of accounts) {
    if (
      account._id === winner._id ||
      account.userId === winner.userId ||
      account.status === "disabled"
    ) {
      continue;
    }

    await disableAccountForProfile(ctx, account, "claimed_elsewhere", now);
    await createSecurityAlert(ctx, {
      userId: account.userId,
      kind: "account_removed",
      bankAccountId: account._id,
      masked: account.accountNumberMasked,
      now,
    });
    removed += 1;
  }

  return removed;
}

/** Congela la huella: nadie más la vincula ni recibe en ella hasta que soporte resuelva. */
export async function freezeClabeFingerprint(
  ctx: MutationCtx,
  args: {
    fingerprint: string;
    userId: Id<"users">;
    reason: "not_me" | "not_recognized";
    now: number;
  },
): Promise<Id<"clabeFreezes">> {
  const existing = await findFrozenFingerprint(ctx.db, args.fingerprint);

  const freezeId =
    existing?._id ??
    (await ctx.db.insert("clabeFreezes", {
      fingerprint: args.fingerprint,
      status: "frozen",
      userId: args.userId,
      reason: args.reason,
      createdAt: args.now,
      frozenAt: args.now,
    }));

  const accounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
    .collect();

  for (const account of accounts) {
    await disableAccountForProfile(ctx, account, "frozen", args.now);
  }

  return freezeId;
}

/** Un caso abierto por huella: un segundo reporte se suma al mismo caso. */
export async function openClabeSupportCase(
  ctx: MutationCtx,
  args: {
    fingerprint: string;
    openedByAction: "not_me" | "not_recognized";
    claimantUserId: Id<"users">;
    claimantBankAccountId: Id<"bankAccounts">;
    disputedUserId?: Id<"users">;
    disputedBankAccountId?: Id<"bankAccounts">;
    freezeId: Id<"clabeFreezes">;
    now: number;
  },
): Promise<Id<"clabeSupportCases">> {
  const existing = await ctx.db
    .query("clabeSupportCases")
    .withIndex("by_fingerprint_status", (q) =>
      q.eq("fingerprint", args.fingerprint).eq("status", "open"),
    )
    .first();

  if (existing) {
    if (
      (args.disputedUserId && !existing.disputedUserId) ||
      (args.disputedBankAccountId && !existing.disputedBankAccountId)
    ) {
      await ctx.db.patch(existing._id, {
        disputedUserId: existing.disputedUserId ?? args.disputedUserId,
        disputedBankAccountId: existing.disputedBankAccountId ?? args.disputedBankAccountId,
      });
    }

    await ctx.db.patch(args.freezeId, { supportCaseId: existing._id });

    return existing._id;
  }

  const caseId = await ctx.db.insert("clabeSupportCases", {
    fingerprint: args.fingerprint,
    status: "open",
    openedByAction: args.openedByAction,
    claimantUserId: args.claimantUserId,
    claimantBankAccountId: args.claimantBankAccountId,
    disputedUserId: args.disputedUserId,
    disputedBankAccountId: args.disputedBankAccountId,
    createdAt: args.now,
  });

  await ctx.db.patch(args.freezeId, { supportCaseId: caseId });

  return caseId;
}

/** Libera una huella congelada y limpia la marca visual de sus cuentas. */
export async function releaseClabeFreeze(
  ctx: MutationCtx,
  fingerprint: string,
  now: number,
): Promise<void> {
  const freezes = await ctx.db
    .query("clabeFreezes")
    .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
    .collect();

  for (const freeze of freezes) {
    if (freeze.status === "frozen") {
      await ctx.db.patch(freeze._id, { status: "released", releasedAt: now });
    }
  }

  const accounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", fingerprint))
    .collect();

  for (const account of accounts) {
    if (account.frozenAt !== undefined) {
      await ctx.db.patch(account._id, { frozenAt: undefined, updatedAt: now });
    }
  }
}
