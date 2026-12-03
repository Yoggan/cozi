import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { isMockMode } from "../pey/client";

/** The two checks every public-link opt-in rests on: a personal Request with no assigned payer. */
export function isShareableRequest(
  order: Pick<Doc<"orders">, "channel" | "p2pKind" | "buyerId" | "businessId">,
): boolean {
  return (
    order.channel === "p2p" && order.p2pKind === "request" && !order.buyerId && !order.businessId
  );
}

/**
 * A personal Request whose owner opted in to a public link: whoever holds it can pay it.
 * Unassigned Requests that never opted in (all legacy ones) are not public and keep the
 * ordinary owner semantics. The opt-in is one-way, so its safeguards never switch off.
 */
export function isPublicObligation(
  order: Pick<Doc<"orders">, "channel" | "p2pKind" | "buyerId" | "businessId" | "publicCheckout">,
): boolean {
  return order.publicCheckout === true && isShareableRequest(order);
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

/** Explicit development stub: `PEY_MODE=mock`. A missing API key is a misconfiguration, not a mock. */
export function guestCheckoutMock(): boolean {
  return process.env.PEY_MODE?.trim().toLowerCase() === "mock";
}

/**
 * Guest charges are served only by the explicit stub or, once the pilot enables the flag,
 * by a real Pey client. The flag never turns an unconfigured provider into a mock.
 */
export function guestCheckoutEnabled(): boolean {
  return (
    guestCheckoutMock() ||
    (!isMockMode() && env.COZI_GUEST_CHECKOUT_LIVE?.trim().toLowerCase() === "true")
  );
}

/**
 * A provider failed/expired report (undocumented for CoDi) or a lapsed clock is not proof a
 * QR or push can no longer be paid: only a confirmed payment moves a public obligation.
 */
export function holdsPublicAttemptOpen(
  order: Parameters<typeof isPublicObligation>[0] | null,
  status: string,
): boolean {
  return Boolean(
    order && isPublicObligation(order) && (status === "failed" || status === "expired"),
  );
}
