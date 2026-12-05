import { guestCheckoutMock } from "./guestCheckout";
import { MIN_P2P_AMOUNT_CENTS } from "./p2pAmount";

export const MIN_GROUP_SIZE = 2;
export const MAX_GROUP_SIZE = 12;

// A share is payable on its own and has the same floor as a whole Request.
export const MIN_SHARE_CENTS = MIN_P2P_AMOUNT_CENTS;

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

/** Centavos of the total no share covers yet. Negative when the shares exceed it. */
export function unassignedCents(totalCents: number, amounts: Array<number>): number {
  return totalCents - amounts.reduce((sum, cents) => sum + cents, 0);
}

const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)} MXN`;

/**
 * Why custom amounts cannot be saved, or `null` when they can. All integer centavos: a
 * supported group size, each share a chargeable amount, and together exactly the total.
 */
export function customSplitProblem(totalCents: number, amounts: Array<number>): string | null {
  if (amounts.length < MIN_GROUP_SIZE || amounts.length > MAX_GROUP_SIZE) {
    return `Elige entre ${MIN_GROUP_SIZE} y ${MAX_GROUP_SIZE} partes`;
  }

  if (!amounts.every((cents) => Number.isSafeInteger(cents) && cents >= MIN_SHARE_CENTS)) {
    return "Cada parte debe ser de al menos $10 MXN, en centavos exactos";
  }

  const unassigned = unassignedCents(totalCents, amounts);

  if (unassigned > 0) {
    return `Faltan ${formatCents(unassigned)} por asignar`;
  }

  return unassigned < 0 ? `Te pasaste por ${formatCents(-unassigned)}` : null;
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
