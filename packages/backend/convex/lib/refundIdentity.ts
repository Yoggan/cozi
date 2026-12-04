import { ConvexError } from "convex/values";
import type { UserIdentity } from "convex/server";

import { env } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import { requireRefundWorkflow } from "../../refundWorkflow/records";

export function coziAuthUserId(identity: UserIdentity | null) {
  const issuer = env.CONVEX_SITE_URL;

  if (!issuer || !identity || identity.issuer !== issuer) {
    return null;
  }

  return identity.tokenIdentifier === `${issuer}|${identity.subject}` ? identity.subject : null;
}

export async function refundViewer(ctx: QueryCtx) {
  const authUserId = coziAuthUserId(await ctx.auth.getUserIdentity());

  return authUserId
    ? ctx.db
        .query("users")
        .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
        .unique()
    : null;
}

export function findRefundOrder(ctx: QueryCtx, publicId: string) {
  return ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
}

export async function requireRefundParticipant(ctx: QueryCtx, publicId: string) {
  requireRefundWorkflow();
  const [order, viewer] = await Promise.all([findRefundOrder(ctx, publicId), refundViewer(ctx)]);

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
