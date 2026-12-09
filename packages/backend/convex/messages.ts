import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  consolidationStatus,
  findConsolidatedThread,
  isPersonal,
  pairDirections,
  personalPairKey,
  readConversation,
  readPersonalThreads,
  schedulePairMerge,
} from "./lib/conversationThreads";
import type { Thread } from "./lib/conversationThreads";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import { enqueueMobileNotification } from "./mobileNotifications";
import {
  readBlockState,
  readModerationState,
  requireMessagingAvailable,
  setBlock,
  submitReport,
} from "./lib/messageModeration";

const DEFAULT_THREAD_LIMIT = 30;
const MAX_THREAD_LIMIT = 50;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_LENGTH = 1000;
const UNREAD_SCAN_LIMIT = 100;
const UNREAD_SCAN_BUDGET = 5000;
const UNREAD_BACKFILL_BATCH = 10;
const MERGE_BATCH = 64;

const rateLimiter = new RateLimiter(components.rateLimiter, {
  sendMessage: { kind: "token bucket", rate: 20, period: MINUTE, capacity: 10 },
});

async function getViewer(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity) {
    throw new ConvexError("Inicia sesión para continuar");
  }

  const user = await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", identity.subject))
    .unique();

  if (!user) {
    throw new ConvexError("Completa tu perfil antes de continuar");
  }

  return user;
}

function getViewerRole(thread: Doc<"messageThreads">, viewerId: Id<"users">) {
  if (thread.ownerId === viewerId) {
    return "owner" as const;
  }

  if (thread.customerId === viewerId) {
    return "customer" as const;
  }

  return null;
}

function getCounterpartId(thread: Doc<"messageThreads">, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.customerId : thread.ownerId;
}

async function requireParticipant(ctx: MutationCtx, threadId: Id<"messageThreads">) {
  const viewer = await getViewer(ctx);
  const thread = await ctx.db.get(threadId);

  if (!thread || getViewerRole(thread, viewer._id) === null) {
    throw new ConvexError("Conversación no encontrada");
  }

  const threads = await readConversation(ctx, thread);

  return {
    thread: threads[0],
    threads,
    viewer,
    viewerId: viewer._id,
    counterpartId: getCounterpartId(thread, viewer._id),
  };
}

