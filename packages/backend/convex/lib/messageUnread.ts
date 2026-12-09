import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Thread } from "./conversationThreads";

const UNREAD_SCAN_LIMIT = 100;
const UNREAD_SCAN_BUDGET = 5000;
const UNREAD_COUNT_BATCH = 500;

export function getCounterpartId(thread: Thread, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.customerId : thread.ownerId;
}

export function storedUnread(thread: Thread, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.ownerUnread : thread.customerUnread;
}

export function conversationReadAt(canonical: Thread, viewerId: Id<"users">) {
  return canonical.ownerId === viewerId
    ? canonical.ownerConversationReadAt
    : canonical.customerConversationReadAt;
}

export function lastReadAt(thread: Thread, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.ownerLastReadAt : thread.customerLastReadAt;
}

function unreadScan(thread: Thread, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.ownerUnreadScan : thread.customerUnreadScan;
}

function unreadPatch(thread: Thread, viewerId: Id<"users">, unread: number) {
  return thread.ownerId === viewerId
    ? { ownerUnread: unread, ownerUnreadScan: undefined }
    : { customerUnread: unread, customerUnreadScan: undefined };
}

function unreadScanPatch(thread: Thread, viewerId: Id<"users">, scan: Thread["ownerUnreadScan"]) {
  return thread.ownerId === viewerId ? { ownerUnreadScan: scan } : { customerUnreadScan: scan };
}

// Marks the whole conversation on its canonical thread: a pair can have more legacy threads than
// one mutation may write.
export function readPatch(canonical: Thread, viewerId: Id<"users">, now: number) {
  return {
    ...unreadPatch(canonical, viewerId, 0),
    ...(canonical.ownerId === viewerId
      ? { ownerLastReadAt: now, ownerConversationReadAt: now }
      : { customerLastReadAt: now, customerConversationReadAt: now }),
  };
}

/**
 * No leídos por conversación, para la bandeja y el badge. Los hilos sin contador se cuentan de
 * sus mensajes: 100 por hilo y UNREAD_SCAN_BUDGET en total.
 */
export async function countUnread(
  ctx: QueryCtx,
  conversations: Array<Array<Thread>>,
  viewerId: Id<"users">,
): Promise<Array<number>> {
  const totals: Array<number> = [];
  let budget = UNREAD_SCAN_BUDGET;

  for (const threads of conversations) {
    const readAt = conversationReadAt(threads[0], viewerId);
    let total = 0;

    for (const [index, thread] of threads.entries()) {
      // Leer la conversación solo escribe en el hilo canónico.
      if (index > 0 && readAt !== undefined && thread.lastMessageAt <= readAt) {
        continue;
      }

      const stored = storedUnread(thread, viewerId);

      if (stored !== undefined) {
        total += stored;
        continue;
      }

      if (budget === 0) {
        continue;
      }

      const since = lastReadAt(thread, viewerId);

      const rows = await ctx.db
        .query("messages")
        .withIndex("by_thread_created", (q) => {
          const inThread = q.eq("threadId", thread._id);

          return since === undefined ? inThread : inThread.gt("createdAt", since);
        })
        .order("desc")
        .take(Math.min(UNREAD_SCAN_LIMIT, budget));

      budget -= rows.length;
      total += rows.filter((row) => row.senderId !== viewerId).length;
    }

    totals.push(total);
  }

  return totals;
}

function unreadMessages(ctx: QueryCtx | MutationCtx, thread: Thread, viewerId: Id<"users">) {
  const since = lastReadAt(thread, viewerId);

  return ctx.db.query("messages").withIndex("by_threadId_and_senderId", (q) => {
    const incoming = q
      .eq("threadId", thread._id)
      .eq("senderId", getCounterpartId(thread, viewerId));

    return since === undefined ? incoming : incoming.gt("createdAt", since);
  });
}

/** Counts a message about to be sent to `viewerId`. Call before inserting it. */
export async function incomingMessagePatch(
  ctx: MutationCtx,
  thread: Thread,
  viewerId: Id<"users">,
) {
  const stored = storedUnread(thread, viewerId);

  if (stored !== undefined) {
    return unreadPatch(thread, viewerId, stored + 1);
  }

  const scan = unreadScan(thread, viewerId);

  // The scan walks newest to oldest from where it started, so it never reaches this message.
  if (scan) {
    return unreadScanPatch(thread, viewerId, { ...scan, count: scan.count + 1 });
  }

  const rows = await unreadMessages(ctx, thread, viewerId).take(UNREAD_SCAN_BUDGET + 1);

  // Un hilo enorme sin contador espera al backfill: mejor eso que guardar un número topado.
  return rows.length > UNREAD_SCAN_BUDGET ? {} : unreadPatch(thread, viewerId, rows.length + 1);
}

/** Counts one batch towards a missing counter. Returns whether the counter is ready. */
export async function advanceUnreadCount(
  ctx: MutationCtx,
  thread: Thread,
  viewerId: Id<"users">,
): Promise<boolean> {
  if (storedUnread(thread, viewerId) !== undefined) {
    return true;
  }

  if (getCounterpartId(thread, viewerId) === viewerId) {
    await ctx.db.patch(thread._id, unreadPatch(thread, viewerId, 0));

    return true;
  }

  const scan = unreadScan(thread, viewerId);

  const { page, isDone, continueCursor } = await unreadMessages(ctx, thread, viewerId)
    .order("desc")
    .paginate({ numItems: UNREAD_COUNT_BATCH, cursor: scan?.cursor ?? null });

  const count = (scan?.count ?? 0) + page.length;

  await ctx.db.patch(
    thread._id,
    isDone
      ? unreadPatch(thread, viewerId, count)
      : unreadScanPatch(thread, viewerId, { count, cursor: continueCursor }),
  );

  return isDone;
}
