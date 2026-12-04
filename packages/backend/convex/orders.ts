import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mergedStream, stream } from "convex-helpers/server/stream";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import { isPublicObligation } from "./lib/guestCheckout";
import {
  canTransition,
  isOrderOpen,
  isOrderPaid,
  isTakingOrders,
  ORDER_TRANSITIONS,
} from "./lib/stateMachines";
import { normalizeHistoryPaginationOpts } from "./lib/historyPagination";
import { HANDLE_PATTERN, makePublicId, normalizeHandle } from "./lib/identifiers";
import { availableStock } from "./lib/inventory";
import { readOrderBusiness, resolveOrderCounterpart } from "./lib/orderParties";
import { refundAuthUserId, refundViewer } from "./lib/refundIdentity";
import {
  advanceSellerResponseDeadline,
  canLinkSellerRefund,
  closeUnansweredAlternative,
  createOrderRefund,
  openRefundSupportCase,
  orderRefund,
  orderRefundRequest,
  readOrderRefundWorkflow,
  refundEvidenceReviews,
  refundSettlement,
  refundTimeline,
  refundView,
  refundWorkflowEnabled,
  refreshRefundCase,
  requireRefundWorkflow,
  sellerResponseDeadline,
  SELLER_RESPONSE_MS,
} from "./lib/refundWorkflow";
import { enqueueMobileNotification, notifyRefundUpdate } from "./mobileNotifications";
import { closeUnpublishedPayment, returnDuplicatePayment } from "./pey/mutations";
import { findActivePayment, findUnresolvedPayment } from "./pey/queries";
import { legacyQrImageUrl } from "./pey/qrCompatibility";
import schema, {
  orderChannelValidator,
  orderStatusValidator,
  refundAlternativeValidator,
  refundDeclineReasonValidator,
  refundRequestReasonValidator,
} from "./schema";

const MIN_ORDER_CENTS = 100;
const MAX_ORDER_CENTS = 10_000_000;
const MAX_ITEMS_PER_ORDER = 50;
const MAX_ITEM_QUANTITY = 100;
const MAX_DUPLICATE_PAYMENTS = 10;
const MAX_REFUND_EVIDENCE_FILES = 3;
const MAX_REFUND_EVIDENCE_BYTES = 1024 * 1024;
const BUYER_ALTERNATIVE_RESPONSE_MS = 7 * 24 * 60 * 60 * 1000;
const ALTERNATIVE_REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
const REFUND_DEADLINE_BATCH = 100;

const refundRequestFields = {
  publicId: v.string(),
  reason: v.string(),
  reasonCode: v.optional(refundRequestReasonValidator),
  notes: v.string(),
};

async function requireParticipantRefundRequest(
  ctx: MutationCtx,
  publicId: string,
  role: "buyer" | "seller",
) {
  requireRefundWorkflow();
  const user = await refundViewer(ctx);

  const order = await ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  const request =
    user && order?.businessId && order[role === "buyer" ? "buyerId" : "sellerId"] === user._id
      ? await orderRefundRequest(ctx, order._id)
      : null;

  if (!order || !request) {
    throw new ConvexError("No tienes acceso a esta solicitud de reembolso");
  }

  return { order, request };
}

const businessChannelValidator = v.union(
  v.literal("pos"),
  v.literal("whatsapp"),
  v.literal("instagram"),
);

