import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import { chargeDescription, guestCheckoutEnabled, isShareableRequest } from "./lib/guestCheckout";
import { makePublicId } from "./lib/identifiers";
import {
  allocateEqual,
  customSplitProblem,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  normalizeMxPhone,
  phoneProofHash,
  phoneVerifier,
} from "./lib/requestSplit";
import { loadSession, loadSplitParent, splitProgress } from "./lib/splitProgress";
import { isOrderOpen, isOrderPaid } from "./lib/stateMachines";
import { closeUnpublishedAttempts } from "./pey/mutations";
import {
  findActivePayment,
  findExposedAttempt,
  findUnresolvedPayment,
  getReceivingBankAccount,
} from "./pey/queries";

const rateLimiter = new RateLimiter(components.rateLimiter, {
  verifyRequest: { kind: "fixed window", rate: 30, period: MINUTE },
  verifyPhone: { kind: "fixed window", rate: 5, period: MINUTE },
});

async function getOwner(ctx: QueryCtx | MutationCtx) {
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

  return user;
}

/**
 * The requester splits an unassigned Request and, in the same step, makes it shareable.
 * `plan` turns the total into the exact shares, or into a message saying why it cannot.
 * Terms can be corrected until the first claim. Needs no payer data. Like the public opt-in,
 * refused while any earlier attempt could still be paid, so a whole-total code already out
 * there can never settle against a split. Every save bumps `splitVersion`, so a choice made
 * under older terms is caught at claim time instead of charging a different amount.
 */
async function saveSplit(
  ctx: MutationCtx,
  orderId: Id<"orders">,
  plan: (totalCents: number) => Array<number> | string,
) {
  const owner = await getOwner(ctx);
  const order = await ctx.db.get(orderId);

  if (!order || order.sellerId !== owner._id) {
    throw new ConvexError("Orden no encontrada");
  }

  if (!isShareableRequest(order) || order.splitRole === "share") {
    throw new ConvexError("Solo un cobro sin pagador asignado puede dividirse en partes");
  }

  const status = effectiveOrderStatus(order.status, orderDeadline(order), Date.now());

  if (!isOrderOpen(status) || order.settlementException) {
    throw new ConvexError("Este cobro ya no está abierto");
  }

  const amounts = plan(order.totalCents);

  if (typeof amounts === "string") {
    throw new ConvexError(amounts);
  }

  const existing = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", order._id))
    .collect();

  if (existing.some((share) => share.claimId)) {
    throw new ConvexError("Alguien ya reservó una parte, así que ya no se pueden cambiar");
  }

  // The whole total may have been shown to a payer, whatever its local status says.
  if (
    order.splitRole !== "parent" &&
    ((await findUnresolvedPayment(ctx.db, order._id)) ||
      (await findExposedAttempt(ctx.db, order._id)))
  ) {
    throw new ConvexError(
      "Ya se generó un cobro por el total y no podemos asegurar que ya no se pueda pagar. Revisa el estado del pago antes de dividirlo.",
    );
  }

  await closeUnpublishedAttempts(ctx, order._id);

  for (const share of existing) {
    await ctx.db.delete(share._id);
  }

  for (const [ordinal, amountCents] of amounts.entries()) {
    await ctx.db.insert("requestShares", { parentId: order._id, ordinal, amountCents });
  }

  await ctx.db.patch(order._id, {
    publicCheckout: true,
    splitRole: "parent",
    splitVersion: (order.splitVersion ?? 0) + 1,
    updatedAt: Date.now(),
  });

  return { publicId: order.publicId, shares: amounts };
}

export const configureEqualSplit = mutation({
  args: { orderId: v.id("orders"), groupSize: v.number() },
  handler: async (ctx, args) =>
    await saveSplit(
      ctx,
      args.orderId,
      (total) =>
        allocateEqual(total, args.groupSize) ??
        `Elige entre ${MIN_GROUP_SIZE} y ${MAX_GROUP_SIZE} personas, con al menos $10 MXN por parte`,
    ),
});

/** Exact custom amounts in centavos: each chargeable, and together exactly the total. */
export const configureCustomSplit = mutation({
  args: { orderId: v.id("orders"), amountsCents: v.array(v.number()) },
  handler: async (ctx, args) =>
    await saveSplit(
      ctx,
      args.orderId,
      (total) => customSplitProblem(total, args.amountsCents) ?? args.amountsCents,
    ),
});

