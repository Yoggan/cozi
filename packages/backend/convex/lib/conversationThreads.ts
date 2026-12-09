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

export async function isPersonal(ctx: QueryCtx | MutationCtx, thread: Thread) {
  if (thread.personalPairKey) {
    return true;
  }

  return !thread.businessId && (!thread.orderId || !(await ctx.db.get(thread.orderId))?.businessId);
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

  return (await isPersonal(ctx, thread))
    ? personalPairKey(thread.ownerId, thread.customerId)
    : thread._id;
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

  return rows.flat();
}

/**
 * The pair's one write target: the thread that holds the pair key, or its oldest personal thread
 * until a mutation stores that choice with `claimConversation`.
 */
export async function findCanonicalThread(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
  budget?: LegacyReadBudget,
) {
  const consolidated = await findConsolidatedThread(ctx, first, second);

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
      if (await isPersonal(ctx, thread)) {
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
  if (!(await isPersonal(ctx, thread))) {
    return thread;
  }

  return await findCanonicalThread(ctx, thread.ownerId, thread.customerId, budget);
}

/** Stores the pair key, so every later read and write from any alias resolves to this thread. */
export async function claimConversation(ctx: MutationCtx, thread: Thread) {
  const canonical = (await resolveCanonicalThread(ctx, thread)) ?? thread;

  if (!canonical.personalPairKey && (await isPersonal(ctx, canonical))) {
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
): Promise<Array<Thread>> {
  const canonical = await resolveCanonicalThread(ctx, thread, budget);

  if (!canonical) {
    return [];
  }

  if (
    (canonical.personalPairKey && canonical.consolidation === "complete") ||
    !(await isPersonal(ctx, canonical))
  ) {
    return [canonical];
  }

  const perDirection = budget ? Math.min(limit * 2, Math.floor(budget.remaining / 4)) : limit * 2;

  if (perDirection === 0 || limit === 1) {
    return [canonical];
  }

  const candidates = await readRecentPairThreads(
    ctx,
    canonical.ownerId,
    canonical.customerId,
    perDirection,
  );

  if (budget) {
    budget.remaining -= candidates.length * 2;
  }

  const recent = candidates.filter((row) => row._id !== canonical._id);

  const personal = await Promise.all(recent.map((row) => isPersonal(ctx, row)));

  const siblings = recent
    .filter((_, index) => personal[index])
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt || byCreation(a, b));

  return [canonical, ...siblings.slice(0, limit - 1)];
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
