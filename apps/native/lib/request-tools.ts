import type { OrderStatus } from "@cozi/backend/convex/schema";

type Request = {
  p2pKind: "send" | "request" | null;
  direction: "in" | "out";
  status: OrderStatus;
  expiresAt: number;
  customer: { handle?: string };
};

/** Display only: the requester can share or split an open Request with no assigned payer. */
export function canShareRequest(order: Request, now: number) {
  // The query result is cached, so its status alone can outlive the deadline. 0 never expires.
  const expired = order.expiresAt > 0 && order.expiresAt <= now;

  return (
    order.p2pKind === "request" &&
    order.direction === "in" &&
    !order.customer.handle &&
    (order.status === "draft" || order.status === "awaiting_payment") &&
    !expired
  );
}
