import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "../convex/_generated/dataModel";
import { mutation, query } from "../convex/_generated/server";
import { refundViewer } from "../convex/lib/refundIdentity";
import { refundView } from "../convex/lib/refundWorkflow";
import schema from "../convex/schema";
import {
  caseEvidenceSubmissions,
  orderRefund,
  orderRefundRequest,
  refundEvidenceReviews,
  refundTimeline,
} from "./records";
import { assignedSupportCase, requireRefundReviewer, supportCaseForOrder } from "./supportCases";

function hasPendingEvidence(
  request: Doc<"refundRequests"> | null,
  submissions: Array<Doc<"refundEvidence">>,
  reviews: Array<Doc<"refundEvidenceReviews">>,
) {
  const reviewed = new Set(reviews.map((review) => review.sourceKey));

  return Boolean(
    (request && !reviewed.has("buyer_intake")) ||
    (request?.sellerNote && !reviewed.has("seller_note")) ||
    (request?.sellerLinkNote && !reviewed.has("seller_link_note")) ||
    submissions.some((entry) => entry.visibility === "shareable" && !reviewed.has(entry._id)),
  );
}

export const getSupportCase = query({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const details = await supportCaseForOrder(ctx, publicId);

    if (!details) {
      return null;
    }

    const { order, reviewer, supportCase } = details;

    const [request, refund, submissions, reviews] = await Promise.all([
      orderRefundRequest(ctx, order._id),
      orderRefund(ctx, order._id),
      caseEvidenceSubmissions(ctx, order._id),
      refundEvidenceReviews(ctx, order._id),
    ]);

    const evidenceLinks = (files: Array<Id<"_storage">>) =>
      Promise.all(files.map(async (id) => ({ url: await ctx.storage.getUrl(id) })));

    const evidencePendingReview = hasPendingEvidence(request, submissions, reviews);

    const assignedReviewer = supportCase.assignedReviewerId
      ? await ctx.db.get("refundSupportReviewers", supportCase.assignedReviewerId)
      : null;

    return {
      publicId,
      caseId: supportCase._id,
      open: supportCase.open,
      assignedReviewerId: supportCase.assignedReviewerId ?? null,
      assignedToMe: supportCase.assignedReviewerId === reviewer._id,
      canClaim: (supportCase.open || evidencePendingReview) && !assignedReviewer,
      evidencePendingReview,
      buyerEvidenceRequestedAt: supportCase.buyerEvidenceRequestedAt ?? null,
      sellerEvidenceRequestedAt: supportCase.sellerEvidenceRequestedAt ?? null,
      request: request
        ? {
            requestId: request._id,
            status: request.status,
            amountCents: request.amountCents,
            paymentId: request.paymentId,
            escalationReason: request.escalationReason ?? null,
            reasonCode: request.reasonCode ?? null,
            reason: request.reason,
            notes: request.notes,
            sellerNote: request.sellerNote ?? null,
            sellerLinkNote: request.sellerLinkNote ?? null,
            sellerDeclineReason: request.sellerDeclineReason ?? null,
            alternativeResolution: request.alternativeResolution ?? null,
            supportDecision: request.supportDecision ?? null,
            evidence: await evidenceLinks(request.evidence),
            timeline: refundTimeline(request),
          }
        : null,
      refund: refund
        ? { ...refundView(refund), receiptEvidenceId: refund.receiptEvidenceId ?? null }
        : null,
      submissions: await Promise.all(
        submissions.map(async (entry) => ({
          evidenceId: entry._id,
          role: entry.role,
          visibility: entry.visibility,
          createdAt: entry.createdAt,
          files: await evidenceLinks(entry.files),
        })),
      ),
      reviews: await Promise.all(
        reviews.map(async ({ source, disposition, summary, redactedImage, reviewedAt }) => ({
          source,
          disposition,
          summary: summary ?? null,
          reviewedAt,
          imageUrl: redactedImage ? await ctx.storage.getUrl(redactedImage) : null,
        })),
      ),
    };
  },
});

const requestFields = schema.doc("refundRequests").fields;
const refundFields = schema.doc("refunds").fields;

