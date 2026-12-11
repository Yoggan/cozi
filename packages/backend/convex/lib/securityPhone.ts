import { ConvexError } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export const SECURITY_CHECK_TTL_MS = 10 * 60_000;

export function maskPhone(phone: string): string {
  return `•••• ${phone.slice(-4)}`;
}

/** Spends the single-use code that authorizes linking or activating a receiving account. */
export async function consumeBankAccountCheck(ctx: MutationCtx, user: Doc<"users">): Promise<void> {
  const check = await ctx.db
    .query("securityPhoneChecks")
    .withIndex("by_user_kind", (q) => q.eq("userId", user._id).eq("kind", "bankAccount"))
    .first();

  if (
    check &&
    check.expiresAt > Date.now() &&
    user.phoneVerified === true &&
    check.phone === user.phone
  ) {
    await ctx.db.delete(check._id);

    return;
  }

  throw new ConvexError("Confirma con el código que te mandamos por SMS");
}
