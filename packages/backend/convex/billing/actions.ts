"use node";

import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, env, internalAction } from "../_generated/server";
import type { ActionCtx } from "../_generated/server";
import { previousBillingPeriod } from "../lib/billing";
import { isDefinitiveProvisioningFailure } from "../lib/peyFailure";
import { CODI_PUSH_WINDOW_MS, PeyHttpError, pey } from "../pey/client";

/**
 * Cuenta de Cozi en Pey que recibe los cobros de "Cozi negocios". La registra el
 * dueño; aquí solo se lee del deployment. Si falta, no se cobra a nadie.
 */
const BILLING_BANK_ACCOUNT_NAME = "COZI_BILLING_PEY_BANK_ACCOUNT_ID";
const BUSINESSES_PER_PAGE = 50;

interface InvoiceChargeContext {
  invoice: Doc<"businessInvoices">;
  businessName: string;
  ownerPhone?: string;
}

export interface InvoiceChargeHandle {
  paymentId: Id<"payments">;
  method: "codi_qr" | "codi_push";
  status: "pending" | "processing" | "succeeded" | "failed" | "expired" | "refunded";
  amountCents: number;
  qrImageUrl: string | null;
  deepLink: string | null;
  expiresAt: number | null;
  reused: boolean;
}

function describeError(error: unknown): string {
  if (error instanceof PeyHttpError) {
    return `pey_http_${error.status}`;
  }

  return error instanceof Error ? error.name : "unknown_error";
}

/** CoDi pide los 10 dígitos nacionales; el perfil guarda E.164. */
function nationalPhone(phone: string | undefined): string | undefined {
  const digits = phone?.replaceAll(/\D/g, "").slice(-10) ?? "";

  return /^\d{10}$/.test(digits) ? digits : undefined;
}

/**
 * Cuenta receptora de Cozi. Falla en voz alta y no devuelve nada utilizable:
 * sin cuenta configurada o sin activar en Pey no se genera ningún cobro.
 */
async function requireCoziBillingAccount(
  ctx: ActionCtx,
  invoiceId: Id<"businessInvoices">,
): Promise<string> {
  const bankAccountId = env.COZI_BILLING_PEY_BANK_ACCOUNT_ID?.trim();

  if (!bankAccountId) {
    console.error(
      `Cozi negocios: falta ${BILLING_BANK_ACCOUNT_NAME} en el deployment; la factura no se cobra`,
      { invoiceId },
    );
    await recordFailure(ctx, invoiceId, "missing_cozi_bank_account");

    throw new ConvexError("El cobro mensual no está disponible en este momento");
  }

  const account = await pey.getBankAccount(bankAccountId);

  if (account.status !== "verified") {
    console.error("Cozi negocios: la cuenta de Cozi no está activa en Pey", {
      invoiceId,
      bankAccountId,
      status: account.status,
    });
    await recordFailure(ctx, invoiceId, "cozi_bank_account_not_active");

    throw new ConvexError("El cobro mensual no está disponible en este momento");
  }

  return bankAccountId;
}

async function recordFailure(ctx: ActionCtx, invoiceId: Id<"businessInvoices">, error: string) {
  await ctx.runMutation(internal.billing.charges.recordInvoiceChargeFailure, {
    invoiceId,
    error,
  });
}

async function chargeInvoice(
  ctx: ActionCtx,
  args: {
    invoiceId: Id<"businessInvoices">;
    method: "qr" | "push";
    authUserId?: string;
    payerPhone?: string;
  },
): Promise<InvoiceChargeHandle> {
  const context: InvoiceChargeContext = await ctx.runQuery(
    internal.billing.invoices.getInvoiceForCharge,
    { invoiceId: args.invoiceId, authUserId: args.authUserId },
  );

  const { invoice } = context;

  if (invoice.status === "paid") {
    throw new ConvexError("Esta factura ya está pagada");
  }

  if (invoice.status === "void") {
    throw new ConvexError("Esta factura está anulada");
  }

  const payerPhone =
    args.method === "push" ? nationalPhone(args.payerPhone ?? context.ownerPhone) : undefined;

  if (args.method === "push" && !payerPhone) {
    throw new ConvexError("El cobro por notificación requiere el teléfono del dueño");
  }

  const bankAccountId = await requireCoziBillingAccount(ctx, invoice._id);

  const started = await ctx.runMutation(internal.billing.charges.beginInvoicePayment, {
    invoiceId: invoice._id,
    method: args.method === "qr" ? "codi_qr" : "codi_push",
    attemptId: crypto.randomUUID(),
  });

  const toHandle = (payment: typeof started.payment, reused: boolean): InvoiceChargeHandle => ({
    paymentId: payment._id,
    method: payment.method === "codi_push" ? "codi_push" : "codi_qr",
    status: payment.status,
    amountCents: payment.amountCents,
    qrImageUrl: payment.qrImageUrl ?? null,
    deepLink: payment.deepLink ?? null,
    expiresAt: payment.expiresAt ?? null,
    reused,
  });

  if (started.existing) {
    return toHandle(started.payment, true);
  }

  try {
    const charge = await pey.createCodiCharge({
      amountCents: invoice.amountCents,
      currency: "MXN",
      description: `Cozi negocios · ${invoice.periodKey}`,
      reference: invoice.number,
      bankAccountId,
      method: args.method,
      payerPhone,
    });

    const payment = await ctx.runMutation(internal.pey.mutations.attachProvider, {
      paymentId: started.payment._id,
      status: charge.status,
      peyReference: charge.id,
      peyCodiId: charge.id,
      peyTransactionId: charge.transactionId,
      qrImageUrl: charge.qrImageUrl,
      deepLink: charge.deepLink,
      expiresAt: charge.expiresAt,
    });

    return toHandle(payment, false);
  } catch (error) {
    console.error("Cozi negocios: no se pudo generar el cobro", {
      invoiceId: invoice._id,
      reason: describeError(error),
    });

    // Un push con respuesta ambigua pudo haber salido: se deja vivo hasta que cierre
    // la ventana de CoDi para que no se cobre dos veces la misma factura.
    if (args.method === "push" && !isDefinitiveProvisioningFailure(error)) {
      await ctx.runMutation(internal.billing.charges.holdUnconfirmedCharge, {
        paymentId: started.payment._id,
        expiresAt: Date.now() + CODI_PUSH_WINDOW_MS,
      });
    } else {
      await ctx.runMutation(internal.pey.mutations.failPayment, {
        paymentId: started.payment._id,
        reason: "No se pudo generar el cobro de la factura",
      });
    }

    await ctx.runMutation(internal.billing.charges.recordInvoiceChargeFailure, {
      invoiceId: invoice._id,
      error: describeError(error),
    });

    throw new ConvexError(
      args.method === "push"
        ? "No pudimos confirmar el cobro. Revisa en unos minutos antes de reintentar."
        : "No pudimos generar el cobro. Intenta de nuevo.",
    );
  }
}

