import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  sendSignedPeyWebhook,
  setupMealBusiness,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  BILLING_CAP_CENTS,
  billableOrderCount,
  billingPeriodAt,
  billingPeriodForMonth,
  invoiceAmountCents,
  previousBillingPeriod,
  splitIva,
} from "./lib/billing";

const BILLING_ACCOUNT_ENV = "COZI_BILLING_PEY_BANK_ACCOUNT_ID";
const BILLING_ENABLED_ENV = "COZI_BILLING_ENABLED";

/** Último mes ya cerrado: el único que se puede facturar sin depender del calendario de pruebas. */
const closedPeriod = previousBillingPeriod(Date.now());

beforeEach(() => {
  // El cobro está apagado por defecto en el deployment; aquí se prueba encendido.
  process.env[BILLING_ENABLED_ENV] = "true";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete process.env[BILLING_ACCOUNT_ENV];
  delete process.env[BILLING_ENABLED_ENV];
});

/** Inserta pedidos ya pagados con la fecha exacta que pide cada prueba. */
async function seedPaidOrders(
  t: BackendTest,
  input: {
    businessId: Id<"businesses">;
    ownerId: Id<"users">;
    paidAts: Array<number>;
    status?: "paid" | "fulfilled";
  },
) {
  await t.run(async (ctx) => {
    for (const paidAt of input.paidAts) {
      await ctx.db.insert("orders", {
        publicId: `pub_${crypto.randomUUID().replaceAll("-", "")}`,
        businessId: input.businessId,
        sellerId: input.ownerId,
        channel: "pos",
        status: input.status ?? "paid",
        items: [],
        subtotalCents: 1000,
        discountCents: 0,
        tipCents: 0,
        totalCents: 1000,
        currency: "MXN",
        customer: {},
        paidAt,
        createdAt: paidAt,
        updatedAt: paidAt,
      });
    }
  });
}

let businessSequence = 0;

async function setupBusiness(t: BackendTest) {
  businessSequence += 1;
  const suffix = `${businessSequence}_${crypto.randomUUID().slice(0, 6)}`;

  const owner = await createUser(t, {
    subject: `auth_billing_owner_${suffix}`,
    name: "Marta Ruiz",
    email: `marta_${suffix}@fondamarta.mx`,
    handle: `marta_${suffix}`,
    phone: "+526621112233",
  });

  const business = await setupMealBusiness(owner.client, {
    name: "Fonda Marta",
    handle: `fonda_${suffix}`,
    clabe: "012180015826225713",
    holderName: "Marta Ruiz",
  });

  return { owner, business };
}

function orderTimes(periodKey: string, count: number): Array<number> {
  const period = billingPeriodForMonth(periodKey);

  return Array.from({ length: count }, (_, index) => period.start + 60_000 * (index + 1));
}

describe("Cozi negocios: monto y periodo", () => {
  test("los primeros 30 pedidos son gratis y el tope de $199 se alcanza exacto en 229", () => {
    expect(invoiceAmountCents(0)).toBe(0);
    expect(invoiceAmountCents(29)).toBe(0);
    expect(invoiceAmountCents(30)).toBe(0);
    expect(invoiceAmountCents(31)).toBe(100);
    expect(invoiceAmountCents(32)).toBe(200);
    expect(invoiceAmountCents(100)).toBe(7000);
    expect(invoiceAmountCents(228)).toBe(19_800);
    expect(invoiceAmountCents(229)).toBe(BILLING_CAP_CENTS);
    expect(invoiceAmountCents(230)).toBe(BILLING_CAP_CENTS);
    expect(invoiceAmountCents(10_000)).toBe(BILLING_CAP_CENTS);
    expect(billableOrderCount(30)).toBe(0);
    expect(billableOrderCount(31)).toBe(1);
  });

  test("el IVA viene incluido y se desglosa sin perder centavos", () => {
    expect(splitIva(100)).toEqual({ subtotalCents: 86, ivaCents: 14 });
    expect(splitIva(BILLING_CAP_CENTS)).toEqual({ subtotalCents: 17_155, ivaCents: 2745 });
  });

  test("el mes corre en Hermosillo: noviembre empieza a las 07:00 UTC del día 1", () => {
    const november = billingPeriodForMonth("2026-11");

    expect(november.start).toBe(Date.parse("2026-11-01T07:00:00Z"));
    expect(november.end).toBe(Date.parse("2026-12-01T07:00:00Z"));
    // 06:59:59 UTC todavía es 31 de octubre en Hermosillo; 07:00:00 ya es 1 de noviembre.
    expect(previousBillingPeriod(Date.parse("2026-12-01T06:59:59Z")).key).toBe("2026-10");
    expect(previousBillingPeriod(Date.parse("2026-12-01T07:00:00Z")).key).toBe("2026-11");
    expect(previousBillingPeriod(Date.parse("2027-01-15T12:00:00Z")).key).toBe("2026-12");
  });
});

