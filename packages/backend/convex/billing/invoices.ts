import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, query } from "../_generated/server";
import type { DatabaseReader, MutationCtx, QueryCtx } from "../_generated/server";
import {
  BILLING_CAP_CENTS,
  BILLING_COUNT_LIMIT,
  BILLING_FREE_ORDERS,
  BILLING_TIME_ZONE,
  BILLING_UNIT_AMOUNT_CENTS,
  billableOrderCount,
  billingPeriodAt,
  billingPeriodForMonth,
  INVOICE_DUE_DAYS,
  invoiceAmountCents,
  invoiceNumber,
  splitIva,
} from "../lib/billing";
import { canTransition, INVOICE_TRANSITIONS, isOrderPaid } from "../lib/stateMachines";
import { invoiceStatusValidator } from "../schema";
import { UNPUBLISHED_PAYMENT_MS, UNPUBLISHED_PUSH_PAYMENT_MS } from "../pey/queries";
import { legacyQrImageUrl } from "../pey/qrCompatibility";
import { isBillingEnabled as billingEnabled } from "./switch";

const DAY_MS = 86_400_000;
const OVERDUE_BATCH = 200;

async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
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
 * Pedidos pagados del negocio dentro de un periodo. Lee por el índice de
 * `paidAt`, así que el costo depende solo de las ventas del mes, no de la
 * tabla completa. `capped` marca que el negocio rebasó el tope de lectura.
 */
export async function countPaidOrders(
  db: DatabaseReader,
  businessId: Id<"businesses">,
  start: number,
  end: number,
): Promise<{ count: number; capped: boolean }> {
  const orders = await db
    .query("orders")
    .withIndex("by_business_paid_at", (q) =>
      q.eq("businessId", businessId).gte("paidAt", start).lt("paidAt", end),
    )
    .take(BILLING_COUNT_LIMIT);

  return {
    count: orders.filter((order) => isOrderPaid(order.status)).length,
    capped: orders.length === BILLING_COUNT_LIMIT,
  };
}

/** Pago vigente de una factura: se reutiliza para no mandar dos veces el mismo cobro. */
export async function findActiveInvoicePayment(
  db: DatabaseReader,
  invoiceId: Id<"businessInvoices">,
  now = Date.now(),
) {
  const payments = await db
    .query("payments")
    .withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId))
    .order("desc")
    .take(10);

  return (
    payments.find((payment) => {
      if (payment.status !== "pending" && payment.status !== "processing") {
        return false;
      }

      if (payment.expiresAt) {
        return payment.expiresAt > now;
      }

      if (payment.peyReference) {
        return true;
      }

      // Un push sin referencia sigue siendo pagable hasta que cierra su ventana de CoDi.
      const unpublishedWindow =
        payment.method === "codi_push" ? UNPUBLISHED_PUSH_PAYMENT_MS : UNPUBLISHED_PAYMENT_MS;

      return payment.createdAt > now - unpublishedWindow;
    }) ?? null
  );
}

/**
 * Emite la factura de un negocio para un mes ya cerrado. Es idempotente: si la
 * factura de ese negocio y ese periodo ya existe, no toca nada. Un negocio con
 * 30 pedidos o menos no recibe factura.
 */
export const invoiceBusiness = internalMutation({
  args: {
    businessId: v.id("businesses"),
    periodKey: v.string(),
  },
  handler: async (ctx, args) => {
    if (!billingEnabled()) {
      return { outcome: "disabled" as const };
    }

    const period = billingPeriodForMonth(args.periodKey);
    const business = await ctx.db.get(args.businessId);

    if (!business) {
      return { outcome: "missing_business" as const };
    }

    // Solo se factura lo vendido: un mes en curso todavía puede tener más pedidos.
    if (period.end > Date.now()) {
      return { outcome: "period_open" as const };
    }

    const existing = await ctx.db
      .query("businessInvoices")
      .withIndex("by_business_period", (q) =>
        q.eq("businessId", business._id).eq("periodKey", period.key),
      )
      .unique();

    if (existing) {
      // Sin intento de cobro previo: una corrida interrumpida dejó esta factura sin cobrar.
      return {
        outcome: "exists" as const,
        invoiceId: existing._id,
        needsCollection:
          existing.lastChargeAttemptAt === undefined &&
          (existing.status === "pending" || existing.status === "overdue"),
      };
    }

    const { count } = await countPaidOrders(ctx.db, business._id, period.start, period.end);
    const amountCents = invoiceAmountCents(count);

    if (amountCents === 0) {
      return { outcome: "below_minimum" as const, paidOrderCount: count };
    }

    const now = Date.now();
    const { subtotalCents, ivaCents } = splitIva(amountCents);

    const invoiceId = await ctx.db.insert("businessInvoices", {
      businessId: business._id,
      ownerId: business.ownerId,
      // Determinista por negocio y mes: la referencia del cobro no cambia si se repite.
      number: invoiceNumber(period.key, business._id.toString()),
      periodKey: period.key,
      periodStart: period.start,
      periodEnd: period.end,
      paidOrderCount: count,
      freeOrderCount: BILLING_FREE_ORDERS,
      billableOrderCount: billableOrderCount(count),
      unitAmountCents: BILLING_UNIT_AMOUNT_CENTS,
      capCents: BILLING_CAP_CENTS,
      amountCents,
      subtotalCents,
      ivaCents,
      currency: "MXN",
      status: "pending",
      issuedAt: now,
      dueAt: now + INVOICE_DUE_DAYS * DAY_MS,
      facturaState: "none",
      createdAt: now,
      updatedAt: now,
    });

    return { outcome: "created" as const, invoiceId, amountCents };
  },
});

