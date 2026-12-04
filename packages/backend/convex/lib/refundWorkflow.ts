import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isOrderPaid } from "./stateMachines";
import {
  mockRefundWorkflowEnabled,
  orderRefund,
  orderRefundRequest,
  orderRefundSupportCase,
  refundEvidenceReviews,
  refundTimeline,
} from "../../refundWorkflow/records";
import { canLinkSellerRefund, sellerResponseDeadline } from "../../refundWorkflow/requests";
import { refundSettlement } from "../../refundWorkflow/settlement";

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

export async function readOrderRefundWorkflow(
  ctx: QueryCtx,
  order: Doc<"orders">,
  hasCoziAuthIdentity: boolean,
) {
  const [request, refund, supportCase] =
    hasCoziAuthIdentity && order.businessId && mockRefundWorkflowEnabled()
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

export async function readParticipantRefundDetails(
  ctx: QueryCtx,
  order: Doc<"orders">,
  {
    hasCoziAuthIdentity,
    isSeller,
    isBuyer,
  }: { hasCoziAuthIdentity: boolean; isSeller: boolean; isBuyer: boolean },
) {
  const workflow = await readOrderRefundWorkflow(ctx, order, hasCoziAuthIdentity);
  const { request: refundRequest, refund, supportCase } = workflow;

  const refundablePayment =
    hasCoziAuthIdentity && mockRefundWorkflowEnabled() ? await refundSettlement(ctx, order) : null;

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
  };
}
