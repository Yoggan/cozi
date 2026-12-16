import { codiPresentationAt } from "../lib/codiPresentationDeadline";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { AuthedClient, BackendTest } from "../../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
  setupMealBusiness,
  TEST_WEBHOOK_SECRET,
} from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";

const MINUTE_MS = 60_000;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setupSend(t: BackendTest, amountCents = 25_000) {
  const sender = await createUser(t, {
    subject: "auth_codi_sender",
    name: "Sofía Morales",
    email: "sofia@gmail.com",
    handle: "sofia_m",
  });

  const receiver = await createUser(t, {
    subject: "auth_codi_receiver",
    name: "Jorge Castro",
    email: "jorge@gmail.com",
    handle: "jorge_c",
  });

  await linkReceivingClabe(receiver.client, {
    clabe: "014180015826225719",
    holderName: "Jorge Castro",
  });

  const transfer = await sender.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@jorge_c",
    amountCents,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  return { sender, receiver, ...transfer };
}

async function chargeQr(client: AuthedClient, orderId: Id<"orders">, expiresInMinutes?: number) {
  return await client.action(api.pey.actions.createCodiCharge, {
    orderId,
    method: "qr",
    expiresInMinutes,
  });
}

async function getPayment(t: BackendTest, paymentId: Id<"payments">) {
  const payment = await t.run(async (ctx) => await ctx.db.get(paymentId));

  if (!payment) {
    throw new Error("payment not found");
  }

  return payment;
}

async function getOrder(t: BackendTest, orderId: Id<"orders">) {
  const order = await t.run(async (ctx) => await ctx.db.get(orderId));

  if (!order) {
    throw new Error("order not found");
  }

  return order;
}

async function qrPaid(
  t: BackendTest,
  paymentId: Id<"payments">,
  amount: number,
  options: { webhookId?: string; timestamp?: number } = {},
) {
  const { peyCodiId } = await getPayment(t, paymentId);

  return await sendSignedPeyWebhook(
    t,
    {
      type: "codi.qr.payment_received",
      data: { codiQrId: peyCodiId ?? "", amount, currency: "MXN" },
    },
    options,
  );
}

/** Lets the CoDi QR window lapse without Pey reporting anything, so a new charge can be issued. */
async function lapseQr(t: BackendTest, paymentId: Id<"payments">) {
  await t.run(async (ctx) => {
    await ctx.db.patch(paymentId, { expiresAt: Date.now() - MINUTE_MS });
  });
}

