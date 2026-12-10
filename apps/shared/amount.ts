export const INVALID_AMOUNT = "Escribe un monto válido, por ejemplo 1000 o 10.50.";

/** A comma or a period marks the centavos. Anything ambiguous, such as "1,000", is refused. */
export function centsFromInput(input: string) {
  const value = input.trim().replace(",", ".");

  if (!/^\d+(\.\d{0,2})?$/.test(value)) {
    return null;
  }

  const cents = Math.round(Number(value) * 100);

  return Number.isSafeInteger(cents) ? cents : null;
}