const orderItemInputValidator = v.object({
  productId: v.optional(v.id("products")),
  name: v.optional(v.string()),
  unitPriceCents: v.optional(v.number()),
  expectedUnitPriceCents: v.optional(v.number()),
  quantity: v.number(),
  note: v.optional(v.string()),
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

  const handle = await ctx.db
    .query("handles")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .first();

  return {
    user,
    handle: handle?.handle ?? null,
    refundIdentity: refundAuthUserId(identity) !== null,
  };
}

async function resolveUserByHandle(ctx: MutationCtx, rawHandle: string) {
  const normalized = normalizeHandle(rawHandle);

  if (!HANDLE_PATTERN.test(normalized)) {
    throw new ConvexError("Escribe un @handle válido");
  }

  const handleDoc = await ctx.db
    .query("handles")
    .withIndex("by_handle", (q) => q.eq("handle", normalized))
    .unique();

  if (!handleDoc || handleDoc.ownerType !== "user" || !handleDoc.userId) {
    throw new ConvexError("No encontramos ese @handle");
  }

  const user = await ctx.db.get(handleDoc.userId);

  if (!user) {
    throw new ConvexError("No encontramos ese @handle");
  }

  return { user, handle: handleDoc.handle };
}

function cleanOptionalNote(note: string | undefined, maxLength = 140): string | undefined {
  const trimmed = note?.trim();

  if (!trimmed) {
    return undefined;
  }

  if (trimmed.length > maxLength) {
    throw new ConvexError(`La nota no puede pasar de ${maxLength} caracteres`);
  }

  return trimmed;
}

/**
 * Crea una orden de negocio (ej. una comida en un restaurante).
 *
 * Puede iniciarla el comprador directamente (tomando precios del catálogo) o el
 * dueño del negocio desde POS/WhatsApp/Instagram (opcionalmente con artículos
 * personalizados o descuento y un `@handle` de comprador).
 */
export const createBusinessOrder = mutation({
  args: {
    businessId: v.id("businesses"),
    channel: v.optional(businessChannelValidator),
    buyerHandle: v.optional(v.string()),
    items: v.array(orderItemInputValidator),
    tipCents: v.optional(v.number()),
    discountCents: v.optional(v.number()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const business = await ctx.db.get(args.businessId);

    if (!business) {
      throw new ConvexError("Negocio no encontrado");
    }

    if (!isTakingOrders(business)) {
      throw new ConvexError("El negocio no está aceptando pedidos");
    }

    const isSeller = business.ownerId === viewer.user._id;

    if (args.items.length === 0) {
      throw new ConvexError("Agrega al menos un artículo a la orden");
    }

    if (args.items.length > MAX_ITEMS_PER_ORDER) {
      throw new ConvexError(`Máximo ${MAX_ITEMS_PER_ORDER} artículos por orden`);
    }

    let buyer: { user: Doc<"users">; handle: string | null } | null = null;

    if (isSeller) {
      if (args.buyerHandle) {
        const resolved = await resolveUserByHandle(ctx, args.buyerHandle);

        if (resolved.user._id === viewer.user._id) {
          throw new ConvexError("No puedes crearte una orden de negocio a ti mismo");
        }

        buyer = resolved;
      }
    } else {
      if (args.buyerHandle && normalizeHandle(args.buyerHandle) !== viewer.handle) {
        throw new ConvexError("Solo el negocio puede asignar otro comprador");
      }

      buyer = viewer;
    }

    const productQuantities = new Map<Id<"products">, number>();

    const snapshotItems: Array<{
      productId?: Id<"products">;
      name: string;
      unitPriceCents: number;
      quantity: number;
      totalCents: number;
      note?: string;
    }> = [];

    for (const rawItem of args.items) {
      if (
        !Number.isInteger(rawItem.quantity) ||
        rawItem.quantity < 1 ||
        rawItem.quantity > MAX_ITEM_QUANTITY
      ) {
        throw new ConvexError("La cantidad debe ser un entero entre 1 y 100");
      }

      const itemNote = cleanOptionalNote(rawItem.note, 100);

      if (rawItem.productId) {
        const product = await ctx.db.get(rawItem.productId);

        if (!product || product.businessId !== business._id) {
          throw new ConvexError("Producto no encontrado en este negocio");
        }

        if (!product.active) {
          throw new ConvexError(`El producto "${product.name}" no está disponible`);
        }

        if (
          rawItem.expectedUnitPriceCents !== undefined &&
          rawItem.expectedUnitPriceCents !== product.priceCents
        ) {
          throw new ConvexError(`Cambió el precio de "${product.name}". Revisa el carrito.`);
        }

        const nextQty = (productQuantities.get(product._id) ?? 0) + rawItem.quantity;

        const available = availableStock(product);

        if (available !== null && nextQty > available) {
          throw new ConvexError(`No hay suficiente inventario para "${product.name}"`);
        }

        productQuantities.set(product._id, nextQty);

        snapshotItems.push({
          productId: product._id,
          name: product.name,
          unitPriceCents: product.priceCents,
          quantity: rawItem.quantity,
          totalCents: product.priceCents * rawItem.quantity,
          note: itemNote,
        });
      } else {
        if (!isSeller) {
          throw new ConvexError("Solo el negocio puede agregar conceptos personalizados");
        }

        const name = rawItem.name?.trim() ?? "";

        if (name.length < 1 || name.length > 80) {
          throw new ConvexError("Escribe el nombre del concepto (1-80 caracteres)");
        }

        const unitPriceCents = rawItem.unitPriceCents;

        if (
          unitPriceCents === undefined ||
          !Number.isInteger(unitPriceCents) ||
          unitPriceCents < MIN_ORDER_CENTS ||
          unitPriceCents > MAX_ORDER_CENTS
        ) {
          throw new ConvexError("Precio inválido para concepto personalizado");
        }

        snapshotItems.push({
          name,
          unitPriceCents,
          quantity: rawItem.quantity,
          totalCents: unitPriceCents * rawItem.quantity,
          note: itemNote,
        });
      }
    }

    const subtotalCents = snapshotItems.reduce((sum, item) => sum + item.totalCents, 0);

    const discountCents = args.discountCents ?? 0;

    if (!Number.isInteger(discountCents) || discountCents < 0) {
      throw new ConvexError("El descuento debe ser un monto entero positivo");
    }

    if (discountCents > 0 && !isSeller) {
      throw new ConvexError("Solo el negocio puede aplicar descuentos");
    }

    if (discountCents >= subtotalCents) {
      throw new ConvexError("El descuento no puede igualar o superar el subtotal");
    }

    const tipCents = args.tipCents ?? 0;

    if (!Number.isInteger(tipCents) || tipCents < 0) {
      throw new ConvexError("La propina debe ser un monto entero positivo");
    }

    if (tipCents > 0 && !business.tipsEnabled) {
      throw new ConvexError("Este negocio no acepta propinas");
    }

    const totalCents = subtotalCents - discountCents + tipCents;

    if (totalCents < MIN_ORDER_CENTS) {
      throw new ConvexError("El monto mínimo de la orden es de $1 MXN");
    }

    if (totalCents > MAX_ORDER_CENTS) {
      throw new ConvexError("El monto máximo de la orden es de $100,000 MXN");
    }

    const note = cleanOptionalNote(args.note);
    const now = Date.now();
    const publicId = makePublicId();

    const orderId = await ctx.db.insert("orders", {
      publicId,
      businessId: business._id,
      sellerId: business.ownerId,
      buyerId: buyer?.user._id,
      channel: args.channel ?? "pos",
      status: "draft",
      items: snapshotItems,
      subtotalCents,
      discountCents,
      tipCents,
      totalCents,
      currency: "MXN",
      customer: buyer
        ? {
            name: buyer.user.displayName,
            handle: buyer.handle ?? undefined,
            phone: buyer.user.phone,
          }
        : {},
      note,
      createdAt: now,
      updatedAt: now,
    });

    return {
      orderId,
      publicId,
      subtotalCents,
      discountCents,
      tipCents,
      totalCents,
    };
  },
});

type RequestRefundResult = { requestId: Id<"refundRequests">; created: boolean };

async function requireBuyerRefundOrder(ctx: QueryCtx, publicId: string) {
  requireRefundWorkflow();
  const user = await refundViewer(ctx);

  const order = await ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  if (!user || !order?.businessId || order.buyerId !== user._id) {
    throw new ConvexError("Esta orden no admite solicitudes de reembolso");
  }

  return order;
}

export const checkRefundIntake = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const order = await requireBuyerRefundOrder(ctx, publicId);
    const existing = await orderRefundRequest(ctx, order._id);

    if (existing) {
      return { existing: existing._id, paymentId: null };
    }

    if ((await orderRefund(ctx, order._id))?.status === "refunded") {
      throw new ConvexError("Esta orden ya fue reembolsada");
    }

    const payment = await refundSettlement(ctx, order);

    if (!payment) {
      throw new ConvexError("La orden no tiene un pago confirmado elegible");
    }

    return { existing: null, paymentId: payment._id };
  },
});

