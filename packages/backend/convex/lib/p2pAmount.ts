import { ConvexError } from "convex/values";

import type { Doc } from "../_generated/dataModel";

export const MIN_P2P_AMOUNT_CENTS = 1000;
const MAX_P2P_AMOUNT_CENTS = 2_000_000;

export function validateP2pAmount(amountCents: number): number {
  const normalized = Math.round(amountCents);

  if (!Number.isInteger(normalized) || normalized < MIN_P2P_AMOUNT_CENTS) {
    throw new ConvexError("El monto mínimo es de $10 MXN");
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