async function readUserSummary(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
): Promise<{ name: string; handle: string | null }> {
  const [user, handle] = await Promise.all([
    ctx.db.get(userId),
    ctx.db
      .query("handles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first(),
  ]);

  return {
    name: user?.displayName ?? "Usuario de Cozi",
    handle: handle?.handle ?? null,
  };
}

async function readBusinessContext(ctx: QueryCtx | MutationCtx, businessId: Id<"businesses">) {
  const [business, handle] = await Promise.all([
    ctx.db.get(businessId),
    ctx.db
      .query("handles")
      .withIndex("by_business", (q) => q.eq("businessId", businessId))
      .first(),
  ]);

  if (!business) {
    return null;
  }

  return {
    businessId: business._id,
    name: business.name,
    handle: handle?.handle ?? null,
    status: business.status,
  };
}

async function readOrderContext(ctx: QueryCtx | MutationCtx, thread: Doc<"messageThreads">) {
  if (!thread.orderId) {
    return null;
  }

  const order = await ctx.db.get(thread.orderId);

  if (!order) {
    return null;
  }

  return toOrderView(order);
}

function toOrderView(order: Doc<"orders">) {
  return {
    createdAt: order.createdAt,
    publicId: order.publicId,
    isBusinessOrder: Boolean(order.businessId),
    status: effectiveOrderStatus(order.status, orderDeadline(order), Date.now()),
    amountCents: order.totalCents,
    concept: order.note ?? order.items[0]?.name ?? "Pago Cozi",
  };
}

async function readCounterpart(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"messageThreads">,
  viewerId: Id<"users">,
): Promise<{ name: string; handle: string | null }> {
  if (thread.ownerId === viewerId) {
    return await readUserSummary(ctx, thread.customerId);
  }

  // En un hilo de negocio el cliente ve el negocio, no la cuenta personal del dueño.
  if (thread.businessId) {
    const business = await readBusinessContext(ctx, thread.businessId);

    if (business) {
      return { name: business.name, handle: business.handle };
    }
  }

  return await readUserSummary(ctx, thread.ownerId);
}

async function countUnreadCapped(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"messageThreads">,
  viewerId: Id<"users">,
): Promise<number> {
  const lastReadAt =
    thread.ownerId === viewerId ? thread.ownerLastReadAt : thread.customerLastReadAt;

  // Solo para mostrar: topa a 100 mensajes por hilo.
  const rows =
    lastReadAt === undefined
      ? await ctx.db
          .query("messages")
          .withIndex("by_thread_created", (q) => q.eq("threadId", thread._id))
          .order("desc")
          .take(UNREAD_SCAN_LIMIT)
      : await ctx.db
          .query("messages")
          .withIndex("by_thread_created", (q) =>
            q.eq("threadId", thread._id).gt("createdAt", lastReadAt),
          )
          .order("desc")
          .take(UNREAD_SCAN_LIMIT);

  return rows.filter((row) => row.senderId !== viewerId).length;
}

async function countUnreadExact(
  ctx: QueryCtx | MutationCtx,
  thread: Thread,
  viewerId: Id<"users">,
): Promise<number | null> {
  const counterpartId = getCounterpartId(thread, viewerId);

  if (counterpartId === viewerId) {
    return 0;
  }

  const lastReadAt =
    thread.ownerId === viewerId ? thread.ownerLastReadAt : thread.customerLastReadAt;

  const rows = await ctx.db
    .query("messages")
    .withIndex("by_threadId_and_senderId", (q) => {
      const incoming = q.eq("threadId", thread._id).eq("senderId", counterpartId);

      return lastReadAt === undefined ? incoming : incoming.gt("createdAt", lastReadAt);
    })
    .take(UNREAD_SCAN_BUDGET + 1);

  return rows.length > UNREAD_SCAN_BUDGET ? null : rows.length;
}

function toMessageView(message: Doc<"messages">, viewerId: Id<"users">) {
  return {
    messageId: message._id,
    text: message.text,
    createdAt: message.createdAt,
    isMine: message.senderId === viewerId,
  };
}

function storedUnread(thread: Thread, viewerId: Id<"users">) {
  return thread.ownerId === viewerId ? thread.ownerUnread : thread.customerUnread;
}

function readMessages(ctx: QueryCtx, threads: Array<Thread>, limit: number) {
  return Promise.all(
    threads.map((thread) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created", (q) => q.eq("threadId", thread._id))
        .order("desc")
        .take(limit),
    ),
  ).then((rows) =>
    rows
      .flat()
      .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
      .slice(0, limit),
  );
}

// Chat shows actual payments between these participants, including split shares.
async function readPersonalOrders(ctx: QueryCtx, thread: Thread, viewerId: Id<"users">) {
  const rows = await Promise.all(
    pairDirections(thread.ownerId, thread.customerId).map(([seller, buyer]) =>
      ctx.db
        .query("orders")
        .withIndex("by_personal_pair", (q) =>
          q.eq("businessId", undefined).eq("sellerId", seller).eq("buyerId", buyer),
        )
        .order("desc")
        .take(MAX_MESSAGES),
    ),
  );

  return rows
    .flat()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_MESSAGES)
    .map((order) => ({
      ...toOrderView(order),
      direction: order.sellerId === viewerId ? ("in" as const) : ("out" as const),
      isRequest: order.p2pKind === "request",
    }));
}

async function buildThreadSummary(ctx: QueryCtx, threads: Array<Thread>, viewerId: Id<"users">) {
  const thread = threads[0];
  const viewerRole = thread.ownerId === viewerId ? ("owner" as const) : ("customer" as const);

  const [counterpart, order, business, [lastMessage], unreadCounts] = await Promise.all([
    readCounterpart(ctx, thread, viewerId),
    readOrderContext(ctx, thread),
    thread.businessId ? readBusinessContext(ctx, thread.businessId) : Promise.resolve(null),
    readMessages(ctx, threads, 1),
    Promise.all(
      threads.map((row) => storedUnread(row, viewerId) ?? countUnreadCapped(ctx, row, viewerId)),
    ),
  ]);

  return {
    threadId: thread._id,
    viewerRole,
    counterpartName: counterpart.name,
    counterpartHandle: counterpart.handle,
    order,
    business,
    lastMessage: lastMessage ? toMessageView(lastMessage, viewerId) : null,
    lastMessageAt: threads.reduce((latest, row) => Math.max(latest, row.lastMessageAt), 0),
    unreadCount: unreadCounts.reduce((sum, count) => sum + count, 0),
  };
}

