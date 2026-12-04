import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Infer } from "convex/values";
import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { refundAuthUserId, refundViewer } from "./lib/refundIdentity";
import {
  advanceSellerResponseDeadline,
  canLinkSellerRefund,
  closeUnansweredAlternative,
  createOrderRefund,
  MAX_CASE_EVIDENCE_SUBMISSIONS,
  openRefundSupportCase,
  orderRefund,
  orderRefundRequest,
  orderRefundSupportCase,
  refundEvidenceReviews,
  refundEvent,
  refundSettlement,
  refundTimeline,
  refundView,
  refundWorkflowEnabled,
  refreshRefundCase,
  REFUND_PROVIDER_FOLLOW_UP_MS,
  REFUND_RECEIPT_REMINDER_LEAD_MS,
  REFUND_RECEIPT_RESPONSE_MS,
  requireRefundWorkflow,
  SELLER_REFUND_ACTION_MS,
} from "./lib/refundWorkflow";
import { notifyRefundUpdate } from "./mobileNotifications";
import schema, { refundEvidenceSourceValidator, refundSupportDecisionValidator } from "./schema";

function findRefundReviewer(ctx: QueryCtx, tokenIdentifier: string) {
  return ctx.db
    .query("refundSupportReviewers")
    .withIndex("by_tokenIdentifier", (q) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
}

async function requireRefundReviewer(ctx: QueryCtx) {
  requireRefundWorkflow();
  const identity = await ctx.auth.getUserIdentity();
  const reviewer = identity && (await findRefundReviewer(ctx, identity.tokenIdentifier));

  if (!reviewer) {
    throw new ConvexError("No tienes acceso a los casos de reembolso");
  }

  return reviewer;
}

export const getViewerAccess = query({
  args: {},
  returns: v.object({ enabled: v.boolean(), canReview: v.boolean() }),
  handler: async (ctx) => {
    const identity = refundWorkflowEnabled() ? await ctx.auth.getUserIdentity() : null;

    const canReview =
      identity !== null && Boolean(await findRefundReviewer(ctx, identity.tokenIdentifier));

    return {
      enabled: canReview || refundAuthUserId(identity) !== null,
      canReview,
    };
  },
});

function findOrder(ctx: QueryCtx, publicId: string) {
  return ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
}

async function supportCaseForOrder(ctx: QueryCtx, publicId: string) {
  const reviewer = await requireRefundReviewer(ctx);
  const [order, viewer] = await Promise.all([findOrder(ctx, publicId), refundViewer(ctx)]);

  if (viewer && order && (viewer._id === order.buyerId || viewer._id === order.sellerId)) {
    throw new ConvexError("No puedes revisar un reembolso en el que participas");
  }

  const supportCase = order && (await orderRefundSupportCase(ctx, order._id));

  return order && supportCase ? { order, reviewer, supportCase } : null;
}

async function assignedSupportCase(ctx: QueryCtx, publicId: string) {
  const details = await supportCaseForOrder(ctx, publicId);

  if (!details || details.supportCase.assignedReviewerId !== details.reviewer._id) {
    throw new ConvexError("El caso debe estar asignado a tu cuenta");
  }

  return details;
}

async function participant(ctx: QueryCtx, publicId: string) {
  requireRefundWorkflow();
  const [order, viewer] = await Promise.all([findOrder(ctx, publicId), refundViewer(ctx)]);

  if (!order?.businessId || !order.buyerId || !viewer) {
    throw new ConvexError("No tienes acceso a esta orden");
  }

  if (viewer._id === order.sellerId) {
    return { order, role: "seller" as const };
  }

  if (viewer._id === order.buyerId) {
    return { order, role: "buyer" as const };
  }

  throw new ConvexError("No tienes acceso a esta orden");
}

async function linkSellerRefund(
  ctx: MutationCtx,
  { publicId, refundId, note }: { publicId: string; refundId: Id<"refunds">; note: string },
) {
  const { order, role } = await participant(ctx, publicId);

  if (role !== "seller") {
    throw new ConvexError("Solo el vendedor puede vincular un reembolso");
  }

  const [refund, request] = await Promise.all([
    ctx.db.get("refunds", refundId),
    orderRefundRequest(ctx, order._id),
  ]);

  if (
    !request ||
    refund?.orderId !== order._id ||
    refund.paymentId !== request.paymentId ||
    refund.amountCents !== request.amountCents ||
    order.paymentId !== refund.paymentId
  ) {
    throw new ConvexError("El reembolso debe corresponder al pago de esta orden");
  }

  if (refund.requestId === request._id) {
    return { applied: false, linked: true, status: request.status };
  }

  const now = Date.now();

  if (await advanceSellerResponseDeadline(ctx, request, now)) {
    await notifyRefundUpdate(ctx, order._id, "buyer", "request_outcome", "seller_deadline_elapsed");

    return { applied: false, linked: false, status: "support_review" as const };
  }

  if (await closeUnansweredAlternative(ctx, request, now)) {
    await notifyRefundUpdate(ctx, order._id, "both", "request_outcome", "alternative_closed");

    return { applied: false, linked: false, status: "closed_without_confirmation" as const };
  }

  if (!canLinkSellerRefund(request, refund, order)) {
    return { applied: false, linked: false, status: request.status };
  }

  const cleanNote = note.trim();

  if (!cleanNote || cleanNote.length > 2000) {
    throw new ConvexError("Ingresa una nota de hasta 2000 caracteres");
  }

  const supportCaseId = await openRefundSupportCase(ctx, order._id, now);

  await ctx.db.patch("refunds", refundId, { requestId: request._id });
  await ctx.db.patch("refundRequests", request._id, {
    status: "support_review",
    supportCaseId,
    escalationReason: "seller_linked_refund",
    sellerLinkNote: cleanNote,
    alternativeReminderDueAt: undefined,
    timeline: [...refundTimeline(request), { kind: "seller_linked_refund", at: now }],
  });
  await notifyRefundUpdate(ctx, order._id, "buyer", "request_outcome", "seller_linked_refund");

  return { applied: true, linked: true, status: "support_review" as const };
}

export const startRefund = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order, role } = await participant(ctx, publicId);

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

