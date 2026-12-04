import { ConvexError } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isExplicitMockMode } from "../pey/client";
import { isOrderPaid } from "./stateMachines";

export function refundWorkflowEnabled() {
  // Real settlement remains disabled until the bank/provider route is verified.
  return isExplicitMockMode();
}

export function requireRefundWorkflow() {
  if (!refundWorkflowEnabled()) {
    throw new ConvexError("Las solicitudes de reembolso aún no están disponibles");
  }
}

export const SELLER_RESPONSE_MS = 48 * 60 * 60 * 1000;
export const SELLER_REFUND_ACTION_MS = 48 * 60 * 60 * 1000;
export const REFUND_RECEIPT_RESPONSE_MS = 7 * 24 * 60 * 60 * 1000;
export const REFUND_RECEIPT_REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
export const REFUND_PROVIDER_FOLLOW_UP_MS = 48 * 60 * 60 * 1000;

export type RefundRequest = Doc<"refundRequests">;

export const MAX_CASE_EVIDENCE_SUBMISSIONS = 30;

type RefundEvent = NonNullable<RefundRequest["timeline"]>[number];

export function refundTimeline(request: RefundRequest): Array<RefundEvent> {
  return request.timeline ?? [{ kind: "submitted", at: request.createdAt }];
}

export function sellerResponseDeadline(request: RefundRequest) {
  return request.createdAt + SELLER_RESPONSE_MS;
}

export function canLinkSellerRefund(
  request: RefundRequest,
  refund: Doc<"refunds">,
  order: Doc<"orders">,
) {
  return (
    !refund.requestId &&
    refund.orderId === order._id &&
    refund.paymentId === request.paymentId &&
    refund.amountCents === request.amountCents &&
    order.paymentId === refund.paymentId &&
    (request.status === "awaiting_seller" ||
      request.status === "awaiting_buyer" ||
      (request.status === "support_review" &&
        request.escalationReason !== "seller_deadline_elapsed"))
  );
}

export async function advanceSellerResponseDeadline(
  ctx: MutationCtx,
  request: RefundRequest,
  now: number,
) {
  if (request.status !== "awaiting_seller" || sellerResponseDeadline(request) > now) {
    return false;
  }

  await ctx.db.patch("refundRequests", request._id, {
    status: "support_review",
    supportCaseId: await openRefundSupportCase(ctx, request.orderId, now),
    escalationReason: "seller_deadline_elapsed",
    timeline: [...refundTimeline(request), { kind: "seller_deadline_elapsed", at: now }],
  });

  return true;
}

export async function orderRefundRequest(ctx: QueryCtx, orderId: Id<"orders">) {
  return await ctx.db
    .query("refundRequests")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .unique();
}

export function orderRefund(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refunds")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .unique();
}

export function orderRefundSupportCase(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refundSupportCases")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .unique();
}

export async function openRefundSupportCase(ctx: MutationCtx, orderId: Id<"orders">, now: number) {
  const existing = await orderRefundSupportCase(ctx, orderId);

  if (existing) {
    if (!existing.open) {
      await ctx.db.patch("refundSupportCases", existing._id, { open: true });
    }

    return existing._id;
  }

  return ctx.db.insert("refundSupportCases", { orderId, open: true, createdAt: now });
}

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

export function refundView(refund: Doc<"refunds">, showInstruction = false) {
  return {
    refundId: refund._id,
    requestId: refund.requestId ?? null,
    paymentId: refund.paymentId,
    status: refund.status,
    amountCents: refund.amountCents,
    currency: refund.currency,
    sellerActionDueAt: refund.sellerActionDueAt ?? null,
    sellerActionCompletedAt: refund.sellerActionCompletedAt ?? null,
    receiptDueAt: refund.receiptDueAt ?? null,
    receiptReminderAt: refund.receiptReminderAt ?? null,
    followUp: refund.followUp ?? null,
    instruction:
      showInstruction &&
      refund.instructionAt !== undefined &&
      refund.status === "awaiting_seller_action"
        ? {
            kind: "authorize_original_payment_return" as const,
            mode: "mock" as const,
            availableAt: refund.instructionAt,
          }
        : null,
    receipt:
      refund.sentAt !== undefined
        ? {
            amountCents: refund.amountCents,
            currency: refund.currency,
            sentAt: refund.sentAt,
            receivedAt: refund.receivedAt ?? null,
            confirmedBy: refund.confirmedBy ?? null,
          }
        : null,
    timeline: refund.timeline,
  };
}