/** Abre (o reutiliza) el hilo de una orden entre sus dos participantes. */
export const getOrCreateOrderThread = mutation({
  args: { orderPublicId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);

    const order = await ctx.db
      .query("orders")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.orderPublicId))
      .unique();

    if (!order) {
      throw new ConvexError("Orden no encontrada");
    }

    const isSeller = order.sellerId === viewer._id;
    const isBuyer = order.buyerId === viewer._id;

    if (!isSeller && !isBuyer) {
      throw new ConvexError("No tienes acceso a esta conversación");
    }

    if (!order.buyerId) {
      throw new ConvexError("El comprador aún no tiene cuenta en Cozi");
    }

    const existing = await readThreadForOrder(ctx, order);

    if (existing) {
      return { threadId: existing._id };
    }

    await requireMessagingAvailable(ctx, order.buyerId, order.sellerId);

    const now = Date.now();

    const threadId = await ctx.db.insert("messageThreads", {
      orderId: order._id,
      personalPairKey: order.businessId
        ? undefined
        : personalPairKey(order.sellerId, order.buyerId),
      customerId: order.buyerId,
      ownerId: order.sellerId,
      channel: "app",
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return { threadId };
  },
});

/** Abre (o reutiliza) el hilo entre un cliente y un negocio. */
export const getOrCreateBusinessThread = mutation({
  args: { businessId: v.id("businesses") },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const business = await ctx.db.get(args.businessId);

    if (!business) {
      throw new ConvexError("Negocio no encontrado");
    }

    if (business.ownerId === viewer._id) {
      throw new ConvexError("No puedes iniciar una conversación con tu propio negocio");
    }

    const existing = await ctx.db
      .query("messageThreads")
      .withIndex("by_business_customer", (q) =>
        q.eq("businessId", business._id).eq("customerId", viewer._id),
      )
      .unique();

    if (existing) {
      return { threadId: existing._id };
    }

    await requireMessagingAvailable(ctx, viewer._id, business.ownerId);

    const now = Date.now();

    const threadId = await ctx.db.insert("messageThreads", {
      businessId: business._id,
      customerId: viewer._id,
      ownerId: business.ownerId,
      channel: "app",
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return { threadId };
  },
});

async function readThreadForOrder(ctx: QueryCtx | MutationCtx, order: Doc<"orders">) {
  if (!order.businessId && order.buyerId) {
    const consolidated = await findConsolidatedThread(ctx, order.sellerId, order.buyerId);

    return (
      consolidated ?? (await readPersonalThreads(ctx, order.sellerId, order.buyerId, 1))[0] ?? null
    );
  }

  return await ctx.db
    .query("messageThreads")
    .withIndex("by_order", (q) => q.eq("orderId", order._id))
    .unique();
}

async function readRecentThreads(ctx: QueryCtx, viewerId: Id<"users">, limit: number) {
  const candidates = [
    ctx.db
      .query("messageThreads")
      .withIndex("by_customer_last_message", (q) =>
        q.eq("customerId", viewerId).eq("redirectTo", undefined),
      )
      .order("desc"),
    ctx.db
      .query("messageThreads")
      .withIndex("by_owner_last_message", (q) =>
        q.eq("ownerId", viewerId).eq("redirectTo", undefined),
      )
      .order("desc"),
  ];

  const conversations = new Map<string, Array<Thread>>();
  const seen = new Set<Id<"messageThreads">>();

  for (const index of candidates) {
    const found = new Set<Id<"messageThreads">>();

    for await (const thread of index) {
      if (seen.has(thread._id)) {
        continue;
      }

      const threads = await readConversation(ctx, thread);
      const canonical = threads[0];
      threads.forEach((row) => seen.add(row._id));
      conversations.set(canonical._id, threads);
      found.add(canonical._id);

      if (found.size >= limit) {
        break;
      }
    }
  }

  return [...conversations.values()]
    .sort(
      (a, b) =>
        Math.max(...b.map((row) => row.lastMessageAt)) -
        Math.max(...a.map((row) => row.lastMessageAt)),
    )
    .slice(0, limit);
}

/** Hilos del usuario como cliente o como dueño, con contexto y no leídos. */
export const listThreads = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);

    const limit = Math.min(
      Math.max(Math.floor(args.limit ?? DEFAULT_THREAD_LIMIT), 1),
      MAX_THREAD_LIMIT,
    );

    const threads = await readRecentThreads(ctx, viewer._id, limit);

    return await Promise.all(threads.map((thread) => buildThreadSummary(ctx, thread, viewer._id)));
  },
});

