import { ConvexError } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isOrderPaid } from "./stateMachines";

export function refundWorkflowEnabled() {
  // Real settlement remains disabled until the bank/provider route is verified.
  return process.env.PEY_MODE === "mock";
}

export function requireRefundWorkflow() {
  if (!refundWorkflowEnabled()) {
    throw new ConvexError("Las solicitudes de reembolso aún no están disponibles");
  }
}

export const SELLER_RESPONSE_MS = 48 * 60 * 60 * 1000;

export type RefundRequest = Doc<"refundRequests">;

type RefundEvent = NonNullable<RefundRequest["timeline"]>[number];

export function refundTimeline(request: RefundRequest): Array<RefundEvent> {
  return request.timeline ?? [{ kind: "submitted", at: request.createdAt }];
}

export function sellerResponseDeadline(request: RefundRequest) {
  return request.createdAt + SELLER_RESPONSE_MS;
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
  if (request.buyerResponseDueAt === undefined || request.buyerResponseDueAt > now) {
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

  return true;
}
