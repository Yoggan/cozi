import { ConvexError, v } from "convex/values";

import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internalMutation, mutation } from "../convex/_generated/server";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import { requireRefundParticipant } from "../convex/lib/refundIdentity";
import { isOrderPaid } from "../convex/lib/stateMachines";
import { notifyRefundUpdate } from "../convex/mobileNotifications";
import {
  mockRefundWorkflowEnabled,
  orderRefund,
  refundEvent,
  refundTimeline,
  requireRefundWorkflow,
} from "./records";
import type { RefundRequest } from "./records";
import { refreshSellerRefundAction } from "./sellerActions";
import { assignedSupportCase, openRefundSupportCase, refreshRefundCase } from "./supportCases";

const SELLER_REFUND_ACTION_MS = 48 * 60 * 60 * 1000;
const REFUND_RECEIPT_RESPONSE_MS = 7 * 24 * 60 * 60 * 1000;
const REFUND_RECEIPT_REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
const REFUND_PROVIDER_FOLLOW_UP_MS = 48 * 60 * 60 * 1000;

export async function createOrderRefund(
  ctx: MutationCtx,
  order: Doc<"orders">,
  request: RefundRequest | null,
  now: number,
) {
  const payment = await refundSettlement(ctx, order);

  if (
    !payment ||
    (request && (request.paymentId !== payment._id || request.amountCents !== payment.amountCents))
  ) {
    throw new ConvexError("El pago confirmado de esta orden ya no está disponible");
  }

  const existing = await orderRefund(ctx, order._id);

  if (existing && existing.paymentId !== payment._id) {
    throw new ConvexError("El pago confirmado de esta orden cambió");
  }

  const supportCaseId = await openRefundSupportCase(ctx, order._id, now);

  if (existing) {
    if (request && !existing.requestId) {
      await ctx.db.patch("refunds", existing._id, { requestId: request._id });
    }

    return { refundId: existing._id, supportCaseId, created: false, status: existing.status };
  }

  const data = {
    orderId: order._id,
    paymentId: payment._id,
    requestId: request?._id,
    amountCents: payment.amountCents,
    currency: payment.currency,
    status: "approved" as const,
    createdAt: now,
    timeline: [{ kind: "approved" as const, at: now }],
  };

  const refundId = await ctx.db.insert("refunds", data);

  return {
    refundId,
    supportCaseId,
    created: true,
    status: data.status,
  };
}

export async function refundSettlement(ctx: QueryCtx, order: Doc<"orders"> | null) {
  if (
    !order?.businessId ||
    !order.buyerId ||
    order.buyerId === order.sellerId ||
    order.channel === "p2p" ||
    order.splitRole ||
    order.settlementException ||
    !isOrderPaid(order.status) ||
    !order.paymentId
  ) {
    return null;
  }

  const payment = await ctx.db.get("payments", order.paymentId);

  if (
    payment?.orderId !== order._id ||
    payment.businessId !== order.businessId ||
    payment.status !== "succeeded" ||
    payment.settlementException ||
    payment.method === "payment_link" ||
    payment.currency !== order.currency ||
    !Number.isSafeInteger(payment.amountCents) ||
    payment.amountCents <= 0 ||
    payment.amountCents !== order.totalCents
  ) {
    return null;
  }

  return payment;
}

export const startRefund = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order, role } = await requireRefundParticipant(ctx, publicId);

    if (role !== "seller") {
      throw new ConvexError("Solo el vendedor puede iniciar este reembolso");
    }

    const existing = await orderRefund(ctx, order._id);

    if (existing) {
      return { refundId: existing._id, created: false };
    }

    const { refundId, created } = await createOrderRefund(ctx, order, null, Date.now());
    await notifyRefundUpdate(ctx, order._id, "buyer", "refund_started");

    return { refundId, created };
  },
});

async function requireOrderRefund(ctx: QueryCtx, orderId: Id<"orders">) {
  const refund = await orderRefund(ctx, orderId);

  if (!refund) {
    throw new ConvexError("No hay un reembolso en esta orden");
  }

  return refund;
}

async function requireRefundPayment(ctx: QueryCtx, refund: Doc<"refunds">) {
  const order = await ctx.db.get("orders", refund.orderId);
  const payment = await refundSettlement(ctx, order);

  if (
    payment?._id !== refund.paymentId ||
    payment.amountCents !== refund.amountCents ||
    payment.currency !== refund.currency
  ) {
    throw new ConvexError("El pago original del reembolso cambió");
  }
}