export const requestRefund = action({
  args: {
    ...refundRequestFields,
    evidence: v.array(
      v.object({
        contentType: v.union(
          v.literal("image/png"),
          v.literal("image/jpeg"),
          v.literal("image/webp"),
        ),
        bytes: v.bytes(),
      }),
    ),
  },
  handler: async (
    ctx,
    { publicId, reason, reasonCode, notes, evidence },
  ): Promise<RequestRefundResult> => {
    requireRefundWorkflow();

    const cleanReason = reason.trim();
    const cleanNotes = notes.trim();

    if (!cleanReason || cleanReason.length > 120 || !cleanNotes || cleanNotes.length > 2000) {
      throw new ConvexError("Ingresa un motivo de hasta 120 caracteres y notas de hasta 2000");
    }

    if (
      evidence.length === 0 ||
      evidence.length > MAX_REFUND_EVIDENCE_FILES ||
      evidence.some(
        ({ bytes }) => bytes.byteLength === 0 || bytes.byteLength > MAX_REFUND_EVIDENCE_BYTES,
      )
    ) {
      throw new ConvexError("Adjunta entre 1 y 3 imágenes de hasta 1 MB cada una");
    }

    const intake:
      | { existing: Id<"refundRequests">; paymentId: null }
      | {
          existing: null;
          paymentId: Id<"payments">;
        } = await ctx.runQuery(internal.orders.checkRefundIntake, { publicId });

    if (intake.existing !== null) {
      return { created: false, requestId: intake.existing };
    }

    const storageIds: Array<Id<"_storage">> = [];
    let created = false;

    try {
      for (const { bytes, contentType } of evidence) {
        storageIds.push(await ctx.storage.store(new Blob([bytes], { type: contentType })));
      }

      const result: RequestRefundResult = await ctx.runMutation(internal.orders.saveRefundRequest, {
        publicId,
        paymentId: intake.paymentId,
        reason: cleanReason,
        reasonCode,
        notes: cleanNotes,
        evidence: storageIds,
      });

      created = result.created;

      return result;
    } finally {
      if (!created) {
        await Promise.allSettled(storageIds.map((storageId) => ctx.storage.delete(storageId)));
      }
    }
  },
});

