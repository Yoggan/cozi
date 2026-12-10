import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";

export function isVerifiedReceivingAccount(
  account: Doc<"bankAccounts"> | null,
): account is Doc<"bankAccounts"> & { peyBankAccountId: string } {
  return account?.status === "verified" && Boolean(account.peyBankAccountId);
}

// Owners link a handful of accounts by hand; this cap only guards the read.
const MAX_SCOPE_ACCOUNTS = 100;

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
      .take(MAX_SCOPE_ACCOUNTS);
  }

  const accounts = await db
    .query("bankAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_SCOPE_ACCOUNTS);

  return accounts.filter((account) => account.businessId === undefined);
}

/**
 * The active account, where incoming payments land: the chosen one while it is verified,
 * otherwise the oldest verified account. `accounts` must be in creation order.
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

/** Masked accounts for their owner, active first. `accounts` must be in creation order. */
export function summarizeAccounts(
  accounts: Array<Doc<"bankAccounts">>,
  preferredId?: Id<"bankAccounts">,
) {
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
      isActive: account._id === activeId,
      canActivate: account._id !== activeId && isVerifiedReceivingAccount(account),
      createdAt: account.createdAt,
      verifiedAt: account.verifiedAt ?? null,
      lastCheckedAt: account.lastCheckedAt ?? null,
    }))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.createdAt - a.createdAt);
}
