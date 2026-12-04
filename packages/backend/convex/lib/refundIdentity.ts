import type { UserIdentity } from "convex/server";

import { env } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";

// Cozi profiles store the Better Auth user ID. Only that provider's canonical token
// identifier can be mapped back to the legacy profile key.
export function refundAuthUserId(identity: UserIdentity | null) {
  const issuer = env.CONVEX_SITE_URL;

  if (!issuer || !identity || identity.issuer !== issuer) {
    return null;
  }

  return identity.tokenIdentifier === `${issuer}|${identity.subject}` ? identity.subject : null;
}

export async function refundViewer(ctx: QueryCtx) {
  const authUserId = refundAuthUserId(await ctx.auth.getUserIdentity());

  return authUserId
    ? ctx.db
        .query("users")
        .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
        .unique()
    : null;
}