export const saveRefundRequest = internalMutation({
  args: {
    ...refundRequestFields,
    paymentId: v.id("payments"),
    evidence: v.array(v.id("_storage")),
  },
  handler: async (
    ctx,
    { publicId, paymentId, reason, reasonCode, notes, evidence },
  ): Promise<RequestRefundResult> => {
    const order = await requireBuyerRefundOrder(ctx, publicId);
    const existing = await orderRefundRequest(ctx, order._id);

    if (existing) {
      return { requestId: existing._id, created: false };
    }

    if ((await orderRefund(ctx, order._id))?.status === "refunded") {
      throw new ConvexError("Esta orden ya fue reembolsada");
    }

    const payment = await refundSettlement(ctx, order);

    if (payment?._id !== paymentId) {
      throw new ConvexError("El pago confirmado de esta orden cambió");
    }

    const now = Date.now();
    const supportCaseId = await openRefundSupportCase(ctx, order._id, now);

    const requestId = await ctx.db.insert("refundRequests", {
      orderId: order._id,
      paymentId: payment._id,
      status: "awaiting_seller",
      amountCents: payment.amountCents,
      reason,
      reasonCode,
      notes,
      evidence,
      supportCaseId,
      createdAt: now,
    });

    await notifyRefundUpdate(ctx, order._id, "seller", "request_submitted");

    return { requestId, created: true };
  },
});

export const respondToRefundRequest = mutation({
  args: {
    publicId: v.string(),
    decision: v.union(
      v.object({ kind: v.literal("approve") }),
      v.object({
        kind: v.literal("decline"),
        note: v.string(),
        reason: v.optional(refundDeclineReasonValidator),
      }),
      v.object({ kind: v.literal("propose_alternative"), resolution: refundAlternativeValidator }),
    ),
  },
  handler: async (ctx, { publicId, decision }) => {
    const { order, request } = await requireParticipantRefundRequest(ctx, publicId, "seller");

    if (request.status !== "awaiting_seller") {
      return { applied: false as const, status: request.status };
    }

    const now = Date.now();

    if (await advanceSellerResponseDeadline(ctx, request, now)) {
      await notifyRefundUpdate(
        ctx,
        order._id,
        "buyer",
        "request_outcome",
        "seller_deadline_elapsed",
      );

      return { applied: false as const, status: "support_review" as const };
    }

    if (decision.kind === "approve") {
      const { supportCaseId, status: refundStatus } = await createOrderRefund(
        ctx,
        order,
        request,
        now,
      );

      const timeline = [...refundTimeline(request), { kind: "seller_approved" as const, at: now }];

      const status =
        refundStatus === "refunded" ? ("resolved_refunded" as const) : ("refund_due" as const);

      await ctx.db.patch("refundRequests", request._id, {
        status,
        supportCaseId,
        timeline:
          status === "resolved_refunded"
            ? [...timeline, { kind: "refund_received", at: now }]
            : timeline,
      });
      await refreshRefundCase(ctx, order._id);
      await notifyRefundUpdate(ctx, order._id, "buyer", "request_outcome", "seller_approved");

      return { applied: true as const, status };
    }

    if (decision.kind === "propose_alternative") {
      const buyerResponseDueAt = now + BUYER_ALTERNATIVE_RESPONSE_MS;
      await ctx.db.patch("refundRequests", request._id, {
        status: "awaiting_buyer",
        alternativeResolution: decision.resolution,
        buyerResponseDueAt,
        alternativeReminderDueAt: buyerResponseDueAt - ALTERNATIVE_REMINDER_LEAD_MS,
        timeline: [...refundTimeline(request), { kind: "alternative_proposed", at: now }],
      });
      await notifyRefundUpdate(ctx, order._id, "buyer", "alternative_proposed");

      return { applied: true as const, status: "awaiting_buyer" as const };
    }

    const note = decision.note.trim();

    if (!note || note.length > 2000) {
      throw new ConvexError("Ingresa un motivo de hasta 2000 caracteres");
    }

    await ctx.db.patch("refundRequests", request._id, {
      status: "support_review",
      supportCaseId: await openRefundSupportCase(ctx, order._id, now),
      escalationReason: "seller_declined",
      sellerNote: note,
      sellerDeclineReason: decision.reason ?? "other",
      timeline: [...refundTimeline(request), { kind: "seller_declined", at: now }],
    });
    await notifyRefundUpdate(ctx, order._id, "buyer", "request_outcome", "seller_declined");

    return { applied: true as const, status: "support_review" as const };
  },
});