const linkFields = { publicId: v.string(), refundId: v.id("refunds"), note: v.string() };

export const linkRefund = mutation({
  args: linkFields,
  handler: async (ctx, args) => {
    const { applied, status } = await linkSellerRefund(ctx, args);

    return { applied, status };
  },
});

function caseEvidenceSubmissions(ctx: QueryCtx, orderId: Id<"orders">) {
  return ctx.db
    .query("refundEvidence")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .take(MAX_CASE_EVIDENCE_SUBMISSIONS);
}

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

export const requestEvidence = mutation({
  args: { publicId: v.string(), from: v.union(v.literal("buyer"), v.literal("seller")) },
  handler: async (ctx, { publicId, from }) => {
    const { order, supportCase } = await assignedSupportCase(ctx, publicId);

    if (!supportCase.open) {
      throw new ConvexError("Este caso está cerrado");
    }

    const key = from === "buyer" ? "buyerEvidenceRequestedAt" : "sellerEvidenceRequestedAt";

    if (supportCase[key] === undefined) {
      const now = Date.now();
      await ctx.db.patch("refundSupportCases", supportCase._id, { [key]: now });
      await notifyRefundUpdate(
        ctx,
        order._id,
        from,
        "evidence_requested",
        `evidence_requested:${now}`,
      );
    }
  },
});

const evidenceFields = {
  publicId: v.string(),
  uploadKey: v.string(),
  visibility: v.union(v.literal("shareable"), v.literal("private")),
};

const evidenceFiles = v.array(
  v.object({
    contentType: v.union(
      v.literal("image/png"),
      v.literal("image/jpeg"),
      v.literal("image/webp"),
      v.literal("application/pdf"),
    ),
    bytes: v.bytes(),
  }),
);

async function evidenceContext(ctx: QueryCtx, publicId: string, asSupport: boolean) {
  if (asSupport) {
    const { order, supportCase } = await assignedSupportCase(ctx, publicId);

    if (!supportCase.open) {
      throw new ConvexError("Este caso está cerrado");
    }

    return { order, role: "support" as const };
  }

  const { order, role } = await participant(ctx, publicId);
  const supportCase = await orderRefundSupportCase(ctx, order._id);

  if (!supportCase?.open) {
    throw new ConvexError("No hay un caso de reembolso abierto para esta orden");
  }

  return { order, role };
}

export const checkEvidenceUpload = internalQuery({
  args: { publicId: v.string(), asSupport: v.boolean() },
  handler: async (ctx, { publicId, asSupport }) => {
    await evidenceContext(ctx, publicId, asSupport);

    return null;
  },
});

