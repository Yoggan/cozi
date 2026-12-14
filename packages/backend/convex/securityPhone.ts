import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { authComponent } from "./auth";
import { normalizeMxPhone } from "./lib/requestSplit";
import {
  activeCheck,
  consumeBankAccountCheck as consumeCheck,
  maskPhone,
  SECURITY_CHECK_TTL_MS,
} from "./lib/securityPhone";
import { smsVerifier } from "./lib/sms";

const TOO_MANY_MESSAGE = "Demasiados intentos. Espera un momento y vuelve a intentar.";
const WRONG_CODE_MESSAGE = "El código no es correcto o ya venció";

const rateLimiter = new RateLimiter(components.rateLimiter, {
  securityCodeSend: { kind: "fixed window", rate: 5, period: HOUR },
  // Per destination and overall, so many throwaway profiles can't pump SMS to arbitrary numbers.
  securityCodeSendPhone: { kind: "fixed window", rate: 5, period: HOUR },
  securityCodeSendGlobal: { kind: "fixed window", rate: 300, period: HOUR },
  securityCodeCheck: { kind: "fixed window", rate: 5, period: 15 * MINUTE },
});

export const purposeValidator = v.union(
  v.literal("bankAccount"),
  v.literal("enroll"),
  v.literal("currentPhone"),
  v.literal("newPhone"),
);

type Purpose = Infer<typeof purposeValidator>;

type CheckKind = Doc<"securityPhoneChecks">["kind"];

type PhoneState =
  | { kind: "unenrolled" }
  | { kind: "enrolled"; phone: string }
  | { kind: "confirmed"; phone: string; checkId: Id<"securityPhoneChecks"> };

async function phoneState(ctx: QueryCtx, user: Doc<"users">, now: number): Promise<PhoneState> {
  if (!user.phoneVerified) {
    return { kind: "unenrolled" };
  }

  if (!user.phone) {
    throw new ConvexError("Agrega un teléfono de seguridad primero");
  }

  const check = await activeCheck(ctx, user, "currentPhone", now);

  return check
    ? { kind: "confirmed", phone: user.phone, checkId: check._id }
    : { kind: "enrolled", phone: user.phone };
}

function destinationFor(state: PhoneState, purpose: Purpose, raw?: string): string {
  if (purpose === "enroll") {
    if (state.kind !== "unenrolled") {
      throw new ConvexError("Ya tienes un teléfono de seguridad");
    }
  } else {
    if (state.kind === "unenrolled") {
      throw new ConvexError("Agrega un teléfono de seguridad primero");
    }

    if (purpose === "bankAccount" || purpose === "currentPhone") {
      return state.phone;
    }

    if (state.kind !== "confirmed") {
      throw new ConvexError("Primero confirma tu número actual");
    }
  }

  const phone = raw ? normalizeMxPhone(raw) : null;

  if (!phone) {
    throw new ConvexError("Escribe un celular de 10 dígitos");
  }

  if (state.kind !== "unenrolled" && phone === state.phone) {
    throw new ConvexError("Ese ya es tu teléfono de seguridad");
  }

  return phone;
}

async function deleteChecks(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  const checks = await ctx.db
    .query("securityPhoneChecks")
    .withIndex("by_user_kind", (q) => q.eq("userId", userId))
    .collect();

  for (const check of checks) {
    await ctx.db.delete(check._id);
  }
}

async function storeCheck(
  ctx: MutationCtx,
  userId: Id<"users">,
  kind: CheckKind,
  phone: string,
): Promise<void> {
  const older = await ctx.db
    .query("securityPhoneChecks")
    .withIndex("by_user_kind", (q) => q.eq("userId", userId).eq("kind", kind))
    .collect();

  for (const check of older) {
    await ctx.db.delete(check._id);
  }

  await ctx.db.insert("securityPhoneChecks", {
    userId,
    kind,
    phone,
    expiresAt: Date.now() + SECURITY_CHECK_TTL_MS,
  });
}

export const getViewer = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      throw new ConvexError("Inicia sesión para continuar");
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_auth_user", (q) => q.eq("authUserId", identity.subject))
      .unique();

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    return {
      userId: user._id,
      email: identity.email ?? null,
      state: await phoneState(ctx, user, now),
    };
  },
});

/** Masked phone of the profile's verified security phone, if it has one. */
export const status = query({
  args: {},
  handler: async (ctx): Promise<{ maskedPhone: string | null }> => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      return { maskedPhone: null };
    }

    const user = await ctx.db
      .query("users")
      .withIndex("by_auth_user", (q) => q.eq("authUserId", identity.subject))
      .unique();

    if (!user?.phoneVerified || !user.phone) {
      return { maskedPhone: null };
    }

    return { maskedPhone: maskPhone(user.phone) };
  },
});