describe("Cozi negocios: emisión de facturas", () => {
  test("sin pedidos, con 30 pedidos o con la cuenta personal no se emite factura", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const periodKey = closedPeriod.key;

    const empty = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey,
    });

    expect(empty.outcome).toBe("below_minimum");

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(periodKey, 30),
    });

    const exact = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey,
    });

    expect(exact.outcome).toBe("below_minimum");

    // Un pedido P2P del mismo dueño no entra en la factura del negocio.
    await t.run(async (ctx) => {
      await ctx.db.insert("orders", {
        publicId: "pub_p2p_owner",
        sellerId: owner.userId,
        channel: "p2p",
        p2pKind: "send",
        status: "paid",
        items: [],
        subtotalCents: 50_000,
        discountCents: 0,
        tipCents: 0,
        totalCents: 50_000,
        currency: "MXN",
        customer: {},
        paidAt: closedPeriod.start + 60_000,
        createdAt: closedPeriod.start + 60_000,
        updatedAt: closedPeriod.start + 60_000,
      });
    });

    const invoices = await t.run(async (ctx) =>
      ctx.db
        .query("businessInvoices")
        .withIndex("by_business_period", (q) =>
          q.eq("businessId", business.businessId).eq("periodKey", periodKey),
        )
        .collect(),
    );

    expect(invoices).toHaveLength(0);
  });

  test("31 pedidos facturan $1, 229 facturan el tope de $199 y volver a correr no duplica", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const periodKey = closedPeriod.key;

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(periodKey, 31),
    });

    const first = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey,
    });

    expect(first.outcome).toBe("created");
    expect(first.outcome === "created" ? first.amountCents : 0).toBe(100);

    const rerun = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey,
    });

    expect(rerun.outcome).toBe("exists");

    const second = await setupBusiness(t);
    const cappedOrders = orderTimes(periodKey, 240);

    await seedPaidOrders(t, {
      businessId: second.business.businessId,
      // El segundo negocio necesita un dueño distinto: el handle ya está tomado,
      // así que se reutiliza al mismo dueño con otro negocio.
      ownerId: second.owner.userId,
      paidAts: cappedOrders,
    });

    const capped = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: second.business.businessId,
      periodKey,
    });

    expect(capped.outcome).toBe("created");
    expect(capped.outcome === "created" ? capped.amountCents : 0).toBe(BILLING_CAP_CENTS);

    const stored = await t.run(async (ctx) =>
      ctx.db
        .query("businessInvoices")
        .withIndex("by_period", (q) => q.eq("periodKey", periodKey))
        .collect(),
    );

    expect(stored).toHaveLength(2);
  });

  test("solo cuentan los pedidos pagados dentro del mes de Hermosillo", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const period = closedPeriod;

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: [
        // Un minuto antes del inicio del mes en Hermosillo: todavía es el mes anterior.
        period.start - 60_000,
        // El primer instante del mes.
        period.start,
        period.start + 86_400_000,
      ],
      status: "fulfilled",
    });

    const result = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: period.key,
    });

    expect(result.outcome).toBe("below_minimum");
    expect(result.outcome === "below_minimum" ? result.paidOrderCount : 0).toBe(2);
  });

  test("una factura pendiente vence, y una pagada no se toca", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const periodKey = closedPeriod.key;

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(periodKey, 31),
    });

    const created = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey,
    });

    expect(created.outcome).toBe("created");

    const invoiceId = created.outcome === "created" ? created.invoiceId : null;

    if (!invoiceId) {
      throw new Error("La factura debió crearse");
    }

    await t.run(async (ctx) => ctx.db.patch(invoiceId, { dueAt: Date.now() - 1000 }));
    await t.mutation(internal.billing.invoices.markOverdueInvoices, {});

    const overdue = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(overdue?.status).toBe("overdue");

    // Una factura ya pagada no vuelve a vencida aunque su fecha haya pasado.
    await t.run(async (ctx) =>
      ctx.db.patch(invoiceId, { status: "paid", paidAt: Date.now(), dueAt: Date.now() - 1000 }),
    );
    await t.mutation(internal.billing.invoices.markOverdueInvoices, {});

    const stillPaid = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(stillPaid?.status).toBe("paid");
  });
});

