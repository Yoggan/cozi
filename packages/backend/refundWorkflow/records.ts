import { ConvexError } from "convex/values";

import type { Doc, Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { isExplicitMockMode } from "../convex/pey/client";

export function mockRefundWorkflowEnabled() {
  return isExplicitMockMode();
}

export function requireRefundWorkflow() {
  if (!mockRefundWorkflowEnabled()) {
    throw new ConvexError("Las solicitudes de reembolso aún no están disponibles");
  }
}

export type RefundRequest = Doc<"refundRequests">;

export const MAX_CASE_EVIDENCE_SUBMISSIONS = 30;

type RefundEvent = NonNullable<RefundRequest["timeline"]>[number];

export function refundTimeline(request: RefundRequest): Array<RefundEvent> {
  return request.timeline ?? [{ kind: "submitted", at: request.createdAt }];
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

export async function readOrderRefundRecords(ctx: QueryCtx, orderId: Id<"orders">) {
  const [request, refund, supportCase] = await Promise.all([
    orderRefundRequest(ctx, orderId),
    orderRefund(ctx, orderId),
    orderRefundSupportCase(ctx, orderId),
  ]);

  return { request, refund, supportCase };
}

export function sellerRefundActionNeeded({
  request,
  refund,
  supportCase,
}: Awaited<ReturnType<typeof readOrderRefundRecords>>) {
  return (
    request?.status === "awaiting_seller" ||
    refund?.status === "awaiting_seller_action" ||
    (supportCase?.open === true && supportCase.sellerEvidenceRequestedAt !== undefined)
  );
}

export function refundEvent(
  refund: Doc<"refunds">,
  kind: Doc<"refunds">["timeline"][number]["kind"],
  at: number,
) {
  return [...refund.timeline, { kind, at }];
}

export function refundEvidenceReviews(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refundEvidenceReviews")
    .withIndex("by_orderId_and_sourceKey", (q) => q.eq("orderId", orderId))
    .take(MAX_CASE_EVIDENCE_SUBMISSIONS + 3);
}

export function caseEvidenceSubmissions(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refundEvidence")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .take(MAX_CASE_EVIDENCE_SUBMISSIONS);
}
