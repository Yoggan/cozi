import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery, query } from "../_generated/server";
import type { DatabaseReader, QueryCtx } from "../_generated/server";
import { getReceivingBankAccount, isTestSendDestination } from "../lib/bankAccounts";
import { effectiveOrderStatus, orderDeadline } from "../lib/expiry";
import { isPublicObligation } from "../lib/guestCheckout";
import { normalizeMxPhone } from "../lib/requestSplit";
import { isOrderOpen, isOrderPaid, isTakingOrders } from "../lib/stateMachines";
import { CODI_PUSH_WINDOW_MS } from "./client";

export const UNPUBLISHED_PAYMENT_MS = 2 * 60 * 1000;
export const UNPUBLISHED_PUSH_PAYMENT_MS = CODI_PUSH_WINDOW_MS;

// The token grants a minimal preview, never access to the order or the seller's bank details.
async function scanContext(ctx: QueryCtx, token: string) {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity || !/^[a-f0-9]{32}$/.test(token)) {
    return null;
  }

  const buyer = await getViewerByAuthId(ctx, identity.subject);

  if (!buyer) {
    return null;
  }

  const order = await ctx.db
    .query("orders")
    .withIndex("by_scan_token", (q) => q.eq("scanToken", token))
    .unique();

  if (
    !order?.businessId ||
    order.sellerId === buyer._id ||
    (order.buyerId && order.buyerId !== buyer._id) ||
    order.splitRole ||
    order.settlementException
  ) {
    return null;
  }

  if (order.scanPayment && order.buyerId === buyer._id) {
    return { kind: "claimed" as const, publicId: order.publicId };
  }

  if (
    order.paymentId ||
    !isOrderOpen(effectiveOrderStatus(order.status, orderDeadline(order), Date.now()))
  ) {
    return null;
  }

  const business = await ctx.db.get(order.businessId);

  if (!business || !isTakingOrders(business)) {
    return null;
  }

  const bankAccount = await getReceivingBankAccount(ctx.db, business);

  if (!bankAccount) {
    return null;
  }

  const phone =
    buyer.phoneVerified && buyer.phone ? normalizeMxPhone(buyer.phone)?.slice(-10) : undefined;

  return { kind: "ready" as const, order, business, bankAccount, buyerId: buyer._id, phone };
}

export const previewMerchantQr = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const data = await scanContext(ctx, token);

    if (!data || data.kind === "claimed") {
      return data;
    }

    return {
      kind: data.kind,
      merchant: data.business.name,
      totalCents: data.order.totalCents,
      lastFour: data.phone?.slice(-4) ?? null,
    };
  },
});

export const getMerchantCharge = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const data = await scanContext(ctx, token);

    if (!data || data.kind !== "ready" || !data.phone) {
      throw new ConvexError("Revisa el pedido y verifica tu celular antes de pagar.");
    }

    return { ...data, phone: data.phone };
  },
});

export const listReconciliationIssues = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query("payments")
      .withIndex("by_reconciliationIssue", (q) => q.gt("reconciliationIssue", undefined))
      .paginate(paginationOpts);

    return {
      ...result,
      page: result.page.map((payment) => ({
        paymentId: payment._id,
        orderId: payment.orderId,
        method: payment.method,
        status: payment.status,
        issue: payment.reconciliationIssue,
        attempts: payment.reconciliationAttempts ?? 0,
        createdAt: payment.createdAt,
      })),
    };
  },
});

export const listSettlementExceptions = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query("payments")
      .withIndex("by_settlementException", (q) => q.gt("settlementException", undefined))
      .paginate(paginationOpts);

    return {
      ...result,
      page: result.page.map((payment) => ({
        paymentId: payment._id,
        orderId: payment.orderId,
        method: payment.method,
        status: payment.status,
        exception: payment.settlementException,
        amountCents: payment.amountCents,
        paidAt: payment.paidAt,
        peyCodiId: payment.peyCodiId,
        peyTransactionId: payment.peyTransactionId,
      })),
    };
  },
});

async function getViewerByAuthId(ctx: QueryCtx, authUserId: string) {
  return await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
    .unique();
}

