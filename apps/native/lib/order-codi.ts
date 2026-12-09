import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import type { CodiPresentation } from "@cozi/backend/convex/lib/codiPresentation";
import { codiPresentationDeadline } from "@cozi/backend/convex/lib/codiPresentationDeadline";
import type { OrderStatus, PaymentMethod, PaymentStatus } from "@cozi/backend/convex/schema";

type OrderCodiResponse = {
  codi?: CodiPresentation;
  status: OrderStatus;
  expiresAt: number;
  canRenew: boolean;
  unresolvedPaymentId?: Id<"payments"> | null;
  lastAttemptStatus?: "failed" | "expired" | null;
  payment: {
    paymentId: Id<"payments">;
    status: PaymentStatus;
    method: PaymentMethod;
    qrString: string | null;
    qrImageUrl: string | null;
    expiresAt: number | null;
  } | null;
};

/** Compatibility for native builds that connect to a backend from before the projection. */
export function orderCodi(order: OrderCodiResponse, canRenewForRole: boolean): CodiPresentation {
  if (order.codi) {
    return order.codi;
  }

  const { payment, status, unresolvedPaymentId } = order;
  const open = status === "draft" || status === "awaiting_payment";

  if (open && payment && (payment.status === "pending" || payment.status === "processing")) {
    return {
      kind: "active",
      paymentId: payment.paymentId,
      method: payment.method,
      processing: payment.status === "processing",
      expiresAt: codiPresentationDeadline(payment.expiresAt, order.expiresAt),
      qrString: payment.qrString,
      qrImageUrl: payment.qrImageUrl,
    };
  }

  if (unresolvedPaymentId && (open || status === "expired")) {
    return { kind: "confirming", paymentId: unresolvedPaymentId };
  }

  if (open || (status === "expired" && order.canRenew && canRenewForRole)) {
    return {
      kind: "charge",
      renew: status === "expired",
      previous: order.lastAttemptStatus ?? null,
    };
  }

  return { kind: "closed" };
}