async function issueInvoice(t: BackendTest, paidOrders: number, periodKey = closedPeriod.key) {
  const { owner, business } = await setupBusiness(t);

  await seedPaidOrders(t, {
    businessId: business.businessId,
    ownerId: owner.userId,
    paidAts: orderTimes(periodKey, paidOrders),
  });

  const created = await t.mutation(internal.billing.invoices.invoiceBusiness, {
    businessId: business.businessId,
    periodKey,
  });

  if (created.outcome !== "created") {
    throw new Error(`La factura debió crearse: ${created.outcome}`);
  }

  return { owner, business, invoiceId: created.invoiceId };
}

describe("Cozi negocios: cobro con CoDi", () => {
  test("guarda el texto del QR de la factura y conserva la imagen para clientes anteriores", async () => {
    const t = createTestBackend();
    const { owner, business, invoiceId } = await issueInvoice(t, 131);
    const qrString = '{"IDC":"invoice_qr"}';

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";
    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, options?: RequestInit) =>
        options?.method === "POST"
          ? Response.json({ id: "invoice_qr", qrString }, { status: 201 })
          : Response.json({ id: "ba_cozi_billing", codiStatus: "ACTIVE" }),
      ),
    );

    const charge = await owner.client.action(api.billing.actions.createInvoiceCharge, {
      invoiceId,
      method: "qr",
      supportsQrString: true,
    });

    const payment = await t.run(async (ctx) => ctx.db.get(charge.paymentId));
    expect(payment?.qrString).toBe(qrString);
    expect(payment?.qrImageUrl).toBeUndefined();
    expect(charge).toMatchObject({ qrString, qrImageUrl: null });

    const [modern, legacy, legacyCharge] = await Promise.all([
      owner.client.query(api.billing.invoices.getBusinessBilling, {
        businessId: business.businessId,
        supportsQrString: true,
      }),
      owner.client.query(api.billing.invoices.getBusinessBilling, {
        businessId: business.businessId,
      }),
      owner.client.action(api.billing.actions.createInvoiceCharge, { invoiceId, method: "qr" }),
    ]);

    expect(modern.activeCharge).toMatchObject({ qrString, qrImageUrl: null });
    expect(legacy.activeCharge?.qrImageUrl).toMatch(/^data:image\/gif;base64,/);
    expect(legacyCharge).toMatchObject({
      paymentId: charge.paymentId,
      qrImageUrl: legacy.activeCharge?.qrImageUrl,
      reused: true,
    });
  });

  test("sin cuenta de Cozi configurada no se genera ningún cobro", async () => {
    const t = createTestBackend();
    const { owner, invoiceId } = await issueInvoice(t, 131);

    await expect(
      owner.client.action(api.billing.actions.createInvoiceCharge, {
        invoiceId,
        method: "push",
      }),
    ).rejects.toThrow("no está disponible");

    const payments = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId))
        .collect(),
    );

    expect(payments).toHaveLength(0);

    const invoice = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(invoice?.status).toBe("pending");
    expect(invoice?.lastChargeError).toBe("missing_cozi_bank_account");
  });

  test("el push se liquida con el webhook y un duplicado no cambia nada", async () => {
    const t = createTestBackend();
    const { owner, business, invoiceId } = await issueInvoice(t, 131);

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    const charge = await owner.client.action(api.billing.actions.createInvoiceCharge, {
      invoiceId,
      method: "push",
    });

    expect(charge.status).toBe("pending");
    expect(charge.amountCents).toBe(10_100);
    expect(charge.method).toBe("codi_push");

    const payment = await t.run(async (ctx) => ctx.db.get(charge.paymentId));

    const webhook = await sendSignedPeyWebhook(t, {
      type: "codi.pn.payment_received",
      data: {
        codi_id: payment?.peyCodiId ?? "",
        amount: 101,
        currency: "MXN",
      },
    });

    expect(webhook.status).toBe(200);
    expect(webhook.body).toEqual({ ok: true, outcome: "processed" });

    const paid = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(paid?.status).toBe("paid");
    expect(paid?.paidAt).toBeTypeOf("number");
    expect(paid?.lastChargeError).toBeUndefined();

    // El mismo evento otra vez (Pey reintenta): se reconoce como duplicado.
    const replay = await sendSignedPeyWebhook(
      t,
      {
        type: "codi.pn.payment_received",
        data: { codi_id: payment?.peyCodiId ?? "", amount: 101, currency: "MXN" },
      },
      { webhookId: webhook.webhookId },
    );

    expect(replay.body).toEqual({ ok: true, outcome: "duplicate" });

    const afterReplay = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(afterReplay?.status).toBe("paid");
    expect(afterReplay?.paidAt).toBe(paid?.paidAt);

    // Un segundo pago distinto sobre la misma factura queda como excepción, no se cobra dos veces.
    const duplicatePaymentId = await t.run(async (ctx) => {
      const now = Date.now();

      return await ctx.db.insert("payments", {
        invoiceId,
        businessId: business.businessId,
        attemptId: "attempt_duplicate",
        method: "codi_qr",
        status: "pending",
        amountCents: paid?.amountCents ?? 10_100,
        currency: "MXN",
        peyReference: "mock_codi_duplicate",
        peyCodiId: "mock_codi_duplicate",
        createdAt: now,
        updatedAt: now,
      });
    });

    const secondPayment = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: { codiQrId: "mock_codi_duplicate", amount: 101, currency: "MXN" },
    });

    expect(secondPayment.body).toEqual({ ok: true, outcome: "settlement_exception" });

    const duplicatePayment = await t.run(async (ctx) => ctx.db.get(duplicatePaymentId));
    expect(duplicatePayment?.settlementException).toBe("duplicate_payment");

    const afterDuplicate = await t.run(async (ctx) => ctx.db.get(invoiceId));
    expect(afterDuplicate?.status).toBe("paid");
    expect(afterDuplicate?.paidAt).toBe(paid?.paidAt);
  });

  test("una factura pagada no se puede volver a cobrar", async () => {
    const t = createTestBackend();
    const { owner, invoiceId } = await issueInvoice(t, 131);

    await t.run(async (ctx) => ctx.db.patch(invoiceId, { status: "paid", paidAt: Date.now() }));

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    await expect(
      owner.client.action(api.billing.actions.createInvoiceCharge, {
        invoiceId,
        method: "push",
      }),
    ).rejects.toThrow("ya está pagada");
  });

  test("otro usuario no puede cobrar la factura de un negocio ajeno", async () => {
    const t = createTestBackend();
    const { invoiceId } = await issueInvoice(t, 131);

    const stranger = await createUser(t, {
      subject: "auth_billing_stranger",
      name: "Otro Usuario",
      email: "otro@correo.mx",
      handle: "otro_usuario",
    });

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    await expect(
      stranger.client.action(api.billing.actions.createInvoiceCharge, {
        invoiceId,
        method: "push",
      }),
    ).rejects.toThrow("No tienes acceso");
  });
});