const evidenceUploadArgs = {
  ...evidenceFields,
  asSupport: v.optional(v.boolean()),
  link: v.optional(v.object({ refundId: v.id("refunds"), note: v.string() })),
};

type EvidenceUploadResult =
  | { evidenceId: Id<"refundEvidence">; created: boolean }
  | { evidenceId: null; created: false; status: Doc<"refundRequests">["status"] };

export const submitEvidence = action({
  args: { ...evidenceUploadArgs, files: evidenceFiles },
  handler: async (ctx, { files, ...args }): Promise<EvidenceUploadResult> => {
    if (
      !/^[A-Za-z0-9_-]{8,80}$/.test(args.uploadKey) ||
      files.length === 0 ||
      files.length > 3 ||
      files.some(
        ({ bytes, contentType }) =>
          bytes.byteLength === 0 ||
          bytes.byteLength > 1024 * 1024 ||
          (contentType === "application/pdf" && args.visibility !== "private"),
      ) ||
      (args.asSupport && args.visibility !== "private")
    ) {
      throw new ConvexError(
        "Adjunta de 1 a 3 archivos de hasta 1 MB. Los PDF se envían en privado.",
      );
    }

    await ctx.runQuery(internal.refunds.checkEvidenceUpload, {
      publicId: args.publicId,
      asSupport: args.asSupport ?? false,
    });
    const ids: Array<Id<"_storage">> = [];
    let saved = false;

    try {
      for (const { bytes, contentType } of files) {
        ids.push(await ctx.storage.store(new Blob([bytes], { type: contentType })));
      }

      const result: EvidenceUploadResult = await ctx.runMutation(internal.refunds.saveEvidence, {
        ...args,
        files: ids,
      });

      saved = result.created;

      return result;
    } finally {
      if (!saved) {
        await Promise.allSettled(ids.map((id) => ctx.storage.delete(id)));
      }
    }
  },
});

export const saveEvidence = internalMutation({
  args: { ...evidenceUploadArgs, files: v.array(v.id("_storage")) },
  handler: async (ctx, { publicId, uploadKey, visibility, asSupport, files, link }) => {
    const { order, role } = await evidenceContext(ctx, publicId, asSupport ?? false);

    const existing = await ctx.db
      .query("refundEvidence")
      .withIndex("by_orderId_and_role_and_uploadKey", (q) =>
        q.eq("orderId", order._id).eq("role", role).eq("uploadKey", uploadKey),
      )
      .unique();

    if (existing) {
      return { evidenceId: existing._id, created: false };
    }

    const submissions = await caseEvidenceSubmissions(ctx, order._id);

    if (
      submissions.filter((entry) => entry.role === role).length >=
      MAX_CASE_EVIDENCE_SUBMISSIONS / 3
    ) {
      throw new ConvexError("Se alcanzó el límite de archivos para este caso");
    }

    if (link) {
      if (role !== "seller") {
        throw new ConvexError("Solo el vendedor puede vincular un reembolso");
      }

      const result = await linkSellerRefund(ctx, { publicId, ...link });

      if (!result.linked) {
        return { evidenceId: null, created: false, status: result.status } as const;
      }
    }

    const evidenceId = await ctx.db.insert("refundEvidence", {
      orderId: order._id,
      role,
      visibility,
      uploadKey,
      files,
      createdAt: Date.now(),
    });

    const supportCase = await orderRefundSupportCase(ctx, order._id);

    if (supportCase && role !== "support") {
      const key = role === "buyer" ? "buyerEvidenceRequestedAt" : "sellerEvidenceRequestedAt";
      await ctx.db.patch("refundSupportCases", supportCase._id, { [key]: undefined });
    }

    return { evidenceId, created: true };
  },
});

const releaseEvidenceFields = {
  publicId: v.string(),
  source: refundEvidenceSourceValidator,
  summary: v.union(v.string(), v.null()),
};