/** Intento vigente de una orden. Se reutiliza para no generar doble cobro. */
export async function findActivePayment(
  db: DatabaseReader,
  orderId: Id<"orders">,
  now = Date.now(),
) {
  const payments = await db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .order("desc")
    .collect();

  return (
    payments.find((payment) => {
      if (payment.status !== "pending" && payment.status !== "processing") {
        return false;
      }

      if (payment.expiresAt) {
        return payment.expiresAt > now;
      }

      // Intento en vuelo (aún sin referencia de Pey): ventana corta.
      // Si ya hay cargo en Pey, se mantiene vigente hasta que el webhook lo cierre.
      if (payment.peyReference) {
        return true;
      }

      return payment.createdAt > now - UNPUBLISHED_PAYMENT_MS;
    }) ?? null
  );
}

/**
 * An attempt that may still settle. Only the provider can close one: a lapsed local deadline,
 * an expired-looking QR or an empty QR lookup prove nothing. A QR with no Pey reference was
 * never shown to anyone, so it stops counting once its in-flight window ends; a push may
 * already be at the payer's bank.
 */
export async function findUnresolvedPayment(
  db: DatabaseReader,
  orderId: Id<"orders">,
  now = Date.now(),
) {
  const payments = await db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .order("desc")
    .collect();

  return (
    payments.find(
      (payment) =>
        (payment.status === "pending" || payment.status === "processing") &&
        (payment.peyReference ||
          payment.method !== "codi_qr" ||
          payment.createdAt > now - UNPUBLISHED_PAYMENT_MS),
    ) ?? null
  );
}

/**
 * The Payment that blocks a replacement charge on this Order, whatever its local deadline: on a
 * private Order, one the bank is processing until reconciliation hands it to support; on a
 * public obligation or scanned Cozi QR, any attempt that may still settle.
 */
export async function findBlockingPayment(
  db: DatabaseReader,
  order: Doc<"orders">,
  now = Date.now(),
) {
  if (isPublicObligation(order) || order.scanPayment) {
    return await findUnresolvedPayment(db, order._id, now);
  }

  return await db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", order._id))
    .order("desc")
    .filter((q) =>
      q.and(q.eq(q.field("status"), "processing"), q.eq(q.field("reconciliationIssue"), undefined)),
    )
    .first();
}

/**
 * An attempt a payer may have seen, whatever its local status: a QR with a Pey reference or any
 * push/link. Local failed/expired is not proof it can no longer be paid, so none of these can
 * be excluded when a Request is about to become public. Only a QR with no reference is
 * provably unpublished.
 */
export async function findExposedAttempt(db: DatabaseReader, orderId: Id<"orders">) {
  const payments = await db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .collect();

  return payments.find((p) => p.peyReference || p.method !== "codi_qr") ?? null;
}

/**
 * True cuando alguna referencia del webhook ya pertenece a un pago normal. Evita que un
 * `numRef` de un cobro normal se confunda con el de un microcobro de comprobación.
 */
export const hasPaymentForReferences = internalQuery({
  args: {
    references: v.array(v.string()),
    transactionId: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    if (args.transactionId) {
      const byTransaction = await ctx.db
        .query("payments")
        .withIndex("by_pey_transaction_id", (q) =>
          q.eq("peyTransactionId", args.transactionId ?? undefined),
        )
        .first();

      if (byTransaction) {
        return true;
      }
    }

    for (const reference of args.references) {
      const matches = await Promise.all([
        ctx.db
          .query("payments")
          .withIndex("by_pey_reference", (q) => q.eq("peyReference", reference))
          .first(),
        ctx.db
          .query("payments")
          .withIndex("by_pey_payment_id", (q) => q.eq("peyPaymentId", reference))
          .first(),
        ctx.db
          .query("payments")
          .withIndex("by_pey_link_id", (q) => q.eq("peyPaymentLinkId", reference))
          .first(),
        ctx.db
          .query("payments")
          .withIndex("by_pey_codi_id", (q) => q.eq("peyCodiId", reference))
          .first(),
        ctx.db
          .query("payments")
          .withIndex("by_attempt_id", (q) => q.eq("attemptId", reference))
          .unique(),
        ctx.db
          .query("orders")
          .withIndex("by_public_id", (q) => q.eq("publicId", reference))
          .unique(),
      ]);

      if (matches.some(Boolean)) {
        return true;
      }
    }

    return false;
  },
});

/**
 * Contexto que necesita una acción para crear un cobro. Incluye la
 * autorización: solo el vendedor de la orden puede generar el QR/link.
 */