/** Pasa a vencidas las facturas que cumplieron su fecha límite sin pagarse. */
export const markOverdueInvoices = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!billingEnabled()) {
      return { marked: 0 };
    }

    const now = Date.now();

    const due = await ctx.db
      .query("businessInvoices")
      .withIndex("by_status_due", (q) => q.eq("status", "pending").lte("dueAt", now))
      .take(OVERDUE_BATCH);

    for (const invoice of due) {
      if (!canTransition(INVOICE_TRANSITIONS, invoice.status, "overdue")) {
        continue;
      }

      await ctx.db.patch(invoice._id, { status: "overdue", overdueAt: now, updatedAt: now });
    }

    return { marked: due.length };
  },
});

/** Anula una factura emitida por error (soporte). Una factura pagada no se anula. */
export const voidInvoice = internalMutation({
  args: { invoiceId: v.id("businessInvoices") },
  handler: async (ctx, args) => {
    const invoice = await ctx.db.get(args.invoiceId);

    if (!invoice) {
      throw new ConvexError("Factura no encontrada");
    }

    if (!canTransition(INVOICE_TRANSITIONS, invoice.status, "void")) {
      throw new ConvexError("Esta factura ya no se puede anular");
    }

    const now = Date.now();

    await ctx.db.patch(invoice._id, {
      status: "void",
      voidedAt: now,
      lastChargeError: undefined,
      updatedAt: now,
    });

    return { invoiceId: invoice._id };
  },
});

/** Negocios a facturar, uno por página, para que la acción mensual no lea de más. */
export const listBusinessesPage = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const result = await ctx.db.query("businesses").paginate(args.paginationOpts);

    return {
      ...result,
      page: result.page.map((business) => ({ businessId: business._id })),
    };
  },
});

/**
 * Página de facturas de un periodo que todavía no tienen ningún intento de cobro y
 * cuyo dueño tiene celular. El cobro mensual avanza por páginas con cursor, así
 * cubre todo el periodo y una corrida interrumpida se retoma en la siguiente.
 */
export const listCollectable = internalQuery({
  args: {
    periodKey: v.string(),
    paginationOpts: paginationOptsValidator,
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    const result = await ctx.db
      .query("businessInvoices")
      .withIndex("by_period", (q) => q.eq("periodKey", args.periodKey))
      .paginate(args.paginationOpts);

    const collectable: Array<{ invoiceId: Id<"businessInvoices">; ownerPhone: string }> = [];

    for (const invoice of result.page) {
      if (collectable.length >= args.limit) {
        break;
      }

      if (invoice.lastChargeAttemptAt !== undefined) {
        continue;
      }

      if (invoice.status !== "pending" && invoice.status !== "overdue") {
        continue;
      }

      const owner = await ctx.db.get(invoice.ownerId);

      if (!owner?.phone) {
        continue;
      }

      collectable.push({ invoiceId: invoice._id, ownerPhone: owner.phone });
    }

    return {
      collectable,
      isDone: result.isDone,
      continueCursor: result.continueCursor,
      pageSize: result.page.length,
    };
  },
});

/** Contexto de cobro de una factura; con `authUserId` solo la ve su dueño. */
export const getInvoiceForCharge = internalQuery({
  args: {
    invoiceId: v.id("businessInvoices"),
    authUserId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const invoice = await ctx.db.get(args.invoiceId);

    if (!invoice) {
      throw new ConvexError("Factura no encontrada");
    }

    const authUserId = args.authUserId;

    if (authUserId !== undefined) {
      const viewer = await ctx.db
        .query("users")
        .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
        .unique();

      if (!viewer || viewer._id !== invoice.ownerId) {
        throw new ConvexError("No tienes acceso a esta factura");
      }
    }

    const owner = await ctx.db.get(invoice.ownerId);
    const business = await ctx.db.get(invoice.businessId);

    return {
      invoice,
      businessName: business?.name ?? "Cozi negocios",
      ownerPhone: owner?.phone,
    };
  },
});

