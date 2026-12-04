import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isPublicObligation } from "./guestCheckout";
import { releaseEvidence } from "./shareRelease";
import { isOrderPaid } from "./stateMachines";

// "closed": the requester stopped collecting, so this share is no longer offered or awaited.
type ShareStatus = "available" | "reserved" | "confirming" | "paid" | "closed";

/** A split Request that is reachable from its public link. */
export async function loadSplitParent(ctx: QueryCtx, publicId: string) {
  const order = await ctx.db
    .query("orders")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();

  return order && order.splitRole === "parent" && isPublicObligation(order) ? order : null;
}

/**
 * Aggregate view of a split. Confirmed money counts only provider-confirmed shares;
 * reserved and confirming shares are reported separately. Never says who claimed what.
 * A claim with affirmative release evidence shows as available: the next claim releases it.
 */
export async function splitProgress(ctx: QueryCtx, parent: Doc<"orders">, now: number) {
  const shares = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", parent._id))
    .collect();

  const rows = await Promise.all(
    shares.map(async (share) => {
      let status: ShareStatus = "available";

      if (share.claimId) {
        const claim = await ctx.db.get(share.claimId);
        const order = claim ? await ctx.db.get(claim.shareOrderId) : null;

        if (order && isOrderPaid(order.status)) {
          status = "paid";
        } else if (claim && order && (await releaseEvidence(ctx.db, claim, order, now))) {
          status = "available";
        } else {
          const latest = order
            ? await ctx.db
                .query("payments")
                .withIndex("by_order", (q) => q.eq("orderId", order._id))
                .order("desc")
                .first()
            : null;

          status = latest?.status === "processing" ? "confirming" : "reserved";
        }
      }

      // Once stopped, nothing unclaimed is offered, and after finalization nothing is awaited.
      // A claim still in flight keeps showing as reserved or confirming until it resolves.
      if (
        parent.closure &&
        status !== "paid" &&
        (parent.closure.finalizedAt !== undefined || !share.claimId)
      ) {
        status = "closed";
      }

      return { amountCents: share.amountCents, status };
    }),
  );

  const paid = rows.filter((row) => row.status === "paid");
  const confirmedCents = paid.reduce((sum, row) => sum + row.amountCents, 0);

  return {
    groupSize: rows.length,
    hasClaim: shares.some((share) => share.claimId !== undefined),
    shares: rows,
    confirmedCents,
    confirmedCount: paid.length,
    reservedCount: rows.filter((row) => row.status === "reserved" || row.status === "confirming")
      .length,
    outstandingCents: parent.totalCents - confirmedCents,
  };
}

/** Available amounts for a guest, grouped: same-amount shares are interchangeable. */
export function availableAmounts(progress: Awaited<ReturnType<typeof splitProgress>>) {
  const counts = new Map<number, number>();

  for (const share of progress.shares) {
    if (share.status === "available") {
      counts.set(share.amountCents, (counts.get(share.amountCents) ?? 0) + 1);
    }
  }

  return [...counts]
    .map(([amountCents, available]) => ({ amountCents, available }))
    .sort((a, b) => b.amountCents - a.amountCents);
}

/** The guest's own claim, found by its device session. Scoped to one Request. */
export async function loadSession(ctx: QueryCtx, publicId: string, token: string) {
  const session = await ctx.db
    .query("requestSessions")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();

  const claim = session ? await ctx.db.get(session.claimId) : null;
  const parent = claim ? await ctx.db.get(claim.parentId) : null;

  // A released claim no longer holds a share: its sessions read nothing and open no payment.
  if (!claim || claim.releasedAt !== undefined || !parent || parent.publicId !== publicId) {
    return null;
  }

  const shareOrder = await ctx.db.get(claim.shareOrderId);

  return shareOrder ? { claim, parent, shareOrder } : null;
}
