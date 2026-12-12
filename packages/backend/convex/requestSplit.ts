import { getReceivingBankAccount } from "./lib/bankAccounts";
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { effectiveOrderStatus, orderDeadline } from "./lib/expiry";
import {
  chargeDescription,
  guestCheckoutEnabled,
  guestCheckoutMock,
  guestPaymentView,
  isShareableRequest,
} from "./lib/guestCheckout";
import { makePublicId } from "./lib/identifiers";
import { requestTotalPatch } from "./lib/p2pAmount";
import {
  allocateEqual,
  customSplitProblem,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  normalizeMxPhone,
  phoneProofHash,
  phoneVerifier,
} from "./lib/requestSplit";
import {
  finalizeClosureIfResolved,
  unresolvedPaymentIds,
  unresolvedSharePayments,
} from "./lib/requestClosure";
import { releaseEvidence } from "./lib/shareRelease";
import type { ReleaseEvidence } from "./lib/shareRelease";
import { loadSession, loadSplitParent, splitProgress } from "./lib/splitProgress";
import { isOrderOpen, isOrderPaid } from "./lib/stateMachines";
import { closeUnpublishedAttempts } from "./pey/mutations";
import { findActivePayment, findExposedAttempt, findUnresolvedPayment } from "./pey/queries";

const rateLimiter = new RateLimiter(components.rateLimiter, {
  verifyRequest: { kind: "fixed window", rate: 30, period: MINUTE },
  verifyPhone: { kind: "fixed window", rate: 5, period: MINUTE },
});

