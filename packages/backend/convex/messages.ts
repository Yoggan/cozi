import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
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

  return { thread, viewerId: viewer._id, counterpartId: getCounterpartId(thread, viewer._id) };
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

  return {
    publicId: order.publicId,
    isBusinessOrder: Boolean(order.businessId),
    status: order.status,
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

/**
 * Cuenta exacta de no leídos. Solo recorre desde el último leído, así que el presupuesto
 * topa los mensajes sin leer, no el historial. Devuelve null si el hilo pasa de
 * UNREAD_SCAN_BUDGET sin leer: nadie guarda un número topado y el badge cuenta 0 hasta
 * que se abra el hilo.
 */
async function countUnread(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"messageThreads">,
  viewerId: Id<"users">,
): Promise<number | null> {
  const lastReadAt =
    thread.ownerId === viewerId ? thread.ownerLastReadAt : thread.customerLastReadAt;

  const counted = new Set<Id<"messages">>();
  let unread = 0;
  let cursor: number | undefined;

  for (;;) {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_thread_created", (q) =>
        cursor !== undefined
          ? q.eq("threadId", thread._id).gte("createdAt", cursor)
          : lastReadAt === undefined
            ? q.eq("threadId", thread._id)
            : q.eq("threadId", thread._id).gt("createdAt", lastReadAt),
      )
      .take(UNREAD_SCAN_LIMIT);

    const pending = rows.filter((row) => !counted.has(row._id));

    if (pending.length === 0) {
      return unread;
    }

    for (const row of pending) {
      counted.add(row._id);

      if (row.senderId !== viewerId) {
        unread += 1;
      }
    }

    if (unread >= UNREAD_SCAN_BUDGET) {
      return null;
    }

    if (rows.length < UNREAD_SCAN_LIMIT) {
      return unread;
    }

    const [lastRow] = rows.slice(-1);

    cursor = lastRow?.createdAt;
  }
}

function toMessageView(message: Doc<"messages">, viewerId: Id<"users">) {
  return {
    messageId: message._id,
    text: message.text,
    createdAt: message.createdAt,
    isMine: message.senderId === viewerId,
  };
}

async function buildThreadSummary(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"messageThreads">,
  viewerId: Id<"users">,
) {
  const viewerRole = thread.ownerId === viewerId ? ("owner" as const) : ("customer" as const);

  const storedUnread = viewerRole === "owner" ? thread.ownerUnread : thread.customerUnread;

  const [counterpart, order, business, lastMessage, unreadCount] = await Promise.all([
    readCounterpart(ctx, thread, viewerId),
    readOrderContext(ctx, thread),
    thread.businessId ? readBusinessContext(ctx, thread.businessId) : Promise.resolve(null),
    ctx.db
      .query("messages")
      .withIndex("by_thread_created", (q) => q.eq("threadId", thread._id))
      .order("desc")
      .first(),
    storedUnread ?? countUnreadCapped(ctx, thread, viewerId),
  ]);

  return {
    threadId: thread._id,
    viewerRole,
    counterpartName: counterpart.name,
    counterpartHandle: counterpart.handle,
    order,
    business,
    lastMessage: lastMessage ? toMessageView(lastMessage, viewerId) : null,
    lastMessageAt: thread.lastMessageAt,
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

    const existing = await ctx.db
      .query("messageThreads")
      .withIndex("by_order", (q) => q.eq("orderId", order._id))
      .unique();

    if (existing) {
      return { threadId: existing._id };
    }

    await requireMessagingAvailable(ctx, order.buyerId, order.sellerId);

    const now = Date.now();

    const threadId = await ctx.db.insert("messageThreads", {
      orderId: order._id,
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

/** Hilos del usuario como cliente o como dueño, con contexto y no leídos. */
export const listThreads = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);

    const limit = Math.min(
      Math.max(Math.floor(args.limit ?? DEFAULT_THREAD_LIMIT), 1),
      MAX_THREAD_LIMIT,
    );

    const [asCustomer, asOwner] = await Promise.all([
      ctx.db
        .query("messageThreads")
        .withIndex("by_customer_last_message", (q) => q.eq("customerId", viewer._id))
        .order("desc")
        .take(limit),
      ctx.db
        .query("messageThreads")
        .withIndex("by_owner_last_message", (q) => q.eq("ownerId", viewer._id))
        .order("desc")
        .take(limit),
    ]);

    const unique = new Map<Id<"messageThreads">, Doc<"messageThreads">>();

    for (const thread of [...asCustomer, ...asOwner]) {
      unique.set(thread._id, thread);
    }

    const threads = [...unique.values()]
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .slice(0, limit);

    return await Promise.all(threads.map((thread) => buildThreadSummary(ctx, thread, viewer._id)));
  },
});