async function reviewEvidence(
  ctx: MutationCtx,
  {
    publicId,
    source,
    summary,
    redactedImage,
  }: {
    publicId: string;
    source: Infer<typeof refundEvidenceSourceValidator>;
    summary: string | null;
    redactedImage?: Id<"_storage">;
  },
) {
  const { order, reviewer } = await assignedSupportCase(ctx, publicId);
  const request = await orderRefundRequest(ctx, order._id);
  let sourceKey: string = source.kind;

  if (source.kind === "submission") {
    const entry = await ctx.db.get("refundEvidence", source.evidenceId);

    if (entry?.orderId !== order._id || entry.visibility !== "shareable") {
      throw new ConvexError("Solo puedes revisar material compartible de esta orden");
    }

    sourceKey = source.evidenceId;
  } else if (
    !request ||
    (source.kind === "seller_note" && !request.sellerNote) ||
    (source.kind === "seller_link_note" && !request.sellerLinkNote)
  ) {
    throw new ConvexError("No hay evidencia para revisar");
  }

  // Only Support-authored summaries and separately reviewed redacted copies are released.
  const clean = summary?.trim();

  if (summary !== null && (!clean || clean.length > 2000 || /\d(?:[\s.-]*\d){9}/.test(clean))) {
    throw new ConvexError("Ingresa un resumen de hasta 2000 caracteres sin datos bancarios");
  }

  const existing = await ctx.db
    .query("refundEvidenceReviews")
    .withIndex("by_orderId_and_sourceKey", (q) =>
      q.eq("orderId", order._id).eq("sourceKey", sourceKey),
    )
    .unique();

  if (existing && existing.summary === clean && !existing.redactedImage && !redactedImage) {
    return { applied: false };
  }

  if (redactedImage) {
    const replacement = await ctx.db.system.get("_storage", redactedImage);

    const submissions = await caseEvidenceSubmissions(ctx, order._id);

    const originals = [...(request?.evidence ?? []), ...submissions.flatMap(({ files }) => files)];
    const metadata = await Promise.all(originals.map((id) => ctx.db.system.get("_storage", id)));

    if (
      !clean ||
      !replacement ||
      metadata.some((record) => record?.sha256 === replacement.sha256)
    ) {
      throw new ConvexError("Adjunta una copia con los datos privados ocultos");
    }

    if (existing?.redactedImage) {
      const previous = await ctx.db.system.get("_storage", existing.redactedImage);

      if (existing.summary === clean && previous?.sha256 === replacement.sha256) {
        return { applied: false };
      }
    }
  }

  const review = {
    disposition: clean ? ("released" as const) : ("withheld" as const),
    summary: clean,
    redactedImage,
    reviewerId: reviewer._id,
    reviewedAt: Date.now(),
  };

  if (existing) {
    await ctx.db.patch("refundEvidenceReviews", existing._id, review);

    if (existing.redactedImage) {
      await ctx.storage.delete(existing.redactedImage);
    }
  } else {
    await ctx.db.insert("refundEvidenceReviews", {
      orderId: order._id,
      source,
      sourceKey,
      ...review,
    });
  }

  return { applied: true };
}

export const releaseEvidence = mutation({
  args: releaseEvidenceFields,
  handler: reviewEvidence,
});

export const checkEvidenceRelease = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    await assignedSupportCase(ctx, publicId);

    return null;
  },
});

function isRedactedPng(buffer: ArrayBuffer) {
  if (buffer.byteLength < 45 || buffer.byteLength > 1024 * 1024) {
    return false;
  }

  const view = new DataView(buffer);

  if (
    view.getUint32(0) !== 0x89_50_4e_47 ||
    view.getUint32(4) !== 0x0d_0a_1a_0a ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== 0x49_48_44_52
  ) {
    return false;
  }

  const width = view.getUint32(16);
  const height = view.getUint32(20);

  if (!width || !height || width > 4096 || height > 4096) {
    return false;
  }

  let hasImageData = false;

  for (let offset = 33; offset + 12 <= buffer.byteLength;) {
    const size = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    const end = offset + 12 + size;

    if (end > buffer.byteLength) {
      return false;
    }

    if (type === 0x49_45_4e_44) {
      // IEND
      return hasImageData && size === 0 && end === buffer.byteLength;
    }

    if (type === 0x49_44_41_54) {
      // IDAT
      hasImageData = true;
    } else if (type !== 0x50_4c_54_45 && type !== 0x74_52_4e_53) {
      // PLTE and tRNS
      return false;
    }

    offset = end;
  }

  return false;
}