function summarizeInvoice(invoice: Doc<"businessInvoices">) {
  return {
    invoiceId: invoice._id,
    number: invoice.number,
    periodKey: invoice.periodKey,
    status: invoice.status,
    amountCents: invoice.amountCents,
    subtotalCents: invoice.subtotalCents,
    ivaCents: invoice.ivaCents,
    paidOrderCount: invoice.paidOrderCount,
    billableOrderCount: invoice.billableOrderCount,
    freeOrderCount: invoice.freeOrderCount,
    currency: invoice.currency,
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    paidAt: invoice.paidAt ?? null,
    facturaState: invoice.facturaState,
    lastChargeAttemptAt: invoice.lastChargeAttemptAt ?? null,
    lastChargeError: invoice.lastChargeError ?? null,
  };
}

/** Si el cobro mensual está encendido en este deployment. */
export const isBillingEnabled = query({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);

    return { enabled: billingEnabled() };
  },
});

/**
 * Uso del mes en curso y facturas del negocio. Es solo lectura para el panel:
 * el monto que se cobra siempre se calcula en la emisión de la factura.
 */
export const getBusinessBilling = query({
  args: { businessId: v.id("businesses"), supportsQrString: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const business = await ctx.db.get(args.businessId);

    if (!business || business.ownerId !== viewer._id) {
      throw new ConvexError("Negocio no encontrado");
    }

    const now = Date.now();
    const period = billingPeriodAt(now);
    // El rango termina en el cierre del mes, no en "ahora": así cada pedido nuevo del
    // mes cae dentro del rango leído y vuelve a correr la suscripción del panel.
    const { count, capped } = await countPaidOrders(ctx.db, business._id, period.start, period.end);

    const invoices = await ctx.db
      .query("businessInvoices")
      .withIndex("by_business_issued", (q) => q.eq("businessId", business._id))
      .order("desc")
      .take(12);

    // Las deudas vivas se buscan aparte del historial: una factura vieja sin pagar no
    // debe desaparecer solo porque ya hay más de 12 facturas emitidas.
    const outstanding = [
      ...(await ctx.db
        .query("businessInvoices")
        .withIndex("by_business_status_due", (q) =>
          q.eq("businessId", business._id).eq("status", "pending"),
        )
        .take(5)),
      ...(await ctx.db
        .query("businessInvoices")
        .withIndex("by_business_status_due", (q) =>
          q.eq("businessId", business._id).eq("status", "overdue"),
        )
        .take(5)),
    ].sort((a, b) => a.dueAt - b.dueAt);

    const unpaid = outstanding[0];

    const activePayment = unpaid ? await findActiveInvoicePayment(ctx.db, unpaid._id, now) : null;

    return {
      enabled: billingEnabled(),
      usage: {
        periodKey: period.key,
        timeZone: BILLING_TIME_ZONE,
        paidOrderCount: count,
        countedUpTo: BILLING_COUNT_LIMIT,
        capped,
        freeOrderCount: BILLING_FREE_ORDERS,
        billableOrderCount: billableOrderCount(count),
        estimatedAmountCents: invoiceAmountCents(count),
        unitAmountCents: BILLING_UNIT_AMOUNT_CENTS,
        capCents: BILLING_CAP_CENTS,
        currency: "MXN" as const,
      },
      invoices: invoices.map(summarizeInvoice),
      outstanding: outstanding.map(summarizeInvoice),
      activeCharge:
        activePayment && unpaid
          ? {
              invoiceId: unpaid._id,
              paymentId: activePayment._id,
              method: activePayment.method,
              status: activePayment.status,
              qrString: activePayment.qrString ?? null,
              qrImageUrl: legacyQrImageUrl(activePayment, args.supportsQrString) ?? null,
              deepLink: activePayment.deepLink ?? null,
              expiresAt: activePayment.expiresAt ?? null,
            }
          : null,
    };
  },
});

/** Facturas de un periodo, para revisión interna del cierre mensual. */
export const listPeriodInvoices = internalQuery({
  args: {
    periodKey: v.string(),
    status: v.optional(invoiceStatusValidator),
  },
  handler: async (ctx, args) => {
    const invoices = await ctx.db
      .query("businessInvoices")
      .withIndex("by_period", (q) => q.eq("periodKey", args.periodKey))
      .take(500);

    const filtered = args.status
      ? invoices.filter((invoice) => invoice.status === args.status)
      : invoices;

    return {
      periodKey: args.periodKey,
      totalCents: filtered.reduce((sum, invoice) => sum + invoice.amountCents, 0),
      invoices: filtered.map(summarizeInvoice),
    };
  },
});
