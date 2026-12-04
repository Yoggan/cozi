import type { UserIdentity } from "convex/server";

import { env } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";

export function coziAuthUserId(identity: UserIdentity | null) {
  const issuer = env.CONVEX_SITE_URL;

  if (!issuer || !identity || identity.issuer !== issuer) {
    return null;
  }

  return identity.tokenIdentifier === `${issuer}|${identity.subject}` ? identity.subject : null;
}

export async function refundViewer(ctx: QueryCtx) {
  const authUserId = coziAuthUserId(await ctx.auth.getUserIdentity());

  return authUserId
    ? ctx.db
        .query("users")
        .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
        .unique()
    : null;
}
