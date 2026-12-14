import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import {
  claimConversation,
  consolidationStatus,
  isPersonal,
  conversationKey,
  conversationMuted,
  readPairPage,
  schedulePairMerge,
} from "./lib/conversationThreads";
import {
  advanceUnreadCount,
  conversationReadAt,
  lastReadAt,
  storedUnread,
} from "./lib/messageUnread";

const UNREAD_BACKFILL_BATCH = 10;
const MERGE_BATCH = 64;

/**
 * Completa los contadores de hilos que todavía no tienen ambos contadores.
 * Idempotente; encadena un lote de hilos cada vez. Correr una vez tras el deploy:
 * `npx convex run messageMigration:backfillUnreadCounters`.
 */
export const backfillUnreadCounters = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ numItems: UNREAD_BACKFILL_BATCH, cursor: args.cursor ?? null });

    // Un hilo por mutación: un hilo enorme no puede tumbar el lote entero.
    for (const thread of page) {
      await ctx.scheduler.runAfter(0, internal.messageMigration.backfillThreadUnreadCounters, {
        threadId: thread._id,
      });
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.messageMigration.backfillUnreadCounters, {
        cursor: continueCursor,
      });
    }
  },
});

/** Completa los contadores de un solo hilo; lo agenda `backfillUnreadCounters`. */
export const backfillThreadUnreadCounters = internalMutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);

    if (
      !thread ||
      thread.redirectTo ||
      (thread.ownerUnread !== undefined && thread.customerUnread !== undefined)
    ) {
      return;
    }

    const viewerId = thread.ownerUnread === undefined ? thread.ownerId : thread.customerId;

    await advanceUnreadCount(ctx, thread, viewerId);
    await ctx.scheduler.runAfter(0, internal.messageMigration.backfillThreadUnreadCounters, args);
  },
});

/**
 * Run after deploying the new indexes. Each alias keeps its ID while its messages
 * and reports move in bounded transactions. Re-running is safe:
 * `npx convex run messageMigration:consolidatePersonalThreads`.
 */
export const consolidatePersonalThreads = internalMutation({
  args: { cursor: v.optional(v.string()), includeBusiness: v.optional(v.boolean()) },
  handler: async (ctx, { cursor, includeBusiness }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ numItems: MERGE_BATCH, cursor: cursor ?? null });

    await Promise.all(
      page
        .filter(
          (thread) =>
            !thread.redirectTo &&
            (includeBusiness || !thread.businessId) &&
            thread.consolidation !== "complete",
        )
        .map((thread) =>
          ctx.scheduler.runAfter(0, internal.messageMigration.mergePersonalThread, {
            includeBusiness,
            threadId: thread._id,
          }),
        ),
    );

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.messageMigration.consolidatePersonalThreads, {
        includeBusiness,
        cursor: continueCursor,
      });
    }
  },
});

// The discovery sweep may visit every legacy row, but only the canonical row holds
// the job. The status and scheduled mutation are written atomically.
export const mergePersonalThread = internalMutation({
  args: { threadId: v.id("messageThreads"), includeBusiness: v.optional(v.boolean()) },
  handler: async (ctx, { threadId, includeBusiness }) => {
    const thread = await ctx.db.get(threadId);

    if (!thread || thread.redirectTo || (!includeBusiness && !(await isPersonal(ctx, thread)))) {
      return;
    }

    const canonical = await claimConversation(ctx, thread);
    const status = await consolidationStatus(ctx, canonical);

    // An unmerged alias restarts a completed pair; the canonical thread itself does not.
    if (status === "running" || (status === "complete" && canonical._id === threadId)) {
      return;
    }

    await schedulePairMerge(ctx, canonical._id);
  },
});

export const personalThreadConsolidationProgress = internalQuery({
  args: { cursor: v.optional(v.string()), includeBusiness: v.optional(v.boolean()) },
  handler: async (ctx, { cursor, includeBusiness }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ cursor: cursor ?? null, numItems: MERGE_BATCH });

    const counts = { running: 0, deferred: 0, failed: 0, complete: 0, unclassifiedThreads: 0 };

    for (const thread of page) {
      if (thread.redirectTo || (!includeBusiness && !(await isPersonal(ctx, thread)))) {
        continue;
      }

      const status = await consolidationStatus(ctx, thread);

      if (status) {
        counts[status] += 1;
      } else {
        counts.unclassifiedThreads += 1;
      }
    }

    return { counts, isDone, continueCursor };
  },
});

type MergeOutcome =
  | { kind: "more"; after?: number }
  | { kind: "handOver"; to: Id<"messageThreads"> }
  | { kind: "complete" };