async function hmacHex(key: string, body: string) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(body)),
  );

  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("stores Pey's exact QR string without requesting or storing the PNG", async () => {
  const t = createTestBackend();
  const { sender, publicId, orderId } = await setupSend(t);
  const qrString = ' { "IDC":"qr_test", "concept":"Café ☕" } ';
  const qrImage = "iVBORw0KGgo=";

  const fetchPey = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ id: "qr_test", qrString, qrImage }, { status: 201 }),
  );

  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubGlobal("fetch", fetchPey);

  const charge = await sender.client.action(api.pey.actions.createCodiCharge, {
    orderId,
    method: "qr",
    supportsQrString: true,
  });

  expect(fetchPey).toHaveBeenCalledOnce();
  const requestBody: unknown = JSON.parse(String(fetchPey.mock.calls[0]?.[1]?.body));
  expect(requestBody).toMatchObject({ generateImage: false });
  expect(charge.qrString).toBe(qrString);
  expect(charge.qrImageUrl).toBeUndefined();

  const payment = await getPayment(t, charge.paymentId);
  expect(payment.qrString).toBe(qrString);
  expect(payment.qrImageUrl).toBeUndefined();

  const [order, p2p] = await Promise.all([
    sender.client.query(api.orders.getByPublicId, { publicId, supportsQrString: true }),
    sender.client.query(api.p2p.getOrder, { publicId, supportsQrString: true }),
  ]);

  expect(order?.payment).toMatchObject({ qrString, qrImageUrl: null });
  expect(p2p?.payment).toMatchObject({ qrString, qrImageUrl: null });
  expect(order?.codi).toMatchObject({ kind: "active", paymentId: charge.paymentId, qrString });
  expect(p2p?.codi).toEqual(order?.codi);

  if (order?.codi.kind !== "active" || order.codi.expiresAt === null) {
    throw new Error("Expected a charge with a presentation deadline");
  }

  expect(codiPresentationAt(order.codi, order.codi.expiresAt - 1)).toEqual(order.codi);
  expect(codiPresentationAt(order.codi, order.codi.expiresAt)).toEqual({
    kind: "confirming",
    paymentId: charge.paymentId,
  });
  expect((await getPayment(t, charge.paymentId)).status).toBe("pending");

  const [legacyCharge, legacyOrder, legacyP2p] = await Promise.all([
    chargeQr(sender.client, orderId),
    sender.client.query(api.orders.getByPublicId, { publicId }),
    sender.client.query(api.p2p.getOrder, { publicId }),
  ]);

  expect(legacyCharge.reused).toBe(true);
  expect(legacyCharge.paymentId).toBe(charge.paymentId);
  expect(legacyCharge.qrImageUrl).toMatch(/^data:image\/gif;base64,/);
  expect(legacyOrder?.payment?.qrImageUrl).toBe(legacyCharge.qrImageUrl);
  expect(legacyP2p?.payment?.qrImageUrl).toBe(legacyCharge.qrImageUrl);
  expect(fetchPey).toHaveBeenCalledOnce();
  expect((await getPayment(t, charge.paymentId)).qrImageUrl).toBeUndefined();
});

test("still returns the image for an existing pending CoDi QR", async () => {
  const t = createTestBackend();
  const { sender, publicId, orderId } = await setupSend(t);
  const charge = await chargeQr(sender.client, orderId);
  const qrImageUrl = "data:image/png;base64,iVBORw0KGgo=";
  await t.run(async (ctx) => {
    // A legacy attempt stored the PNG and no QR string; the mock now returns a stub string.
    await ctx.db.patch(charge.paymentId, { qrImageUrl, qrString: undefined, deepLink: undefined });
  });

  const [reused, order, p2p] = await Promise.all([
    sender.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "qr",
      supportsQrString: true,
    }),
    sender.client.query(api.orders.getByPublicId, { publicId, supportsQrString: true }),
    sender.client.query(api.p2p.getOrder, { publicId, supportsQrString: true }),
  ]);

  expect(reused).toMatchObject({ paymentId: charge.paymentId, qrImageUrl, reused: true });
  expect(order?.payment).toMatchObject({ qrImageUrl, qrString: null });
  expect(p2p?.payment).toMatchObject({ qrImageUrl, qrString: null });
});

