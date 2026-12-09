import { ConvexError } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";

export const MIN_P2P_AMOUNT_CENTS = 1000;
const MAX_P2P_AMOUNT_CENTS = 2_000_000;

export function sendMinimumCents(senderAuthId: string, recipientId: Id<"users">): number {
  return process.env.COZI_ONE_CENT_TEST_PAIR === `${senderAuthId}:${recipientId}`
    ? 1
    : MIN_P2P_AMOUNT_CENTS;
}

export function validateP2pAmount(
  amountCents: number,
  minimumCents = MIN_P2P_AMOUNT_CENTS,
): number {
  const normalized = Math.round(amountCents);

  if (!Number.isInteger(normalized) || normalized < minimumCents) {
    const minimum = minimumCents === 1 ? "$0.01" : "$10";

    throw new ConvexError(`El monto mínimo es de ${minimum} MXN`);
  }

  if (normalized > MAX_P2P_AMOUNT_CENTS) {
    throw new ConvexError("El monto máximo es de $20,000 MXN");
  }

  return normalized;
}

export function requestTotalPatch(order: Doc<"orders">, totalCents: number) {
  if (!Number.isSafeInteger(totalCents)) {
    throw new ConvexError("Escribe el total en centavos exactos");
  }

  validateP2pAmount(totalCents);
  const [item] = order.items;

  if (order.items.length !== 1 || !item || item.quantity !== 1) {
    throw new ConvexError("No se puede corregir el monto de este cobro");
  }

  return {
    items: [{ ...item, unitPriceCents: totalCents, totalCents }],
    subtotalCents: totalCents,
    totalCents,
  };
}
