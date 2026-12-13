import { ConvexError } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { conversationKey, threadBusinessId } from "./conversationThreads";

const REPORT_EVIDENCE_LIMIT = 20;
const MESSAGING_UNAVAILABLE = "No se pueden enviar mensajes en esta conversación";

function findBlock(ctx: QueryCtx | MutationCtx, blockerId: Id<"users">, blockedId: Id<"users">) {
  return ctx.db
    .query("messageBlocks")
    .withIndex("by_blockerId_and_blockedId", (q) =>
      q.eq("blockerId", blockerId).eq("blockedId", blockedId),
    )
    .unique();
}

export async function readBlockState(
  ctx: QueryCtx | MutationCtx,
  viewerId: Id<"users">,
  counterpartId: Id<"users">,
) {
  const [outgoing, incoming] = await Promise.all([
    findBlock(ctx, viewerId, counterpartId),
    findBlock(ctx, counterpartId, viewerId),
  ]);

  return { blockedByViewer: outgoing !== null, canSend: outgoing === null && incoming === null };
}

export async function requireMessagingAvailable(
  ctx: MutationCtx,
  viewerId: Id<"users">,
  counterpartId: Id<"users">,
) {
  if (!(await readBlockState(ctx, viewerId, counterpartId)).canSend) {
    throw new ConvexError(MESSAGING_UNAVAILABLE);
  }
}

export async function setBlock(
  ctx: MutationCtx,
  viewerId: Id<"users">,
  counterpartId: Id<"users">,
  blocked: boolean,
) {
  if (counterpartId === viewerId) {
    throw new ConvexError("No puedes bloquear tu propia cuenta");
  }

  const existing = await findBlock(ctx, viewerId, counterpartId);

  if (blocked && !existing) {
    await ctx.db.insert("messageBlocks", { blockerId: viewerId, blockedId: counterpartId });
  } else if (!blocked && existing) {
    await ctx.db.delete(existing._id);
  }
}

async function readReportState(
  ctx: QueryCtx | MutationCtx,
  threadIds: Array<Id<"messageThreads">>,
  reporterId: Id<"users">,
  counterpartId: Id<"users">,
) {
  const thread = await ctx.db.get(threadIds[0]);
  const key = await conversationKey(ctx, thread);

  if (!key) {
    throw new ConvexError("Conversación no encontrada");
  }

  const reports = (conversation: string | undefined, status?: "pending" | "reviewed") =>
    ctx.db.query("messageReports").withIndex("by_conversation_reporter_status", (q) => {
      const pair = q
        .eq("conversationKey", conversation)
        .eq("reporterId", reporterId)
        .eq("reportedId", counterpartId);

      return status ? pair.eq("status", status) : pair;
    });

  const [sources, pending, reviewed, legacy, previous] = await Promise.all([
    Promise.all(
      threadIds.map((threadId) =>
        ctx.db
          .query("messages")
          .withIndex("by_threadId_and_senderId", (q) =>
            q.eq("threadId", threadId).eq("senderId", counterpartId),
          )
          .order("desc")
          .first(),
      ),
    ),
    reports(key, "pending").first(),
    reports(key, "reviewed").order("desc").first(),
    reports(undefined).first(),
    // Until the report backfill finishes, each business thread ID was its own key.
    Promise.all(
      (thread && (await threadBusinessId(ctx, thread)) ? threadIds : []).map(async (id) => ({
        pending: await reports(id, "pending").first(),
        reviewed: await reports(id, "reviewed").order("desc").first(),
      })),
    ),
  ]);

  const source: Doc<"messages"> | undefined = sources
    .filter((message) => message !== null)
    .sort((a, b) => b._creationTime - a._creationTime)[0];

  if (pending || previous.some((row) => row.pending)) {
    return { status: "pending" as const, source, key };
  }

  if (legacy) {
    return { status: "syncing" as const, source, key };
  }

  if (
    [reviewed, ...previous.map((row) => row.reviewed)].some(
      (report) => report && report.sourceMessageId === source?._id,
    )
  ) {
    return { status: "reviewed" as const, source, key };
  }

  return { status: "available" as const, source, key };
}

export async function readModerationState(
  ctx: QueryCtx,
  threadIds: Array<Id<"messageThreads">>,
  viewerId: Id<"users">,
  counterpartId: Id<"users">,
) {
  const [blockState, report] = await Promise.all([
    readBlockState(ctx, viewerId, counterpartId),
    readReportState(ctx, threadIds, viewerId, counterpartId),
  ]);

  return {
    ...blockState,
    canBlockOrReport: counterpartId !== viewerId,
    reportStatus: report.status,
  };
}

export async function submitReport(
  ctx: MutationCtx,
  threadId: Id<"messageThreads">,
  threadIds: Array<Id<"messageThreads">>,
  reporterId: Id<"users">,
  counterpartId: Id<"users">,
) {
  if (counterpartId === reporterId) {
    throw new ConvexError("No puedes reportar tu propia cuenta");
  }

  const { status, source, key } = await readReportState(ctx, threadIds, reporterId, counterpartId);

  if (status === "syncing") {
    throw new ConvexError("Estamos actualizando tus reportes. Intenta de nuevo en unos minutos.");
  }

  if (status !== "available") {
    return;
  }

  const rows = await Promise.all(
    threadIds.map((id) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created", (q) => q.eq("threadId", id))
        .order("desc")
        .take(REPORT_EVIDENCE_LIMIT),
    ),
  );

  const evidence = rows
    .flat()
    .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
    .slice(0, REPORT_EVIDENCE_LIMIT);

  const evidenceIds = evidence.map((message) => message._id);

  if (source && !evidenceIds.includes(source._id)) {
    evidenceIds.splice(REPORT_EVIDENCE_LIMIT - 1, 1, source._id);
  }

  await ctx.db.insert("messageReports", {
    conversationKey: key,
    threadId,
    reporterId,
    reportedId: counterpartId,
    sourceMessageId: source?._id,
    evidenceIds: evidenceIds.reverse(),
    status: "pending",
  });
}