/** Total de mensajes sin leer del usuario para el badge de la pestaña Mensajes. */
export const unreadTotal = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);

    const [asCustomer, asOwner] = await Promise.all([
      ctx.db
        .query("messageThreads")
        .withIndex("by_customer_last_message", (q) => q.eq("customerId", viewer._id))
        .order("desc")
        .take(MAX_THREAD_LIMIT),
      ctx.db
        .query("messageThreads")
        .withIndex("by_owner_last_message", (q) => q.eq("ownerId", viewer._id))
        .order("desc")
        .take(MAX_THREAD_LIMIT),
    ]);

    // El badge cuenta exactamente los hilos que muestra la bandeja (listThreads).
    const unique = new Map<Id<"messageThreads">, Doc<"messageThreads">>();

    for (const thread of [...asCustomer, ...asOwner]) {
      unique.set(thread._id, thread);
    }

    return [...unique.values()]
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .slice(0, MAX_THREAD_LIMIT)
      .reduce(
        (sum, thread) =>
          sum +
          (thread.ownerId === viewer._id
            ? (thread.ownerUnread ?? 0)
            : (thread.customerUnread ?? 0)),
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

    const [summary, rows, moderation] = await Promise.all([
      buildThreadSummary(ctx, thread, viewer._id),
      ctx.db
        .query("messages")
        .withIndex("by_thread_created", (q) => q.eq("threadId", thread._id))
        .order("desc")
        .take(MAX_MESSAGES),
      readModerationState(ctx, thread._id, viewer._id, counterpartId),
    ]);

    return {
      ...summary,
      isMuted: (thread.ownerId === viewer._id ? thread.ownerMuted : thread.customerMuted) ?? false,
      ...moderation,
      messages: rows.reverse().map((message) => toMessageView(message, viewer._id)),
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
    const senderIsOwner = thread.ownerId === viewerId;
    const stored = senderIsOwner ? thread.customerUnread : thread.ownerUnread;
    const counterpartUnread = stored ?? (await countUnread(ctx, thread, counterpartId));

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
    const viewer = await getViewer(ctx);
    const thread = await ctx.db.get(threadId);
    const role = thread && getViewerRole(thread, viewer._id);

    if (!role || viewer.authUserId !== authUserId) {
      throw new ConvexError("Conversación no encontrada");
    }

    await ctx.db.patch(
      threadId,
      role === "owner" ? { ownerMuted: muted } : { customerMuted: muted },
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
    const { thread, viewerId, counterpartId } = await requireParticipant(ctx, args.threadId);

    await submitReport(ctx, thread._id, viewerId, counterpartId);
  },
});

/** Marca como leído todo lo que el usuario tenga pendiente en el hilo. */
export const markRead = mutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const { thread, viewerId } = await requireParticipant(ctx, args.threadId);

    const now = Date.now();
    await ctx.db.patch(
      thread._id,
      thread.ownerId === viewerId
        ? { ownerLastReadAt: now, ownerUnread: 0 }
        : { customerLastReadAt: now, customerUnread: 0 },
    );

    return { ok: true as const };
  },
});

/**
 * Recalcula ownerUnread/customerUnread de todos los hilos a partir de los mensajes.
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

/** Recalcula los contadores de un solo hilo; lo agenda `backfillUnreadCounters`. */
export const backfillThreadUnreadCounters = internalMutation({
  args: { threadId: v.id("messageThreads") },
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);

    if (!thread) {
      return;
    }

    const ownerUnread = await countUnread(ctx, thread, thread.ownerId);
    const customerUnread = await countUnread(ctx, thread, thread.customerId);

    if (ownerUnread === null || customerUnread === null) {
      return;
    }

    await ctx.db.patch(thread._id, { ownerUnread, customerUnread });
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

    const thread = await ctx.db
      .query("messageThreads")
      .withIndex("by_order", (q) => q.eq("orderId", order._id))
      .unique();

    return {
      canMessage:
        thread !== null ||
        (order.buyerId !== undefined &&
          (await readBlockState(ctx, order.buyerId, order.sellerId)).canSend),
      threadId: thread?._id ?? null,
    };
  },
});
