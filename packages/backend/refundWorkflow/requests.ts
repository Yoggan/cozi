import { ConvexError, v } from "convex/values";

import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { action, internalMutation, internalQuery, mutation } from "../convex/_generated/server";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import {
  findRefundOrder,
  refundViewer,
  requireRefundParticipant,
} from "../convex/lib/refundIdentity";
import { withRefundUploads } from "../convex/lib/refundUploads";
import { enqueueMobileNotification, notifyRefundUpdate } from "../convex/mobileNotifications";
import {
  refundAlternativeValidator,
  refundDeclineReasonValidator,
  refundRequestReasonValidator,
  refundSupportDecisionValidator,
} from "../convex/schema";
import {
  mockRefundWorkflowEnabled,
  orderRefund,
  orderRefundRequest,
  refundTimeline,
  requireRefundWorkflow,
} from "./records";
import type { RefundRequest } from "./records";
import { refreshSellerRefundAction } from "./sellerActions";
import { createOrderRefund, refundSettlement } from "./settlement";
import { assignedSupportCase, openRefundSupportCase, refreshRefundCase } from "./supportCases";

const MAX_REFUND_EVIDENCE_FILES = 3;
const MAX_REFUND_EVIDENCE_BYTES = 1024 * 1024;
const SELLER_RESPONSE_MS = 48 * 60 * 60 * 1000;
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

  const order = await findRefundOrder(ctx, publicId);

  const request =
    user && order?.businessId && order[role === "buyer" ? "buyerId" : "sellerId"] === user._id
      ? await orderRefundRequest(ctx, order._id)
      : null;

  if (!order || !request) {
    throw new ConvexError("No tienes acceso a esta solicitud de reembolso");
  }

  return { order, request };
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

async function applyRequestDeadline(ctx: MutationCtx, request: RefundRequest, now: number) {
  if (request.status === "awaiting_seller" && sellerResponseDeadline(request) <= now) {
    const status = "support_review" as const;
    await ctx.db.patch("refundRequests", request._id, {
      status,
      supportCaseId: await openRefundSupportCase(ctx, request.orderId, now),
      escalationReason: "seller_deadline_elapsed",
      timeline: [...refundTimeline(request), { kind: "seller_deadline_elapsed", at: now }],
    });
    await refreshSellerRefundAction(ctx, request.orderId);
    await notifyRefundUpdate(
      ctx,
      request.orderId,
      "buyer",
      "request_outcome",
      "seller_deadline_elapsed",
    );

    return status;
  }

  if (
    request.status === "awaiting_buyer" &&
    request.buyerResponseDueAt !== undefined &&
    request.buyerResponseDueAt <= now
  ) {
    const status = "closed_without_confirmation" as const;
    await ctx.db.patch("refundRequests", request._id, {
      status,
      alternativeReminderDueAt: undefined,
      timeline: [
        ...refundTimeline(request),
        { kind: "alternative_closed_without_confirmation", at: now },
      ],
    });
    await refreshRefundCase(ctx, request.orderId);
    await notifyRefundUpdate(ctx, request.orderId, "both", "request_outcome", "alternative_closed");

    return status;
  }

  return null;
}

type RequestRefundResult = { requestId: Id<"refundRequests">; created: boolean };

async function requireBuyerRefundOrder(ctx: QueryCtx, publicId: string) {
  requireRefundWorkflow();
  const user = await refundViewer(ctx);

  const order = await findRefundOrder(ctx, publicId);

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

    return withRefundUploads(ctx.storage, evidence, async (ids) => {
      const result: RequestRefundResult = await ctx.runMutation(internal.orders.saveRefundRequest, {
        publicId,
        paymentId: intake.paymentId,
        reason: cleanReason,
        reasonCode,
        notes: cleanNotes,
        evidence: ids,
      });

      return { result, committed: result.created };
    });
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

    await refreshSellerRefundAction(ctx, order._id);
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

    const deadlineStatus = await applyRequestDeadline(ctx, request, now);

    if (deadlineStatus) {
      return { applied: false as const, status: deadlineStatus };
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
      await refreshSellerRefundAction(ctx, order._id);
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
      await refreshSellerRefundAction(ctx, order._id);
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
    await refreshSellerRefundAction(ctx, order._id);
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

    const deadlineStatus = await applyRequestDeadline(ctx, request, now);

    if (deadlineStatus) {
      return { applied: false as const, status: deadlineStatus };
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
    if (!mockRefundWorkflowEnabled()) {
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
      await applyRequestDeadline(ctx, request, now);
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
      await applyRequestDeadline(ctx, request, now);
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
      if (await applyRequestDeadline(ctx, request, now)) {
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

export async function linkSellerRefund(
  ctx: MutationCtx,
  { publicId, refundId, note }: { publicId: string; refundId: Id<"refunds">; note: string },
) {
  const { order, role } = await requireRefundParticipant(ctx, publicId);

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

  const deadlineStatus = await applyRequestDeadline(ctx, request, now);

  if (deadlineStatus) {
    return { applied: false, linked: false, status: deadlineStatus };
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
  await refreshSellerRefundAction(ctx, order._id);
  await notifyRefundUpdate(ctx, order._id, "buyer", "request_outcome", "seller_linked_refund");

  return { applied: true, linked: true, status: "support_review" as const };
}

const linkFields = { publicId: v.string(), refundId: v.id("refunds"), note: v.string() };

export const linkRefund = mutation({
  args: linkFields,
  handler: linkSellerRefund,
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

export const materializePriorCases = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!mockRefundWorkflowEnabled()) {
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
        .take(REFUND_DEADLINE_BATCH);

      needsContinuation ||= requests.length === REFUND_DEADLINE_BATCH;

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
