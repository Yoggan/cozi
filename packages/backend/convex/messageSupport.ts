import { ConvexError, v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { canTransition, MESSAGE_REPORT_TRANSITIONS } from "./lib/stateMachines";

import { conversationKey } from "./lib/conversationThreads";

export const backfillReportKeys = internalMutation({
  args: {},
  handler: async (ctx) => {
    const batchSize = 64;

    const reports = await ctx.db
      .query("messageReports")
      .withIndex("by_conversation_reporter_status", (q) => q.eq("conversationKey", undefined))
      .take(batchSize);

    await Promise.all(
      reports.map(async (report) => {
        const thread = await ctx.db.get(report.threadId);
        const key = await conversationKey(ctx, thread);
        await ctx.db.patch(report._id, { conversationKey: key ?? report.threadId });
      }),
    );

    if (reports.length === batchSize) {
      await ctx.scheduler.runAfter(0, internal.messageSupport.backfillReportKeys, {});
    }
  },
});

const REVIEW_QUEUE_LIMIT = 10;

async function getReviewer(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity) {
    return null;
  }

  return await ctx.db
    .query("messageSupportReviewers")
    .withIndex("by_tokenIdentifier", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

export const listPendingReports = query({
  args: {},
  handler: async (ctx) => {
    if (!(await getReviewer(ctx))) {
      return null;
    }

    const reports = await ctx.db
      .query("messageReports")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .take(REVIEW_QUEUE_LIMIT);

    return await Promise.all(
      reports.map(async (report) => {
        const [thread, messages] = await Promise.all([
          ctx.db.get(report.threadId),
          Promise.all(report.evidenceIds.map((id) => ctx.db.get(id))),
        ]);

        const key = await conversationKey(ctx, thread);

        const messageKeys = await Promise.all(
          messages.map(async (message) =>
            message ? conversationKey(ctx, await ctx.db.get(message.threadId)) : null,
          ),
        );

        return {
          reportId: report._id,
          createdAt: report._creationTime,
          reporterId: report.reporterId,
          reportedId: report.reportedId,
          evidence: messages
            .filter(
              (message, index): message is Doc<"messages"> =>
                message !== null && messageKeys[index] === key,
            )
            .map((message) => ({
              messageId: message._id,
              text: message.text,
              createdAt: message.createdAt,
              fromReporter: message.senderId === report.reporterId,
            })),
        };
      }),
    );
  },
});

export const markReportReviewed = mutation({
  args: { reportId: v.id("messageReports") },
  handler: async (ctx, { reportId }) => {
    const reviewer = await getReviewer(ctx);

    if (!reviewer) {
      throw new ConvexError("No tienes acceso a los reportes");
    }

    const report = await ctx.db.get(reportId);

    if (!report) {
      throw new ConvexError("Reporte no encontrado");
    }

    if (!canTransition(MESSAGE_REPORT_TRANSITIONS, report.status, "reviewed")) {
      return;
    }

    await ctx.db.patch(reportId, {
      status: "reviewed",
      reviewedBy: reviewer.tokenIdentifier,
      reviewedAt: Date.now(),
    });
  },
});
