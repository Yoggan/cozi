import { ConvexError, v } from "convex/values";

import { AVATAR_MAX_BYTES } from "../image-upload";
import { refundViewerAccess } from "../refundWorkflow/supportCases";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  isVerifiedReceivingAccount,
  listOwnershipChecksForAccounts,
  listScopeAccounts,
  setScopeDefault,
  summarizeAccounts,
} from "./lib/bankAccounts";
import { isBusinessEmail } from "./lib/email";
import { setUserHandle } from "./lib/handles";
import { HANDLE_PATTERN, normalizeHandle } from "./lib/identifiers";
import { sendMinimumCents } from "./lib/p2pAmount";
import { consumeBankAccountCheck } from "./lib/securityPhone";
import { BUSINESS_PROMPT_TRANSITIONS, canTransition } from "./lib/stateMachines";
import { isStorageReferenced } from "./lib/storage";

const HANDLE_PICKER_REQUIRED =
  "Para elegir tu @handle, actualiza Cozi o inicia sesión en la web con la misma cuenta.";

// Cuentas anteriores al onboarding no lo ven; las nuevas sí.
const ONBOARDING_LAUNCH_AT = Date.UTC(2026, 10, 22);

async function requireAuthUserId(ctx: QueryCtx | MutationCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity) {
    throw new ConvexError("Inicia sesión para continuar");
  }

  return identity.subject;
}

async function findUserByAuthId(
  ctx: QueryCtx | MutationCtx,
  authUserId: string,
): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
    .unique();
}

async function readHandle(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
): Promise<string | null> {
  const handle = await ctx.db
    .query("handles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();

  return handle?.handle ?? null;
}

function normalizePhone(value: string): string {
  return value.replaceAll(/[\s()-]/g, "");
}

async function getReceivingAccounts(ctx: QueryCtx, userId: Id<"users">) {
  const accounts = await ctx.db
    .query("bankAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

  return accounts.filter(
    (account) => account.businessId === undefined && isVerifiedReceivingAccount(account),
  );
}

/**
 * Crea el perfil de dominio en el primer uso. Better Auth guarda la identidad;
 * aquí enlazamos `authUserId` y guardamos el @handle que el usuario elige.
 */
export const ensureProfile = mutation({
  args: {
    accountType: v.optional(v.union(v.literal("personal"), v.literal("business"))),
    handle: v.optional(v.string()),
    supportsHandlePicker: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      throw new ConvexError("Inicia sesión para continuar");
    }

    const requested = args.handle?.trim().replace(/^@/, "").toLowerCase();

    if (requested !== undefined && !HANDLE_PATTERN.test(requested)) {
      throw new ConvexError("El @handle debe tener 3-20 letras, números o guiones bajos");
    }

    const existing = await findUserByAuthId(ctx, identity.subject);
    const currentHandle = existing ? await readHandle(ctx, existing._id) : null;

    if (!currentHandle && requested === undefined && !args.supportsHandlePicker) {
      throw new ConvexError(HANDLE_PICKER_REQUIRED);
    }

    const now = Date.now();

    const userId =
      existing?._id ??
      (await ctx.db.insert("users", {
        authUserId: identity.subject,
        displayName: identity.name?.trim() || identity.email?.split("@")[0] || "Cozi",
        phoneVerified: false,
        businessPromptState: isBusinessEmail(identity.email) ? "pending" : undefined,
        accountType: args.accountType ?? "personal",
        createdAt: now,
        updatedAt: now,
      }));

    if (requested !== undefined) {
      await setUserHandle(ctx, userId, identity, requested, now);
    }

    const handle = requested ?? currentHandle;

    return { userId, handle, created: !existing };
  },
});

/** Perfil propio con lo mínimo para pintar la app. */
export const getMe = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      return null;
    }

    const user = await findUserByAuthId(ctx, identity.subject);

    if (!user) {
      return null;
    }

    const [handle, receivingAccounts, avatarUrl, bankAccounts, business, refundAccess] =
      await Promise.all([
        readHandle(ctx, user._id),
        getReceivingAccounts(ctx, user._id),
        user.avatarStorageId ? ctx.storage.getUrl(user.avatarStorageId) : Promise.resolve(null),
        ctx.db
          .query("bankAccounts")
          .withIndex("by_user", (q) => q.eq("userId", user._id))
          .collect(),
        ctx.db
          .query("businesses")
          .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
          .first(),
        refundViewerAccess(ctx, identity),
      ]);

    let businessHandle: string | null = null;

    if (business) {
      const handleRow = await ctx.db
        .query("handles")
        .withIndex("by_business", (q) => q.eq("businessId", business._id))
        .first();

      businessHandle = handleRow?.handle ?? null;
    }

    return {
      _id: user._id,
      displayName: user.displayName,
      handle,
      phone: user.phone ?? null,
      bio: user.bio ?? null,
      avatarUrl,
      hasReceivingAccount: receivingAccounts.length > 0,
      hasPendingBankAccount: bankAccounts.some(
        (account) =>
          account.businessId === undefined &&
          account.status !== "disabled" &&
          account.removedReason === undefined &&
          account.frozenAt === undefined &&
          (account.status === "pending" || account.ownership === "pending"),
      ),
      accountType: user.accountType ?? "personal",
      refundAccess,
      onboardingCompleted:
        user.onboardingCompletedAt !== undefined || user.createdAt < ONBOARDING_LAUNCH_AT,
      business: business
        ? {
            _id: business._id,
            name: business.name,
            category: business.category ?? null,
            status: business.status,
            handle: businessHandle,
            acceptingOrders: business.acceptingOrders,
            tipsEnabled: business.tipsEnabled,
          }
        : null,
    };
  },
});