export const releaseEvidenceWithImage = action({
  args: { ...releaseEvidenceFields, image: v.bytes() },
  handler: async (ctx, { image, ...args }): Promise<{ applied: boolean }> => {
    if (!isRedactedPng(image)) {
      throw new ConvexError("Adjunta un PNG de hasta 1 MB sin metadatos");
    }

    await ctx.runQuery(internal.refunds.checkEvidenceRelease, { publicId: args.publicId });
    const redactedImage = await ctx.storage.store(new Blob([image], { type: "image/png" }));
    let applied = false;

    try {
      const result: { applied: boolean } = await ctx.runMutation(
        internal.refunds.saveEvidenceRelease,
        { ...args, redactedImage },
      );

      applied = result.applied;

      return result;
    } finally {
      if (!applied) {
        await ctx.storage.delete(redactedImage);
      }
    }
  },
});

export const saveEvidenceRelease = internalMutation({
  args: { ...releaseEvidenceFields, redactedImage: v.id("_storage") },
  handler: reviewEvidence,
});

export const decideRequest = mutation({
  args: { publicId: v.string(), decision: refundSupportDecisionValidator },
  handler: async (ctx, { publicId, decision }) => {
    const { order, supportCase } = await assignedSupportCase(ctx, publicId);
    const request = await orderRefundRequest(ctx, order._id);

    if (!request) {
      throw new ConvexError("No hay una solicitud en esta orden");
    }

    if (request.status !== "support_review") {
      return { applied: false, status: request.status };
    }

    const now = Date.now();
    let status: Doc<"refundRequests">["status"] = "closed_support_denied";
    let alreadyReceived = false;

    if (decision.kind === "approve") {
      const { status: refundStatus } = await createOrderRefund(ctx, order, request, now);
      alreadyReceived = refundStatus === "refunded";
      status = alreadyReceived ? "resolved_refunded" : "refund_due";
    }

    const timeline = [
      ...refundTimeline(request),
      {
        kind:
          decision.kind === "approve" ? ("support_approved" as const) : ("support_denied" as const),
        at: now,
      },
    ];

    await ctx.db.patch("refundRequests", request._id, {
      status,
      supportCaseId: supportCase._id,
      supportDecision: { decision, at: now },
      timeline: alreadyReceived ? [...timeline, { kind: "refund_received", at: now }] : timeline,
    });
    await refreshRefundCase(ctx, order._id);
    await notifyRefundUpdate(ctx, order._id, "both", "request_outcome", `support_${decision.kind}`);

    return { applied: true, status };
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

const providerEventValidator = v.union(
  v.literal("instruction_available"),
  v.literal("transfer_sent"),
);

async function applyMockProviderEvent(
  ctx: MutationCtx,
  refund: Doc<"refunds">,
  providerReference: string,
  event: "instruction_available" | "transfer_sent",
) {
  requireRefundWorkflow();

  if (
    providerReference !== `mock:${refund._id}` ||
    (refund.providerReference && refund.providerReference !== providerReference)
  ) {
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
    await notifyRefundUpdate(ctx, refund.orderId, "seller", "seller_action");

    return { applied: true, status: "awaiting_seller_action" as const };
  }

  if (refund.status === "sent" || refund.status === "refunded") {
    return { applied: false, status: refund.status };
  }

  if (refund.status !== "processing" || !refund.providerReference) {
    throw new ConvexError("El reembolso todavía no está en proceso");
  }

  const receiptDueAt = now + REFUND_RECEIPT_RESPONSE_MS;
  await ctx.db.patch("refunds", refund._id, {
    status: "sent",
    sentAt: now,
    receiptDueAt,
    nextDeadlineAt: receiptDueAt - REFUND_RECEIPT_REMINDER_LEAD_MS,
    followUp: undefined,
    timeline: refundEvent(refund, event, now),
  });
  await notifyRefundUpdate(ctx, refund.orderId, "buyer", "receipt_requested");
  await notifyRefundUpdate(ctx, refund.orderId, "seller", "refund_sent");

  return { applied: true, status: "sent" as const };
}

// An adapter may call this from trusted server code. No HTTP callback or live adapter is registered.
export const recordProviderEvent = internalMutation({
  args: { refundId: v.id("refunds"), providerReference: v.string(), event: providerEventValidator },
  handler: async (ctx, { refundId, providerReference, event }) => {
    requireRefundWorkflow();
    const refund = await ctx.db.get("refunds", refundId);

    if (!refund) {
      throw new ConvexError("Reembolso no encontrado");
    }

    return applyMockProviderEvent(ctx, refund, providerReference, event);
  },
});

export const issueMockInstruction = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order } = await assignedSupportCase(ctx, publicId);
    const refund = await requireOrderRefund(ctx, order._id);

    return applyMockProviderEvent(ctx, refund, `mock:${refund._id}`, "instruction_available");
  },
});

