import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { authComponent } from "./auth";
import { normalizeMxPhone } from "./lib/requestSplit";
import {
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

type Purpose = "bankAccount" | "enroll" | "currentPhone" | "newPhone";

type CheckKind = "bankAccount" | "currentPhone";

function requiredSecurityPhone(user: Doc<"users">): string {
  if (user.phoneVerified !== true || !user.phone) {
    throw new ConvexError("Agrega un teléfono de seguridad primero");
  }

  return user.phone;
}

function enrollDestination(user: Doc<"users">, raw: string | undefined): string {
  if (user.phoneVerified === true) {
    throw new ConvexError("Ya tienes un teléfono de seguridad");
  }

  const phone = raw ? normalizeMxPhone(raw) : null;

  if (!phone) {
    throw new ConvexError("Escribe un celular de 10 dígitos");
  }

  return phone;
}

function newPhoneDestination(
  user: Doc<"users">,
  raw: string | undefined,
  confirmed: boolean,
): string {
  const current = requiredSecurityPhone(user);

  if (!confirmed) {
    throw new ConvexError("Primero confirma tu número actual");
  }

  const phone = raw ? normalizeMxPhone(raw) : null;

  if (!phone) {
    throw new ConvexError("Escribe un celular de 10 dígitos");
  }

  if (phone === current) {
    throw new ConvexError("Ese ya es tu teléfono de seguridad");
  }

  return phone;
}

function destinationFor(
  user: Doc<"users">,
  confirmed: boolean,
  purpose: Purpose,
  raw: string | undefined,
): string {
  switch (purpose) {
    case "bankAccount":
    case "currentPhone":
      return requiredSecurityPhone(user);
    case "enroll":
      return enrollDestination(user, raw);
    case "newPhone":
      return newPhoneDestination(user, raw, confirmed);
  }
}

async function currentPhoneConfirmed(
  ctx: QueryCtx | MutationCtx,
  user: Doc<"users">,
  now: number,
): Promise<boolean> {
  const check = await ctx.db
    .query("securityPhoneChecks")
    .withIndex("by_user_kind", (q) => q.eq("userId", user._id).eq("kind", "currentPhone"))
    .first();

  return Boolean(
    check && check.expiresAt > now && user.phoneVerified === true && check.phone === user.phone,
  );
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
      user,
      email: identity.email ?? null,
      currentPhoneConfirmed: await currentPhoneConfirmed(ctx, user, now),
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
    const phone = destinationFor(
      viewer.user,
      viewer.currentPhoneConfirmed,
      args.purpose,
      args.phone,
    );

    for (const [name, key] of [
      ["securityCodeSend", viewer.user._id],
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

export const confirmBankAccount = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    await storeCheck(ctx, userId, "bankAccount", requiredSecurityPhone(user));
  },
});

export const enrollPhone = internalMutation({
  args: { userId: v.id("users"), phone: v.string(), email: v.optional(v.string()) },
  handler: async (ctx, { userId, phone, email }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    if (user.phoneVerified === true) {
      throw new ConvexError("Ya tienes un teléfono de seguridad");
    }

    await ctx.db.patch(userId, { phone, phoneVerified: true, updatedAt: Date.now() });
    // The same code that enrolls the phone authorizes the pending account link.
    await storeCheck(ctx, userId, "bankAccount", phone);

    // Enrolling binds every future code to this number, so the account owner hears about it.
    if (email) {
      await ctx.scheduler.runAfter(0, internal.securityEmail.phoneChanged, {
        email,
        maskedPhone: maskPhone(phone),
      });
    }
  },
});

export const confirmCurrentPhone = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    await storeCheck(ctx, userId, "currentPhone", requiredSecurityPhone(user));
  },
});

export const applyNewPhone = internalMutation({
  args: {
    userId: v.id("users"),
    phone: v.string(),
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    const current = requiredSecurityPhone(user);

    if (!(await currentPhoneConfirmed(ctx, user, Date.now()))) {
      throw new ConvexError("Primero confirma tu número actual");
    }

    if (args.phone === current) {
      throw new ConvexError("Ese ya es tu teléfono de seguridad");
    }

    await ctx.db.patch(user._id, {
      phone: args.phone,
      phoneVerified: true,
      updatedAt: Date.now(),
    });
    await deleteChecks(ctx, user._id);

    if (args.email) {
      await ctx.scheduler.runAfter(0, internal.securityEmail.phoneChanged, {
        email: args.email,
        maskedPhone: maskPhone(args.phone),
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

    const phone = destinationFor(
      viewer.user,
      viewer.currentPhoneConfirmed,
      args.purpose,
      args.phone,
    );

    const { ok } = await rateLimiter.limit(ctx, "securityCodeCheck", {
      key: viewer.user._id,
    });

    if (!ok) {
      throw new ConvexError(TOO_MANY_MESSAGE);
    }

    if (!(await smsVerifier().check(phone, code))) {
      throw new ConvexError(WRONG_CODE_MESSAGE);
    }

    switch (args.purpose) {
      case "bankAccount":
        await ctx.runMutation(internal.securityPhone.confirmBankAccount, {
          userId: viewer.user._id,
        });
        break;
      case "enroll":
        await ctx.runMutation(internal.securityPhone.enrollPhone, {
          userId: viewer.user._id,
          phone,
          email: viewer.email ?? undefined,
        });
        break;
      case "currentPhone":
        await ctx.runMutation(internal.securityPhone.confirmCurrentPhone, {
          userId: viewer.user._id,
        });
        break;
      case "newPhone":
        await ctx.runMutation(internal.securityPhone.applyNewPhone, {
          userId: viewer.user._id,
          phone,
          email: viewer.email ?? undefined,
        });
        break;
    }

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