export const respondToRefundAlternative = mutation({
  args: { publicId: v.string(), response: v.union(v.literal("accept"), v.literal("reject")) },
  handler: async (ctx, { publicId, response }) => {
    const { request } = await requireParticipantRefundRequest(ctx, publicId, "buyer");

    if (request.status !== "awaiting_buyer") {
      return { applied: false as const, status: request.status };
    }

    const now = Date.now();

    if (await closeUnansweredAlternative(ctx, request, now)) {
      await notifyRefundUpdate(
        ctx,
        request.orderId,
        "both",
        "request_outcome",
        "alternative_closed",
      );

      return { applied: false as const, status: "closed_without_confirmation" as const };
    }

    const status = response === "accept" ? "closed_alternative_accepted" : "support_review";
    const kind = response === "accept" ? "alternative_accepted" : "buyer_rejected_alternative";
    await ctx.db.patch("refundRequests", request._id, {
      status,
      supportCaseId:
        response === "reject"
          ? await openRefundSupportCase(ctx, request.orderId, now)
          : request.supportCaseId,
      escalationReason: response === "reject" ? "buyer_rejected_alternative" : undefined,
      alternativeReminderDueAt: undefined,
      timeline: [...refundTimeline(request), { kind, at: now }],
    });
    await refreshRefundCase(ctx, request.orderId);
    await notifyRefundUpdate(ctx, request.orderId, "seller", "request_outcome", kind);

    return { applied: true as const, status };
  },
});

export const reopenRefundRequest = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { request } = await requireParticipantRefundRequest(ctx, publicId, "buyer");

    if (request.status !== "closed_without_confirmation") {
      return { applied: false as const, status: request.status };
    }

    await ctx.db.patch("refundRequests", request._id, {
      status: "support_review",
      supportCaseId: await openRefundSupportCase(ctx, request.orderId, Date.now()),
      escalationReason: "reopened_after_silence",
      timeline: [...refundTimeline(request), { kind: "reopened_after_silence", at: Date.now() }],
    });

    return { applied: true as const, status: "support_review" as const };
  },
});

export const advanceRefundRequestDeadlines = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!refundWorkflowEnabled()) {
      return;
    }

    const now = Date.now();

    const due = await ctx.db
      .query("refundRequests")
      .withIndex("by_status_createdAt", (q) =>
        q.eq("status", "awaiting_seller").lte("createdAt", now - SELLER_RESPONSE_MS),
      )
      .take(REFUND_DEADLINE_BATCH);

    for (const request of due) {
      if (await advanceSellerResponseDeadline(ctx, request, now)) {
        await notifyRefundUpdate(
          ctx,
          request.orderId,
          "buyer",
          "request_outcome",
          "seller_deadline_elapsed",
        );
      }
    }

    const unanswered = await ctx.db
      .query("refundRequests")
      .withIndex("by_status_buyerResponseDueAt", (q) =>
        q
          .eq("status", "awaiting_buyer")
          .gt("buyerResponseDueAt", undefined)
          .lte("buyerResponseDueAt", now),
      )
      .take(REFUND_DEADLINE_BATCH);

    for (const request of unanswered) {
      if (await closeUnansweredAlternative(ctx, request, now)) {
        await notifyRefundUpdate(
          ctx,
          request.orderId,
          "both",
          "request_outcome",
          "alternative_closed",
        );
      }
    }

    const reminders = await ctx.db
      .query("refundRequests")
      .withIndex("by_status_alternativeReminderDueAt", (q) =>
        q
          .eq("status", "awaiting_buyer")
          .gt("alternativeReminderDueAt", undefined)
          .lte("alternativeReminderDueAt", now),
      )
      .take(REFUND_DEADLINE_BATCH);

    for (const request of reminders) {
      if (await closeUnansweredAlternative(ctx, request, now)) {
        await notifyRefundUpdate(
          ctx,
          request.orderId,
          "both",
          "request_outcome",
          "alternative_closed",
        );
        continue;
      }

      await ctx.db.patch("refundRequests", request._id, {
        alternativeReminderDueAt: undefined,
        alternativeReminderIssuedAt: now,
        timeline: [...refundTimeline(request), { kind: "alternative_reminder_issued", at: now }],
      });
      const order = await ctx.db.get("orders", request.orderId);

      if (order?.buyerId) {
        await enqueueMobileNotification(ctx, order.buyerId, {
          kind: "refundProposalReminder",
          id: request._id,
        });
      }
    }

    if ([due, unanswered, reminders].some((batch) => batch.length === REFUND_DEADLINE_BATCH)) {
      await ctx.scheduler.runAfter(0, internal.orders.advanceRefundRequestDeadlines, {});
    }
  },
});

