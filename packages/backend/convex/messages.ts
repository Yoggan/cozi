import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  CONVERSATION_LIMIT,
  claimConversation,
  conversationKey,
  findCanonicalThread,
  isPersonal,
  pairDirections,
  personalPairKey,
  readConversation,
  readPairPage,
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
import {
  countUnread,
  getCounterpartId,
  incomingMessagePatch,
  readPatch,
} from "./lib/messageUnread";

// Previously scheduled jobs and operator commands still address these functions here.
export {
  advancePersonalThreadMerge,
  backfillThreadUnreadCounters,
  backfillUnreadCounters,
  consolidatePersonalThreads,
  mergePersonalThread,
  personalThreadConsolidationProgress,
  runPersonalThreadMerge,
} from "./messageMigration";

const DEFAULT_THREAD_LIMIT = 30;
const MAX_THREAD_LIMIT = 50;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_LENGTH = 1000;

// shortcut: an inbox scans this many threads per index, so a pair with more unmerged recent
// threads hides older conversations until consolidatePersonalThreads finishes.
const INBOX_SCAN_LIMIT = 500;
const INBOX_THREAD_BUDGET = 512;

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

async function requireParticipant(ctx: MutationCtx, threadId: Id<"messageThreads">) {
  const viewer = await getViewer(ctx);
  const thread = await ctx.db.get(threadId);

  if (!thread || getViewerRole(thread, viewer._id) === null) {
    throw new ConvexError("Conversación no encontrada");
  }

  await claimConversation(ctx, thread);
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

async function readOrderContext(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"messageThreads">,
  viewerId: Id<"users">,
) {
  if (!thread.orderId) {
    return null;
  }

  const order = await ctx.db.get(thread.orderId);

  if (!order) {
    return null;
  }

  return toOrderView(order, viewerId);
}

function toOrderView(order: Doc<"orders">, viewerId: Id<"users">) {
  // A "send" is started by the payer; a request or business order by the receiver.
  const kind = order.p2pKind === "send" ? ("send" as const) : ("request" as const);
  const initiatorId = kind === "send" ? order.buyerId : order.sellerId;

  return {
    publicId: order.publicId,
    kind,
    fromViewer: initiatorId === viewerId,
    direction: order.sellerId === viewerId ? ("in" as const) : ("out" as const),
    isRequest: order.p2pKind === "request",
    createdAt: order.createdAt,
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

function toMessageView(message: Doc<"messages">, viewerId: Id<"users">) {
  return {
    messageId: message._id,
    text: message.text,
    createdAt: message.createdAt,
    isMine: message.senderId === viewerId,
  };
}

async function readMessages(ctx: QueryCtx, threads: Array<Thread>, limit: number) {
  const recentFirst = [...threads].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  let newest: Array<Doc<"messages">> = [];

  for (const thread of recentFirst) {
    const cutoff = newest.length === limit ? newest[limit - 1].createdAt : undefined;

    // The remaining threads are older still, so they cannot reach the newest `limit`.
    if (cutoff !== undefined && thread.lastMessageAt < cutoff) {
      break;
    }

    const rows = await ctx.db
      .query("messages")
      .withIndex("by_thread_created", (q) => {
        const inThread = q.eq("threadId", thread._id);

        return cutoff === undefined ? inThread : inThread.gte("createdAt", cutoff);
      })
      .order("desc")
      .take(limit);

    newest = [...newest, ...rows]
      .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
      .slice(0, limit);
  }

  return newest;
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
    .map((order) => toOrderView(order, viewerId));
}

async function buildThreadSummary(
  ctx: QueryCtx,
  threads: Array<Thread>,
  viewerId: Id<"users">,
  unreadCount: number,
) {
  const thread = threads[0];
  const viewerRole = thread.ownerId === viewerId ? ("owner" as const) : ("customer" as const);

  const [counterpart, order, business, [lastMessage]] = await Promise.all([
    readCounterpart(ctx, thread, viewerId),
    readOrderContext(ctx, thread, viewerId),
    thread.businessId ? readBusinessContext(ctx, thread.businessId) : Promise.resolve(null),
    readMessages(ctx, threads, 1),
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
    unreadCount,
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

    // Nothing to merge when the whole pair was scanned and no personal thread turned up.
    const isNewPair =
      !order.businessId && (await readPairPage(ctx, order.sellerId, order.buyerId)).next === null;

    const threadId = await ctx.db.insert("messageThreads", {
      orderId: order._id,
      consolidation: isNewPair ? "complete" : undefined,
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

    if (!order.businessId && !isNewPair) {
      await schedulePairMerge(ctx, threadId);
    }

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
    const canonical = await findCanonicalThread(ctx, order.sellerId, order.buyerId);

    if (canonical) {
      return canonical;
    }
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
  const visited = new Set<string>();
  let budget = INBOX_THREAD_BUDGET;
  const legacyReads = { remaining: 2400 };

  for (const index of candidates) {
    const found = new Set<Id<"messageThreads">>();

    let scanned = 0;

    for await (const thread of index) {
      scanned += 1;

      if (scanned > INBOX_SCAN_LIMIT) {
        break;
      }

      if (seen.has(thread._id)) {
        continue;
      }

      // A large pair has threads outside the ones its conversation read.
      const key = await conversationKey(ctx, thread);

      if (!key || visited.has(key)) {
        continue;
      }

      visited.add(key);

      const threads = await readConversation(
        ctx,
        thread,
        Math.max(1, Math.min(CONVERSATION_LIMIT, budget)),
        legacyReads,
      );

      // Keep a navigation link for an unclaimed pair. Opening it establishes the write target.
      if (threads.length === 0) {
        threads.push(thread);
      }

      budget -= threads.length;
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

    const unread = await countUnread(ctx, threads, viewer._id);

    return await Promise.all(
      threads.map((thread, index) => buildThreadSummary(ctx, thread, viewer._id, unread[index])),
    );
  },
});

/** Total de no leídos de los mismos hilos que `listThreads`, para el badge de la pestaña Mensajes. */
export const unreadTotal = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    const threads = await readRecentThreads(ctx, viewer._id, MAX_THREAD_LIMIT);

    const unread = await countUnread(ctx, threads, viewer._id);

    return unread.reduce((sum, count) => sum + count, 0);
  },
});

/** Resolve a legacy deep link when the query cannot identify its canonical thread. */
export const openLegacyThread = mutation({
  args: { threadId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const id = ctx.db.normalizeId("messageThreads", args.threadId);
    const thread = id ? await ctx.db.get(id) : null;

    if (thread && getViewerRole(thread, viewer._id) && (await isPersonal(ctx, thread))) {
      const canonical = await claimConversation(ctx, thread);

      if (!canonical.consolidation) {
        await schedulePairMerge(ctx, canonical._id);
      }
    }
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

    if (!canonical) {
      return null;
    }

    const personal = await isPersonal(ctx, canonical);

    const [unreadCount] = await countUnread(ctx, [threads], viewer._id);

    const [summary, rows, moderation, personalOrders] = await Promise.all([
      buildThreadSummary(ctx, threads, viewer._id, unreadCount),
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

    const orders = !personal && summary.order ? [summary.order] : personalOrders;

    const timeline = [
      ...messages.map((message) => ({ kind: "message" as const, ...message })),
      ...orders.map(({ kind: orderKind, ...order }) => ({
        kind: "transaction" as const,
        orderKind,
        ...order,
      })),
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
    const { thread, viewerId, counterpartId } = await requireParticipant(ctx, args.threadId);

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
    const unreadPatch = await incomingMessagePatch(ctx, thread, counterpartId);

    const messageId = await ctx.db.insert("messages", {
      threadId: thread._id,
      senderId: viewerId,
      text,
      createdAt: now,
    });

    await ctx.db.patch(thread._id, {
      ...readPatch(thread, viewerId, now),
      ...unreadPatch,
      lastMessageAt: now,
      updatedAt: now,
    });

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

/** Marca como leído todo lo que el usuario tenga pendiente en el hilo. */
export const markRead = mutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const { thread: canonical, threads, viewerId } = await requireParticipant(ctx, args.threadId);
    await ctx.db.patch(canonical._id, readPatch(canonical, viewerId, Date.now()));

    const isOversized =
      threads.length === CONVERSATION_LIMIT && canonical.consolidation === undefined;

    if (isOversized) {
      await schedulePairMerge(ctx, canonical._id);
    }

    return { ok: true as const };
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
