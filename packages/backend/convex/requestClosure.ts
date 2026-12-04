import { ConvexError, v } from "convex/values";

import { mutation } from "./_generated/server";
import { expiryFromMinutes } from "./lib/expiry";
import { makePublicId } from "./lib/identifiers";
import { finalizeClosureIfResolved, unresolvedPaymentIds } from "./lib/requestClosure";
import { isOrderPaid } from "./lib/stateMachines";
import { closeUnpublishedAttempts } from "./pey/mutations";
import { getOwner } from "./requestSplit";

/**
 * The requester stops collecting a split Request, even after a partial payment. In one
 * transaction: no new claim or attempt can start, and every QR that never got a Pey reference
 * (so no payer ever saw it) is closed so it can never be published. Attempts that were
 * published stay reconciling: a late payment still counts, and the Request only closes (and
 * freezes its totals) when none of them can settle. No timer ends that wait; only a payment
 * result or recorded provider closure does. Repeating the call changes nothing.
 */
export const stopCollecting = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const owner = await getOwner(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || order.sellerId !== owner._id) {
      throw new ConvexError("Orden no encontrada");
    }

    if (order.splitRole !== "parent") {
      throw new ConvexError("Solo un cobro dividido en partes se puede cerrar así");
    }

    if (isOrderPaid(order.status)) {
      throw new ConvexError("Este cobro ya está pagado");
    }

    if (!order.closure) {
      const now = Date.now();

      await ctx.db.patch(order._id, { closure: { requestedAt: now }, updatedAt: now });

      const shares = await ctx.db
        .query("requestShares")
        .withIndex("by_parent", (q) => q.eq("parentId", order._id))
        .collect();

      for (const share of shares) {
        const claim = share.claimId ? await ctx.db.get(share.claimId) : null;

        if (claim && claim.releasedAt === undefined) {
          await closeUnpublishedAttempts(ctx, claim.shareOrderId);
        }
      }

      await finalizeClosureIfResolved(ctx, order._id, now);
    }

    const stopped = await ctx.db.get(order._id);

    return {
      closed: stopped?.closure?.finalizedAt !== undefined,
      pendingPayments: stopped ? (await unresolvedPaymentIds(ctx, stopped)).length : 0,
    };
  },
});

/**
 * An explicitly new Request for what a closed one left unpaid, so the requester can enter
 * corrected shares (equal or custom) on it. The old link stays closed with its history. Only
 * once the closure is final: while a published attempt may still settle, the balance is not
 * known, so nothing is prefilled. Idempotent: asking again returns the same replacement.
 */
export const createReplacement = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const owner = await getOwner(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || order.sellerId !== owner._id || order.splitRole !== "parent") {
      throw new ConvexError("Orden no encontrada");
    }

    if (isOrderPaid(order.status)) {
      throw new ConvexError("Este cobro ya está pagado");
    }

    const closure = order.closure;

    if (!closure) {
      throw new ConvexError("Primero deja de cobrar este cobro");
    }

    if (closure.finalizedAt === undefined) {
      throw new ConvexError(
        "Aún estamos confirmando pagos pendientes. Cuando se resuelvan podrás crear un cobro nuevo por lo que falta.",
      );
    }

    if (closure.replacementOrderId) {
      const existing = await ctx.db.get(closure.replacementOrderId);

      if (existing) {
        return {
          orderId: existing._id,
          publicId: existing.publicId,
          amountCents: existing.totalCents,
        };
      }
    }

    const amountCents = closure.remainingCents ?? 0;

    if (amountCents <= 0) {
      throw new ConvexError("No queda saldo por cobrar");
    }

    const now = Date.now();
    const note = order.note;

    const orderId = await ctx.db.insert("orders", {
      publicId: makePublicId(),
      sellerId: order.sellerId,
      channel: "p2p",
      p2pKind: "request",
      status: "draft",
      expiresAt: expiryFromMinutes(undefined, now),
      replacesOrderId: order._id,
      items: [
        {
          name: note ?? "Cobro Cozi",
          unitPriceCents: amountCents,
          quantity: 1,
          totalCents: amountCents,
          note,
        },
      ],
      subtotalCents: amountCents,
      discountCents: 0,
      tipCents: 0,
      totalCents: amountCents,
      currency: "MXN",
      customer: {},
      note,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(order._id, {
      closure: { ...closure, replacementOrderId: orderId },
      updatedAt: now,
    });

    const created = await ctx.db.get(orderId);

    return { orderId, publicId: created?.publicId ?? "", amountCents };
  },
});