describe("Standard Webhooks verification and idempotency", () => {
  test("rejects stale and future timestamps without settling", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);
    const charge = await chargeQr(sender.client, orderId);
    const nowSeconds = Math.floor(Date.now() / 1000);

    const stale = await qrPaid(t, charge.paymentId, 250, { timestamp: nowSeconds - 330 });
    const future = await qrPaid(t, charge.paymentId, 250, { timestamp: nowSeconds + 330 });

    expect(stale.status).toBe(401);
    expect(future.status).toBe(401);
    expect((await getOrder(t, orderId)).status).toBe("awaiting_payment");
    expect((await getPayment(t, charge.paymentId)).status).toBe("pending");
  });

  test("rejects a body-only signature that skips the signed id and timestamp", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);
    const charge = await chargeQr(sender.client, orderId);
    const { peyCodiId } = await getPayment(t, charge.paymentId);

    const rawBody = JSON.stringify({
      type: "codi.qr.payment_received",
      data: { codiQrId: peyCodiId, amount: 250, currency: "MXN" },
    });

    // Without a signed webhook-id, a captured body could be replayed under any id to dodge dedup.
    const response = await t.fetch("/webhooks/pey", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": "msg_attacker_chosen",
        "x-pey-signature": "sha256=" + (await hmacHex(TEST_WEBHOOK_SECRET, rawBody)),
      },
      body: rawBody,
    });

    expect(response.status).toBe(401);
    expect((await getOrder(t, orderId)).status).toBe("awaiting_payment");
  });

  test("a redelivered or repeated payment event settles once", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);
    const charge = await chargeQr(sender.client, orderId);

    const first = await qrPaid(t, charge.paymentId, 250, { webhookId: "msg_paid_1" });
    expect(first.body).toEqual({ ok: true, outcome: "processed" });

    const settled = await getOrder(t, orderId);
    const settledPayment = await getPayment(t, charge.paymentId);

    const redelivery = await qrPaid(t, charge.paymentId, 250, { webhookId: "msg_paid_1" });
    expect(redelivery.body).toEqual({ ok: true, outcome: "duplicate" });

    // Another event for the same payment is a no-op on the state machine.
    const repeat = await qrPaid(t, charge.paymentId, 250, { webhookId: "msg_paid_2" });
    expect(repeat.status).toBe(200);

    const order = await getOrder(t, orderId);
    const payment = await getPayment(t, charge.paymentId);

    expect(order.status).toBe("paid");
    expect(order.paidAt).toBe(settled.paidAt);
    expect(order.updatedAt).toBe(settled.updatedAt);
    expect(payment.paidAt).toBe(settledPayment.paidAt);
    expect(payment.updatedAt).toBe(settledPayment.updatedAt);
    expect(payment.settlementException).toBeUndefined();

    const events = await t.run(async (ctx) =>
      (await ctx.db.query("peyWebhookEvents").collect()).filter(
        (event) => event.eventId === "msg_paid_1",
      ),
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.attempts).toBe(1);
  });
});