/** Detalle completo de una orden; accesible solo por el vendedor o el comprador. */
export const getByPublicId = query({
  args: { publicId: v.string(), supportsQrString: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);

    const order = await ctx.db
      .query("orders")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.publicId))
      .unique();

    if (!order) {
      return null;
    }

    const isSeller = order.sellerId === viewer.user._id;
    const isBuyer = order.buyerId === viewer.user._id;

    if (!isSeller && !isBuyer) {
      return null;
    }

    const latestPayment = await ctx.db
      .query("payments")
      .withIndex("by_order", (q) => q.eq("orderId", order._id))
      .order("desc")
      .first();

    // Legacy payment links paid into Cozi's account, not the seller's: Cozi returns those,
    // so only the payer sees them.
    const duplicatePayments = (
      await ctx.db
        .query("payments")
        .withIndex("by_order_settlementException", (q) =>
          q.eq("orderId", order._id).eq("settlementException", "duplicate_payment"),
        )
        .take(MAX_DUPLICATE_PAYMENTS)
    ).filter(
      (item) => item.status === "succeeded" && (!isSeller || item.method !== "payment_link"),
    );

    const payment = order.settlementException
      ? await ctx.db.get(order.settlementException.paymentId)
      : isOrderPaid(order.status)
        ? ((order.businessId && order.paymentId
            ? await ctx.db.get("payments", order.paymentId)
            : null) ?? latestPayment)
        : await findActivePayment(ctx.db, order._id);

    const businessSummary = await readOrderBusiness(ctx, order.businessId);
    const counterpart = await resolveOrderCounterpart(ctx, order, viewer.user._id, businessSummary);

    // An attempt that may still settle on a public obligation: never offer to renew or issue
    // another charge for it, only wait and keep checking with Pey.
    const unresolved =
      isPublicObligation(order) && !isOrderPaid(order.status)
        ? await findUnresolvedPayment(ctx.db, order._id)
        : null;

    const splits = await ctx.db
      .query("billSplits")
      .withIndex("by_source_order", (q) => q.eq("sourceOrderId", order._id))
      .take(10);

    const activeSplit = splits.find((split) => split.status !== "cancelled") ?? null;
    const deadline = orderDeadline(order);

    const workflow = await readOrderRefundWorkflow(ctx, order, viewer.refundIdentity);
    const { request: refundRequest, refund, supportCase } = workflow;

    const refundablePayment =
      viewer.refundIdentity && refundWorkflowEnabled() ? await refundSettlement(ctx, order) : null;

    const reviews = supportCase ? await refundEvidenceReviews(ctx, order._id) : [];
    const intakeReviewed = reviews.some((review) => review.source.kind === "buyer_intake");

    const releasedEvidence = await Promise.all(
      reviews
        .filter((review) => review.disposition === "released")
        .map(async (review) => ({
          source: review.source.kind,
          summary: review.summary ?? "",
          releasedAt: review.reviewedAt,
          imageUrl: review.redactedImage ? await ctx.storage.getUrl(review.redactedImage) : null,
        })),
    );

    const releasedSummary = (source: Doc<"refundEvidenceReviews">["source"]["kind"]) =>
      releasedEvidence.find((entry) => entry.source === source)?.summary ?? null;

    return {
      orderId: order._id,
      publicId: order.publicId,
      channel: order.channel,
      p2pKind: order.p2pKind ?? null,
      direction: isSeller ? ("in" as const) : ("out" as const),
      status: effectiveOrderStatus(order.status, deadline, Date.now()),
      canRenew: !order.settlementException && !unresolved && isOrderOpen(order.status),
      publicCheckout: order.publicCheckout === true,
      splitRole: order.splitRole ?? null,
      unresolvedPaymentId: unresolved?._id ?? null,
      settlementException: order.settlementException ?? null,
      expiresAt: deadline,
      items: order.items,
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      tipCents: order.tipCents,
      totalCents: order.totalCents,
      currency: order.currency,
      note: order.note ?? null,
      customer: order.customer,
      business: businessSummary,
      counterpart,
      billSplitId: order.billSplitId ?? null,
      activeSplit: activeSplit
        ? {
            billSplitId: activeSplit._id,
            status: activeSplit.status,
            mode: activeSplit.mode,
            requestedTotalCents: activeSplit.requestedTotalCents,
            collectedCents: activeSplit.collectedCents,
            participantCount: activeSplit.participantCount,
            paidParticipantCount: activeSplit.paidParticipantCount,
          }
        : null,
      createdAt: order.createdAt,
      paidAt: order.paidAt ?? null,
      fulfilledAt: order.fulfilledAt ?? null,
      cancelledAt: order.cancelledAt ?? null,
      refund: refund ? refundView(refund, isSeller) : null,
      financialStatus: workflow.financialStatus,
      refundActionNeeded: isSeller ? workflow.sellerActionNeeded : workflow.buyerActionNeeded,
      refundEvidence: releasedEvidence,
      canLinkRefund: Boolean(
        isSeller && refundRequest && refund && canLinkSellerRefund(refundRequest, refund, order),
      ),
      refundEvidenceCanSubmit: supportCase?.open === true,
      refundEvidenceRequestedAt: isSeller
        ? workflow.sellerEvidenceRequestedAt
        : workflow.buyerEvidenceRequestedAt,
      refundEligibility: refundablePayment
        ? {
            paymentId: refundablePayment._id,
            amountCents: refundablePayment.amountCents,
            currency: refundablePayment.currency,
            canRequest: isBuyer && !refundRequest && refund?.status !== "refunded",
            canStart: isSeller && !refund,
          }
        : null,
      refundRequest: refundRequest
        ? {
            requestId: refundRequest._id,
            refundId: refund?.requestId === refundRequest._id ? refund._id : null,
            paymentId: refundRequest.paymentId,
            status: refundRequest.status,
            escalationReason: refundRequest.escalationReason ?? null,
            sellerResponseDueAt: sellerResponseDeadline(refundRequest),
            alternative: refundRequest.alternativeResolution
              ? {
                  resolution: refundRequest.alternativeResolution,
                  responseDueAt: refundRequest.buyerResponseDueAt ?? null,
                  reminderIssuedAt: refundRequest.alternativeReminderIssuedAt ?? null,
                }
              : null,
            timeline: refundTimeline(refundRequest),
            amountCents: refundRequest.amountCents,
            // Unreviewed case material may contain bank details. Never mint a download URL here.
            reasonCode: refundRequest.reasonCode ?? null,
            reason: isBuyer ? refundRequest.reason : null,
            notes: isBuyer ? refundRequest.notes : releasedSummary("buyer_intake"),
            sellerDeclineReason: refundRequest.sellerDeclineReason ?? null,
            supportDecision: refundRequest.supportDecision ?? null,
            sellerNote: isSeller
              ? (refundRequest.sellerNote ?? null)
              : releasedSummary("seller_note"),
            sellerLinkNote: isSeller
              ? (refundRequest.sellerLinkNote ?? null)
              : releasedSummary("seller_link_note"),
            evidence: releasedEvidence,
            evidencePendingReview: !intakeReviewed,
          }
        : null,
      duplicatePayments: duplicatePayments.map((item) => ({
        paymentId: item._id,
        amountCents: item.amountCents,
        paidAt: item.paidAt ?? null,
        returnedBy: item.method === "payment_link" ? ("cozi" as const) : ("seller" as const),
      })),
      payment: payment
        ? {
            paymentId: payment._id,
            method: payment.method,
            status: payment.status,
            peyReference: payment.peyReference ?? null,
            qrString: payment.qrString ?? null,
            qrImageUrl: legacyQrImageUrl(payment, args.supportsQrString) ?? null,
            deepLink: payment.deepLink ?? null,
            expiresAt: payment.expiresAt ?? null,
          }
        : null,
    };
  },
});

