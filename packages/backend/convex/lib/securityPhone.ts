import { ConvexError } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export const SECURITY_CHECK_TTL_MS = 10 * 60_000;

export function maskPhone(phone: string): string {
  return `•••• ${phone.slice(-4)}`;
}

/** Both authorizations expire and are bound to the verified number that earned them. */
export async function activeCheck(
  ctx: QueryCtx,
  user: Doc<"users">,
  kind: Doc<"securityPhoneChecks">["kind"],
  now: number,
) {
  const check = await ctx.db
    .query("securityPhoneChecks")
    .withIndex("by_user_kind", (q) => q.eq("userId", user._id).eq("kind", kind))
    .first();

  return check && check.expiresAt > now && user.phoneVerified && check.phone === user.phone
    ? check
    : null;
}

/** Spends the single-use code that authorizes linking or activating a receiving account. */
export async function consumeBankAccountCheck(ctx: MutationCtx, user: Doc<"users">): Promise<void> {
  const check = await activeCheck(ctx, user, "bankAccount", Date.now());

  if (check) {
    await ctx.db.delete(check._id);

    return;
  }

  throw new ConvexError("Confirma con el código que te mandamos por SMS");
}