describe("Out-of-order and superseded charges", () => {
  test("an expired or failed report after the payment succeeded changes nothing", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);
    const charge = await chargeQr(sender.client, orderId);
    const { peyCodiId } = await getPayment(t, charge.paymentId);

    await qrPaid(t, charge.paymentId, 250);

    for (const status of ["expired", "failed"]) {
      const late = await sendSignedPeyWebhook(t, {
        type: "codi.qr.status_updated",
        data: { codiQrId: peyCodiId ?? "", status },
      });

      expect(late.status).toBe(200);
    }

    expect((await getPayment(t, charge.paymentId)).status).toBe("succeeded");
    expect((await getOrder(t, orderId)).status).toBe("paid");
  });

  test("a payment that arrives after the QR and the order expired still settles", async () => {
    const t = createTestBackend();
    const { sender, publicId, orderId } = await setupSend(t);
    const charge = await chargeQr(sender.client, orderId);

    await t.mutation(internal.pey.mutations.applyProviderStatus, {
      paymentId: charge.paymentId,
      status: "expired",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(orderId, { expiresAt: Date.now() - MINUTE_MS });
    });

    const expired = await sender.client.query(api.orders.getByPublicId, { publicId });
    expect(expired).toMatchObject({ status: "expired", codi: { kind: "closed" } });

    const late = await qrPaid(t, charge.paymentId, 250);
    expect(late.body).toEqual({ ok: true, outcome: "processed" });

    const order = await getOrder(t, orderId);
    expect(order.status).toBe("paid");
    expect(order.paymentId).toBe(charge.paymentId);
  });

  test("a superseded charge that pays late flags the second payment as a duplicate", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);

    const first = await chargeQr(sender.client, orderId);
    await lapseQr(t, first.paymentId);
    const second = await chargeQr(sender.client, orderId);

    expect(second.reused).toBe(false);
    expect(second.paymentId).not.toBe(first.paymentId);

    // The payer still had the first QR open and paid it.
    const late = await qrPaid(t, first.paymentId, 250);
    expect(late.body).toEqual({ ok: true, outcome: "processed" });

    const paidOrder = await getOrder(t, orderId);
    expect(paidOrder.status).toBe("paid");
    expect(paidOrder.paymentId).toBe(first.paymentId);

    // Then someone paid the replacement too: money arrived twice for one order.
    const duplicate = await qrPaid(t, second.paymentId, 250);
    expect(duplicate.body).toEqual({ ok: true, outcome: "settlement_exception" });

    const duplicatePayment = await getPayment(t, second.paymentId);
    expect(duplicatePayment.status).toBe("succeeded");
    expect(duplicatePayment.settlementException).toBe("duplicate_payment");

    const order = await getOrder(t, orderId);
    expect(order.status).toBe("paid");
    expect(order.paidAt).toBe(paidOrder.paidAt);
    expect(order.paymentId).toBe(first.paymentId);

    await expect(
      sender.client.action(api.pey.actions.refreshPayment, { paymentId: second.paymentId }),
    ).resolves.toEqual({ status: "succeeded", settlementException: "duplicate_payment" });

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(exceptions.page).toEqual([
      expect.objectContaining({
        paymentId: second.paymentId,
        orderId,
        exception: "duplicate_payment",
        amountCents: 25_000,
      }),
    ]);
  });

  test("both sides see a duplicate payment until the seller marks it returned", async () => {
    const t = createTestBackend();
    const { sender, receiver, publicId, orderId } = await setupSend(t);

    const first = await chargeQr(sender.client, orderId);
    await lapseQr(t, first.paymentId);
    const second = await chargeQr(sender.client, orderId);

    await qrPaid(t, first.paymentId, 250);
    expect(
      (await receiver.client.query(api.orders.getByPublicId, { publicId }))?.duplicatePayments,
    ).toEqual([]);

    await qrPaid(t, second.paymentId, 250);
    const { paidAt } = await getPayment(t, second.paymentId);

    for (const client of [sender.client, receiver.client]) {
      const view = await client.query(api.orders.getByPublicId, { publicId });

      expect(view?.status).toBe("paid");
      expect(view?.duplicatePayments).toEqual([
        { paymentId: second.paymentId, amountCents: 25_000, paidAt, returnedBy: "seller" },
      ]);
    }

    // Only the seller holds the money, so only the seller can confirm it went back.
    await expect(
      sender.client.mutation(api.orders.markDuplicatePaymentReturned, {
        paymentId: second.paymentId,
      }),
    ).rejects.toThrow("Pago no encontrado");

    await expect(
      receiver.client.mutation(api.orders.markDuplicatePaymentReturned, {
        paymentId: first.paymentId,
      }),
    ).rejects.toThrow("Este pago no está marcado como duplicado");

    await receiver.client.mutation(api.orders.markDuplicatePaymentReturned, {
      paymentId: second.paymentId,
    });
    await receiver.client.mutation(api.orders.markDuplicatePaymentReturned, {
      paymentId: second.paymentId,
    });

    const returned = await getPayment(t, second.paymentId);
    expect(returned.status).toBe("refunded");
    expect(returned.settlementException).toBeUndefined();
    expect(returned.paidAt).toBe(paidAt);
    expect(returned.refundedAt).toBeTypeOf("number");

    const view = await sender.client.query(api.orders.getByPublicId, { publicId });
    expect(view?.status).toBe("paid");
    expect(view?.duplicatePayments).toEqual([]);
    expect((await getPayment(t, first.paymentId)).status).toBe("succeeded");

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(exceptions.page).toEqual([]);
  });

  test("a duplicate found by reconciliation is flagged the same way", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);

    const first = await chargeQr(sender.client, orderId);
    await lapseQr(t, first.paymentId);
    const second = await chargeQr(sender.client, orderId);

    await qrPaid(t, second.paymentId, 250);

    await expect(
      t.mutation(internal.pey.mutations.applyProviderStatus, {
        paymentId: first.paymentId,
        status: "succeeded",
        amountCents: 25_000,
      }),
    ).resolves.toEqual({
      paymentId: first.paymentId,
      status: "succeeded",
      settlementException: "duplicate_payment",
    });

    expect((await getOrder(t, orderId)).paymentId).toBe(second.paymentId);
  });

  test("two distinct transactions on the same CoDi QR retain the extra receipt and let the seller mark it returned", async () => {
    const t = createTestBackend();
    const { sender, receiver, publicId, orderId } = await setupSend(t);

    const qr = await chargeQr(sender.client, orderId);
    const anchor = await getPayment(t, qr.paymentId);

    const first = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: { codiQrId: anchor.peyCodiId, transactionId: "tx_qr_1", amount: 250, currency: "MXN" },
    });

    expect(first.body).toEqual({ ok: true, outcome: "processed" });

    const second = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: { codiQrId: anchor.peyCodiId, transactionId: "tx_qr_2", amount: 250, currency: "MXN" },
    });

    expect(second.body).toEqual({ ok: true, outcome: "settlement_exception" });

    const view = await receiver.client.query(api.orders.getByPublicId, { publicId });
    expect(view?.status).toBe("paid");
    expect(view?.payment?.paymentId).toBe(qr.paymentId);
    expect(view?.duplicatePayments).toHaveLength(1);

    const duplicatePaymentId = view!.duplicatePayments[0]!.paymentId;
    expect(duplicatePaymentId).not.toBe(qr.paymentId);
    expect((await getPayment(t, duplicatePaymentId)).peyTransactionId).toBe("tx_qr_2");

    await receiver.client.mutation(api.orders.markDuplicatePaymentReturned, {
      paymentId: duplicatePaymentId,
    });

    const returned = await getPayment(t, duplicatePaymentId);
    expect(returned).toMatchObject({
      status: "refunded",
      peyTransactionId: "tx_qr_2",
    });
    expect(returned.settlementException).toBeUndefined();
    expect((await getPayment(t, qr.paymentId)).status).toBe("succeeded");
  });

  test("a settled legacy QR without a transactionId retains an incoming receipt instead of overwriting its identity", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);

    const qr = await chargeQr(sender.client, orderId);
    const anchor = await getPayment(t, qr.paymentId);

    // Settled before peyTransactionId persistence existed.
    await qrPaid(t, qr.paymentId, 250);
    expect((await getPayment(t, qr.paymentId)).peyTransactionId).toBeUndefined();

    const incoming = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: anchor.peyCodiId,
        transactionId: "tx_after_legacy",
        amount: 250,
        currency: "MXN",
      },
    });

    expect(incoming.body).toEqual({ ok: true, outcome: "settlement_exception" });
    expect((await getPayment(t, qr.paymentId)).peyTransactionId).toBeUndefined();

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(exceptions.page).toEqual([
      expect.objectContaining({
        orderId,
        exception: "duplicate_payment",
        peyCodiId: anchor.peyCodiId,
        peyTransactionId: "tx_after_legacy",
      }),
    ]);
  });

  test("a second late QR transfer on an inventory-released business order stays succeeded_after_release without deducting stock", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_late_inventory_owner",
      name: "Rosa Ibarra",
      email: "rosa@fondarosa.mx",
      handle: "rosa_fonda_late",
    });

    const business = await setupMealBusiness(owner.client, {
      name: "Fonda Rosa",
      handle: "fonda_rosa_late",
      clabe: "012180015826225713",
      menu: [{ name: "Pozole", priceCents: 10_000, stock: 5 }],
    });

    const productId = business.products[0].productId;

    const order = await owner.client.mutation(api.orders.createBusinessOrder, {
      businessId: business.businessId,
      channel: "pos",
      items: [{ productId, quantity: 2 }],
    });

    const qr = await chargeQr(owner.client, order.orderId);
    const anchor = await getPayment(t, qr.paymentId);

    // Expire the QR so its inventory reservation closes and stock returns to 5.
    await t.mutation(internal.pey.mutations.applyProviderStatus, {
      paymentId: qr.paymentId,
      status: "expired",
    });

    const releasedProduct = await t.run((ctx) => ctx.db.get(productId));
    expect(releasedProduct?.stock).toBe(5);
    expect(releasedProduct?.reservedStock ?? 0).toBe(0);

    const firstLate = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: anchor.peyCodiId,
        transactionId: "tx_inv_late_1",
        amount: 200,
        currency: "MXN",
      },
    });

    const secondLate = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: anchor.peyCodiId,
        transactionId: "tx_inv_late_2",
        amount: 200,
        currency: "MXN",
      },
    });

    expect(firstLate.body).toEqual({ ok: true, outcome: "settlement_exception" });
    expect(secondLate.body).toEqual({ ok: true, outcome: "settlement_exception" });

    // Neither late transfer marks the order paid or deducts released inventory.
    expect(await getOrder(t, order.orderId)).toMatchObject({
      status: "draft",
      settlementException: { kind: "succeeded_after_release", paymentId: qr.paymentId },
    });

    const finalProduct = await t.run((ctx) => ctx.db.get(productId));
    expect(finalProduct?.stock).toBe(5);
    expect(finalProduct?.reservedStock ?? 0).toBe(0);

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(
      exceptions.page
        .map((row) => row.peyTransactionId ?? "")
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["tx_inv_late_1", "tx_inv_late_2"]);
    expect(exceptions.page.every((row) => row.exception === "succeeded_after_release")).toBe(true);
  });

  test("a closed legacy payment link that is paid after the CoDi charge flags the CoDi payment", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);

    const legacyId = await t.run(async (ctx) => {
      const now = Date.now();

      const paymentId = await ctx.db.insert("payments", {
        orderId,
        attemptId: "legacy_link",
        method: "payment_link",
        status: "pending",
        amountCents: 25_000,
        currency: "MXN",
        peyReference: "link_legacy",
        peyPaymentLinkId: "link_legacy",
        createdAt: now,
        updatedAt: now,
      });

      await ctx.db.patch(orderId, { status: "awaiting_payment", paymentId });

      return paymentId;
    });

    const codi = await chargeQr(sender.client, orderId);
    expect((await getPayment(t, legacyId)).status).toBe("expired");

    // Pey can't cancel a link, so the payer can still pay it.
    const linkPaid = await sendSignedPeyWebhook(t, {
      type: "payment_link.status_updated",
      data: { paymentLinkId: "link_legacy", status: "paid" },
    });

    expect(linkPaid.body).toEqual({ ok: true, outcome: "processed" });
    expect((await getOrder(t, orderId)).paymentId).toBe(legacyId);

    const codiPaid = await qrPaid(t, codi.paymentId, 250);
    expect(codiPaid.body).toEqual({ ok: true, outcome: "settlement_exception" });
    expect((await getPayment(t, codi.paymentId)).settlementException).toBe("duplicate_payment");
  });

  test("a legacy link paid after CoDi stays with support because Cozi holds that money", async () => {
    const t = createTestBackend();
    const { sender, receiver, publicId, orderId } = await setupSend(t);

    const legacyId = await t.run(async (ctx) => {
      const now = Date.now();

      const paymentId = await ctx.db.insert("payments", {
        orderId,
        attemptId: "legacy_link",
        method: "payment_link",
        status: "pending",
        amountCents: 25_000,
        currency: "MXN",
        peyReference: "link_legacy",
        peyPaymentLinkId: "link_legacy",
        createdAt: now,
        updatedAt: now,
      });

      await ctx.db.patch(orderId, { status: "awaiting_payment", paymentId });

      return paymentId;
    });

    const codi = await chargeQr(sender.client, orderId);
    await qrPaid(t, codi.paymentId, 250);

    const linkPaid = await sendSignedPeyWebhook(t, {
      type: "payment_link.status_updated",
      data: { paymentLinkId: "link_legacy", status: "paid" },
    });

    expect(linkPaid.body).toEqual({ ok: true, outcome: "settlement_exception" });
    expect((await getPayment(t, legacyId)).settlementException).toBe("duplicate_payment");

    const { paidAt } = await getPayment(t, legacyId);
    const payerView = await sender.client.query(api.orders.getByPublicId, { publicId });
    const sellerView = await receiver.client.query(api.orders.getByPublicId, { publicId });

    expect(payerView?.duplicatePayments).toEqual([
      { paymentId: legacyId, amountCents: 25_000, paidAt, returnedBy: "cozi" },
    ]);
    expect(sellerView?.duplicatePayments).toEqual([]);

    await expect(
      receiver.client.mutation(api.orders.markDuplicatePaymentReturned, { paymentId: legacyId }),
    ).rejects.toThrow("Soporte de Cozi devolverá este pago");

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(exceptions.page).toEqual([
      expect.objectContaining({ paymentId: legacyId, method: "payment_link" }),
    ]);
  });
});