/** Requester progress: counts and confirmed amounts, never who is paying. */
export const getRequesterProgress = query({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const owner = await getOwner(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || order.sellerId !== owner._id || order.splitRole !== "parent") {
      return null;
    }

    return await splitProgress(ctx, order);
  },
});

type ClaimResult =
  | { status: "claimed" | "recovered"; sessionToken: string }
  | { status: "unavailable"; changed?: boolean };

// `changed`: the requester corrected the terms after the guest chose. Nothing was claimed or
// charged; the guest sees the current amounts and confirms again. Clients that predate the
// field still see plain `unavailable`.
const claimResult = v.union(
  v.object({
    status: v.union(v.literal("claimed"), v.literal("recovered")),
    sessionToken: v.string(),
  }),
  v.object({ status: v.literal("unavailable"), changed: v.optional(v.boolean()) }),
);

/**
 * Atomic claim. The first claim for a phone reserves a matching share and opens its own
 * payment order; the same phone again (e.g. on a second device) gets its existing share back
 * with a fresh session and never a second one.
 */
export const claimShare = internalMutation({
  args: {
    publicId: v.string(),
    phoneHash: v.string(),
    amountCents: v.number(),
    version: v.optional(v.number()),
  },
  returns: claimResult,
  handler: async (ctx, args) => {
    const parent = await loadSplitParent(ctx, args.publicId);

    if (!parent) {
      throw new ConvexError("No encontramos este cobro");
    }

    const now = Date.now();

    const existing = await ctx.db
      .query("requestClaims")
      .withIndex("by_parent_phone", (q) =>
        q.eq("parentId", parent._id).eq("phoneHash", args.phoneHash),
      )
      .unique();

    const session = async (claimId: Id<"requestClaims">, status: "claimed" | "recovered") => {
      const token = `${makePublicId()}${makePublicId()}`;

      await ctx.db.insert("requestSessions", { claimId, token, createdAt: now });

      return { status, sessionToken: token };
    };

    if (existing) {
      return await session(existing._id, "recovered");
    }

    const status = effectiveOrderStatus(parent.status, orderDeadline(parent), now);

    if (!isOrderOpen(status) || parent.settlementException) {
      throw new ConvexError("Este cobro ya no está disponible");
    }

    // The same eligibility rule as every other charge: the requester's verified personal account.
    if (!(await getReceivingBankAccount(ctx, parent, null))) {
      throw new ConvexError("Este cobro aún no puede recibir pagos");
    }

    // The guest chose under older terms: claim nothing, so the amount can never differ from
    // what they saw. Read in the same transaction as the claim, so an edit cannot slip between.
    if (args.version !== undefined && args.version !== (parent.splitVersion ?? 0)) {
      return { status: "unavailable" as const, changed: true };
    }

    const shares = await ctx.db
      .query("requestShares")
      .withIndex("by_parent", (q) => q.eq("parentId", parent._id))
      .collect();

    const share = shares.find((item) => !item.claimId && item.amountCents === args.amountCents);

    if (!share) {
      return { status: "unavailable" as const };
    }

    const shareOrderId = await ctx.db.insert("orders", {
      publicId: makePublicId(),
      sellerId: parent.sellerId,
      channel: "p2p",
      p2pKind: "request",
      publicCheckout: true,
      splitRole: "share",
      splitParentId: parent._id,
      status: "draft",
      expiresAt: orderDeadline(parent),
      items: [
        {
          name: parent.note ?? "Cobro Cozi",
          unitPriceCents: share.amountCents,
          quantity: 1,
          totalCents: share.amountCents,
          note: parent.note,
        },
      ],
      subtotalCents: share.amountCents,
      discountCents: 0,
      tipCents: 0,
      totalCents: share.amountCents,
      currency: "MXN",
      customer: {},
      note: parent.note,
      createdAt: now,
      updatedAt: now,
    });

    const claimId = await ctx.db.insert("requestClaims", {
      parentId: parent._id,
      shareId: share._id,
      shareOrderId,
      phoneHash: args.phoneHash,
      createdAt: now,
    });

    await ctx.db.patch(share._id, { claimId });

    return await session(claimId, "claimed");
  },
});

