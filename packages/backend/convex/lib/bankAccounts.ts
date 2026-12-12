import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "../_generated/server";

export function isVerifiedReceivingAccount(
  account: Doc<"bankAccounts"> | null,
): account is Doc<"bankAccounts"> & { peyBankAccountId: string } {
  return account?.status === "verified" && Boolean(account.peyBankAccountId);
}

/** A business's accounts, or a user's personal ones, in creation order. */
async function listScopeAccounts(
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
function pickActiveAccount(accounts: Array<Doc<"bankAccounts">>, preferredId?: Id<"bankAccounts">) {
  const usable = accounts.filter(isVerifiedReceivingAccount);

  return (
    usable.find((account) => account._id === preferredId) ??
    usable.find((account) => account.isDefault) ??
    usable[0] ??
    null
  );
}

type Scope = Id<"users"> | Doc<"businesses">;

async function routing(db: DatabaseReader, scope: Scope) {
  const personal = typeof scope === "string";

  const accounts = await listScopeAccounts(
    db,
    personal ? scope : scope.ownerId,
    personal ? undefined : scope._id,
  );

  return {
    accounts,
    active: pickActiveAccount(accounts, personal ? undefined : scope.defaultBankAccountId),
  };
}

export async function getReceivingBankAccount(db: DatabaseReader, scope: Scope) {
  return (await routing(db, scope)).active;
}

type AccountChange =
  | { kind: "linked"; setDefault?: boolean }
  | { kind: "verified" }
  | { kind: "activated" };

// A pending default is a preference, never a destination for a charge.
type RoutingState =
  | { kind: "empty" }
  | { kind: "waiting" }
  | { kind: "receiving"; accountId: Id<"bankAccounts"> };

function routingState(
  accounts: Array<Doc<"bankAccounts">>,
  preferredId?: Id<"bankAccounts">,
): RoutingState {
  const previous = pickActiveAccount(accounts, preferredId);

  if (previous) {
    return { kind: "receiving", accountId: previous._id };
  }

  return accounts.length === 0 ? { kind: "empty" } : { kind: "waiting" };
}

/** A null result leaves both the flags and the Business preference untouched. */
function nextDefault(prior: RoutingState, change: AccountChange, changed: Doc<"bankAccounts">) {
  switch (change.kind) {
    case "activated":
      // The mutation has checked ownership, eligibility and the single-use SMS check.
      return changed._id;
    case "linked": {
      if (prior.kind === "receiving" && changed.status !== "verified") {
        return null;
      }

      const requested = change.setDefault ?? prior.kind === "empty";

      return requested ? changed._id : null;
    }

    case "verified": {
      if (prior.kind === "receiving") {
        return prior.accountId;
      }

      return isVerifiedReceivingAccount(changed) ? changed._id : null;
    }
  }
}

/** Run in the same mutation as the change, after the account has been written. */
export async function applyAccountChange(
  db: DatabaseWriter,
  accountId: Id<"bankAccounts">,
  change: AccountChange,
  now: number,
) {
  const changed = await db.get(accountId);

  if (!changed) {
    throw new Error("Missing bank account");
  }

  const business = changed.businessId ? await db.get(changed.businessId) : null;
  const accounts = await listScopeAccounts(db, changed.userId, changed.businessId);

  // Linking and verification can add an eligible destination. Exclude it when
  // reconstructing who was receiving before this mutation.
  const prior = routingState(
    change.kind === "activated"
      ? accounts
      : accounts.filter((account) => account._id !== accountId),
    business?.defaultBankAccountId,
  );

  const targetId = nextDefault(prior, change, changed);

  if (!targetId) {
    return;
  }

  for (const account of accounts) {
    const isDefault = account._id === targetId;

    if (account.isDefault !== isDefault) {
      await db.patch(account._id, { isDefault, updatedAt: now });
    }
  }

  if (business && business.defaultBankAccountId !== targetId) {
    await db.patch(business._id, { defaultBankAccountId: targetId, updatedAt: now });
  }
}

/** Masked accounts for their owner, active first. */
export async function summarizeAccounts(db: DatabaseReader, scope: Scope) {
  const { accounts, active } = await routing(db, scope);
  const activeId = active?._id;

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