/** Total de no leídos de los mismos hilos que `listThreads`, para el badge de la pestaña Mensajes. */
export const unreadTotal = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    const threads = await readRecentThreads(ctx, viewer._id, MAX_THREAD_LIMIT);

    return threads.reduce(
      (sum, conversation) =>
        sum +
        conversation.reduce((total, thread) => total + (storedUnread(thread, viewer._id) ?? 0), 0),
      0,
    );
  },
});

/** Conversación completa. Devuelve null si el usuario no participa en el hilo. */
export const getThread = query({
  args: { threadId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const threadId = ctx.db.normalizeId("messageThreads", args.threadId);
    const thread = threadId ? await ctx.db.get(threadId) : null;

    if (!thread || getViewerRole(thread, viewer._id) === null) {
      return null;
    }

    const counterpartId = getCounterpartId(thread, viewer._id);

    const threads = await readConversation(ctx, thread);
    const canonical = threads[0];
    const personal = await isPersonal(ctx, canonical);

    const [summary, rows, moderation, personalOrders] = await Promise.all([
      buildThreadSummary(ctx, threads, viewer._id),
      readMessages(ctx, threads, MAX_MESSAGES),
      readModerationState(
        ctx,
        threads.map((row) => row._id),
        viewer._id,
        counterpartId,
      ),
      personal ? readPersonalOrders(ctx, canonical, viewer._id) : Promise.resolve([]),
    ]);

    const messages = rows.reverse().map((message) => toMessageView(message, viewer._id));

    const timeline = [
      ...messages.map((message) => ({ kind: "message" as const, ...message })),
      ...personalOrders.map((order) => ({ kind: "transaction" as const, ...order })),
    ].sort((a, b) => a.createdAt - b.createdAt);

    return {
      ...summary,
      isMuted:
        (canonical.ownerId === viewer._id ? canonical.ownerMuted : canonical.customerMuted) ??
        false,
      ...moderation,
      messages,
      timeline,
    };
  },
});

/** Envía un mensaje de texto; solo los dos participantes del hilo. */
export const sendMessage = mutation({
  args: { threadId: v.id("messageThreads"), text: v.string() },
  handler: async (ctx, args) => {
    const { thread, threads, viewerId, counterpartId } = await requireParticipant(
      ctx,
      args.threadId,
    );

    const text = args.text.trim();

    if (text.length < 1) {
      throw new ConvexError("Escribe un mensaje");
    }

    if (text.length > MAX_MESSAGE_LENGTH) {
      throw new ConvexError("El mensaje no puede pasar de 1000 caracteres");
    }

    await requireMessagingAvailable(ctx, viewerId, counterpartId);
    const { ok } = await rateLimiter.limit(ctx, "sendMessage", { key: viewerId });

    if (!ok) {
      throw new ConvexError("Enviaste demasiados mensajes. Espera un momento y vuelve a intentar.");
    }

    const now = Date.now();
    const senderIsOwner = thread.ownerId === viewerId;
    const stored = senderIsOwner ? thread.customerUnread : thread.ownerUnread;
    const counterpartUnread = stored ?? (await countUnreadExact(ctx, thread, counterpartId));

    const messageId = await ctx.db.insert("messages", {
      threadId: thread._id,
      senderId: viewerId,
      text,
      createdAt: now,
    });

    await ctx.db.patch(thread._id, {
      ...(senderIsOwner
        ? { ownerLastReadAt: now, ownerUnread: 0 }
        : { customerLastReadAt: now, customerUnread: 0 }),
      lastMessageAt: now,
      updatedAt: now,
    });

    await Promise.all(
      threads
        .filter((row) => row._id !== thread._id)
        .map((row) => markThreadRead(ctx, row, viewerId, now)),
    );

    // Un hilo viejo sin contadores se queda sin ellos hasta que el backfill lo recalcule:
    // mejor eso que guardar un número topado.
    if (counterpartUnread !== null) {
      await ctx.db.patch(
        thread._id,
        senderIsOwner
          ? { customerUnread: counterpartUnread + 1 }
          : { ownerUnread: counterpartUnread + 1 },
      );
    }

    await enqueueMobileNotification(ctx, counterpartId, { kind: "businessMessage", id: messageId });

    return { messageId };
  },
});