describe("Cozi negocios: deudas vivas y cobros ambiguos", () => {
  test("una factura vieja sin pagar no desaparece aunque el historial ya no la muestre", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const now = Date.now();

    await t.run(async (ctx) => {
      for (let index = 0; index < 13; index += 1) {
        const issuedAt = now - index * 31 * 86_400_000;

        await ctx.db.insert("businessInvoices", {
          businessId: business.businessId,
          ownerId: owner.userId,
          number: `CN-202601-${String(index).padStart(3, "0")}`,
          periodKey: `2026-${String(12 - index).padStart(2, "0")}`,
          periodStart: issuedAt - 30 * 86_400_000,
          periodEnd: issuedAt,
          paidOrderCount: 131,
          freeOrderCount: 30,
          billableOrderCount: 101,
          unitAmountCents: 100,
          capCents: 19_900,
          amountCents: 10_100,
          subtotalCents: 8707,
          ivaCents: 1393,
          currency: "MXN",
          // La más vieja sigue sin pagar; el resto ya se pagó.
          status: index === 12 ? "pending" : "paid",
          issuedAt,
          dueAt: issuedAt + 10 * 86_400_000,
          facturaState: "none",
          createdAt: issuedAt,
          updatedAt: issuedAt,
        });
      }
    });

    const view = await owner.client.query(api.billing.invoices.getBusinessBilling, {
      businessId: business.businessId,
    });

    expect(view.invoices).toHaveLength(12);
    expect(view.outstanding).toHaveLength(1);
    expect(view.outstanding[0]?.number).toBe("CN-202601-012");
    expect(view.outstanding[0]?.status).toBe("pending");
  });

  test("un push sin respuesta confirmada bloquea un segundo cobro hasta que cierra su ventana", async () => {
    const t = createTestBackend();
    const { invoiceId } = await issueInvoice(t, 131);
    const now = Date.now();

    const started = await t.mutation(internal.billing.charges.beginInvoicePayment, {
      invoiceId,
      method: "codi_push",
      attemptId: "attempt_ambiguous",
    });

    expect(started.existing).toBe(false);

    await t.mutation(internal.billing.charges.holdUnconfirmedCharge, {
      paymentId: started.payment._id,
      expiresAt: now + 15 * 60_000,
    });

    const second = await t.mutation(internal.billing.charges.beginInvoicePayment, {
      invoiceId,
      method: "codi_push",
      attemptId: "attempt_second",
    });

    expect(second.existing).toBe(true);
    expect(second.payment._id).toBe(started.payment._id);

    // Cerrada la ventana de CoDi, el intento ya no bloquea uno nuevo.
    await t.run(async (ctx) => ctx.db.patch(started.payment._id, { expiresAt: Date.now() - 1000 }));

    const third = await t.mutation(internal.billing.charges.beginInvoicePayment, {
      invoiceId,
      method: "codi_qr",
      attemptId: "attempt_third",
    });

    expect(third.existing).toBe(false);
    expect(third.payment._id).not.toBe(started.payment._id);
  });

  test("repetir la corrida recupera una factura que quedó sin intento de cobro", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(closedPeriod.key, 131),
    });

    const first = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: closedPeriod.key,
    });

    expect(first.outcome).toBe("created");

    const again = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: closedPeriod.key,
    });

    expect(again.outcome).toBe("exists");
    expect(again.outcome === "exists" ? again.needsCollection : false).toBe(true);

    if (again.outcome !== "exists") {
      throw new Error("La factura debió existir");
    }

    await t.run(async (ctx) => ctx.db.patch(again.invoiceId, { lastChargeAttemptAt: Date.now() }));

    const afterAttempt = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: closedPeriod.key,
    });

    expect(afterAttempt.outcome === "exists" ? afterAttempt.needsCollection : true).toBe(false);
  });
});