export async function getOwner(ctx: QueryCtx | MutationCtx) {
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

async function hasRequestClaim(ctx: QueryCtx, parentId: Id<"orders">) {
  // Releasing a claim makes its share available again but keeps the original terms locked.
  const claim = await ctx.db
    .query("requestClaims")
    .withIndex("by_parent_phone", (q) => q.eq("parentId", parentId))
    .first();

  return claim !== null;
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
  totalCents: number | undefined,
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

  if (order.billSplitSourceOrderId) {
    throw new ConvexError("Las partes de una cuenta ya pagada no se pueden cambiar");
  }

  if (order.closure) {
    throw new ConvexError("Este cobro ya se cerró. Crea uno nuevo para cobrar lo que falta.");
  }

  const status = effectiveOrderStatus(order.status, orderDeadline(order), Date.now());

  if (!isOrderOpen(status) || order.settlementException) {
    throw new ConvexError("Este cobro ya no está abierto");
  }

  const totals =
    totalCents !== undefined && totalCents !== order.totalCents
      ? requestTotalPatch(order, totalCents)
      : null;

  const amounts = plan(totals?.totalCents ?? order.totalCents);

  if (typeof amounts === "string") {
    throw new ConvexError(amounts);
  }

  if (await hasRequestClaim(ctx, order._id)) {
    throw new ConvexError("Alguien ya reservó una parte, así que ya no se pueden cambiar");
  }

  const existing = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", order._id))
    .collect();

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

  const split = {
    publicCheckout: true,
    splitRole: "parent" as const,
    splitVersion: (order.splitVersion ?? 0) + 1,
    updatedAt: Date.now(),
  };

  await ctx.db.patch(order._id, totals ? { ...split, ...totals, requestTotalEdited: true } : split);

  return { publicId: order.publicId, shares: amounts };
}

export const configureEqualSplit = mutation({
  args: { orderId: v.id("orders"), groupSize: v.number(), totalCents: v.optional(v.number()) },
  handler: async (ctx, args) =>
    await saveSplit(
      ctx,
      args.orderId,
      args.totalCents,
      (total) =>
        allocateEqual(total, args.groupSize) ??
        `Elige entre ${MIN_GROUP_SIZE} y ${MAX_GROUP_SIZE} personas, con al menos $10 MXN por parte`,
    ),
});

/** Exact custom amounts in centavos: each chargeable, and together exactly the total. */
export const configureCustomSplit = mutation({
  args: {
    orderId: v.id("orders"),
    amountsCents: v.array(v.number()),
    totalCents: v.optional(v.number()),
  },
  handler: async (ctx, args) =>
    await saveSplit(
      ctx,
      args.orderId,
      args.totalCents,
      (total) => customSplitProblem(total, args.amountsCents) ?? args.amountsCents,
    ),
});

/** Requester progress: counts and confirmed amounts, never who is paying. */
export const getRequesterProgress = query({
  args: { orderId: v.id("orders"), displayNow: v.number() },
  handler: async (ctx, args) => {
    const owner = await getOwner(ctx);
    const order = await ctx.db.get(args.orderId);

    if (!order || order.sellerId !== owner._id || order.splitRole !== "parent") {
      return null;
    }

    const [split, hasClaim] = await Promise.all([
      splitProgress(ctx, order, args.displayNow),
      hasRequestClaim(ctx, order._id),
    ]);

    const progress = { ...split, hasClaim };
    const closure = order.closure;

    if (!closure || isOrderPaid(order.status)) {
      return { ...progress, closure: null };
    }

    const final = closure.finalizedAt !== undefined;

    const replacement = closure.replacementOrderId
      ? await ctx.db.get(closure.replacementOrderId)
      : null;

    return {
      ...progress,
      closure: {
        state: final ? ("closed" as const) : ("closing" as const),
        // Payments still being confirmed: the closure waits on these, never on a clock.
        pendingPaymentIds: final ? [] : await unresolvedPaymentIds(ctx, order),
        remainingCents: final ? (closure.remainingCents ?? progress.outstandingCents) : null,
        replacementPublicId: replacement?.publicId ?? null,
      },
    };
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

/** Gives a share back once its claim provably cannot settle. Paid claims are never released. */
async function releaseClaim(
  ctx: MutationCtx,
  claim: Doc<"requestClaims">,
  shareOrder: Doc<"orders">,
  evidence: ReleaseEvidence,
  now: number,
) {
  await closeUnpublishedAttempts(ctx, shareOrder._id);
  await ctx.db.patch(claim._id, { releasedAt: now, releaseReason: evidence });
  await ctx.db.patch(claim.shareId, { claimId: undefined });
  // Cancelled orders refuse a new attempt; a late payment still lands as a support exception.
  await ctx.db.patch(shareOrder._id, { status: "cancelled", cancelledAt: now, updatedAt: now });
}

async function releaseAbandoned(ctx: MutationCtx, parentId: Id<"orders">, now: number) {
  const shares = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", parentId))
    .collect();

  for (const share of shares) {
    const claim = share.claimId ? await ctx.db.get(share.claimId) : null;
    const shareOrder = claim ? await ctx.db.get(claim.shareOrderId) : null;

    const evidence =
      claim && shareOrder ? await releaseEvidence(ctx.db, claim, shareOrder, now) : null;

    if (claim && shareOrder && evidence) {
      await releaseClaim(ctx, claim, shareOrder, evidence, now);
    }
  }
}

/** Finds the phone's unpaid claim or latest paid claim, and keeps its full history for retries. */
async function currentClaim(ctx: MutationCtx, parentId: Id<"orders">, phoneHash: string) {
  const claims = await ctx.db
    .query("requestClaims")
    .withIndex("by_parent_phone", (q) => q.eq("parentId", parentId).eq("phoneHash", phoneHash))
    .collect();

  let latest: Doc<"requestClaims"> | null = null;

  for (const claim of claims) {
    if (claim.releasedAt !== undefined) {
      continue;
    }

    const order = await ctx.db.get(claim.shareOrderId);

    if (order && !isOrderPaid(order.status)) {
      return { claim, open: true, claims };
    }

    latest = claim;
  }

  return { claim: latest, open: false, claims };
}

/** Reserves the share matching `amountCents` and opens its payment order. `null` if none is free. */
async function reserveShare(
  ctx: MutationCtx,
  parent: Doc<"orders">,
  phoneHash: string,
  amountCents: number,
  now: number,
  operationKey?: string,
) {
  const status = effectiveOrderStatus(parent.status, orderDeadline(parent), now);

  if (parent.closure) {
    throw new ConvexError("Quien te cobra dejó de cobrar. Ya no se pueden reservar partes.");
  }

  if (!isOrderOpen(status) || parent.settlementException) {
    throw new ConvexError("Este cobro ya no está disponible");
  }

  // The same eligibility rule as every other charge: the requester's verified personal account.
  if (!(await getReceivingBankAccount(ctx.db, parent.sellerId))) {
    throw new ConvexError("Este cobro aún no puede recibir pagos");
  }

  await releaseAbandoned(ctx, parent._id, now);

  const shares = await ctx.db
    .query("requestShares")
    .withIndex("by_parent", (q) => q.eq("parentId", parent._id))
    .collect();

  const share = shares.find((item) => !item.claimId && item.amountCents === amountCents);

  if (!share) {
    return null;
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
    phoneHash,
    operationKey,
    createdAt: now,
  });

  await ctx.db.patch(share._id, { claimId });

  return claimId;
}

async function newSession(ctx: MutationCtx, claimId: Id<"requestClaims">, now: number) {
  const token = `${makePublicId()}${makePublicId()}`;

  await ctx.db.insert("requestSessions", { claimId, token, createdAt: now });

  return token;
}

/**
 * Atomic claim. The first claim for a phone reserves a matching share and opens its own
 * payment order; the same phone again (e.g. on a second device) gets its live share back
 * with a fresh session and never a second one. Abandoned claims are released first.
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

    // An explicit recovery (zero) has no selected amount. For a new selection, check the
    // terms before resuming any existing claim, in the same transaction as the reservation.
    if (
      args.amountCents !== 0 &&
      (args.version !== undefined || parent.requestTotalEdited) &&
      args.version !== (parent.splitVersion ?? 0)
    ) {
      return { status: "unavailable" as const, changed: true };
    }

    const now = Date.now();
    const { claim: existing } = await currentClaim(ctx, parent._id, args.phoneHash);

    if (existing) {
      return {
        status: "recovered" as const,
        sessionToken: await newSession(ctx, existing._id, now),
      };
    }

    const claimId = await reserveShare(ctx, parent, args.phoneHash, args.amountCents, now);

    if (!claimId) {
      return { status: "unavailable" as const };
    }

    return { status: "claimed" as const, sessionToken: await newSession(ctx, claimId, now) };
  },
});

const anotherResult = v.union(
  v.object({
    status: v.union(v.literal("claimed"), v.literal("resumed")),
    sessionToken: v.string(),
  }),
  v.object({ status: v.literal("unavailable") }),
);

/**
 * "Pagar otra parte": a guest whose own share is paid explicitly covers one more. The guest
 * confirms what they already paid and the extra amount; both are checked here, so a stale
 * screen cannot add a share. `operationKey` makes a retry or reload resume the same claim
 * instead of taking another, and a phone with an unpaid claim resumes that one.
 */
export const claimAnotherShare = mutation({
  args: {
    publicId: v.string(),
    sessionToken: v.string(),
    amountCents: v.number(),
    confirmedPaidCents: v.number(),
    operationKey: v.string(),
  },
  returns: anotherResult,
  handler: async (ctx, args) => {
    const found = await loadSession(ctx, args.publicId, args.sessionToken);

    if (!found) {
      throw new ConvexError("Verifica tu teléfono para pagar otra parte");
    }

    if (args.operationKey.length < 8 || args.operationKey.length > 64) {
      throw new ConvexError("Operación inválida");
    }

    const { claim, parent } = found;
    const now = Date.now();

    const resume = async (target: Doc<"requestClaims">) => {
      const session = await ctx.db
        .query("requestSessions")
        .withIndex("by_claim", (q) => q.eq("claimId", target._id))
        .first();

      return {
        status: "resumed" as const,
        sessionToken: session?.token ?? (await newSession(ctx, target._id, now)),
      };
    };

    const { open, claim: current, claims } = await currentClaim(ctx, parent._id, claim.phoneHash);

    const repeated = claims.find(
      (item) => item.operationKey === args.operationKey && item.releasedAt === undefined,
    );

    if (repeated) {
      return await resume(repeated);
    }

    if (claims.some((item) => item.operationKey === args.operationKey)) {
      return { status: "unavailable" as const };
    }

    if (open && current) {
      return await resume(current);
    }

    let paidCents = 0;

    for (const item of claims) {
      const order = item.releasedAt === undefined ? await ctx.db.get(item.shareOrderId) : null;

      if (order && isOrderPaid(order.status)) {
        paidCents += order.totalCents;
      }
    }

    if (paidCents !== args.confirmedPaidCents) {
      throw new ConvexError("Tus pagos cambiaron. Revisa los montos y confirma de nuevo.");
    }

    const claimId = await reserveShare(
      ctx,
      parent,
      claim.phoneHash,
      args.amountCents,
      now,
      args.operationKey,
    );

    if (!claimId) {
      return { status: "unavailable" as const };
    }

    return { status: "claimed" as const, sessionToken: await newSession(ctx, claimId, now) };
  },
});

/**
 * Test-only provider simulation: records that the provider closed a share's QR. Real CoDi QRs
 * have no documented closure signal, so this is refused outside the explicit `PEY_MODE=mock`
 * stub and never inferred from a lapsed timer, an empty lookup or a failed/expired report.
 */
export const simulateProviderClosure = internalMutation({
  args: { paymentId: v.id("payments") },
  handler: async (ctx, args) => {
    if (!guestCheckoutMock()) {
      throw new ConvexError("Solo disponible en modo de pruebas");
    }

    const payment = await ctx.db.get(args.paymentId);
    const shareOrderId = payment?.orderId;

    const claim = shareOrderId
      ? await ctx.db
          .query("requestClaims")
          .withIndex("by_share_order", (q) => q.eq("shareOrderId", shareOrderId))
          .unique()
      : null;

    if (!payment || !claim || (payment.status !== "pending" && payment.status !== "expired")) {
      throw new ConvexError("Este pago no puede marcarse como cerrado");
    }

    await ctx.db.patch(claim._id, {
      providerClosedPaymentIds: [...(claim.providerClosedPaymentIds ?? []), payment._id],
    });

    // A stopped Request that was waiting only on this attempt can now close.
    await finalizeClosureIfResolved(ctx, claim.parentId);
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

    if (parent.closure) {
      throw new ConvexError("Quien te cobra dejó de cobrar. Ya no se generan nuevos pagos.");
    }

    if (status === "cancelled" || status === "expired" || shareOrder.settlementException) {
      throw new ConvexError("Este cobro ya no está disponible");
    }

    const bankAccount = await getReceivingBankAccount(ctx.db, parent.sellerId);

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
      (found.shareOrder.paymentId ? await ctx.db.get(found.shareOrder.paymentId) : null) ??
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
  args: { publicId: v.string(), sessionToken: v.string(), displayNow: v.number() },
  handler: async (ctx, args) => {
    const found = await loadSession(ctx, args.publicId, args.sessionToken);

    if (!found) {
      return null;
    }

    const { shareOrder } = found;
    const now = args.displayNow;
    const paid = isOrderPaid(shareOrder.status);
    const status = effectiveOrderStatus(shareOrder.status, orderDeadline(shareOrder), now);

    const open =
      !paid && isOrderOpen(status) && !shareOrder.settlementException && !found.parent.closure;

    const active =
      open && guestCheckoutEnabled() ? await findActivePayment(ctx.db, shareOrder._id, now) : null;

    // Once the Request is stopped, "may still settle" uses the closure rule (published attempts
    // wait for the provider), so the guest is told we are confirming rather than that it is over.
    const pending = paid
      ? null
      : found.parent.closure
        ? ((await unresolvedSharePayments(ctx, found.claim, shareOrder))[0] ?? null)
        : await findUnresolvedPayment(ctx.db, shareOrder._id, now);

    // What this phone has confirmed in this Request, so "Pagar otra parte" can state it exactly.
    const phoneClaims = await ctx.db
      .query("requestClaims")
      .withIndex("by_parent_phone", (q) =>
        q.eq("parentId", found.parent._id).eq("phoneHash", found.claim.phoneHash),
      )
      .collect();

    let paidCents = 0;

    for (const item of phoneClaims) {
      const order = item.releasedAt === undefined ? await ctx.db.get(item.shareOrderId) : null;

      if (order && isOrderPaid(order.status)) {
        paidCents += order.totalCents;
      }
    }

    const parentOpen =
      isOrderOpen(effectiveOrderStatus(found.parent.status, orderDeadline(found.parent), now)) &&
      !found.parent.settlementException &&
      !found.parent.closure;

    return {
      amountCents: shareOrder.totalCents,
      paidCents,
      canPayAnother: paid && parentOpen,
      state: paid ? ("paid" as const) : open ? ("open" as const) : ("closed" as const),
      reference: chargeDescription(shareOrder, null),
      ...guestPaymentView(active, pending),
    };
  },
});
