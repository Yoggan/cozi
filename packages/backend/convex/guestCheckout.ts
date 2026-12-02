import { ConvexError, v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import { chargeDescription, guestCheckoutLive } from "./lib/guestCheckout";
import { isOrderPaid } from "./lib/stateMachines";
import { getReceivingBankAccount } from "./pey/queries";

/**
 * Only an unassigned personal Request is a guest checkout. Everything else (assigned to a
 * Handle, business orders, sends) is private, and looks the same as a missing order.
 */
async function loadGuestOrder(ctx: QueryCtx, publicId: string) {
  const order = await ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  if (
    !order ||
    order.channel !== "p2p" ||
    order.p2pKind !== "request" ||
    order.buyerId ||
    order.businessId
  ) {
    return null;
  }

  return order;
}

async function latestPayment(ctx: QueryCtx, order: Doc<"orders">) {
  return await ctx.db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", order._id))
    .order("desc")
    .first();
}

/** Safe, aggregate view of a shareable Request. Reading it never creates an attempt. */
export const getCheckout = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const order = await loadGuestOrder(ctx, args.publicId);

    if (!order) {
      return null;
    }

    const requester = await ctx.db.get(order.sellerId);

    const handle = await ctx.db
      .query("handles")
      .withIndex("by_user", (q) => q.eq("userId", order.sellerId))
      .first();

    if (!requester || !handle) {
      return null;
    }

    const status = effectiveOrderStatus(order.status, orderDeadline(order), Date.now());
    const settled = isOrderPaid(status);
    const bankAccount = settled ? null : await getReceivingBankAccount(ctx, order, null);
    const payment = await latestPayment(ctx, order);

    const state = settled
      ? ("paid" as const)
      : status === "cancelled"
        ? ("closed" as const)
        : status === "expired"
          ? ("expired" as const)
          : bankAccount && !order.settlementException
            ? ("open" as const)
            : ("unavailable" as const);

    const attempt =
      state === "open" && (payment?.status === "pending" || payment?.status === "processing")
        ? {
            // "processing" means the provider saw the payment but has not settled it yet.
            confirming: payment.status === "processing",
            qrString: payment.method === "codi_qr" ? (payment.qrString ?? null) : null,
            expiresAt: payment.expiresAt ?? null,
          }
        : null;

    return {
      publicId: order.publicId,
      requester: { name: requester.displayName, handle: handle.handle },
      note: order.note ?? null,
      totalCents: order.totalCents,
      confirmedCents: settled ? order.totalCents : 0,
      outstandingCents: settled ? 0 : order.totalCents,
      state,
      live: guestCheckoutLive(),
      reference: chargeDescription(order, null),
      attempt,
    };
  },
});

/** Context for a guest charge. The guest is anonymous, so the order itself is the access proof. */
export const getChargeContext = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const order = await loadGuestOrder(ctx, args.publicId);

    if (!order) {
      throw new ConvexError("No encontramos este cobro");
    }

    const status = effectiveOrderStatus(order.status, orderDeadline(order), Date.now());

    if (isOrderPaid(status)) {
      throw new ConvexError("Este cobro ya está pagado");
    }

    if (status === "cancelled" || status === "expired" || order.settlementException) {
      throw new ConvexError("Este cobro ya no está disponible");
    }

    const bankAccount = await getReceivingBankAccount(ctx, order, null);

    if (!bankAccount) {
      throw new ConvexError("Este cobro aún no puede recibir pagos");
    }

    const payment = await latestPayment(ctx, order);

    // A QR the provider has not closed may still settle even after its local window lapsed.
    const lapsedAttempt =
      payment &&
      (payment.status === "pending" || payment.status === "processing") &&
      payment.expiresAt !== undefined &&
      payment.expiresAt <= Date.now()
        ? payment
        : null;

    return { order, business: null, bankAccount, lapsedAttempt };
  },
});

export const getRefreshTarget = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const order = await loadGuestOrder(ctx, args.publicId);

    return order ? await latestPayment(ctx, order) : null;
  },
});
