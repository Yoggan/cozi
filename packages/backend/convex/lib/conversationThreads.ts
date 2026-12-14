import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export type Thread = Doc<"messageThreads">;

/** Threads an interactive request reads for one pair until the migration merges the rest. */
export const CONVERSATION_LIMIT = 32;

// Shared across the inbox request. Counts candidate rows plus their possible order lookups.
export type LegacyReadBudget = { remaining: number };

const PAIR_SCAN_LIMIT = 64;
const CANONICAL_SCAN_PAGES = 8;

export async function threadBusinessId(ctx: QueryCtx, thread: Thread) {
  if (thread.businessId || thread.personalPairKey || !thread.orderId) {
    return thread.businessId;
  }

  return (await ctx.db.get(thread.orderId))?.businessId;
}

export async function isPersonal(ctx: QueryCtx, thread: Thread) {
  return !(await threadBusinessId(ctx, thread));
}

export function conversationMuted(
  [canonical, ...aliases]: Array<Thread>,
  viewer: Id<"users">,
  incomplete = false,
) {
  const muted = (row: Thread) => (row.ownerId === viewer ? row.ownerMuted : row.customerMuted);

  const explicit =
    canonical.ownerId === viewer ? canonical.ownerMuteOverride : canonical.customerMuteOverride;

  // A delivery check must not assume an unseen legacy thread was unmuted.
  return explicit ?? (incomplete || Boolean(muted(canonical)) || aliases.some(muted));
}

export function pairDirections(first: Id<"users">, second: Id<"users">) {
  return first === second
    ? [[first, second] as const]
    : [[first, second] as const, [second, first] as const];
}

export function personalPairKey(first: Id<"users">, second: Id<"users">) {
  return [first, second].sort().join(":");
}

export function findConsolidatedThread(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
) {
  return ctx.db
    .query("messageThreads")
    .withIndex("by_personal_pair_key", (q) =>
      q.eq("personalPairKey", personalPairKey(first, second)),
    )
    .unique();
}

/** Identifies a conversation across its legacy, redirected, and canonical threads. */
export async function conversationKey(
  ctx: QueryCtx | MutationCtx,
  thread: Thread | null,
): Promise<string | null> {
  if (!thread) {
    return null;
  }

  const businessId = await threadBusinessId(ctx, thread);

  return businessId
    ? [businessId, thread.ownerId, thread.customerId].join(":")
    : personalPairKey(thread.ownerId, thread.customerId);
}

function byCreation(a: Thread, b: Thread) {
  return a._creationTime - b._creationTime || a._id.localeCompare(b._id);
}

/**
 * Oldest-first page of a pair's threads. It can hold business-order threads, which share the
 * index. `next` is null on the last page.
 */
export async function readPairPage(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
  after = 0,
  limit = PAIR_SCAN_LIMIT,
) {
  const rows = await Promise.all(
    pairDirections(first, second).map(([owner, customer]) =>
      ctx.db
        .query("messageThreads")
        .withIndex("by_participants", (q) =>
          q
            .eq("businessId", undefined)
            .eq("ownerId", owner)
            .eq("customerId", customer)
            .eq("redirectTo", undefined)
            .gt("_creationTime", after),
        )
        .take(limit),
    ),
  );

  const page = rows.flat().sort(byCreation).slice(0, limit);

  return {
    page,
    scanned: rows.reduce((sum, group) => sum + group.length, 0),
    next: page.length === limit ? page[limit - 1]._creationTime : null,
  };
}

async function readRecentPairThreads(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
  limit: number,
) {
  const rows = await Promise.all(
    pairDirections(first, second).map(([owner, customer]) =>
      ctx.db
        .query("messageThreads")
        .withIndex("by_participants_last_message", (q) =>
          q
            .eq("businessId", undefined)
            .eq("ownerId", owner)
            .eq("customerId", customer)
            .eq("redirectTo", undefined),
        )
        .order("desc")
        .take(limit),
    ),
  );

  return { candidates: rows.flat(), truncated: rows.some((group) => group.length === limit) };
}

/**
 * Prefer the claimed personal pair or business profile. Otherwise the first
 * matching legacy order becomes the write target when a mutation claims it.
 */