export function refundEvent(
  refund: Doc<"refunds">,
  kind: Doc<"refunds">["timeline"][number]["kind"],
  at: number,
) {
  return [...refund.timeline, { kind, at }];
}

export async function refreshRefundCase(ctx: MutationCtx, orderId: Id<"orders">) {
  const [supportCase, request, refund] = await Promise.all([
    orderRefundSupportCase(ctx, orderId),
    orderRefundRequest(ctx, orderId),
    orderRefund(ctx, orderId),
  ]);

  const requestOpen =
    request &&
    (request.status === "awaiting_seller" ||
      request.status === "awaiting_buyer" ||
      request.status === "support_review" ||
      request.status === "refund_due");

  const open = Boolean(requestOpen || (refund && refund.status !== "refunded"));

  if (supportCase && supportCase.open !== open) {
    await ctx.db.patch("refundSupportCases", supportCase._id, { open });
  }
}

export function refundEvidenceReviews(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refundEvidenceReviews")
    .withIndex("by_orderId_and_sourceKey", (q) => q.eq("orderId", orderId))
    .take(MAX_CASE_EVIDENCE_SUBMISSIONS + 3);
}

export async function readOrderRefundWorkflow(
  ctx: QueryCtx,
  order: Doc<"orders">,
  refundIdentity: boolean,
) {
  const [request, refund, supportCase] =
    refundIdentity && order.businessId && refundWorkflowEnabled()
      ? await Promise.all([
          orderRefundRequest(ctx, order._id),
          orderRefund(ctx, order._id),
          orderRefundSupportCase(ctx, order._id),
        ])
      : [null, null, null];

  const sellerEvidenceRequestedAt = supportCase?.open
    ? (supportCase.sellerEvidenceRequestedAt ?? null)
    : null;

  const buyerEvidenceRequestedAt = supportCase?.open
    ? (supportCase.buyerEvidenceRequestedAt ?? null)
    : null;

  return {
    request,
    refund,
    supportCase,
    sellerEvidenceRequestedAt,
    buyerEvidenceRequestedAt,
    sellerActionNeeded:
      request?.status === "awaiting_seller" ||
      refund?.status === "awaiting_seller_action" ||
      sellerEvidenceRequestedAt !== null,
    buyerActionNeeded:
      request?.status === "awaiting_buyer" ||
      (refund?.status === "sent" && refund.followUp !== "buyer_reported_nonreceipt") ||
      buyerEvidenceRequestedAt !== null,
    financialStatus:
      refund?.status === "refunded"
        ? ("refunded" as const)
        : refund?.status === "sent"
          ? ("refund_sent" as const)
          : isOrderPaid(order.status)
            ? ("paid" as const)
            : ("unpaid" as const),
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

export async function closeUnansweredAlternative(
  ctx: MutationCtx,
  request: RefundRequest,
  now: number,
) {
  if (
    request.status !== "awaiting_buyer" ||
    request.buyerResponseDueAt === undefined ||
    request.buyerResponseDueAt > now
  ) {
    return false;
  }

  await ctx.db.patch("refundRequests", request._id, {
    status: "closed_without_confirmation",
    alternativeReminderDueAt: undefined,
    timeline: [
      ...refundTimeline(request),
      { kind: "alternative_closed_without_confirmation", at: now },
    ],
  });
  await refreshRefundCase(ctx, request.orderId);

  return true;
}