/** Lista las órdenes de un negocio; solo para su dueño. */
export const listBusinessOrders = query({
  args: {
    businessId: v.id("businesses"),
    status: v.optional(orderStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { businessId, refundIdentity } = await requireOwnedBusiness(ctx, args.businessId);
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 20), 1), 50);
    const statusFilter = args.status;

    const rows =
      statusFilter && statusFilter !== "expired"
        ? await ctx.db
            .query("orders")
            .withIndex("by_business_status_created", (q) =>
              q.eq("businessId", businessId).eq("status", statusFilter),
            )
            .order("desc")
            .take(limit * 3)
        : await ctx.db
            .query("orders")
            .withIndex("by_business_created", (q) => q.eq("businessId", businessId))
            .order("desc")
            .take(statusFilter ? limit * 5 : limit);

    const now = Date.now();

    const matching = rows
      .filter(
        (order) =>
          !statusFilter ||
          effectiveOrderStatus(order.status, orderDeadline(order), now) === statusFilter,
      )
      .slice(0, limit);

    return Promise.all(matching.map((order) => businessOrderItem(ctx, order, now, refundIdentity)));
  },
});

export const listBusinessOrdersPage = query({
  args: {
    businessId: v.id("businesses"),
    status: v.optional(orderStatusValidator),
    refundActionNeeded: v.optional(v.boolean()),
    asOf: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      orderId: v.id("orders"),
      publicId: v.string(),
      status: orderStatusValidator,
      expiresAt: v.number(),
      channel: orderChannelValidator,
      totalCents: v.number(),
      itemCount: v.number(),
      customerName: v.union(v.string(), v.null()),
      customerHandle: v.union(v.string(), v.null()),
      createdAt: v.number(),
      paidAt: v.union(v.number(), v.null()),
      fulfilledAt: v.union(v.number(), v.null()),
      financialStatus: v.union(
        v.literal("paid"),
        v.literal("unpaid"),
        v.literal("refund_sent"),
        v.literal("refunded"),
      ),
      refundActionNeeded: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const { businessId, refundIdentity } = await requireOwnedBusiness(ctx, args.businessId);
    const orders = stream(ctx.db, schema).query("orders");
    const { status, asOf, paginationOpts, refundActionNeeded } = args;

    const byStatus = (storedStatus: Doc<"orders">["status"]) =>
      orders
        .withIndex("by_business_status_created", (q) =>
          q.eq("businessId", businessId).eq("status", storedStatus),
        )
        .order("desc");

    const candidates = status
      ? status === "expired"
        ? mergedStream(
            [byStatus("expired"), byStatus("draft"), byStatus("awaiting_payment")],
            ["createdAt"],
          )
        : byStatus(status)
      : refundActionNeeded
        ? mergedStream([byStatus("paid"), byStatus("fulfilled")], ["createdAt"])
        : orders
            .withIndex("by_business_created", (q) => q.eq("businessId", businessId))
            .order("desc");

    const matches =
      status === "draft" || status === "awaiting_payment" || status === "expired"
        ? candidates.filterWith(
            async (order) =>
              effectiveOrderStatus(order.status, orderDeadline(order), asOf) === status,
          )
        : candidates;

    const visible = refundActionNeeded
      ? matches.filterWith(
          async (order) =>
            (await readOrderRefundWorkflow(ctx, order, refundIdentity)).sellerActionNeeded,
        )
      : matches;

    const result = await visible.paginate(normalizeHistoryPaginationOpts(paginationOpts));

    return {
      ...result,
      page: await Promise.all(
        result.page.map((order) => businessOrderItem(ctx, order, asOf, refundIdentity)),
      ),
    };
  },
});

