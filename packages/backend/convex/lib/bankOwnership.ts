import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "../_generated/server";
import { authComponent } from "../auth";
import { enqueueMobileNotification } from "../mobileNotifications";
import { expireUnpublishedAttemptsForAccount } from "../pey/mutations";
import { listScopeAccounts, pickActiveAccount, setScopeDefault } from "./bankAccounts";

export type BankAccountRemovedReason = NonNullable<Doc<"bankAccounts">["removedReason"]>;

/**
 * Vincular una CLABE bloqueada (huella congelada o caso de soporte abierto) no revela que
 * está en disputa: quien no la tiene vinculada recibe el mismo error genérico.
 */
export const CLABE_LINK_UNAVAILABLE_MESSAGE =
  "No pudimos vincular esta cuenta. Revisa los datos o contacta a soporte.";

/** Comprobar una CLABE bloqueada tampoco revela el motivo. */
export const CLABE_CHECK_UNAVAILABLE_MESSAGE =
  "No podemos comprobar esta cuenta en este momento. Contacta a soporte.";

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

export async function findOpenClabeCase(
  db: DatabaseReader,
  fingerprint: string,
): Promise<Doc<"clabeSupportCases"> | null> {
  return await db
    .query("clabeSupportCases")
    .withIndex("by_fingerprint_status", (q) =>
      q.eq("fingerprint", fingerprint).eq("status", "open"),
    )
    .first();
}

/**
 * Mientras haya un caso abierto nadie nuevo puede vincular ni comprobar esa CLABE.
 * No bloquea la recepción de cuentas ya confirmadas de otros perfiles.
 */
export async function isClabeBlocked(db: DatabaseReader, fingerprint: string): Promise<boolean> {
  return (
    Boolean(await findFrozenFingerprint(db, fingerprint)) ||
    Boolean(await findOpenClabeCase(db, fingerprint))
  );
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
 * Gana quien comprueba: las cuentas activas de otros perfiles con la misma huella dejan de
 * recibir. Sus dueños reciben un aviso "No lo reconozco". Las cuentas ya quitadas o
 * congeladas no cuentan ni reciben un segundo aviso.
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
      account.status === "disabled" ||
      account.removedReason !== undefined ||
      account.frozenAt !== undefined
    ) {
      continue;
    }

    const disabled = await disableAccountForProfile(ctx, account, "claimed_elsewhere", now);

    if (!disabled) {
      continue;
    }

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

/**
 * Congelamiento global: lo decide soporte desde el dashboard, no el botón de un perfil.
 * Desactiva todas las cuentas con la huella y avisa (app, push y correo) a cada dueño
 * afectado para que no se sorprenda de dejar de recibir.
 */
export async function freezeClabeFingerprint(
  ctx: MutationCtx,
  args: {
    fingerprint: string;
    userId: Id<"users">;
    reason: "not_me" | "not_recognized";
    now: number;
    supportCaseId?: Id<"clabeSupportCases">;
  },
): Promise<{ freezeId: Id<"clabeFreezes">; removedAccounts: number }> {
  const existing = await findFrozenFingerprint(ctx.db, args.fingerprint);

  const freezeId =
    existing?._id ??
    (await ctx.db.insert("clabeFreezes", {
      fingerprint: args.fingerprint,
      status: "frozen",
      userId: args.userId,
      reason: args.reason,
      supportCaseId: args.supportCaseId,
      createdAt: args.now,
      frozenAt: args.now,
    }));

  if (existing && args.supportCaseId && existing.supportCaseId === undefined) {
    await ctx.db.patch(existing._id, { supportCaseId: args.supportCaseId });
  }

  const accounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
    .collect();

  let removedAccounts = 0;

  for (const account of accounts) {
    const wasRemoved = account.removedReason !== undefined;
    const disabled = await disableAccountForProfile(ctx, account, "frozen", args.now);

    if (!disabled || wasRemoved) {
      continue;
    }

    await createSecurityAlert(ctx, {
      userId: account.userId,
      kind: "account_removed",
      bankAccountId: account._id,
      masked: account.accountNumberMasked,
      now: args.now,
    });
    removedAccounts += 1;
  }

  return { freezeId, removedAccounts };
}

/**
 * Un caso abierto por huella: un segundo reporte se suma al mismo caso. No pone al mismo
 * usuario como las dos partes: si no hay contraparte de otro perfil, la parte disputada
 * queda ausente.
 */
export async function openClabeSupportCase(
  ctx: MutationCtx,
  args: {
    fingerprint: string;
    openedByAction: "not_me" | "not_recognized";
    claimantUserId: Id<"users">;
    claimantBankAccountId: Id<"bankAccounts">;
    disputedUserId?: Id<"users">;
    disputedBankAccountId?: Id<"bankAccounts">;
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
      (args.disputedUserId &&
        args.disputedUserId !== existing.claimantUserId &&
        !existing.disputedUserId) ||
      (args.disputedBankAccountId &&
        args.disputedBankAccountId !== existing.claimantBankAccountId &&
        !existing.disputedBankAccountId)
    ) {
      await ctx.db.patch(existing._id, {
        disputedUserId: existing.disputedUserId ?? args.disputedUserId,
        disputedBankAccountId: existing.disputedBankAccountId ?? args.disputedBankAccountId,
      });
    }

    return existing._id;
  }

  return await ctx.db.insert("clabeSupportCases", {
    fingerprint: args.fingerprint,
    status: "open",
    openedByAction: args.openedByAction,
    claimantUserId: args.claimantUserId,
    claimantBankAccountId: args.claimantBankAccountId,
    disputedUserId: args.disputedUserId === args.claimantUserId ? undefined : args.disputedUserId,
    disputedBankAccountId:
      args.disputedBankAccountId === args.claimantBankAccountId
        ? undefined
        : args.disputedBankAccountId,
    createdAt: args.now,
  });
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