/** Etiquetas de las sesiones que el dispositivo ya tiene guardadas. */
export const getAccountSummaries = query({
  args: { authUserIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      return [];
    }

    const unique = Array.from(new Set(args.authUserIds)).slice(0, 20);

    const users = await Promise.all(
      unique.map((authUserId) =>
        ctx.db
          .query("users")
          .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
          .unique(),
      ),
    );

    return users.flatMap((user) =>
      user
        ? [
            {
              authUserId: user.authUserId,
              displayName: user.displayName,
              accountType: user.accountType ?? "personal",
            },
          ]
        : [],
    );
  },
});

/** "No, mi cuenta es personal": no volver a preguntar en esta cuenta. */
export const dismissBusinessPrompt = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));

    if (
      user?.businessPromptState &&
      canTransition(BUSINESS_PROMPT_TRANSITIONS, user.businessPromptState, "dismissed")
    ) {
      await ctx.db.patch(user._id, {
        businessPromptState: "dismissed",
        updatedAt: Date.now(),
      });
    }
  },
});

/** Termina el onboarding; una cuenta personal antes vincula su CLABE o tarjeta. */
export const completeOnboarding = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de continuar");
    }

    if (!(await readHandle(ctx, user._id))) {
      throw new ConvexError(HANDLE_PICKER_REQUIRED);
    }

    if (user.onboardingCompletedAt !== undefined) {
      return;
    }

    if ((user.accountType ?? "personal") === "personal") {
      const accounts = await ctx.db
        .query("bankAccounts")
        .withIndex("by_user", (q) => q.eq("userId", user._id))
        .collect();

      // Mismo criterio que hasReceivingAccount || hasPendingBankAccount en getMe.
      const linked = accounts.some(
        (account) =>
          account.businessId === undefined &&
          (account.status === "pending" || account.status === "verified"),
      );

      if (!linked) {
        throw new ConvexError("Agrega tu CLABE o tarjeta para continuar");
      }
    }

    await ctx.db.patch(user._id, {
      onboardingCompletedAt: Date.now(),
      updatedAt: Date.now(),
    });
  },
});

