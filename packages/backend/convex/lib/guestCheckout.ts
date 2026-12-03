import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { isMockMode } from "../pey/client";

/** An unassigned personal Request: whoever holds its public link can pay it. */
export function isPublicObligation(
  order: Pick<Doc<"orders">, "channel" | "p2pKind" | "buyerId" | "businessId">,
): boolean {
  return (
    order.channel === "p2p" && order.p2pKind === "request" && !order.buyerId && !order.businessId
  );
}

export const UNRESOLVED_ATTEMPT_MESSAGE =
  "Hay un pago anterior por confirmar. No se puede generar otro cobro hasta que se resuelva.";

/** Bank-facing reference the payer sees in their bank app (also the Pey charge description). */
export function chargeDescription(
  order: { publicId: string },
  business: { name: string } | null,
): string {
  const reference = order.publicId.slice(0, 8).toUpperCase();

  return business ? `${business.name} · ${reference}` : `Cozi P2P · ${reference}`;
}

/**
 * Guest charges stay off against the real provider until the pilot validates attempt
 * finality with real banks. The provider stub (mock mode) is always allowed.
 */
export function guestCheckoutLive(): boolean {
  return isMockMode() || env.COZI_GUEST_CHECKOUT_LIVE?.trim().toLowerCase() === "true";
}