describe("Cozi negocios: cierre mensual", () => {
  test("el cron factura el mes cerrado, cobra una vez y se puede repetir sin duplicar", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(closedPeriod.key, 131),
    });

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";
    vi.useFakeTimers();

    const run = await t.action(internal.billing.actions.runMonthlyInvoicing, {
      periodKey: closedPeriod.key,
    });

    expect(run).toMatchObject({
      periodKey: closedPeriod.key,
      invoiced: 1,
      pendingCollection: 1,
      collectorScheduled: true,
    });

    // El cobro va agendado como su propia acción durable, no en la corrida mensual.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    const again = await t.action(internal.billing.actions.runMonthlyInvoicing, {
      periodKey: closedPeriod.key,
    });

    expect(again.invoiced).toBe(0);
    expect(again.pendingCollection).toBe(0);
    expect(again.collectorScheduled).toBe(false);

    const invoices = await t.run(async (ctx) =>
      ctx.db
        .query("businessInvoices")
        .withIndex("by_period", (q) => q.eq("periodKey", closedPeriod.key))
        .collect(),
    );

    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.amountCents).toBe(10_100);
    expect(invoices[0]?.subtotalCents + (invoices[0]?.ivaCents ?? 0)).toBe(10_100);

    const createdInvoice = invoices[0];

    if (!createdInvoice) {
      throw new Error("La factura debió existir");
    }

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_invoice", (q) => q.eq("invoiceId", createdInvoice._id))
        .collect(),
    );

    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.status).toBe("pending");
  });
});