export const runPersonalThreadMerge = internalMutation({
  args: { threadId: v.id("messageThreads"), after: v.optional(v.number()) },
  handler: async (ctx, { threadId, after }) => {
    const canonical = await ctx.db.get(threadId);

    if (canonical?.consolidation !== "running") {
      return;
    }

    let outcome: MergeOutcome;

    try {
      outcome = await ctx.runMutation(internal.messageMigration.advancePersonalThreadMerge, {
        threadId,
        after,
      });
    } catch (error) {
      console.error("Conversation consolidation failed", { threadId, error });
      await ctx.db.patch(threadId, { consolidation: "failed", consolidationJobId: undefined });

      return;
    }

    if (outcome.kind === "more") {
      await schedulePairMerge(ctx, threadId, outcome.after);

      return;
    }

    if (outcome.kind === "handOver") {
      await ctx.db.patch(threadId, { consolidation: undefined, consolidationJobId: undefined });
      const target = await ctx.db.get(outcome.to);

      if (target && (await consolidationStatus(ctx, target)) !== "running") {
        await schedulePairMerge(ctx, target._id);
      }

      return;
    }

    await ctx.db.patch(threadId, { consolidation: outcome.kind, consolidationJobId: undefined });
  },
});

export const advancePersonalThreadMerge = internalMutation({
  args: { threadId: v.id("messageThreads"), after: v.optional(v.number()) },
  handler: async (ctx, { threadId, after }): Promise<MergeOutcome> => {
    const canonical = await ctx.db.get(threadId);

    if (!canonical) {
      return { kind: "complete" };
    }

    const target = await claimConversation(ctx, canonical);

    if (target._id !== threadId) {
      return { kind: "handOver", to: target._id };
    }

    const { ownerId, customerId } = canonical;
    const { page, next } = await readPairPage(ctx, ownerId, customerId, after);
    const key = await conversationKey(ctx, target);

    // Reports on a profile (or the chosen order) stay put, but their old key was the thread ID.
    if (target.businessId) {
      const oldReports = await ctx.db
        .query("messageReports")
        .withIndex("by_conversation_reporter_status", (q) => q.eq("conversationKey", threadId))
        .take(MERGE_BATCH);

      await Promise.all(
        oldReports.map((report) => ctx.db.patch(report._id, { conversationKey: key ?? threadId })),
      );

      if (oldReports.length === MERGE_BATCH) {
        return { kind: "more", after };
      }
    }

    const keys = await Promise.all(page.map((thread) => conversationKey(ctx, thread)));
    const source = page.find((row, index) => row._id !== threadId && keys[index] === key);

    if (!source) {
      if (next !== null) {
        return { kind: "more", after: next };
      }

      return { kind: "complete" };
    }

    const [rows, reports] = await Promise.all([
      ctx.db
        .query("messages")
        .withIndex("by_thread_created", (q) => q.eq("threadId", source._id))
        .order("desc")
        .take(MERGE_BATCH),
      ctx.db
        .query("messageReports")
        .withIndex("by_threadId_and_reporterId", (q) => q.eq("threadId", source._id))
        .take(MERGE_BATCH),
    ]);

    if (rows.length > 0) {
      // Moved messages add to both counters, so each must hold an exact count first.
      for (const viewerId of new Set([ownerId, customerId])) {
        if (storedUnread(canonical, viewerId) === undefined) {
          await advanceUnreadCount(ctx, canonical, viewerId);

          return { kind: "more", after };
        }
      }

      const movedUnread = (viewerId: Id<"users">) => {
        const readAt = conversationReadAt(canonical, viewerId);

        const incoming = rows.filter(
          (row) => row.senderId !== viewerId && (readAt === undefined || row.createdAt > readAt),
        );

        const sourceUnread = storedUnread(source, viewerId);

        // Moving newest first consumes the unread suffix, including messages
        // sent within the same millisecond as the last read.
        if (sourceUnread !== undefined) {
          return Math.min(sourceUnread, incoming.length);
        }

        const lastRead = lastReadAt(source, viewerId);

        return incoming.filter((row) => lastRead === undefined || row.createdAt > lastRead).length;
      };

      await ctx.db.patch(canonical._id, {
        ownerUnread: (canonical.ownerUnread ?? 0) + movedUnread(canonical.ownerId),
        customerUnread: (canonical.customerUnread ?? 0) + movedUnread(canonical.customerId),
        lastMessageAt: Math.max(canonical.lastMessageAt, source.lastMessageAt),
      });
      await ctx.db.patch(source._id, {
        // A backfill scan of this thread would count the rows that move.
        ownerUnreadScan: undefined,
        customerUnreadScan: undefined,
        ownerUnread:
          source.ownerUnread === undefined
            ? undefined
            : Math.max(0, source.ownerUnread - movedUnread(source.ownerId)),
        customerUnread:
          source.customerUnread === undefined
            ? undefined
            : Math.max(0, source.customerUnread - movedUnread(source.customerId)),
      });
    }

    await Promise.all([
      ...rows.map((row) => ctx.db.patch(row._id, { threadId: canonical._id })),
      ...reports.map((row) =>
        ctx.db.patch(row._id, { threadId: canonical._id, conversationKey: key ?? canonical._id }),
      ),
    ]);

    if (rows.length === MERGE_BATCH || reports.length === MERGE_BATCH) {
      return { kind: "more", after };
    }

    await ctx.db.patch(source._id, { redirectTo: canonical._id, businessId: target.businessId });
    await ctx.db.patch(canonical._id, {
      lastMessageAt: Math.max(canonical.lastMessageAt, source.lastMessageAt),
      ownerMuted: conversationMuted([canonical, source], ownerId),
      customerMuted: conversationMuted([canonical, source], customerId),
    });

    return { kind: "more", after };
  },
});
