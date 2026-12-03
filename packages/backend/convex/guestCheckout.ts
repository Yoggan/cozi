import { ConvexError, v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import {
  chargeDescription,
  guestCheckoutEnabled,
  guestCheckoutMock,
  guestPushEnabled,
  isPublicObligation,
} from "./lib/guestCheckout";
import { phoneVerifier } from "./lib/requestSplit";
import { availableAmounts, splitProgress } from "./lib/splitProgress";
import { isOrderPaid } from "./lib/stateMachines";

import { findActivePayment, findUnresolvedPayment, getReceivingBankAccount } from "./pey/queries";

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

    const now = Date.now();
    const status = effectiveOrderStatus(order.status, orderDeadline(order), now);
    const settled = isOrderPaid(status);
    // The requester's verified personal account; business accounts never receive a public link.
    const bankAccount = settled ? null : await getReceivingBankAccount(ctx, order, null);
    const live = guestCheckoutEnabled();
    const progress = order.splitRole === "parent" ? await splitProgress(ctx, order) : null;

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

    const shown =
      active?.method === "codi_qr" && active.qrString
        ? { ...active, qrString: active.qrString }
        : null;

    // The guest's own bank notification, while its window is open. Only the explicit stub
    // serves one; an owner push is never shown as the guest's.
    const shownPush =
      active?.method === "codi_push" && active.guestNotification && guestPushEnabled()
        ? { confirming: active.status === "processing", expiresAt: active.expiresAt ?? null }
        : null;

    // An earlier attempt that may still settle, even if its timer lapsed or the Request has
    // since closed. The guest sees it as unresolved and non-payable; late settlement still counts.
    const pending =
      settled || progress ? null : await findUnresolvedPayment(ctx.db, order._id, now);

    const unresolved = pending !== null && pending._id !== shown?._id && !shownPush;

    const attempt = shown
      ? {
          // "processing" means the provider saw the payment but has not settled it yet.
          confirming: shown.status === "processing",
          qrString: shown.qrString,
          expiresAt: shown.expiresAt ?? null,
        }
      : null;

    return {
      publicId: order.publicId,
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
      unresolved,
      // What is out there, so the guest is told to approve a notification or use a QR.
      unresolvedMethod: unresolved ? (pending?.method ?? null) : null,
      pushAvailable: guestPushEnabled(),
      reference: chargeDescription(order, null),
      attempt,
      push: shownPush,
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

    const bankAccount = await getReceivingBankAccount(ctx, order, null);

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
      (await latestPayment(ctx, order))
    );
  },
});