/** Guarda el alta web en una transacción, incluidas las reservas de @handle. */
export const finishOnboarding = mutation({
  args: {
    accountType: v.union(v.literal("personal"), v.literal("business")),
    displayName: v.string(),
    handle: v.string(),
    business: v.optional(
      v.object({
        name: v.string(),
        handle: v.optional(v.string()),
        category: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args): Promise<null> => {
    const { userId }: { userId: Id<"users"> } = await ctx.runMutation(api.users.ensureProfile, {
      accountType: args.accountType,
      handle: args.handle,
    });

    const user = await ctx.db.get(userId);

    if (!user || (user.accountType ?? "personal") !== args.accountType) {
      throw new ConvexError("El tipo de cuenta ya cambió. Vuelve a abrir esta pantalla.");
    }

    await ctx.runMutation(api.users.updateProfile, {
      displayName: args.displayName,
    });

    if (args.accountType === "business") {
      const existing = await ctx.db
        .query("businesses")
        .withIndex("by_owner", (q) => q.eq("ownerId", userId))
        .first();

      if (!existing) {
        if (!args.business) {
          throw new ConvexError("Completa los datos de tu negocio.");
        }

        await ctx.runMutation(api.businesses.create, args.business);
      }

      await ctx.runMutation(api.users.completeOnboarding, {});
    }

    // La cuenta personal termina después, al vincular su CLABE o tarjeta.
    return null;
  },
});

/** Resuelve un @handle para la pantalla de enviar dinero. */
export const findByHandle = query({
  args: { handle: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      throw new ConvexError("Inicia sesión para continuar");
    }

    const normalized = normalizeHandle(args.handle);

    if (!HANDLE_PATTERN.test(normalized)) {
      return null;
    }

    const handle = await ctx.db
      .query("handles")
      .withIndex("by_handle", (q) => q.eq("handle", normalized))
      .unique();

    if (!handle || handle.ownerType !== "user" || !handle.userId) {
      return null;
    }

    const user = await ctx.db.get(handle.userId);

    if (!user) {
      return null;
    }

    const accounts = await ctx.db
      .query("bankAccounts")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();

    const canReceive = accounts.some(
      (account) => account.businessId === undefined && isVerifiedReceivingAccount(account),
    );

    return {
      handle: handle.handle,
      displayName: user.displayName,
      isSelf: user.authUserId === identity.subject,
      canReceive,
      sendMinimumCents: sendMinimumCents(identity.subject, user._id),
    };
  },
});

/** Cuentas bancarias personales, solo la máscara. */
export const listBankAccounts = query({
  args: {},
  handler: async (ctx) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));

    if (!user) {
      return [];
    }

    const accounts = await listScopeAccounts(ctx.db, user._id, undefined);
    const checks = await listOwnershipChecksForAccounts(ctx.db, accounts);

    return summarizeAccounts(accounts, undefined, checks);
  },
});

/** Choose which verified account receives payments, personal or for an owned business. */
export const setActiveBankAccount = mutation({
  args: { bankAccountId: v.id("bankAccounts") },
  handler: async (ctx, { bankAccountId }) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));
    const account = await ctx.db.get(bankAccountId);

    if (!user || !account) {
      throw new ConvexError("Cuenta no encontrada");
    }

    const business = account.businessId ? await ctx.db.get(account.businessId) : null;

    if (account.businessId ? business?.ownerId !== user._id : account.userId !== user._id) {
      throw new ConvexError("Cuenta no encontrada");
    }

    if (!isVerifiedReceivingAccount(account)) {
      throw new ConvexError("Solo puedes activar una cuenta verificada");
    }

    await consumeBankAccountCheck(ctx, user);

    const accounts = await listScopeAccounts(ctx.db, user._id, account.businessId);

    await setScopeDefault(ctx.db, accounts, account._id, business, Date.now());
  },
});

type ProfilePatch = {
  displayName?: string;
  phone?: string;
  bio?: string;
  updatedAt: number;
};

