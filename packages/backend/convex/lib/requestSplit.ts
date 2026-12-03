import { guestCheckoutMock } from "./guestCheckout";

export const MIN_GROUP_SIZE = 2;
export const MAX_GROUP_SIZE = 12;

// Same floor as a whole Request (`MIN_AMOUNT_CENTS` in p2p.ts): a share is a chargeable CoDi amount.
export const MIN_SHARE_CENTS = 1000;

/**
 * Exact-centavo equal split. The remainder goes one centavo each to the first shares, so the
 * result always sums to the total and is the same every time. Returns `null` when the group
 * size is unsupported or a share would fall under the minimum chargeable amount.
 */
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

/** National Mexican mobile number as +52XXXXXXXXXX, or `null`. */
export function normalizeMxPhone(raw: string): string | null {
  const digits = raw.replaceAll(/\D/g, "");
  const national = /^(?:52|521)?(\d{10})$/.exec(digits)?.[1];

  return national ? `+52${national}` : null;
}

/** One-way, Request-scoped digest: the same number on another Request is unrelated. */
export async function phoneProofHash(publicId: string, phone: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${publicId}:${phone}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const TEST_VERIFICATION_CODE = "000000";

/**
 * Phone verification boundary. There is no SMS vendor yet, so the only adapter is the
 * deterministic test one, available solely under the explicit `PEY_MODE=mock` stub. Anywhere
 * else it fails closed: no code is sent and no claim can be made.
 */
export type PhoneVerifier = { check: (publicId: string, phone: string, code: string) => boolean };

export function phoneVerifier(): PhoneVerifier | null {
  return guestCheckoutMock()
    ? { check: (_publicId, _phone, code) => code === TEST_VERIFICATION_CODE }
    : null;
}
