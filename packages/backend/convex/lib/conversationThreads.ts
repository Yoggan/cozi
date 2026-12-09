import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export type Thread = Doc<"messageThreads">;

export async function isPersonal(ctx: QueryCtx | MutationCtx, thread: Thread) {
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

export async function readPersonalThreads(
  ctx: QueryCtx | MutationCtx,
  first: Id<"users">,
  second: Id<"users">,
  limit?: number,
) {
  const threads = await Promise.all(
    pairDirections(first, second).map(async ([owner, customer]) => {
      const candidates = ctx.db
        .query("messageThreads")
        .withIndex("by_participants", (q) =>
          q
            .eq("businessId", undefined)
            .eq("ownerId", owner)
            .eq("customerId", customer)
            .eq("redirectTo", undefined),
        );

      if (limit === undefined) {
        const rows = await candidates.collect();
        const personal = await Promise.all(rows.map((thread) => isPersonal(ctx, thread)));

        return rows.filter((_, index) => personal[index]);
      }

      const rows: Array<Thread> = [];

      for await (const thread of candidates) {
        if (await isPersonal(ctx, thread)) {
          rows.push(thread);
        }

        if (rows.length === limit) {
          break;
        }
      }

      return rows;
    }),
  );

  return threads
    .flat()
    .sort((a, b) => a._creationTime - b._creationTime || a._id.localeCompare(b._id))
    .slice(0, limit);
}

// Keep legacy thread IDs valid for links, notifications, and moderation evidence.
export async function readConversation(ctx: QueryCtx | MutationCtx, thread: Thread) {
  if (thread.redirectTo) {
    const canonical = await ctx.db.get(thread.redirectTo);

    if (canonical) {
      return await readConversation(ctx, canonical);
    }
  }

  if (thread.personalPairKey) {
    return [thread];
  }

  return (await isPersonal(ctx, thread))
    ? await readPersonalThreads(ctx, thread.ownerId, thread.customerId)
    : [thread];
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

export async function schedulePairMerge(ctx: MutationCtx, threadId: Id<"messageThreads">) {
  const consolidationJobId = await ctx.scheduler.runAfter(
    0,
    internal.messages.runPersonalThreadMerge,
    {
      threadId,
    },
  );

  await ctx.db.patch(threadId, { consolidation: "running", consolidationJobId });
}
