import { convexBetterAuthReactStart } from "@convex-dev/better-auth/react-start";

import { ENV } from "../env";

export const { handler, getToken } = convexBetterAuthReactStart({
  convexUrl: ENV.VITE_CONVEX_URL,
  convexSiteUrl: ENV.VITE_CONVEX_SITE_URL,
});
