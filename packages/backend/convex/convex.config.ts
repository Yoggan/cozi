import betterAuth from "@convex-dev/better-auth/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";

const app = defineApp({
  env: {
    CLABE_FINGERPRINT_SECRET: v.optional(v.string()),
    COZI_BILLING_ENABLED: v.optional(v.string()),
    COZI_BILLING_PEY_BANK_ACCOUNT_ID: v.optional(v.string()),
    COZI_GUEST_CHECKOUT_LIVE: v.optional(v.string()),
    PASSWORD_RESET_EMAIL_ENABLED: v.optional(v.string()),
    RESEND_API_KEY: v.optional(v.string()),
    PASSWORD_RESET_EMAIL_FROM: v.optional(v.string()),
    TWILIO_ACCOUNT_SID: v.optional(v.string()),
    TWILIO_AUTH_TOKEN: v.optional(v.string()),
    TWILIO_VERIFY_SERVICE_SID: v.optional(v.string()),
    WAITLIST_EMAIL_FROM: v.optional(v.string()),
    WAITLIST_SITE_URL: v.optional(v.string()),
  },
});

app.use(betterAuth);

app.use(rateLimiter);

export default app;