export async function findCanonicalThread(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
  businessId?: Id<"businesses">,
  budget?: LegacyReadBudget,
) {
  // A profile thread (or claimed order) already has the business on the row.
  const consolidated = businessId
    ? await ctx.db
        .query("messageThreads")
        .withIndex("by_participants", (q) =>
          q
            .eq("businessId", businessId)
            .eq("ownerId", first)
            .eq("customerId", second)
            .eq("redirectTo", undefined),
        )
        .first()
    : await findConsolidatedThread(ctx, first, second);

  if (consolidated) {
    return consolidated;
  }

  let after = 0;

  // Leave ambiguous pairs for a mutation to claim atomically.
  for (let scanned = 0; scanned < CANONICAL_SCAN_PAGES; scanned += 1) {
    // Each direction reads up to one page; classifying the merged page can read one order per row.
    const limit = budget
      ? Math.min(PAIR_SCAN_LIMIT, Math.floor(budget.remaining / 3))
      : PAIR_SCAN_LIMIT;

    if (limit < 1) {
      break;
    }

    const {
      page,
      scanned: candidates,
      next,
    } = await readPairPage(ctx, first, second, after, limit);

    if (budget) {
      budget.remaining -= candidates + page.length;
    }

    for (const thread of page) {
      if (
        (!businessId || thread.ownerId === first) &&
        (await threadBusinessId(ctx, thread)) === businessId
      ) {
        return thread;
      }
    }

    if (next === null) {
      return null;
    }

    after = next;
  }

  return null;
}

async function resolveCanonicalThread(
  ctx: QueryCtx | MutationCtx,
  thread: Thread,
  budget?: LegacyReadBudget,
) {
  const businessId = await threadBusinessId(ctx, thread);

  return await findCanonicalThread(ctx, thread.ownerId, thread.customerId, businessId, budget);
}

/** Stores the pair key, so every later read and write from any alias resolves to this thread. */
export async function claimConversation(ctx: MutationCtx, thread: Thread) {
  const canonical = (await resolveCanonicalThread(ctx, thread)) ?? thread;

  const businessId = await threadBusinessId(ctx, canonical);

  if (businessId && !canonical.businessId) {
    await ctx.db.patch(canonical._id, { businessId });

    return { ...canonical, businessId };
  }

  if (!businessId && !canonical.personalPairKey) {
    await ctx.db.patch(canonical._id, {
      personalPairKey: personalPairKey(canonical.ownerId, canonical.customerId),
    });
  }

  return canonical;
}

/**
 * Canonical thread first, then the pair's most recently active threads. The result is the same
 * from any alias. A large pair shows at most `limit` threads until the migration merges them.
 */
export async function readConversation(
  ctx: QueryCtx | MutationCtx,
  thread: Thread,
  limit = CONVERSATION_LIMIT,
  budget?: LegacyReadBudget,
): Promise<{ threads: Array<Thread>; incomplete: boolean }> {
  let canonical = await resolveCanonicalThread(ctx, thread, budget);

  if (!canonical) {
    return { threads: [], incomplete: true };
  }

  if (
    (canonical.personalPairKey || canonical.businessId) &&
    canonical.consolidation === "complete"
  ) {
    return { threads: [canonical], incomplete: false };
  }

  const businessId = await threadBusinessId(ctx, canonical);

  if (businessId) {
    canonical = { ...canonical, businessId };
  }

  const perDirection = budget ? Math.min(limit * 2, Math.floor(budget.remaining / 4)) : limit * 2;

  if (perDirection === 0 || limit === 1) {
    return { threads: [canonical], incomplete: true };
  }

  const { candidates, truncated } = await readRecentPairThreads(
    ctx,
    canonical.ownerId,
    canonical.customerId,
    perDirection,
  );

  if (budget) {
    budget.remaining -= candidates.length * 2;
  }

  const recent = candidates.filter((row) => row._id !== canonical._id);

  const key = await conversationKey(ctx, canonical);
  const keys = await Promise.all(recent.map((row) => conversationKey(ctx, row)));

  const siblings = recent
    .filter((_, index) => keys[index] === key)
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt || byCreation(a, b));

  return {
    threads: [canonical, ...siblings.slice(0, limit - 1)],
    incomplete: truncated || siblings.length >= limit,
  };
}

export async function consolidationStatus(ctx: QueryCtx | MutationCtx, thread: Thread) {
  if (thread.consolidation !== "running") {
    return thread.consolidation;
  }

  const job = thread.consolidationJobId ? await ctx.db.system.get(thread.consolidationJobId) : null;

  return job?.state.kind === "pending" || job?.state.kind === "inProgress"
    ? ("running" as const)
    : ("failed" as const);
}

export async function schedulePairMerge(
  ctx: MutationCtx,
  threadId: Id<"messageThreads">,
  after?: number,
) {
  const consolidationJobId = await ctx.scheduler.runAfter(
    0,
    internal.messageMigration.runPersonalThreadMerge,
    { threadId, after },
  );

  await ctx.db.patch(threadId, { consolidation: "running", consolidationJobId });
}
