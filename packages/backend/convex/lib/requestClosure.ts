import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { neverIssued } from "./shareRelease";
import { splitProgress } from "./splitProgress";
import { isOrderPaid } from "./stateMachines";

/**
 * Payments of one claimed share that may still settle. Only the provider can close a published
 * attempt: a lapsed timer, an expired-looking QR, an empty lookup or a failed/expired report
 * prove nothing, so none of them ends the wait. A QR that never got a Pey reference was never
 * shown to anyone, and a payment the provider is recorded to have closed cannot settle.
 */
export async function unresolvedSharePayments(
  ctx: QueryCtx,
  claim: Doc<"requestClaims">,
  shareOrder: Doc<"orders">,
) {
  // A paid share is counted, and a released one was already proven closed (its money is a
  // support exception, never part of the totals).
  if (claim.releasedAt !== undefined || isOrderPaid(shareOrder.status)) {
    return [];
  }

  const closed = new Set(claim.providerClosedPaymentIds ?? []);

  const payments = await ctx.db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", shareOrder._id))
    .collect();

  return payments.filter(
    (payment) =>
      (payment.status === "pending" ||
        payment.status === "processing" ||
        payment.status === "failed" ||
        payment.status === "expired") &&
      !closed.has(payment._id) &&
      !neverIssued(payment),
  );
}

/** Every payment across the Request's shares that may still settle. */
export async function unresolvedPaymentIds(ctx: QueryCtx, parent: Doc<"orders">) {
  const shares = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", parent._id))
    .collect();

  const ids: Array<Id<"payments">> = [];

  for (const share of shares) {
    const claim = share.claimId ? await ctx.db.get(share.claimId) : null;
    const shareOrder = claim ? await ctx.db.get(claim.shareOrderId) : null;

    if (claim && shareOrder) {
      ids.push(...(await unresolvedSharePayments(ctx, claim, shareOrder)).map((p) => p._id));
    }
  }

  return ids;
}

/**
 * Closes a stopped Request once nothing can settle any more: freezes the exact confirmed totals
 * (late settlements that arrived during the wait are already counted) and the balance a
 * replacement starts from. Idempotent, and a no-op while any attempt is unresolved, while the
 * Request was not stopped, or when it ended up fully paid. Never uses a clock to decide.
 */
export async function finalizeClosureIfResolved(
  ctx: MutationCtx,
  parentId: Id<"orders">,
  now = Date.now(),
) {
  const parent = await ctx.db.get(parentId);

  if (!parent?.closure || parent.closure.finalizedAt !== undefined || isOrderPaid(parent.status)) {
    return false;
  }

  if ((await unresolvedPaymentIds(ctx, parent)).length > 0) {
    return false;
  }

  const progress = await splitProgress(ctx, parent, now);

  await ctx.db.patch(parent._id, {
    // The stored status becomes the existing closed one; paid shares and their payments are untouched.
    status: "cancelled",
    cancelledAt: now,
    closure: {
      ...parent.closure,
      finalizedAt: now,
      confirmedCents: progress.confirmedCents,
      confirmedCount: progress.confirmedCount,
      shareCount: progress.groupSize,
      remainingCents: progress.outstandingCents,
    },
    updatedAt: now,
  });

  return true;
}

/**
 * A share that no longer counts toward its Request: its claim was released, or the requester
 * stopped collecting and the closure already froze the totals. Money arriving for one is a
 * support exception. During the wait before finalization a settlement still counts.
 */
export async function isReleasedShare(ctx: MutationCtx, order: Doc<"orders"> | null) {
  if (order?.splitRole !== "share") {
    return false;
  }

  const claim = await ctx.db
    .query("requestClaims")
    .withIndex("by_share_order", (q) => q.eq("shareOrderId", order._id))
    .unique();

  if (claim?.releasedAt !== undefined) {
    return true;
  }

  const parent = order.splitParentId ? await ctx.db.get(order.splitParentId) : null;

  return parent?.closure?.finalizedAt !== undefined;
}

async function reconcileRequestSplit(ctx: MutationCtx, parentId: Id<"orders">, paidAt: number) {
  const parent = await ctx.db.get(parentId);

  if (!parent || isOrderPaid(parent.status)) {
    return;
  }

  const shares = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", parentId))
    .collect();

  let paidCents = 0;

  for (const share of shares) {
    const claim = share.claimId ? await ctx.db.get(share.claimId) : null;
    const order = claim ? await ctx.db.get(claim.shareOrderId) : null;

    if (order && isOrderPaid(order.status)) {
      paidCents += order.totalCents;
    }
  }

  if (paidCents >= parent.totalCents) {
    await ctx.db.patch(parent._id, { status: "paid", paidAt, updatedAt: Date.now() });
  }
}

/** Applies the confirmed share to its parent, then advances any pending closure. */
export async function settleRequestShare(
  ctx: MutationCtx,
  parentId: Id<"orders">,
  paidAt: number,
  now: number,
) {
  await reconcileRequestSplit(ctx, parentId, paidAt);
  await finalizeClosureIfResolved(ctx, parentId, now);
}