export const markMockSent = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order } = await assignedSupportCase(ctx, publicId);
    const refund = await requireOrderRefund(ctx, order._id);

    return applyMockProviderEvent(ctx, refund, `mock:${refund._id}`, "transfer_sent");
  },
});

export const completeSellerAction = mutation({
  args: { publicId: v.string() },
  handler: async (ctx, { publicId }) => {
    const { order, role } = await participant(ctx, publicId);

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

    const timeline =
      refund.nextDeadlineAt !== undefined && refund.nextDeadlineAt <= now
        ? refundEvent(refund, "seller_action_overdue", now)
        : refund.timeline;

    await ctx.db.patch("refunds", refund._id, {
      status: "processing",
      sellerActionCompletedAt: now,
      nextDeadlineAt: now + REFUND_PROVIDER_FOLLOW_UP_MS,
      followUp: undefined,
      timeline: [...timeline, { kind: "seller_action_completed", at: now }],
    });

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
  await ctx.db.patch("refunds", refund._id, {
    status: "refunded",
    receivedAt: now,
    confirmedBy,
    receiptEvidenceId,
    nextDeadlineAt: undefined,
    followUp: undefined,
    timeline: refundEvent(refund, "receipt_confirmed", now),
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
    const { order, role } = await participant(ctx, publicId);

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
    await openRefundSupportCase(ctx, order._id, now);
    await ctx.db.patch("refunds", refund._id, {
      followUp: "buyer_reported_nonreceipt",
      nextDeadlineAt: undefined,
      timeline: refundEvent(refund, "buyer_reported_nonreceipt", now),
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

export const advanceDeadlines = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!refundWorkflowEnabled()) {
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

      const followUp =
        refund.status === "awaiting_seller_action"
          ? "seller_action_overdue"
          : refund.status === "processing"
            ? "provider_delayed"
            : "receipt_deadline_elapsed";

      await ctx.db.patch("refunds", refund._id, {
        followUp,
        nextDeadlineAt: undefined,
        timeline: refundEvent(refund, followUp, now),
      });
      await openRefundSupportCase(ctx, refund.orderId, now);

      if (followUp === "receipt_deadline_elapsed") {
        await notifyRefundUpdate(ctx, refund.orderId, "seller", "receipt_deadline_elapsed");
      }
    }

    if (due.length === DEADLINE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.refunds.advanceDeadlines, {});
    }
  },
});

export const materializePriorCases = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!refundWorkflowEnabled()) {
      return;
    }

    const now = Date.now();
    const statuses = ["awaiting_seller", "awaiting_buyer", "support_review", "refund_due"] as const;
    let needsContinuation = false;

    for (const status of statuses) {
      const requests = await ctx.db
        .query("refundRequests")
        .withIndex("by_status_and_supportCaseId", (q) =>
          q.eq("status", status).eq("supportCaseId", undefined),
        )
        .take(DEADLINE_BATCH);

      needsContinuation ||= requests.length === DEADLINE_BATCH;

      for (const request of requests) {
        const order = await ctx.db.get("orders", request.orderId);
        const supportCaseId = await openRefundSupportCase(ctx, request.orderId, now);

        if (status === "refund_due") {
          const payment = await refundSettlement(ctx, order);
          const existing = order && (await orderRefund(ctx, order._id));

          if (
            order &&
            payment?._id === request.paymentId &&
            payment.amountCents === request.amountCents &&
            (!existing || existing.paymentId === payment._id)
          ) {
            await createOrderRefund(ctx, order, request, now);

            if (existing?.status === "refunded") {
              await ctx.db.patch("refundRequests", request._id, {
                status: "resolved_refunded",
                timeline: [...refundTimeline(request), { kind: "refund_received", at: now }],
              });
            }
          } else {
            await ctx.db.patch("refundRequests", request._id, {
              status: "support_review",
              escalationReason: "settlement_changed",
              timeline: [...refundTimeline(request), { kind: "settlement_changed", at: now }],
            });
          }
        }

        await ctx.db.patch("refundRequests", request._id, { supportCaseId });
        await refreshRefundCase(ctx, request.orderId);
      }
    }

    if (needsContinuation) {
      await ctx.scheduler.runAfter(0, internal.refunds.materializePriorCases, {});
    }
  },
});
