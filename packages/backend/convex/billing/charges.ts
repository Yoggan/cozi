import { ConvexError, v } from "convex/values";

import { internalMutation } from "../_generated/server";
import { paymentMethodValidator } from "../schema";
import { findActiveInvoicePayment } from "./invoices";

/** Tope del error guardado en la factura; nunca incluye datos bancarios. */
const MAX_CHARGE_ERROR_LENGTH = 300;

/**
 * Crea (o reutiliza) el intento de cobro de una factura. Es la contraparte de
 * `pey.mutations.beginPayment` para cobros que no tienen orden: el pago vive en
 * la misma tabla `payments`, así que webhook, conciliación y reembolsos siguen
 * pasando por un solo camino.
 */
export const beginInvoicePayment = internalMutation({
  args: {
    invoiceId: v.id("businessInvoices"),
    method: paymentMethodValidator,
    attemptId: v.string(),
  },
  handler: async (ctx, args) => {
    const invoice = await ctx.db.get(args.invoiceId);

    if (!invoice) {
      throw new ConvexError("Factura no encontrada");
    }

    const byAttempt = await ctx.db
      .query("payments")
      .withIndex("by_attempt_id", (q) => q.eq("attemptId", args.attemptId))
      .unique();

    if (byAttempt) {
      return { existing: true, payment: byAttempt };
    }

    if (invoice.status !== "pending" && invoice.status !== "overdue") {
      throw new ConvexError("Esta factura ya no se puede cobrar");
    }

    if (!Number.isInteger(invoice.amountCents) || invoice.amountCents <= 0) {
      throw new ConvexError("Monto inválido");
    }

    const now = Date.now();
    const active = await findActiveInvoicePayment(ctx.db, invoice._id, now);

    if (active) {
      return { existing: true, payment: active };
    }

    const paymentId = await ctx.db.insert("payments", {
      invoiceId: invoice._id,
      businessId: invoice.businessId,
      attemptId: args.attemptId,
      method: args.method,
      status: "pending",
      amountCents: invoice.amountCents,
      currency: "MXN",
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(invoice._id, { lastChargeAttemptAt: now, updatedAt: now });

    const payment = await ctx.db.get(paymentId);

    if (!payment) {
      throw new Error("No se pudo crear el intento de cobro de la factura");
    }

    return { existing: false, payment };
  },
});

/**
 * Deja constancia de que el cobro no salió, sin tocar el estado de la factura:
 * un cobro fallido no cambia lo que el negocio debe, solo se reintenta después.
 */
export const recordInvoiceChargeFailure = internalMutation({
  args: {
    invoiceId: v.id("businessInvoices"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const invoice = await ctx.db.get(args.invoiceId);

    if (!invoice || invoice.status === "paid" || invoice.status === "void") {
      return { recorded: false };
    }

    const now = Date.now();

    await ctx.db.patch(invoice._id, {
      lastChargeAttemptAt: now,
      lastChargeError: args.error.slice(0, MAX_CHARGE_ERROR_LENGTH),
      updatedAt: now,
    });

    return { recorded: true };
  },
});

/**
 * Un push que no sabemos si salió (timeout, 429 o 5xx) no se marca fallido: se
 * deja vivo hasta que cierre la ventana de CoDi, para no permitir un segundo
 * cobro mientras el primero todavía podría pagarse. Si nadie lo paga, la
 * conciliación lo reporta como intento sin referencia.
 */
export const holdUnconfirmedCharge = internalMutation({
  args: {
    paymentId: v.id("payments"),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const payment = await ctx.db.get(args.paymentId);

    if (!payment || payment.status !== "pending" || payment.peyReference) {
      return { held: false };
    }

    await ctx.db.patch(payment._id, { expiresAt: args.expiresAt, updatedAt: Date.now() });

    return { held: true };
  },
});