export const sendCode = action({
  args: { purpose: purposeValidator, phone: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ maskedPhone: string }> => {
    const viewer = await ctx.runQuery(internal.securityPhone.getViewer, { now: Date.now() });

    // Validate first: a bad request must not spend the user's hourly sends.
    const phone = destinationFor(viewer.state, args.purpose, args.phone);

    for (const [name, key] of [
      ["securityCodeSend", viewer.userId],
      ["securityCodeSendPhone", phone],
      ["securityCodeSendGlobal", undefined],
    ] as const) {
      const { ok } = await rateLimiter.limit(ctx, name, { key });

      if (!ok) {
        throw new ConvexError(TOO_MANY_MESSAGE);
      }
    }

    await smsVerifier().send(phone);

    return { maskedPhone: maskPhone(phone) };
  },
});

/** Revalidate after the SMS round trip, in the transaction that grants the check. */
export const completeVerification = internalMutation({
  args: {
    userId: v.id("users"),
    purpose: purposeValidator,
    phone: v.string(),
    currentCheckId: v.optional(v.id("securityPhoneChecks")),
    email: v.optional(v.string()),
  },
  handler: async (ctx, { userId, purpose, phone, currentCheckId, email }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    const now = Date.now();
    const state = await phoneState(ctx, user, now);

    if (destinationFor(state, purpose, phone) !== phone) {
      throw new ConvexError(WRONG_CODE_MESSAGE);
    }

    switch (purpose) {
      case "bankAccount":
      case "currentPhone":
        await storeCheck(ctx, userId, purpose, phone);

        return;
      case "newPhone":
        // A later confirmation must not authorize a change already in flight.
        if (state.kind !== "confirmed" || state.checkId !== currentCheckId) {
          throw new ConvexError("Primero confirma tu número actual");
        }

        await deleteChecks(ctx, userId);
        break;
      case "enroll":
        // The enrollment code also authorizes one bank account change.
        await storeCheck(ctx, userId, "bankAccount", phone);
        break;
    }

    await ctx.db.patch(userId, { phone, phoneVerified: true, updatedAt: now });

    if (email) {
      await ctx.scheduler.runAfter(0, internal.securityEmail.phoneChanged, {
        email,
        maskedPhone: maskPhone(phone),
      });
    }
  },
});

export const verifyCode = action({
  args: {
    purpose: purposeValidator,
    phone: v.optional(v.string()),
    code: v.string(),
  },
  handler: async (ctx, args): Promise<{ ok: true }> => {
    const viewer = await ctx.runQuery(internal.securityPhone.getViewer, { now: Date.now() });
    const code = args.code.trim();

    if (!/^\d{6}$/.test(code)) {
      throw new ConvexError("Escribe los 6 dígitos del código");
    }

    const phone = destinationFor(viewer.state, args.purpose, args.phone);

    const { ok } = await rateLimiter.limit(ctx, "securityCodeCheck", {
      key: viewer.userId,
    });

    if (!ok) {
      throw new ConvexError(TOO_MANY_MESSAGE);
    }

    if (!(await smsVerifier().check(phone, code))) {
      throw new ConvexError(WRONG_CODE_MESSAGE);
    }

    await ctx.runMutation(internal.securityPhone.completeVerification, {
      userId: viewer.userId,
      purpose: args.purpose,
      phone,
      currentCheckId:
        args.purpose === "newPhone" && viewer.state.kind === "confirmed"
          ? viewer.state.checkId
          : undefined,
      email: viewer.email ?? undefined,
    });

    return { ok: true };
  },
});

/** Spends the check the account-linking action and the active-account switch require. */
export const consumeBankAccountCheck = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    await consumeCheck(ctx, user);
  },
});

/**
 * Support-only: sets a verified security phone after confirming the person's identity out of
 * band, for someone who lost the number that received the codes.
 */
export const supportSetPhone = internalMutation({
  args: { userId: v.id("users"), phone: v.string() },
  handler: async (ctx, { userId, phone: raw }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Usuario no encontrado");
    }

    const phone = normalizeMxPhone(raw);

    if (!phone) {
      throw new ConvexError("Escribe un celular de 10 dígitos");
    }

    await ctx.db.patch(userId, { phone, phoneVerified: true, updatedAt: Date.now() });
    await deleteChecks(ctx, userId);

    const authUser = await authComponent.getAnyUserById(ctx, user.authUserId);

    if (authUser?.email) {
      await ctx.scheduler.runAfter(0, internal.securityEmail.phoneChanged, {
        email: authUser.email,
        maskedPhone: maskPhone(phone),
      });
    }
  },
});
