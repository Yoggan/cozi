import type { Doc } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { isOrderPaid } from "./stateMachines";

/**
 * How long a claim must be untouched before it counts as abandoned. A policy for when to look,
 * never evidence on its own: a share is only released when the payments say it cannot settle.
 */
export const SHARE_ABANDONED_MS = 30 * 60 * 1000;

export type ReleaseEvidence = "never_issued" | "provider_closed";

/**
 * A CoDi QR that never got a Pey reference: no payer ever saw its code, and a closed attempt
 * cannot be published later. Anything published stays unresolved, whatever its local status or
 * timer says; only recorded provider closure can end that.
 */
export function neverIssued(payment: Doc<"payments">) {
  return (
    payment.method === "codi_qr" &&
    !payment.peyReference &&
    (payment.status === "pending" || payment.status === "failed" || payment.status === "expired")
  );
}

/**
 * Affirmative evidence that a claimed, unpaid share can no longer settle, or `null` while that
 * is uncertain (the share then stays unavailable).
 *
 * - `never_issued`: every attempt is a CoDi QR with no Pey reference, so no payer ever saw a
 *   code, and none is still being issued. `attachProvider` ignores a closed attempt.
 * - `provider_closed`: every published attempt has recorded provider proof of closure. Nothing
 *   records that for real CoDi QRs yet (Pey documents no failed/expired report for them), so
 *   only the mock-mode simulation can.
 *
 * Never evidence: a lapsed local QR or order deadline, a failed/expired webhook, an empty
 * lookup, or elapsed time alone.
 */
export async function releaseEvidence(
  db: DatabaseReader,
  claim: Doc<"requestClaims">,
  shareOrder: Doc<"orders">,
  now: number,
): Promise<ReleaseEvidence | null> {
  if (claim.releasedAt !== undefined || isOrderPaid(shareOrder.status)) {
    return null;
  }

  if (shareOrder.settlementException) {
    return null;
  }

  const payments = await db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", shareOrder._id))
    .collect();

  const proven = new Set(claim.providerClosedPaymentIds ?? []);
  let provenCount = 0;
  let lastActivity = claim.createdAt;

  for (const payment of payments) {
    lastActivity = Math.max(lastActivity, payment.createdAt, payment.updatedAt);

    if (proven.has(payment._id)) {
      provenCount += 1;
      continue;
    }

    if (!neverIssued(payment)) {
      return null;
    }
  }

  if (provenCount > 0) {
    return "provider_closed";
  }

  return now - lastActivity >= SHARE_ABANDONED_MS ? "never_issued" : null;
}
