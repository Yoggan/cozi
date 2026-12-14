import type { Doc, Id } from "../_generated/dataModel";
import { legacyQrImageUrl } from "../pey/qrCompatibility";
import { codiPresentationDeadline } from "./codiPresentationDeadline";
import type { OrderStatus, PaymentMethod } from "../schema";
import { isOrderOpen } from "./stateMachines";

export type CodiPresentation =
  | { kind: "closed" }
  | { kind: "confirming"; paymentId: Id<"payments"> }
  | { kind: "charge"; renew: boolean; previous: "failed" | "expired" | null }
  | {
      kind: "active";
      paymentId: Id<"payments">;
      method: PaymentMethod;
      processing: boolean;
      expiresAt: number | null;
      qrString: string | null;
      qrImageUrl: string | null;
    };

export function codiPresentation(
  status: OrderStatus,
  deadline: number,
  payment: Doc<"payments"> | null,
  latest: Doc<"payments"> | null,
  unresolved: Doc<"payments"> | null,
  canRenew: boolean,
  supportsQrString: boolean | undefined,
): CodiPresentation {
  if (
    isOrderOpen(status) &&
    payment &&
    (payment.status === "pending" || payment.status === "processing")
  ) {
    return {
      kind: "active",
      paymentId: payment._id,
      method: payment.method,
      processing: payment.status === "processing",
      expiresAt: codiPresentationDeadline(payment.expiresAt, deadline),
      qrString: payment.qrString ?? null,
      qrImageUrl: legacyQrImageUrl(payment, supportsQrString) ?? null,
    };
  }

  // Whatever the order status: a cancelled public Request can still be paid late.
  if (unresolved) {
    return { kind: "confirming", paymentId: unresolved._id };
  }

  if (isOrderOpen(status) || (status === "expired" && canRenew)) {
    const previous =
      latest?.status === "failed" || latest?.status === "expired" ? latest.status : null;

    return { kind: "charge", renew: status === "expired", previous };
  }

  return { kind: "closed" };
}
