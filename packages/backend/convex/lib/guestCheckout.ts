import { env } from "../_generated/server";
import { isMockMode } from "../pey/client";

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