describe("Cozi negocios: cobro por lotes", () => {
  test("cobra en lotes acotados y se reagenda mientras quede trabajo", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const now = Date.now();

    await t.run(async (ctx) => {
      for (let index = 0; index < 12; index += 1) {
        await ctx.db.insert("businessInvoices", {
          businessId: business.businessId,
          ownerId: owner.userId,
          number: `CN-BATCH-${String(index).padStart(3, "0")}`,
          periodKey: closedPeriod.key,
          periodStart: closedPeriod.start,
          periodEnd: closedPeriod.end,
          paidOrderCount: 131,
          freeOrderCount: 30,
          billableOrderCount: 101,
          unitAmountCents: 100,
          capCents: 19_900,
          amountCents: 10_100,
          subtotalCents: 8707,
          ivaCents: 1393,
          currency: "MXN",
          status: "pending",
          issuedAt: now,
          dueAt: now + 86_400_000,
          facturaState: "none",
          createdAt: now,
          updatedAt: now,
        });
      }
    });

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";
    vi.useFakeTimers();

    const first: { collected: number; failed: number; more: boolean } = await t.action(
      internal.billing.actions.collectDueInvoices,
      { periodKey: closedPeriod.key },
    );

    expect(first).toMatchObject({ collected: 10, failed: 0, more: true });

    // Las dos restantes se cobran en la corrida que el lote anterior agendó.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_business_created", (q) => q.eq("businessId", business.businessId))
        .collect(),
    );

    expect(attempts).toHaveLength(12);
  });

  test("no manda push a un negocio cuyo dueño no tiene celular", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_billing_no_phone",
      name: "Tomás Sin Celular",
      email: "tomas@correo.mx",
      handle: "tomas_sc",
    });

    const business = await setupMealBusiness(owner.client, {
      name: "Sin Celular",
      handle: "sin_celular",
      clabe: "012180015826225713",
      holderName: "Tomás Sin Celular",
    });

    // Linking enrolls a security phone; this case is about an owner without one.
    await t.run(async (ctx) => {
      await ctx.db.patch(owner.userId, { phone: undefined, phoneVerified: false });
    });

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(closedPeriod.key, 131),
    });

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";
    vi.useFakeTimers();

    const run = await t.action(internal.billing.actions.runMonthlyInvoicing, {
      periodKey: closedPeriod.key,
    });

    expect(run.invoiced).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    const invoices = await t.run(async (ctx) =>
      ctx.db
        .query("businessInvoices")
        .withIndex("by_period", (q) => q.eq("periodKey", closedPeriod.key))
        .collect(),
    );

    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.status).toBe("pending");
    expect(invoices[0]?.lastChargeAttemptAt).toBeUndefined();

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_business_created", (q) => q.eq("businessId", business.businessId))
        .collect(),
    );

    expect(attempts).toHaveLength(0);
  });
});