export const getChargeContext = internalQuery({
  args: { publicId: v.string(), sessionToken: v.string() },
  handler: async (ctx, args) => {
    const found = await loadSession(ctx, args.publicId, args.sessionToken);

    if (!found) {
      throw new ConvexError("Verifica tu teléfono para pagar tu parte");
    }

    const { parent, shareOrder } = found;
    const status = effectiveOrderStatus(shareOrder.status, orderDeadline(shareOrder), Date.now());

    if (isOrderPaid(status)) {
      throw new ConvexError("Tu parte ya está pagada");
    }

    if (status === "cancelled" || status === "expired" || shareOrder.settlementException) {
      throw new ConvexError("Este cobro ya no está disponible");
    }

    const bankAccount = await getReceivingBankAccount(ctx, parent, null);

    if (!bankAccount) {
      throw new ConvexError("Este cobro aún no puede recibir pagos");
    }

    return { order: shareOrder, business: null, bankAccount };
  },
});

export const getRefreshTarget = internalQuery({
  args: { publicId: v.string(), sessionToken: v.string() },
  handler: async (ctx, args) => {
    const found = await loadSession(ctx, args.publicId, args.sessionToken);

    if (!found) {
      return null;
    }

    return (
      (await findUnresolvedPayment(ctx.db, found.shareOrder._id, Date.now())) ??
      (await ctx.db
        .query("payments")
        .withIndex("by_order", (q) => q.eq("orderId", found.shareOrder._id))
        .order("desc")
        .first())
    );
  },
});

/** Re-checks Request-scoped phone proof and returns the claim result. Rate limited. */
export const verifyAndClaim = action({
  args: {
    publicId: v.string(),
    phone: v.string(),
    code: v.string(),
    amountCents: v.number(),
    version: v.optional(v.number()),
  },
  returns: claimResult,
  handler: async (ctx, args): Promise<ClaimResult> => {
    const verifier = phoneVerifier();

    if (!verifier) {
      throw new ConvexError("La verificación de teléfono aún no está disponible.");
    }

    const phone = normalizeMxPhone(args.phone);

    if (!phone) {
      throw new ConvexError("Escribe un celular de 10 dígitos");
    }

    const phoneHash = await phoneProofHash(args.publicId, phone);

    for (const [name, key] of [
      ["verifyRequest", args.publicId],
      ["verifyPhone", phoneHash],
    ] as const) {
      const { ok } = await rateLimiter.limit(ctx, name, { key });

      if (!ok) {
        throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
      }
    }

    if (!verifier.check(args.publicId, phone, args.code.trim())) {
      throw new ConvexError("El código no es correcto");
    }

    const result: ClaimResult = await ctx.runMutation(internal.requestSplit.claimShare, {
      publicId: args.publicId,
      phoneHash,
      amountCents: args.amountCents,
      version: args.version,
    });

    return result;
  },
});

/**
 * Private status of the guest's own share. The session token is the only proof: another
 * link holder, or a token from a different Request, reads nothing.
 */
export const getShare = query({
  args: { publicId: v.string(), sessionToken: v.string() },
  handler: async (ctx, args) => {
    const found = await loadSession(ctx, args.publicId, args.sessionToken);

    if (!found) {
      return null;
    }

    const { shareOrder } = found;
    const now = Date.now();
    const paid = isOrderPaid(shareOrder.status);
    const status = effectiveOrderStatus(shareOrder.status, orderDeadline(shareOrder), now);
    const open = !paid && isOrderOpen(status) && !shareOrder.settlementException;

    const active =
      open && guestCheckoutEnabled() ? await findActivePayment(ctx.db, shareOrder._id, now) : null;

    const shown = active?.method === "codi_qr" && active.qrString ? active : null;

    const pending = paid ? null : await findUnresolvedPayment(ctx.db, shareOrder._id, now);

    return {
      amountCents: shareOrder.totalCents,
      state: paid ? ("paid" as const) : open ? ("open" as const) : ("closed" as const),
      reference: chargeDescription(shareOrder, null),
      // An earlier attempt that may still settle: shown as non-payable, never replaced.
      unresolved: pending !== null && pending._id !== shown?._id,
      attempt: shown
        ? {
            confirming: shown.status === "processing",
            qrString: shown.qrString ?? "",
            expiresAt: shown.expiresAt ?? null,
          }
        : null,
    };
  },
});