describe("Deadlines", () => {
  test("an unanswered push stops blocking new charges once its window ends, even without a Pey expiry", async () => {
    const t = createTestBackend();
    const { sender, orderId } = await setupSend(t);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("PEY_API_BASE_URL", "https://pey.example");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        new URL(url).pathname === "/codi/pn"
          ? Response.json({ id: "pn_live_1" })
          : Response.json({ id: "qr_live_2", qrString: '{"IDC":"qr_live_2"}' }, { status: 201 }),
      ),
    );

    const pushedAt = Date.now();

    const push = await sender.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "push",
      payerPhone: "5512345678",
    });

    expect((await getPayment(t, push.paymentId)).expiresAt).toBe(pushedAt + 15 * MINUTE_MS);
    await expect(chargeQr(sender.client, orderId)).resolves.toMatchObject({
      paymentId: push.paymentId,
      reused: true,
    });

    vi.setSystemTime(pushedAt + 15 * MINUTE_MS + 1000);

    const qr = await chargeQr(sender.client, orderId);
    expect(qr.reused).toBe(false);
    expect(qr.method).toBe("codi_qr");
  });

  test("a business order gets 24 hours on its first charge, keeps it on re-issue and resets on renewal", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_deadline_owner",
      name: "Rosa Ibarra",
      email: "rosa@fondarosa.mx",
      handle: "rosa_fonda",
    });

    const business = await setupMealBusiness(owner.client, {
      name: "Fonda Rosa",
      handle: "fonda_rosa",
      clabe: "012180015826225713",
      menu: [{ name: "Pozole", priceCents: 9900 }],
    });

    const order = await owner.client.mutation(api.orders.createBusinessOrder, {
      businessId: business.businessId,
      channel: "pos",
      items: [{ productId: business.products[0].productId, quantity: 1 }],
    });

    expect((await getOrder(t, order.orderId)).expiresAt).toBeUndefined();

    const before = Date.now();
    const first = await chargeQr(owner.client, order.orderId);
    const deadline = (await getOrder(t, order.orderId)).expiresAt ?? 0;

    expect(deadline).toBeGreaterThanOrEqual(before + 24 * 60 * MINUTE_MS);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 24 * 60 * MINUTE_MS);

    await lapseQr(t, first.paymentId);
    const reissued = await chargeQr(owner.client, order.orderId);

    expect(reissued.paymentId).not.toBe(first.paymentId);
    expect((await getOrder(t, order.orderId)).expiresAt).toBe(deadline);

    await t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { expiresAt: Date.now() - MINUTE_MS });
    });
    await lapseQr(t, reissued.paymentId);

    await expect(chargeQr(owner.client, order.orderId)).rejects.toThrow("Este cobro venció");

    await chargeQr(owner.client, order.orderId, 60);
    const renewed = (await getOrder(t, order.orderId)).expiresAt ?? 0;

    expect(renewed).toBeGreaterThan(Date.now() + 59 * MINUTE_MS);
    expect(renewed).toBeLessThanOrEqual(Date.now() + 60 * MINUTE_MS);
  });
});