describe("Cozi negocios: panel del negocio", () => {
  test("muestra el uso del mes en curso y el historial de facturas solo al dueño", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const now = Date.now();
    const current = billingPeriodAt(now);
    const previous = previousBillingPeriod(now);

    // Pedidos de hoy repartidos dentro del mes en curso.
    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: Array.from(
        { length: 40 },
        (_, index) => current.start + Math.floor(((now - current.start) * index) / 40),
      ),
    });

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(previous.key, 131),
    });

    const issued = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: previous.key,
    });

    expect(issued.outcome).toBe("created");

    const view = await owner.client.query(api.billing.invoices.getBusinessBilling, {
      businessId: business.businessId,
    });

    expect(view.usage.periodKey).toBe(current.key);
    expect(view.usage.paidOrderCount).toBe(40);
    expect(view.usage.freeOrderCount).toBe(30);
    expect(view.usage.billableOrderCount).toBe(10);
    expect(view.usage.estimatedAmountCents).toBe(1000);
    expect(view.invoices).toHaveLength(1);
    expect(view.invoices[0]?.periodKey).toBe(previous.key);
    expect(view.invoices[0]?.status).toBe("pending");
    expect(view.invoices[0]?.facturaState).toBe("none");

    const stranger = await createUser(t, {
      subject: "auth_billing_viewer",
      name: "Curioso",
      email: "curioso@correo.mx",
      handle: "curioso",
    });

    await expect(
      stranger.client.query(api.billing.invoices.getBusinessBilling, {
        businessId: business.businessId,
      }),
    ).rejects.toThrow("Negocio no encontrado");
  });

  test("no factura un mes que todavía no cierra", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);
    const current = billingPeriodAt(Date.now());

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: [current.start],
    });

    const result = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: current.key,
    });

    expect(result.outcome).toBe("period_open");
  });
});

describe("Cozi negocios: paginación del colector", () => {
  test("una primera página sin nada cobrable no detiene las siguientes", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_billing_no_phone_page",
      name: "Sin Celular Página",
      email: "sin_celular_pagina@correo.mx",
      handle: "sin_celular_pagina",
    });

    const first = await setupMealBusiness(owner.client, {
      name: "Sin Celular Página",
      handle: "sin_celular_pagina_neg",
      clabe: "012180015826225713",
      holderName: "Sin Celular Página",
    });

    const withPhone = await setupBusiness(t);
    const now = Date.now();

    const insertInvoice = async (businessId: typeof first.businessId, index: number) => {
      await t.run(async (ctx) => {
        await ctx.db.insert("businessInvoices", {
          businessId,
          ownerId: owner.userId,
          number: `CN-PAGE-${String(index).padStart(3, "0")}`,
          periodKey: closedPeriod.key,
          periodStart: closedPeriod.start,
          periodEnd: closedPeriod.end,
          paidOrderCount: 131,
          freeOrderCount: 30,
          billableOrderCount: 101,
          unitAmountCents: 100,
          capCents: 19_900,
          amountCents: 10_100,
          subtotalCents: 8707,
          ivaCents: 1393,
          currency: "MXN",
          status: "pending",
          issuedAt: now + index,
          dueAt: now + 86_400_000,
          facturaState: "none",
          createdAt: now + index,
          updatedAt: now + index,
        });
      });
    };

    // La primera página del periodo son 50 facturas de un dueño sin celular.
    for (let index = 0; index < 50; index += 1) {
      await insertInvoice(first.businessId, index);
    }

    // La factura cobrable queda después de esa página.
    await t.run(async (ctx) => {
      await ctx.db.insert("businessInvoices", {
        businessId: withPhone.business.businessId,
        ownerId: withPhone.owner.userId,
        number: "CN-PAGE-LAST",
        periodKey: closedPeriod.key,
        periodStart: closedPeriod.start,
        periodEnd: closedPeriod.end,
        paidOrderCount: 131,
        freeOrderCount: 30,
        billableOrderCount: 101,
        unitAmountCents: 100,
        capCents: 19_900,
        amountCents: 10_100,
        subtotalCents: 8707,
        ivaCents: 1393,
        currency: "MXN",
        status: "pending",
        issuedAt: now + 1000,
        dueAt: now + 86_400_000,
        facturaState: "none",
        createdAt: now + 1000,
        updatedAt: now + 1000,
      });
    });

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";
    vi.useFakeTimers();

    const run: { collected: number; failed: number; more: boolean } = await t.action(
      internal.billing.actions.collectDueInvoices,
      { periodKey: closedPeriod.key },
    );

    // La primera página no tiene nada cobrable, pero el cursor sigue avanzando.
    expect(run.more).toBe(true);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_business_created", (q) => q.eq("businessId", withPhone.business.businessId))
        .collect(),
    );

    expect(attempts).toHaveLength(1);
  });
});

