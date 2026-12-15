import type { Doc } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { isExplicitMockMode, isMockMode } from "../pey/client";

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
  return isExplicitMockMode();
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
 * Guest CoDi bank notifications (#60) stay fail-closed: only the explicit `PEY_MODE=mock` stub
 * serves them. No flag turns them on against the real provider; that needs real-bank
 * delivery, approval, expiry and settlement validated first, so a lone env var cannot do it.
 */
export function guestPushEnabled(): boolean {
  return guestCheckoutMock();
}

export const PUSH_UNAVAILABLE_MESSAGE =
  "Las notificaciones de tu banco aún no están disponibles. Usa el código QR.";

/**
 * A public Request allows one payable attempt, and nothing proves an earlier QR can no longer
 * be paid, so a guest cannot switch to a notification: a second charge could be paid twice.
 */
export const QR_ALREADY_ISSUED_MESSAGE =
  "Ya generamos un código QR para este cobro. No enviamos una notificación para no cobrarte dos veces: usa ese código o espera su confirmación.";

/**
 * A provider failed/expired report (undocumented for CoDi) or a lapsed clock is not proof a
 * QR or push can no longer be paid: only a confirmed payment moves a public obligation.
 */
export function holdsPublicAttemptOpen(
  order: (Parameters<typeof isPublicObligation>[0] & { scanPayment?: boolean }) | null,
  status: string,
): boolean {
  return Boolean(
    order &&
    (order.scanPayment || isPublicObligation(order)) &&
    (status === "failed" || status === "expired"),
  );
}

/** Public payment details shared by full checkout and verified split shares. */
export function guestPaymentView(active: Doc<"payments"> | null, pending: Doc<"payments"> | null) {
  // The bank is already moving this payment: a QR can be paid twice, so it is never payable.
  const processing = active?.status === "processing";
  const payable = processing ? null : active;
  const status = payable && { expiresAt: payable.expiresAt ?? null };

  const attempt =
    payable?.method === "codi_qr" && payable.qrString && status
      ? { ...status, qrString: payable.qrString }
      : null;

  const pushAvailable = guestPushEnabled();

  const push =
    payable?.method === "codi_push" && payable.guestNotification && pushAvailable ? status : null;

  const unresolved =
    processing || (pending !== null && !(pending._id === payable?._id && (attempt || push)));

  return {
    attempt,
    push,
    unresolved,
    unresolvedMethod: unresolved ? ((pending ?? active)?.method ?? null) : null,
    pushAvailable,
  };
}