export const setMuted = mutation({
  args: { threadId: v.id("messageThreads"), muted: v.boolean(), authUserId: v.string() },
  handler: async (ctx, { threadId, muted, authUserId }) => {
    const { thread, viewer, viewerId } = await requireParticipant(ctx, threadId);

    if (viewer.authUserId !== authUserId) {
      throw new ConvexError("Conversación no encontrada");
    }

    await ctx.db.patch(
      thread._id,
      thread.ownerId === viewerId ? { ownerMuted: muted } : { customerMuted: muted },
    );
  },
});

export const setCounterpartBlocked = mutation({
  args: { threadId: v.id("messageThreads"), blocked: v.boolean() },
  handler: async (ctx, args) => {
    const { viewerId, counterpartId } = await requireParticipant(ctx, args.threadId);

    await setBlock(ctx, viewerId, counterpartId, args.blocked);
  },
});

export const reportThread = mutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const { thread, threads, viewerId, counterpartId } = await requireParticipant(
      ctx,
      args.threadId,
    );

    await submitReport(
      ctx,
      thread._id,
      threads.map((row) => row._id),
      viewerId,
      counterpartId,
    );
  },
});

function markThreadRead(ctx: MutationCtx, thread: Thread, viewerId: Id<"users">, now: number) {
  return ctx.db.patch(
    thread._id,
    thread.ownerId === viewerId
      ? { ownerLastReadAt: now, ownerUnread: 0 }
      : { customerLastReadAt: now, customerUnread: 0 },
  );
}

/** Marca como leído todo lo que el usuario tenga pendiente en el hilo. */
export const markRead = mutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const { threads, viewerId } = await requireParticipant(ctx, args.threadId);
    const now = Date.now();
    await Promise.all(threads.map((thread) => markThreadRead(ctx, thread, viewerId, now)));

    const canonical = threads[0];

    if (canonical.consolidation === "deferred") {
      await schedulePairMerge(ctx, canonical._id);
    }

    return { ok: true as const };
  },
});

/**
 * Completa los contadores de hilos que todav?a no tienen ambos contadores.
 * Idempotente; encadena un lote de hilos cada vez. Correr una vez tras el deploy:
 * `npx convex run messages:backfillUnreadCounters`.
 */
export const backfillUnreadCounters = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ numItems: UNREAD_BACKFILL_BATCH, cursor: args.cursor ?? null });

    // Un hilo por mutación: un hilo enorme no puede tumbar el lote entero.
    for (const thread of page) {
      await ctx.scheduler.runAfter(0, internal.messages.backfillThreadUnreadCounters, {
        threadId: thread._id,
      });
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.messages.backfillUnreadCounters, {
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

    const [ownerUnread, customerUnread] = await Promise.all([
      thread.ownerUnread ?? countUnreadExact(ctx, thread, thread.ownerId),
      thread.customerUnread ?? countUnreadExact(ctx, thread, thread.customerId),
    ]);

    if (ownerUnread === null || customerUnread === null) {
      return;
    }

    await ctx.db.patch(thread._id, { ownerUnread, customerUnread });
  },
});

/**
 * Run after deploying the new indexes. Each alias keeps its ID while its messages
 * and reports move in bounded transactions. Re-running is safe.
 */
export const consolidatePersonalThreads = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ numItems: MERGE_BATCH, cursor: cursor ?? null });

    await Promise.all(
      page
        .filter((thread) => !thread.redirectTo && !thread.personalPairKey && !thread.businessId)
        .map((thread) =>
          ctx.scheduler.runAfter(0, internal.messages.mergePersonalThread, {
            threadId: thread._id,
          }),
        ),
    );

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.messages.consolidatePersonalThreads, {
        cursor: continueCursor,
      });
    }
  },
});

// The discovery sweep may visit every legacy row, but only the canonical row can
// claim a job. The status and scheduled mutation are written atomically.
export const mergePersonalThread = internalMutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);

    if (
      !thread ||
      thread.redirectTo ||
      thread.personalPairKey ||
      (await consolidationStatus(ctx, thread)) === "running" ||
      !(await isPersonal(ctx, thread))
    ) {
      return;
    }

    const [canonical] = await readPersonalThreads(ctx, thread.ownerId, thread.customerId, 1);

    if (canonical?._id === threadId) {
      await schedulePairMerge(ctx, canonical._id);
    }
  },
});

export const personalThreadConsolidationProgress = internalQuery({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("messageThreads")
      .paginate({ cursor: cursor ?? null, numItems: MERGE_BATCH });

    const counts = { running: 0, deferred: 0, failed: 0, complete: 0, unclassifiedThreads: 0 };

    for (const thread of page) {
      const status = await consolidationStatus(ctx, thread);

      if (status) {
        counts[status] += 1;
      } else if (!thread.redirectTo && !thread.personalPairKey && (await isPersonal(ctx, thread))) {
        counts.unclassifiedThreads += 1;
      }
    }

    return { counts, isDone, continueCursor };
  },
});

