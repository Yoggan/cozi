import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { internalMutation } from "../convex/_generated/server";
import type { MutationCtx } from "../convex/_generated/server";
import { isOrderPaid } from "../convex/lib/stateMachines";
import { readOrderRefundRecords, sellerRefundActionNeeded } from "./records";

async function updateSellerRefundAction(ctx: MutationCtx, order: Doc<"orders">) {
  const needed =
    isOrderPaid(order.status) &&
    sellerRefundActionNeeded(await readOrderRefundRecords(ctx, order._id));

  if (order.refundActionNeeded !== needed) {
    await ctx.db.patch("orders", order._id, { refundActionNeeded: needed });
  }
}

export async function refreshSellerRefundAction(ctx: MutationCtx, orderId: Id<"orders">) {
  const order = await ctx.db.get("orders", orderId);

  if (order?.businessId) {
    await updateSellerRefundAction(ctx, order);
  }
}

const BACKFILL_BATCH_SIZE = 100;
const BACKFILL_READ_RESERVE = 8 * 1024 * 1024;

export const backfillSellerActions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const orders = ctx.db
      .query("orders")
      .withIndex("by_refundActionNeeded_and_businessId_and_status_and_createdAt", (q) =>
        q.eq("refundActionNeeded", undefined).gt("businessId", undefined),
      );

    let processed = 0;

    for await (const order of orders) {
      await updateSellerRefundAction(ctx, order);
      processed += 1;
      const { bytesRead } = await ctx.meta.getTransactionMetrics();

      if (processed >= BACKFILL_BATCH_SIZE || bytesRead.remaining <= BACKFILL_READ_RESERVE) {
        await ctx.scheduler.runAfter(0, internal.refunds.backfillSellerActions, {});

        return;
      }
    }
  },
});
