import { getReceivingBankAccount } from "./lib/bankAccounts";
import { ConvexError, v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import {
  chargeDescription,
  guestCheckoutEnabled,
  guestCheckoutMock,
  guestPaymentView,
  isPublicObligation,
} from "./lib/guestCheckout";
import { phoneVerifier } from "./lib/requestSplit";
import { availableAmounts, splitProgress } from "./lib/splitProgress";
import { isOrderPaid } from "./lib/stateMachines";

import { findActivePayment, findUnresolvedPayment } from "./pey/queries";

/**
 * Only an unassigned personal Request is a guest checkout. Everything else (assigned to a
 * Handle, business orders, sends) is private, and looks the same as a missing order.
 */
async function loadGuestOrder(ctx: QueryCtx, publicId: string) {
  const order = await ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  // A split Request's shares are claimed through a verified session, never via their own link.
  return order && isPublicObligation(order) && order.splitRole !== "share" ? order : null;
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
  args: { publicId: v.string(), displayNow: v.number() },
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

    // This clock only changes the view. Issuance and settlement use server time.
    const now = args.displayNow;
    const status = effectiveOrderStatus(order.status, orderDeadline(order), now);
    const settled = isOrderPaid(status);
    // The requester's verified personal account; business accounts never receive a public link.
    const bankAccount = settled ? null : await getReceivingBankAccount(ctx.db, order.sellerId);
    const live = guestCheckoutEnabled();
    const progress = order.splitRole === "parent" ? await splitProgress(ctx, order, now) : null;

    const closure = order.closure;

    const state = settled
      ? ("paid" as const)
      : status === "cancelled" || closure
        ? ("closed" as const)
        : status === "expired"
          ? ("expired" as const)
          : bankAccount && !order.settlementException
            ? ("open" as const)
            : ("unavailable" as const);

    // Only a QR that is still payable, in this checkout's window, is shown. Owner pushes,
    // lapsed QRs and anything held back by the live gate are never a guest QR.
    const active =
      state === "open" && live && !progress
        ? await findActivePayment(ctx.db, order._id, now)
        : null;

    // An earlier attempt that may still settle, even if its timer lapsed or the Request has
    // since closed. The guest sees it as unresolved and non-payable; late settlement still counts.
    const pending =
      settled || progress ? null : await findUnresolvedPayment(ctx.db, order._id, now);

    return {
      publicId: order.publicId,
      isBillSplitRequest: order.billSplitSourceOrderId ? (true as const) : undefined,
      requester: { name: requester.displayName, handle: handle.handle },
      note: order.note ?? null,
      totalCents: order.totalCents,
      confirmedCents: progress ? progress.confirmedCents : settled ? order.totalCents : 0,
      outstandingCents: progress ? progress.outstandingCents : settled ? 0 : order.totalCents,
      // Shares as amounts only, before any phone is asked for. Reserved and confirming shares
      // are counted apart from confirmed money, and nothing says who holds them.
      split: progress
        ? {
            groupSize: progress.groupSize,
            // Sent back with the claim, so a choice made under older terms charges nothing.
            version: order.splitVersion ?? 0,
            amounts: availableAmounts(progress),
            confirmedCount: progress.confirmedCount,
            reservedCount: progress.reservedCount,
            verification: phoneVerifier() !== null,
          }
        : null,
      // A stopped Request: `final` only once nothing can settle any more. Before that the guest
      // is told we are confirming payments already in progress, never that it is over.
      closure:
        closure && !settled
          ? {
              final: closure.finalizedAt !== undefined,
              confirmedCount: progress?.confirmedCount ?? 0,
              groupSize: progress?.groupSize ?? 0,
            }
          : null,
      state,
      live,
      mock: guestCheckoutMock(),
      reference: chargeDescription(order, null),
      ...guestPaymentView(active, pending),
    };
  },
});

/** Context for a guest charge. The guest is anonymous, so the order itself is the access proof. */
export const getChargeContext = internalQuery({
  args: { publicId: v.string(), expectedAmountCents: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const order = await loadGuestOrder(ctx, args.publicId);

    if (!order) {
      throw new ConvexError("No encontramos este cobro");
    }

    // No whole-total charge exists for a split Request: only claimed shares are payable.
    if (order.splitRole) {
      throw new ConvexError("Este cobro se paga por partes");
    }

    const status = effectiveOrderStatus(order.status, orderDeadline(order), Date.now());

    if (isOrderPaid(status)) {
      throw new ConvexError("Este cobro ya está pagado");
    }

    if (status === "cancelled" || status === "expired" || order.settlementException) {
      throw new ConvexError("Este cobro ya no está disponible");
    }

    if (
      (args.expectedAmountCents !== undefined || order.requestTotalEdited) &&
      args.expectedAmountCents !== order.totalCents
    ) {
      throw new ConvexError("Cambió el monto del cobro. Revisa el total antes de pagar.");
    }

    const bankAccount = await getReceivingBankAccount(ctx.db, order.sellerId);

    if (!bankAccount) {
      throw new ConvexError("Este cobro aún no puede recibir pagos");
    }

    // A previous attempt that may still settle is resolved at issuance (`beginPayment`), where
    // it is atomic with creating the new one. Nothing here releases it.
    return { order, business: null, bankAccount };
  },
});

export const getRefreshTarget = internalQuery({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const order = await loadGuestOrder(ctx, args.publicId);

    if (!order) {
      return null;
    }

    // The attempt that may still settle is the one to ask Pey about, not merely the newest.
    return (
      (await findUnresolvedPayment(ctx.db, order._id, Date.now())) ??
      (order.paymentId ? await ctx.db.get(order.paymentId) : null) ??
      (await latestPayment(ctx, order))
    );
  },
});