describe("Cozi negocios: apagado por defecto", () => {
  test("sin el interruptor la corrida mensual no emite facturas ni cobra", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(closedPeriod.key, 131),
    });

    delete process.env[BILLING_ENABLED_ENV];
    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    const run = await t.action(internal.billing.actions.runMonthlyInvoicing, {
      periodKey: closedPeriod.key,
    });

    expect(run).toMatchObject({
      enabled: false,
      invoiced: 0,
      pendingCollection: 0,
      collectorScheduled: false,
    });

    const invoices = await t.run(async (ctx) =>
      ctx.db
        .query("businessInvoices")
        .withIndex("by_period", (q) => q.eq("periodKey", closedPeriod.key))
        .collect(),
    );

    expect(invoices).toHaveLength(0);

    // Tampoco se puede facturar ni cobrar por otra vía.
    const direct = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: closedPeriod.key,
    });

    expect(direct.outcome).toBe("disabled");
  });

  test("apagado esconde el panel y bloquea el cobro, pero las facturas siguen legibles", async () => {
    const t = createTestBackend();
    const { owner, business, invoiceId } = await issueInvoice(t, 131);

    // Encendido: el panel se muestra con su uso del mes.
    const visible = await owner.client.query(api.billing.invoices.isBillingEnabled, {});

    expect(visible.enabled).toBe(true);

    delete process.env[BILLING_ENABLED_ENV];

    const hidden = await owner.client.query(api.billing.invoices.isBillingEnabled, {});

    const view = await owner.client.query(api.billing.invoices.getBusinessBilling, {
      businessId: business.businessId,
    });

    expect(hidden.enabled).toBe(false);
    expect(view.enabled).toBe(false);
    // La factura emitida antes de apagar sigue ahí para consulta y soporte.
    expect(view.invoices.some((invoice) => invoice.invoiceId === invoiceId)).toBe(true);

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    await expect(
      owner.client.action(api.billing.actions.createInvoiceCharge, {
        invoiceId,
        method: "push",
      }),
    ).rejects.toThrow("todavía no está activo");

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId))
        .collect(),
    );

    expect(attempts).toHaveLength(0);
  });

  test("apagado congela el vencimiento y no agenda cobros", async () => {
    const t = createTestBackend();
    const { owner, business } = await setupBusiness(t);

    await seedPaidOrders(t, {
      businessId: business.businessId,
      ownerId: owner.userId,
      paidAts: orderTimes(closedPeriod.key, 131),
    });

    const created = await t.mutation(internal.billing.invoices.invoiceBusiness, {
      businessId: business.businessId,
      periodKey: closedPeriod.key,
    });

    if (created.outcome !== "created") {
      throw new Error("La factura debió crearse");
    }

    await t.run(async (ctx) => ctx.db.patch(created.invoiceId, { dueAt: Date.now() - 1000 }));

    delete process.env[BILLING_ENABLED_ENV];

    await t.mutation(internal.billing.invoices.markOverdueInvoices, {});

    const frozen = await t.run(async (ctx) => ctx.db.get(created.invoiceId));
    expect(frozen?.status).toBe("pending");

    process.env[BILLING_ACCOUNT_ENV] = "ba_cozi_billing";

    const collector = await t.action(internal.billing.actions.collectDueInvoices, {
      periodKey: closedPeriod.key,
    });

    expect(collector.more).toBe(false);

    const attempts = await t.run(async (ctx) =>
      ctx.db
        .query("payments")
        .withIndex("by_invoice", (q) => q.eq("invoiceId", created.invoiceId))
        .collect(),
    );

    expect(attempts).toHaveLength(0);
  });
});