describe("Bill split partial payment", () => {
  test("tracks a split where one share pays twice, one expires and is renewed, and one pays last", async () => {
    const t = createTestBackend();

    const ana = await createUser(t, {
      subject: "auth_split_ana",
      name: "Ana López",
      email: "ana@gmail.com",
      handle: "ana_lopez",
    });

    const friends = [];

    for (const [subject, name, handle] of [
      ["auth_split_beto", "Beto García", "beto_garcia"],
      ["auth_split_carla", "Carla Ruiz", "carla_ruiz"],
      ["auth_split_diego", "Diego Pérez", "diego_perez"],
    ] as const) {
      friends.push(await createUser(t, { subject, name, email: handle + "@gmail.com", handle }));
    }

    const [beto, carla, diego] = friends;

    await linkReceivingClabe(ana.client, {
      clabe: "012180015826225713",
      holderName: "Ana Lopez",
    });

    const owner = await createUser(t, {
      subject: "auth_split_owner",
      name: "María Torres",
      email: "maria@fondamaria.mx",
      handle: "maria_fonda",
    });

    const fonda = await setupMealBusiness(owner.client, {
      name: "Fonda María",
      handle: "fonda_maria",
      clabe: "014180015826225719",
      menu: [{ name: "Comida corrida", priceCents: 100_000 }],
    });

    const meal = await ana.client.mutation(api.orders.createBusinessOrder, {
      businessId: fonda.businessId,
      items: [{ productId: fonda.products[0].productId, quantity: 1 }],
    });

    const mealCharge = await chargeQr(ana.client, meal.orderId);
    await qrPaid(t, mealCharge.paymentId, 1000);

    const split = await ana.client.mutation(api.splits.createForOrder, {
      sourceOrderId: meal.orderId,
      mode: "equal",
      includeCreator: false,
      participants: friends.map((friend) => ({ handle: friend.handle })),
    });

    expect(split.shares.map((share) => share.amountCents)).toEqual([33_334, 33_333, 33_333]);
    expect(split.requestedTotalCents).toBe(100_000);

    const shareOf = (handle: string) => {
      const share = split.shares.find((item) => item.handle === handle);

      if (!share) {
        throw new Error("no share for " + handle);
      }

      return share;
    };

    const view = async () =>
      await ana.client.query(api.splits.getById, { billSplitId: split.billSplitId });

    // Beto pays; Pey redelivers and then repeats the event.
    const betoCharge = await chargeQr(beto.client, shareOf("beto_garcia").orderId);
    await qrPaid(t, betoCharge.paymentId, 333.34, { webhookId: "msg_beto" });
    await qrPaid(t, betoCharge.paymentId, 333.34, { webhookId: "msg_beto" });
    await qrPaid(t, betoCharge.paymentId, 333.34, { webhookId: "msg_beto_again" });

    expect(await view()).toMatchObject({
      status: "partially_paid",
      paidParticipantCount: 1,
      collectedCents: 33_334,
      remainingCents: 66_666,
    });

    // Carla's share passes its deadline unpaid: it can't be charged again until renewed.
    const carlaShare = shareOf("carla_ruiz");
    await t.run(async (ctx) => {
      await ctx.db.patch(carlaShare.orderId, { expiresAt: Date.now() - MINUTE_MS });
    });

    const carlaOrder = await carla.client.query(api.orders.getByPublicId, {
      publicId: carlaShare.publicId,
    });

    expect(carlaOrder?.status).toBe("expired");
    await expect(chargeQr(carla.client, carlaShare.orderId)).rejects.toThrow("Este cobro venció");
    expect(await view()).toMatchObject({ status: "partially_paid", paidParticipantCount: 1 });

    const carlaCharge = await chargeQr(carla.client, carlaShare.orderId, 60);
    await qrPaid(t, carlaCharge.paymentId, 333.33);

    expect(await view()).toMatchObject({
      status: "partially_paid",
      paidParticipantCount: 2,
      collectedCents: 66_667,
    });

    const diegoCharge = await chargeQr(diego.client, shareOf("diego_perez").orderId);
    await qrPaid(t, diegoCharge.paymentId, 333.33);

    const settled = await view();
    expect(settled).toMatchObject({
      status: "settled",
      paidParticipantCount: 3,
      collectedCents: 100_000,
      remainingCents: 0,
    });
    expect(settled?.settledAt).toBeTypeOf("number");
  });
});
