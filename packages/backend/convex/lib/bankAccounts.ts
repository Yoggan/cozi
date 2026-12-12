import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "../_generated/server";
import { codiQrImage } from "./codiQr";
import qrcode from "qrcode-generator";

/** Una cuenta heredada (`ownership` ausente) ya se considera comprobada. */
export function isOwnershipConfirmed(account: Pick<Doc<"bankAccounts">, "ownership">): boolean {
  return account.ownership === undefined || account.ownership === "confirmed";
}

/**
 * La única definición de cuenta que puede recibir dinero: activa en Pey Y comprobada con
 * el microcobro (o heredada). Todo lo que elige destino de fondos pasa por aquí.
 */
export function isVerifiedReceivingAccount(
  account: Doc<"bankAccounts"> | null,
): account is Doc<"bankAccounts"> & { peyBankAccountId: string } {
  return (
    account?.status === "verified" &&
    Boolean(account.peyBankAccountId) &&
    isOwnershipConfirmed(account) &&
    // Una cuenta quitada o con la huella congelada no vuelve a recibir aunque un webhook
    // de Pey la reporte ACTIVE.
    account.removedReason === undefined &&
    account.frozenAt === undefined
  );
}

/** A business's accounts, or a user's personal ones, in creation order. */
export async function listScopeAccounts(
  db: DatabaseReader,
  userId: Id<"users">,
  businessId: Id<"businesses"> | undefined,
) {
  if (businessId) {
    return await db
      .query("bankAccounts")
      .withIndex("by_business", (q) => q.eq("businessId", businessId))
      .collect();
  }

  const accounts = await db
    .query("bankAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

  return accounts.filter((account) => account.businessId === undefined);
}

/**
 * The active account, where incoming payments land: the business's chosen account, else the
 * flagged default, else the oldest verified account. Only verified accounts qualify.
 * `accounts` must be in creation order.
 */
export function pickActiveAccount(
  accounts: Array<Doc<"bankAccounts">>,
  preferredId?: Id<"bankAccounts">,
) {
  const usable = accounts.filter(isVerifiedReceivingAccount);

  return (
    usable.find((account) => account._id === preferredId) ??
    usable.find((account) => account.isDefault) ??
    usable[0] ??
    null
  );
}

/** Flag `accountId` as the only default in its scope and mirror it on the business. */
export async function setScopeDefault(
  db: DatabaseWriter,
  accounts: Array<Doc<"bankAccounts">>,
  accountId: Id<"bankAccounts">,
  business: Doc<"businesses"> | null,
  now: number,
) {
  for (const account of accounts) {
    const isDefault = account._id === accountId;

    if (account.isDefault !== isDefault) {
      await db.patch(account._id, { isDefault, updatedAt: now });
    }
  }

  if (business && business.defaultBankAccountId !== accountId) {
    await db.patch(business._id, { defaultBankAccountId: accountId, updatedAt: now });
  }
}

type OwnershipCheckSummary = {
  checkId: Id<"bankOwnershipChecks">;
  method: "codi_qr" | "codi_push";
  status: "pending";
  qrString: string | null;
  qrImageUrl: string | null;
  deepLink: string | null;
  expiresAt: number | null;
};

type AccountSummary = {
  _id: Id<"bankAccounts">;
  accountType: "clabe" | "card";
  accountNumberMasked: string;
  holderName: string;
  institution: string | null;
  status: "pending" | "verified" | "rejected" | "disabled";
  providerStatus: string | null;
  errorMessage: string | null;
  ownership: "pending" | "confirmed" | "rejected" | null;
  ownershipAttempts: number;
  ownershipLastMismatch: boolean;
  // Opcional en el tipo para no romper clientes anteriores; en runtime siempre viene con
  // el intento vigente o `null`.
  ownershipCheck?: OwnershipCheckSummary | null;
  removedReason: "claimed_elsewhere" | "not_me" | "frozen" | "support" | null;
  frozen: boolean;
  isActive: boolean;
  canActivate: boolean;
  createdAt: number;
  verifiedAt: number | null;
  lastCheckedAt: number | null;
};

/** Masked accounts for their owner, active first. `accounts` must be in creation order. */
export function summarizeAccounts(
  accounts: Array<Doc<"bankAccounts">>,
  preferredId?: Id<"bankAccounts">,
  ownershipChecks: Array<Doc<"bankOwnershipChecks">> = [],
): Array<AccountSummary> {
  const activeId = pickActiveAccount(accounts, preferredId)?._id;

  return accounts
    .map((account) => ({
      _id: account._id,
      accountType: account.accountType,
      accountNumberMasked: account.accountNumberMasked,
      holderName: account.holderName,
      institution: account.institution ?? null,
      status: account.status,
      providerStatus: account.providerStatus ?? null,
      errorMessage: account.errorMessage ?? null,
      ownership: account.ownership ?? null,
      ownershipAttempts: account.ownershipFailedAttempts ?? 0,
      ownershipLastMismatch: account.ownershipLastMismatchAt !== undefined,
      ownershipCheck: summarizeOwnershipCheck(account._id, ownershipChecks),
      removedReason: account.removedReason ?? null,
      frozen: account.removedReason === "frozen",
      isActive: account._id === activeId,
      canActivate: account._id !== activeId && isVerifiedReceivingAccount(account),
      createdAt: account.createdAt,
      verifiedAt: account.verifiedAt ?? null,
      lastCheckedAt: account.lastCheckedAt ?? null,
    }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.createdAt - a.createdAt);
}

/**
 * Intento de microcobro vigente para retomarlo al abrir la app sin crear otro.
 * Solo se expone el método y sus artefactos; nunca la CLABE.
 */
function summarizeOwnershipCheck(
  bankAccountId: Id<"bankAccounts">,
  checks: Array<Doc<"bankOwnershipChecks">>,
) {
  const latest = checks
    .filter((check) => check.bankAccountId === bankAccountId && check.status === "pending")
    .sort((a, b) => b.createdAt - a.createdAt)[0];

  if (!latest) {
    return null;
  }

  return {
    checkId: latest._id,
    method: latest.method === "push" ? ("codi_push" as const) : ("codi_qr" as const),
    status: "pending" as const,
    qrString: latest.qrString ?? null,
    qrImageUrl: latest.qrString ? codiQrImage(latest.qrString, qrcode) : null,
    deepLink: latest.deepLink ?? null,
    expiresAt: latest.expiresAt ?? null,
  };
}

/** Intentos recientes de las cuentas de un alcance (para exponer el vigente). */
export async function listOwnershipChecksForAccounts(
  db: DatabaseReader,
  accounts: Array<Doc<"bankAccounts">>,
): Promise<Array<Doc<"bankOwnershipChecks">>> {
  const checks = await Promise.all(
    accounts.map(
      async (account) =>
        await db
          .query("bankOwnershipChecks")
          .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
          .order("desc")
          .take(5),
    ),
  );

  return checks.flat();
}