/** Editar nombre, teléfono o bio. */
export const updateProfile = mutation({
  args: {
    displayName: v.optional(v.string()),
    handle: v.optional(v.string()),
    phone: v.optional(v.string()),
    bio: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      throw new ConvexError("Inicia sesión para continuar");
    }

    const user = await findUserByAuthId(ctx, identity.subject);

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de editarlo");
    }

    const patch: ProfilePatch = { updatedAt: Date.now() };

    if (args.displayName !== undefined) {
      const displayName = args.displayName.trim();

      if (displayName.length < 2 || displayName.length > 50) {
        throw new ConvexError("El nombre debe tener entre 2 y 50 caracteres");
      }

      patch.displayName = displayName;
    }

    if (args.phone !== undefined) {
      const phone = normalizePhone(args.phone);

      if (phone.length > 0 && !/^\+?\d{10,15}$/.test(phone)) {
        throw new ConvexError("Escribe un teléfono válido");
      }

      // A verified security phone only moves through the SMS code, never a plain profile save.
      if (user.phoneVerified === true && phone !== user.phone) {
        throw new ConvexError("Cambia tu teléfono de seguridad con el código SMS");
      }

      patch.phone = phone || undefined;
    }

    if (args.bio !== undefined) {
      const bio = args.bio.trim();

      if (bio.length > 160) {
        throw new ConvexError("La bio no puede pasar de 160 caracteres");
      }

      patch.bio = bio || undefined;
    }

    if (
      args.handle !== undefined &&
      normalizeHandle(args.handle) !== (await readHandle(ctx, user._id))
    ) {
      throw new ConvexError("Tu @handle es permanente");
    }

    await ctx.db.patch(user._id, patch);

    return { ok: true as const };
  },
});

/** URL efímera para subir la foto de perfil directo a Convex Storage. */
export const generateAvatarUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireAuthUserId(ctx);

    return await ctx.storage.generateUploadUrl();
  },
});

/** Guarda la foto recién subida y borra la que reemplaza. */
export const setAvatar = mutation({
  args: { storageId: v.id("_storage"), expectedUserId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));

    if (!user) {
      throw new ConvexError("Completa tu perfil antes de editarlo");
    }

    // El actor sigue saliendo de la identidad; esto solo detecta una subida
    // que arrancó en una cuenta y terminó cuando ya estaba activa otra.
    if (user._id !== args.expectedUserId) {
      throw new ConvexError("Cambiaste de cuenta; intenta de nuevo");
    }

    const file = await ctx.db.system.get("_storage", args.storageId);

    if (!file) {
      throw new ConvexError("No encontramos la imagen");
    }

    const referenced =
      user.avatarStorageId !== args.storageId && (await isStorageReferenced(ctx, args.storageId));

    // Los rechazos vuelven como resultado, no como error: un throw revierte
    // también el borrado y dejaría el archivo inservible en Storage. Un
    // archivo que ya usa otra fila nunca se borra desde aquí.
    if (!file.contentType?.startsWith("image/")) {
      if (!referenced) {
        await ctx.storage.delete(args.storageId);
      }

      return { status: "rejected" as const, message: "La foto debe ser una imagen" };
    }

    if (file.size > AVATAR_MAX_BYTES) {
      if (!referenced) {
        await ctx.storage.delete(args.storageId);
      }

      return { status: "rejected" as const, message: "La foto no puede pasar de 1 MB" };
    }

    if (referenced) {
      return { status: "rejected" as const, message: "No encontramos la imagen" };
    }

    const previousAvatar = user.avatarStorageId;

    await ctx.db.patch(user._id, {
      avatarStorageId: args.storageId,
      updatedAt: Date.now(),
    });

    if (
      previousAvatar &&
      previousAvatar !== args.storageId &&
      !(await isStorageReferenced(ctx, previousAvatar))
    ) {
      await ctx.storage.delete(previousAvatar);
    }

    return { status: "saved" as const, avatarUrl: await ctx.storage.getUrl(args.storageId) };
  },
});

/** Quitar la foto y volver a las iniciales. */
export const removeAvatar = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await findUserByAuthId(ctx, await requireAuthUserId(ctx));

    if (!user?.avatarStorageId) {
      return;
    }

    const previousAvatar = user.avatarStorageId;

    await ctx.db.patch(user._id, { avatarStorageId: undefined, updatedAt: Date.now() });

    if (!(await isStorageReferenced(ctx, previousAvatar))) {
      await ctx.storage.delete(previousAvatar);
    }
  },
});