async function requireOwnedBusiness(ctx: QueryCtx, businessId: Id<"businesses">) {
  const viewer = await getViewer(ctx);
  const business = await ctx.db.get(businessId);

  if (!business || business.ownerId !== viewer.user._id) {
    throw new ConvexError("Negocio no encontrado");
  }

  return { businessId: business._id, refundIdentity: viewer.refundIdentity };
}

async function businessOrderItem(
  ctx: QueryCtx,
  order: Doc<"orders">,
  now: number,
  refundIdentity: boolean,
) {
  const deadline = orderDeadline(order);
  const workflow = await readOrderRefundWorkflow(ctx, order, refundIdentity);

  return {
    orderId: order._id,
    publicId: order.publicId,
    status: effectiveOrderStatus(order.status, deadline, now),
    expiresAt: deadline,
    channel: order.channel,
    totalCents: order.totalCents,
    itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
    customerName: order.customer.name ?? null,
    customerHandle: order.customer.handle ?? null,
    createdAt: order.createdAt,
    paidAt: order.paidAt ?? null,
    fulfilledAt: order.fulfilledAt ?? null,
    financialStatus: workflow.financialStatus,
    refundActionNeeded: workflow.sellerActionNeeded,
  };
}

/** Marca como entregada/completada una orden de negocio ya pagada. */
export const fulfill = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || !order.businessId || order.sellerId !== viewer.user._id) {
      throw new ConvexError("Orden no encontrada");
    }

    if (order.status === "fulfilled") {
      return { ok: true as const, status: "fulfilled" as const };
    }

    if (!canTransition(ORDER_TRANSITIONS, order.status, "fulfilled")) {
      throw new ConvexError("Solo puedes completar órdenes que ya fueron pagadas");
    }

    const now = Date.now();
    await ctx.db.patch(order._id, {
      status: "fulfilled",
      fulfilledAt: now,
      updatedAt: now,
    });

    return { ok: true as const, status: "fulfilled" as const };
  },
});

/** El vendedor confirma que ya devolvió un pago que llegó dos veces. */
export const markDuplicatePaymentReturned = mutation({
  args: { paymentId: v.id("payments") },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const payment = await ctx.db.get(args.paymentId);
    const order = payment?.orderId ? await ctx.db.get(payment.orderId) : null;

    if (!payment || !order || order.sellerId !== viewer.user._id) {
      throw new ConvexError("Pago no encontrado");
    }

    await returnDuplicatePayment(ctx, payment);

    return { ok: true as const };
  },
});

/** Cancela una orden que todavía no ha sido pagada. */
export const cancel = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const viewer = await getViewer(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || (order.sellerId !== viewer.user._id && order.buyerId !== viewer.user._id)) {
      throw new ConvexError("Orden no encontrada");
    }

    if (order.status === "cancelled") {
      return { ok: true as const, status: "cancelled" as const };
    }

    if (!canTransition(ORDER_TRANSITIONS, order.status, "cancelled")) {
      throw new ConvexError("No puedes cancelar una orden ya pagada o cerrada");
    }

    if (order.settlementException) {
      throw new ConvexError("Este pedido tiene un pago confirmado pendiente de revisión");
    }

    // A Request collected in shares is stopped with its own flow, which waits on outstanding
    // attempts instead of cancelling over them.
    if (order.splitRole) {
      throw new ConvexError("Para dejar de cobrar este cobro usa Dejar de cobrar");
    }

    const now = Date.now();

    if (order.businessId && order.paymentId) {
      await closeUnpublishedPayment(ctx, order.paymentId);
    }

    await ctx.db.patch(order._id, {
      status: "cancelled",
      cancelledAt: now,
      updatedAt: now,
    });

    return { ok: true as const, status: "cancelled" as const };
  },
});
