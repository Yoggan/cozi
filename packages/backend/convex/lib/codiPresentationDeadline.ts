import type { CodiPresentation } from "./codiPresentation";

/** Both positive deadlines must still allow the QR to be shown. Zero means no deadline. */
export function codiPresentationDeadline(
  attemptExpiresAt: number | null | undefined,
  orderExpiresAt: number,
): number | null {
  if (!orderExpiresAt) {
    return attemptExpiresAt || null;
  }

  return attemptExpiresAt ? Math.min(attemptExpiresAt, orderExpiresAt) : orderExpiresAt;
}

/** Hiding an expired QR never authorizes issuing a replacement. */
export function codiPresentationAt(state: CodiPresentation, now: number): CodiPresentation {
  return state.kind === "active" && state.expiresAt !== null && state.expiresAt <= now
    ? { kind: "confirming", paymentId: state.paymentId }
    : state;
}
