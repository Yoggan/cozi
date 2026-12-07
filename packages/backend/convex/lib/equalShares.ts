export const MIN_GROUP_SIZE = 2;
export const MAX_GROUP_SIZE = 12;

// The minimum amount for a CoDi Request in Cozi.
export const MIN_SHARE_CENTS = 1000;

/** Allocate the remainder one centavo at a time to the first shares. */
export function allocateEqual(totalCents: number, groupSize: number): Array<number> | null {
  if (
    !Number.isInteger(totalCents) ||
    !Number.isInteger(groupSize) ||
    groupSize < MIN_GROUP_SIZE ||
    groupSize > MAX_GROUP_SIZE
  ) {
    return null;
  }

  const base = Math.floor(totalCents / groupSize);
  const remainder = totalCents - base * groupSize;

  if (base < MIN_SHARE_CENTS) {
    return null;
  }

  return Array.from({ length: groupSize }, (_, index) => base + (index < remainder ? 1 : 0));
}

/** The original payer absorbs the remainder so every guest pays the same amount. */
export function reimbursementAllocation(totalCents: number, groupSize: number) {
  const guestShareCents = allocateEqual(totalCents, groupSize)?.[groupSize - 1];

  if (guestShareCents === undefined) {
    return null;
  }

  const guestCount = groupSize - 1;
  const requestedCents = guestShareCents * guestCount;

  return {
    guestCount,
    guestShareCents,
    requestedCents,
    payerShareCents: totalCents - requestedCents,
  };
}