async function applyMockProviderEvent(
  ctx: MutationCtx,
  refund: Doc<"refunds">,
  event: "instruction_available" | "transfer_sent",
) {
  requireRefundWorkflow();

  const providerReference = `mock:${refund._id}`;

  if (refund.providerReference && refund.providerReference !== providerReference) {
    throw new ConvexError("La referencia del reembolso no coincide");
  }

  const now = Date.now();

  if (event === "instruction_available") {
    if (refund.status !== "approved") {
      return { applied: false, status: refund.status };
    }

    await requireRefundPayment(ctx, refund);
    const dueAt = now + SELLER_REFUND_ACTION_MS;
    await ctx.db.patch("refunds", refund._id, {
      status: "awaiting_seller_action",
      providerReference,
      instructionAt: now,
      sellerActionDueAt: dueAt,
      nextDeadlineAt: dueAt,
      timeline: refundEvent(refund, event, now),
    });
    await refreshSellerRefundAction(ctx, refund.orderId);
    await notifyRefundUpdate(ctx, refund.orderId, "seller", "seller_action");

    return { applied: true, status: "awaiting_seller_action" as const };
  }

  if (refund.status === "sent" || refund.status === "refunded") {
    return { applied: false, status: refund.status };
  }

  if (refund.status !== "processing" || !refund.providerReference) {
    throw new ConvexError("El reembolso todavía no está en proceso");
  }

  const timeline = await applyRefundDeadline(ctx, refund, now);
  const receiptDueAt = now + REFUND_RECEIPT_RESPONSE_MS;
  await ctx.db.patch("refunds", refund._id, {
    status: "sent",
    sentAt: now,
    receiptDueAt,
    nextDeadlineAt: receiptDueAt - REFUND_RECEIPT_REMINDER_LEAD_MS,
    followUp: undefined,
    timeline: [...timeline, { kind: event, at: now }],
  });
  await notifyRefundUpdate(ctx, refund.orderId, "buyer", "receipt_requested");
  await notifyRefundUpdate(ctx, refund.orderId, "seller", "refund_sent");

  return { applied: true, status: "sent" as const };
}

export const issueMockInstruction = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order } = await assignedSupportCase(ctx, publicId);
    const refund = await requireOrderRefund(ctx, order._id);

    return applyMockProviderEvent(ctx, refund, "instruction_available");
  },
});

export const markMockSent = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order } = await assignedSupportCase(ctx, publicId);
    const refund = await requireOrderRefund(ctx, order._id);

    return applyMockProviderEvent(ctx, refund, "transfer_sent");
  },
});

export const completeSellerAction = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order, role } = await requireRefundParticipant(ctx, publicId);

    if (role !== "seller") {
      throw new ConvexError("Solo el vendedor puede completar este paso");
    }

    const refund = await requireOrderRefund(ctx, order._id);

    if (refund.status === "approved") {
      throw new ConvexError("Soporte aún no ha habilitado el paso del vendedor");
    }

    if (refund.status !== "awaiting_seller_action") {
      return { applied: false, status: refund.status };
    }

    await requireRefundPayment(ctx, refund);
    const now = Date.now();

    const timeline = await applyRefundDeadline(ctx, refund, now);

    await ctx.db.patch("refunds", refund._id, {
      status: "processing",
      sellerActionCompletedAt: now,
      nextDeadlineAt: now + REFUND_PROVIDER_FOLLOW_UP_MS,
      followUp: undefined,
      timeline: [...timeline, { kind: "seller_action_completed", at: now }],
    });
    await refreshSellerRefundAction(ctx, refund.orderId);

    return { applied: true, status: "processing" as const };
  },
});

async function confirmReceipt(
  ctx: MutationCtx,
  refund: Doc<"refunds">,
  confirmedBy: "buyer" | "support",
  receiptEvidenceId?: Id<"refundEvidence">,
) {
  if (refund.status === "refunded") {
    return { applied: false, status: refund.status };
  }

  if (refund.status !== "sent") {
    throw new ConvexError("Todavía no se ha enviado el reembolso");
  }

  const now = Date.now();
  const timeline = await applyRefundDeadline(ctx, refund, now);
  await ctx.db.patch("refunds", refund._id, {
    status: "refunded",
    receivedAt: now,
    confirmedBy,
    receiptEvidenceId,
    nextDeadlineAt: undefined,
    followUp: undefined,
    timeline: [...timeline, { kind: "receipt_confirmed", at: now }],
  });
  const request = refund.requestId && (await ctx.db.get("refundRequests", refund.requestId));

  if (request?.status === "refund_due") {
    await ctx.db.patch("refundRequests", request._id, {
      status: "resolved_refunded",
      timeline: [...refundTimeline(request), { kind: "refund_received", at: now }],
    });
  }

  await refreshRefundCase(ctx, refund.orderId);
  await notifyRefundUpdate(
    ctx,
    refund.orderId,
    confirmedBy === "support" ? "both" : "seller",
    "receipt_confirmed",
  );

  return { applied: true, status: "refunded" as const };
}