export const getOrderForCharge = internalQuery({
  args: {
    orderId: v.id("orders"),
    authUserId: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await getViewerByAuthId(ctx, args.authUserId);

    if (!viewer) {
      throw new ConvexError("Completa tu perfil antes de cobrar");
    }

    const order = await ctx.db.get(args.orderId);

    if (!order) {
      throw new ConvexError("Orden no encontrada");
    }

    // El vendedor o el comprador asignado a la orden pueden generar el cobro;
    // los fondos siempre van a la cuenta verificada del receptor/negocio.
    const isSeller = order.sellerId === viewer._id;
    const isBuyer = order.buyerId === viewer._id;

    if (!isSeller && !isBuyer) {
      throw new ConvexError("No tienes acceso a esta orden");
    }

    if (order.splitRole) {
      throw new ConvexError("Este cobro se paga por partes desde su enlace");
    }

    if (isOrderPaid(order.status)) {
      throw new ConvexError("La orden ya está pagada");
    }

    if (order.status === "cancelled" || order.status === "expired") {
      throw new ConvexError("La orden está cerrada");
    }

    if (order.settlementException) {
      throw new ConvexError(
        "Este pedido tiene un pago confirmado pendiente de revisión. No generes otro cobro.",
      );
    }

    const business = order.businessId ? await ctx.db.get(order.businessId) : null;

    if (order.businessId && !business) {
      throw new ConvexError("Negocio no encontrado");
    }

    if (business && !isTakingOrders(business)) {
      throw new ConvexError("El negocio no está aceptando pedidos");
    }

    const bankAccount = await getReceivingBankAccount(ctx.db, business ?? order.sellerId);

    if (!bankAccount) {
      throw new ConvexError(
        isSeller
          ? "Configura una cuenta bancaria verificada para recibir pagos"
          : business
            ? "El negocio aún no puede recibir pagos"
            : "Esa persona aún no puede recibir pagos",
      );
    }

    if (order.p2pKind === "send" && (await isTestSendDestination(bankAccount))) {
      throw new ConvexError("La cuenta de destino es de prueba. Inicia un nuevo envío.");
    }

    return { order, business, bankAccount };
  },
});

/** Contexto para reconciliar un pago: vendedor o comprador autenticado. */
export const getPaymentForRefresh = internalQuery({
  args: {
    paymentId: v.id("payments"),
    authUserId: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await getViewerByAuthId(ctx, args.authUserId);

    if (!viewer) {
      throw new ConvexError("Completa tu perfil");
    }

    const payment = await ctx.db.get(args.paymentId);

    if (!payment) {
      throw new ConvexError("Pago no encontrado");
    }

    const bankAccount = payment.bankAccountId ? await ctx.db.get(payment.bankAccountId) : null;
    const peyBankAccountId = bankAccount?.peyBankAccountId;

    const order = payment.orderId ? await ctx.db.get(payment.orderId) : null;

    if (order) {
      if (order.sellerId !== viewer._id && order.buyerId !== viewer._id) {
        throw new ConvexError("No tienes acceso a este pago");
      }

      return { payment, order, peyBankAccountId };
    }

    const invoice = payment.invoiceId ? await ctx.db.get(payment.invoiceId) : null;

    if (!invoice) {
      throw new ConvexError("Pago no encontrado");
    }

    if (invoice.ownerId !== viewer._id) {
      throw new ConvexError("No tienes acceso a este pago");
    }

    return { payment, order: null, invoice, peyBankAccountId };
  },
});

/** Contexto para refrescar una cuenta bancaria: solo su dueño. */
export const getBankAccountForRefresh = internalQuery({
  args: {
    bankAccountId: v.id("bankAccounts"),
    authUserId: v.string(),
  },
  handler: async (ctx, args) => {
    const viewer = await getViewerByAuthId(ctx, args.authUserId);

    if (!viewer) {
      throw new ConvexError("Completa tu perfil");
    }

    const account = await ctx.db.get(args.bankAccountId);

    if (!account) {
      throw new ConvexError("Cuenta bancaria no encontrada");
    }

    const business = account.businessId ? await ctx.db.get(account.businessId) : null;

    if (account.businessId ? business?.ownerId !== viewer._id : account.userId !== viewer._id) {
      throw new ConvexError("No tienes acceso a esta cuenta");
    }

    return { account };
  },
});

export const getViewer = internalQuery({
  args: { authUserId: v.string() },
  handler: async (ctx, args) => await getViewerByAuthId(ctx, args.authUserId),
});

export const getBusinessForOwner = internalQuery({
  args: {
    businessId: v.id("businesses"),
    ownerId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const business = await ctx.db.get(args.businessId);

    return business && business.ownerId === args.ownerId ? business : null;
  },
});