const supportQueueRefundValidator = schema
  .doc("refunds")
  .pick("paymentId", "status", "amountCents", "currency", "timeline")
  .extend({
    refundId: v.id("refunds"),
    requestId: v.union(v.id("refundRequests"), v.null()),
    sellerActionDueAt: v.union(v.number(), v.null()),
    sellerActionCompletedAt: v.union(v.number(), v.null()),
    receiptDueAt: v.union(v.number(), v.null()),
    receiptReminderAt: v.union(v.number(), v.null()),
    followUp: v.union(...refundFields.followUp.members, v.null()),
    instruction: v.null(),
    receipt: v.union(
      v.object({
        amountCents: v.number(),
        currency: v.string(),
        sentAt: v.number(),
        receivedAt: v.union(v.number(), v.null()),
        confirmedBy: v.union(...refundFields.confirmedBy.members, v.null()),
      }),
      v.null(),
    ),
  });

export const listSupportCases = query({
  args: { paginationOpts: paginationOptsValidator, open: v.optional(v.boolean()) },
  returns: paginationResultValidator(
    v.object({
      caseId: v.id("refundSupportCases"),
      publicId: v.string(),
      orderId: v.id("orders"),
      createdAt: v.number(),
      assignedReviewerId: v.union(v.id("refundSupportReviewers"), v.null()),
      assignedToMe: v.boolean(),
      evidencePendingReview: v.boolean(),
      requestStatus: v.union(requestFields.status, v.null()),
      escalationReason: v.union(...requestFields.escalationReason.members, v.null()),
      refund: v.union(supportQueueRefundValidator, v.null()),
    }),
  ),
  handler: async (ctx, { paginationOpts, open = true }) => {
    const reviewer = await requireRefundReviewer(ctx);
    const viewer = await refundViewer(ctx);

    const result = await ctx.db
      .query("refundSupportCases")
      .withIndex("by_open", (q) => q.eq("open", open))
      .paginate(paginationOpts);

    const page = await Promise.all(
      result.page.map(async (supportCase) => {
        const order = await ctx.db.get("orders", supportCase.orderId);

        if (!order || (viewer && (viewer._id === order.buyerId || viewer._id === order.sellerId))) {
          return null;
        }

        const [request, refund, submissions, reviews] = await Promise.all([
          orderRefundRequest(ctx, order._id),
          orderRefund(ctx, order._id),
          caseEvidenceSubmissions(ctx, order._id),
          refundEvidenceReviews(ctx, order._id),
        ]);

        return {
          caseId: supportCase._id,
          publicId: order.publicId,
          orderId: order._id,
          createdAt: supportCase.createdAt,
          assignedReviewerId: supportCase.assignedReviewerId ?? null,
          assignedToMe: supportCase.assignedReviewerId === reviewer._id,
          evidencePendingReview: hasPendingEvidence(request, submissions, reviews),
          requestStatus: request?.status ?? null,
          escalationReason: request?.escalationReason ?? null,
          refund: refund ? { ...refundView(refund), instruction: null } : null,
        };
      }),
    );

    return { ...result, page: page.filter((item) => item !== null) };
  },
});

export const claimSupportCase = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const details = await supportCaseForOrder(ctx, publicId);

    if (!details) {
      throw new ConvexError("Caso de soporte no encontrado");
    }

    const { order, supportCase, reviewer } = details;

    if (
      supportCase.assignedReviewerId &&
      supportCase.assignedReviewerId !== reviewer._id &&
      (await ctx.db.get("refundSupportReviewers", supportCase.assignedReviewerId))
    ) {
      throw new ConvexError("Este caso ya está asignado");
    }

    if (supportCase.assignedReviewerId !== reviewer._id) {
      if (!supportCase.open) {
        const [request, submissions, reviews] = await Promise.all([
          orderRefundRequest(ctx, order._id),
          caseEvidenceSubmissions(ctx, order._id),
          refundEvidenceReviews(ctx, order._id),
        ]);

        if (!hasPendingEvidence(request, submissions, reviews)) {
          throw new ConvexError("Este caso no tiene evidencia pendiente de revisión");
        }
      }

      await ctx.db.patch("refundSupportCases", supportCase._id, {
        assignedReviewerId: reviewer._id,
      });
    }

    return { caseId: supportCase._id };
  },
});

export const releaseSupportAssignment = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { supportCase } = await assignedSupportCase(ctx, publicId);
    await ctx.db.patch("refundSupportCases", supportCase._id, { assignedReviewerId: undefined });
  },
});