export const respondToReceipt = mutation({
  args: {
    publicId: v.string(),
    response: v.union(v.literal("received"), v.literal("not_received")),
  },
  handler: async (ctx, { publicId, response }) => {
    const { order, role } = await requireRefundParticipant(ctx, publicId);

    if (role !== "buyer") {
      throw new ConvexError("Solo el comprador puede responder sobre la recepción");
    }

    const refund = await requireOrderRefund(ctx, order._id);

    if (response === "received") {
      return confirmReceipt(ctx, refund, "buyer");
    }

    if (refund.status === "refunded" || refund.followUp === "buyer_reported_nonreceipt") {
      return { applied: false, status: refund.status };
    }

    if (refund.status !== "sent") {
      throw new ConvexError("Todavía no se ha enviado el reembolso");
    }

    const now = Date.now();
    const timeline = await applyRefundDeadline(ctx, refund, now);
    await openRefundSupportCase(ctx, order._id, now);
    await ctx.db.patch("refunds", refund._id, {
      followUp: "buyer_reported_nonreceipt",
      nextDeadlineAt: undefined,
      timeline: [...timeline, { kind: "buyer_reported_nonreceipt", at: now }],
    });
    await notifyRefundUpdate(ctx, order._id, "seller", "buyer_reported_nonreceipt");

    return { applied: true, status: refund.status };
  },
});

export const verifyReceipt = mutation({
  args: { publicId: v.string(), evidenceId: v.id("refundEvidence") },
  handler: async (ctx, { publicId, evidenceId }) => {
    const { order } = await assignedSupportCase(ctx, publicId);
    const refund = await requireOrderRefund(ctx, order._id);
    const evidence = await ctx.db.get("refundEvidence", evidenceId);

    if (
      evidence?.orderId !== order._id ||
      evidence.visibility !== "private" ||
      refund.sentAt === undefined ||
      evidence.createdAt < refund.sentAt
    ) {
      throw new ConvexError("Selecciona evidencia privada de recepción de esta orden");
    }

    return confirmReceipt(ctx, refund, "support", evidenceId);
  },
});

const DEADLINE_BATCH = 100;

async function applyRefundDeadline(ctx: MutationCtx, refund: Doc<"refunds">, now: number) {
  if (refund.nextDeadlineAt === undefined || refund.nextDeadlineAt > now) {
    return refund.timeline;
  }

  const followUp =
    refund.status === "awaiting_seller_action"
      ? "seller_action_overdue"
      : refund.status === "processing"
        ? "provider_delayed"
        : refund.status === "sent" && (refund.receiptDueAt ?? refund.nextDeadlineAt) <= now
          ? "receipt_deadline_elapsed"
          : null;

  if (followUp === null) {
    return refund.timeline;
  }

  const timeline = refundEvent(refund, followUp, now);
  await ctx.db.patch("refunds", refund._id, { followUp, nextDeadlineAt: undefined, timeline });
  await openRefundSupportCase(ctx, refund.orderId, now);

  if (followUp === "receipt_deadline_elapsed") {
    await notifyRefundUpdate(ctx, refund.orderId, "seller", "receipt_deadline_elapsed");
  }

  return timeline;
}

export const advanceDeadlines = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!mockRefundWorkflowEnabled()) {
      return;
    }

    const now = Date.now();

    const due = await ctx.db
      .query("refunds")
      .withIndex("by_nextDeadlineAt", (q) =>
        q.gt("nextDeadlineAt", undefined).lte("nextDeadlineAt", now),
      )
      .take(DEADLINE_BATCH);

    for (const refund of due) {
      if (
        refund.status === "sent" &&
        refund.receiptDueAt !== undefined &&
        now < refund.receiptDueAt
      ) {
        await ctx.db.patch("refunds", refund._id, {
          receiptReminderAt: now,
          nextDeadlineAt: refund.receiptDueAt,
          timeline: refundEvent(refund, "receipt_reminder_issued", now),
        });
        await notifyRefundUpdate(ctx, refund.orderId, "buyer", "receipt_reminder");
        continue;
      }

      await applyRefundDeadline(ctx, refund, now);
    }

    if (due.length === DEADLINE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.refunds.advanceDeadlines, {});
    }
  },
});