type MergeOutcome = "more" | "deferred" | "complete";

export const runPersonalThreadMerge = internalMutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, { threadId }) => {
    const canonical = await ctx.db.get(threadId);

    if (canonical?.consolidation !== "running") {
      return;
    }

    let outcome: MergeOutcome;

    try {
      outcome = await ctx.runMutation(internal.messages.advancePersonalThreadMerge, { threadId });
    } catch (error) {
      console.error("Personal thread consolidation failed", { threadId, error });
      await ctx.db.patch(threadId, { consolidation: "failed", consolidationJobId: undefined });

      return;
    }

    if (outcome === "more") {
      await schedulePairMerge(ctx, threadId);

      return;
    }

    await ctx.db.patch(threadId, { consolidation: outcome, consolidationJobId: undefined });
  },
});

export const advancePersonalThreadMerge = internalMutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, { threadId }): Promise<MergeOutcome> => {
    const canonical = await ctx.db.get(threadId);

    if (!canonical || canonical.personalPairKey) {
      return "complete";
    }

    const [, source] = await readPersonalThreads(ctx, canonical.ownerId, canonical.customerId, 2);

    if (!source) {
      await ctx.db.patch(threadId, {
        personalPairKey: personalPairKey(canonical.ownerId, canonical.customerId),
      });

      return "complete";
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
      const [ownerUnread, customerUnread] = await Promise.all([
        storedUnread(canonical, canonical.ownerId) ??
          countUnreadExact(ctx, canonical, canonical.ownerId),
        storedUnread(canonical, canonical.customerId) ??
          countUnreadExact(ctx, canonical, canonical.customerId),
      ]);

      // For oversized legacy unread histories, wait for a participant to read
      // the conversation before moving messages whose read states differ.
      if (ownerUnread === null || customerUnread === null) {
        return "deferred";
      }

      const movedUnread = (viewerId: Id<"users">) => {
        const incoming = rows.filter((row) => row.senderId !== viewerId);
        const sourceUnread = storedUnread(source, viewerId);

        // Moving newest first consumes the unread suffix, including messages
        // sent within the same millisecond as the last read.
        if (sourceUnread !== undefined) {
          return Math.min(sourceUnread, incoming.length);
        }

        const lastRead =
          source.ownerId === viewerId ? source.ownerLastReadAt : source.customerLastReadAt;

        return incoming.filter((row) => lastRead === undefined || row.createdAt > lastRead).length;
      };

      await ctx.db.patch(canonical._id, {
        ownerUnread: ownerUnread + movedUnread(canonical.ownerId),
        customerUnread: customerUnread + movedUnread(canonical.customerId),
        lastMessageAt: Math.max(canonical.lastMessageAt, source.lastMessageAt),
      });
      await ctx.db.patch(source._id, {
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
      ...reports.map((row) => ctx.db.patch(row._id, { threadId: canonical._id })),
    ]);

    if (rows.length === MERGE_BATCH || reports.length === MERGE_BATCH) {
      return "more";
    }

    await ctx.db.patch(source._id, { redirectTo: canonical._id });
    await ctx.db.patch(canonical._id, {
      lastMessageAt: Math.max(canonical.lastMessageAt, source.lastMessageAt),
      ownerMuted:
        canonical.ownerMuted ??
        (source.ownerId === canonical.ownerId ? source.ownerMuted : source.customerMuted),
      customerMuted:
        canonical.customerMuted ??
        (source.ownerId === canonical.ownerId ? source.customerMuted : source.ownerMuted),
    });

    return "more";
  },
});

/** Indica si la orden puede abrir un hilo (ambos lados tienen cuenta Cozi). */
export const getOrderThreadState = query({
  args: { orderPublicId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);

    const order = await ctx.db
      .query("orders")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.orderPublicId))
      .unique();

    if (!order || (order.sellerId !== viewer._id && order.buyerId !== viewer._id)) {
      return { canMessage: false, threadId: null };
    }

    const thread = await readThreadForOrder(ctx, order);

    return {
      canMessage:
        thread !== null ||
        (order.buyerId !== undefined &&
          (await readBlockState(ctx, order.buyerId, order.sellerId)).canSend),
      threadId: thread?._id ?? null,
    };
  },
});
