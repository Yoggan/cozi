import { ConvexError, v } from "convex/values";

import { query } from "../convex/_generated/server";
import type { MutationCtx, QueryCtx } from "../convex/_generated/server";
import type { Id } from "../convex/_generated/dataModel";
import { coziAuthUserId, findRefundOrder, refundViewer } from "../convex/lib/refundIdentity";
import {
  mockRefundWorkflowEnabled,
  orderRefund,
  orderRefundRequest,
  orderRefundSupportCase,
  requireRefundWorkflow,
} from "./records";
import { refreshSellerRefundAction } from "./sellerActions";

function findRefundReviewer(ctx: QueryCtx, tokenIdentifier: string) {
  return ctx.db
    .query("refundSupportReviewers")
    .withIndex("by_tokenIdentifier", (q) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
}

export async function requireRefundReviewer(ctx: QueryCtx) {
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
    const identity = mockRefundWorkflowEnabled() ? await ctx.auth.getUserIdentity() : null;

    const canReview =
      identity !== null && Boolean(await findRefundReviewer(ctx, identity.tokenIdentifier));

    return {
      enabled: canReview || coziAuthUserId(identity) !== null,
      canReview,
    };
  },
});

export async function supportCaseForOrder(ctx: QueryCtx, publicId: string) {
  const reviewer = await requireRefundReviewer(ctx);
  const [order, viewer] = await Promise.all([findRefundOrder(ctx, publicId), refundViewer(ctx)]);

  if (viewer && order && (viewer._id === order.buyerId || viewer._id === order.sellerId)) {
    throw new ConvexError("No puedes revisar un reembolso en el que participas");
  }

  const supportCase = order && (await orderRefundSupportCase(ctx, order._id));

  return order && supportCase ? { order, reviewer, supportCase } : null;
}

export async function assignedSupportCase(ctx: QueryCtx, publicId: string) {
  const details = await supportCaseForOrder(ctx, publicId);

  if (!details || details.supportCase.assignedReviewerId !== details.reviewer._id) {
    throw new ConvexError("El caso debe estar asignado a tu cuenta");
  }

  return details;
}

export async function openRefundSupportCase(ctx: MutationCtx, orderId: Id<"orders">, now: number) {
  const existing = await orderRefundSupportCase(ctx, orderId);

  if (existing) {
    if (!existing.open) {
      await ctx.db.patch("refundSupportCases", existing._id, { open: true });

      if (existing.sellerEvidenceRequestedAt !== undefined) {
        await refreshSellerRefundAction(ctx, orderId);
      }
    }

    return existing._id;
  }

  return ctx.db.insert("refundSupportCases", { orderId, open: true, createdAt: now });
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

    if (supportCase.sellerEvidenceRequestedAt !== undefined) {
      await refreshSellerRefundAction(ctx, orderId);
    }
  }
}