/** El dueño cobra su factura: CoDi por QR o push a su propio celular. */
export const createInvoiceCharge = action({
  args: {
    invoiceId: v.id("businessInvoices"),
    method: v.union(v.literal("qr"), v.literal("push")),
    payerPhone: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<InvoiceChargeHandle> => {
    const identity = await ctx.auth.getUserIdentity();

    if (!identity) {
      throw new ConvexError("Inicia sesión para continuar");
    }

    return await chargeInvoice(ctx, {
      invoiceId: args.invoiceId,
      method: args.method,
      authUserId: identity.subject,
      payerPhone: args.payerPhone,
    });
  },
});

/** Reintento programado de una factura: push al celular del dueño si lo tiene. */
export const collectInvoice = internalAction({
  args: {
    invoiceId: v.id("businessInvoices"),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { outcome: "skipped"; status?: string; reason?: string }
    | { outcome: "charged" }
    | { outcome: "failed"; reason: string }
  > => {
    const { invoice, ownerPhone }: InvoiceChargeContext = await ctx.runQuery(
      internal.billing.invoices.getInvoiceForCharge,
      { invoiceId: args.invoiceId },
    );

    if (invoice.status !== "pending" && invoice.status !== "overdue") {
      return { outcome: "skipped" as const, status: invoice.status };
    }

    const phone = nationalPhone(ownerPhone);

    if (!phone) {
      return { outcome: "skipped" as const, reason: "no_owner_phone" };
    }

    try {
      await chargeInvoice(ctx, { invoiceId: args.invoiceId, method: "push", payerPhone: phone });

      return { outcome: "charged" as const };
    } catch (error) {
      // Ya quedó registrado en la factura; el dueño puede cobrarla desde la app.
      return { outcome: "failed" as const, reason: describeError(error) };
    }
  },
});

/**
 * Factura el mes cerrado en atraso, un negocio a la vez y de forma idempotente.
 * El cobro no se hace en esta corrida: cada factura emitida se agenda como su
 * propia acción durable, así una corrida interrumpida no pierde cobros pendientes.
 */
export const runMonthlyInvoicing = internalAction({
  args: { periodKey: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ periodKey: string; invoiced: number; scheduled: number; skipped: number }> => {
    const periodKey = args.periodKey ?? previousBillingPeriod(Date.now()).key;
    const pendingCollection: Array<{ invoiceId: Id<"businessInvoices">; ownerPhone?: string }> = [];
    let invoiced = 0;
    let skipped = 0;
    let cursor: string | null = null;
    let hasMore = true;

    while (hasMore) {
      const page: {
        page: Array<{ businessId: Id<"businesses"> }>;
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runQuery(internal.billing.invoices.listBusinessesPage, {
        paginationOpts: { numItems: BUSINESSES_PER_PAGE, cursor },
      });

      const results = await Promise.all(
        page.page.map(async ({ businessId }) => {
          try {
            return await ctx.runMutation(internal.billing.invoices.invoiceBusiness, {
              businessId,
              periodKey,
            });
          } catch (error) {
            console.error("Cozi negocios: no se pudo facturar un negocio", {
              businessId,
              periodKey,
              reason: describeError(error),
            });

            return { outcome: "failed" as const };
          }
        }),
      );

      for (const result of results) {
        if (result.outcome === "created") {
          invoiced += 1;
          pendingCollection.push({ invoiceId: result.invoiceId, ownerPhone: result.ownerPhone });
        } else if (result.outcome === "exists" && result.needsCollection) {
          // Una corrida anterior dejó la factura sin intento de cobro: se recupera aquí.
          pendingCollection.push({ invoiceId: result.invoiceId, ownerPhone: result.ownerPhone });
        } else {
          skipped += 1;
        }
      }

      hasMore = !page.isDone;
      cursor = page.isDone ? null : page.continueCursor;
    }

    for (const { invoiceId, ownerPhone } of pendingCollection) {
      if (!nationalPhone(ownerPhone)) {
        continue;
      }

      await ctx.scheduler.runAfter(0, internal.billing.actions.collectInvoice, { invoiceId });
    }

    return { periodKey, invoiced, scheduled: pendingCollection.length, skipped };
  },
});
