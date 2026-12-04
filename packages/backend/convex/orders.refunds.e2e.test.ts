import { afterEach, expect, test, vi } from "vitest";

import {
  createTestBackend,
  createUser,
  sendSignedPeyWebhook,
  setupMealBusiness,
} from "../test-utils/harness";
import { api } from "./_generated/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a seller sees the verified buyer's full refund request on the paid business order", async () => {
  const t = createTestBackend();

  const seller = await createUser(t, {
    subject: "refund_seller",
    name: "Elena Soto",
    email: "elena@example.com",
    handle: "elena_soto",
  });

  const buyer = await createUser(t, {
    subject: "refund_buyer",
    name: "Diego Ramos",
    email: "diego@example.com",
    handle: "diego_ramos",
  });

  const business = await setupMealBusiness(seller.client, {
    name: "Cocina Verde",
    handle: "cocina_verde",
    clabe: "012180015826225713",
    menu: [{ name: "Ensalada", priceCents: 1500 }],
  });

  const { orderId, publicId } = await buyer.client.mutation(api.orders.createBusinessOrder, {
    businessId: business.businessId,
    items: [{ productId: business.products[0].productId, quantity: 2 }],
  });

  await buyer.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
  const checkout = await buyer.client.query(api.orders.getByPublicId, { publicId });
  const peyReference = checkout?.payment?.peyReference;
  expect(peyReference).toBeTruthy();

  const settlement = await sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: { codiQrId: peyReference, amount: 30, currency: "MXN" },
  });

  expect(settlement.body).toEqual({ ok: true, outcome: "processed" });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    status: "paid",
  });

  const image = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );

  await buyer.client.action(api.orders.requestRefund, {
    publicId,
    reason: "Pedido incompleto",
    notes: "Solo llegó una de las dos ensaladas.",
    evidence: [{ contentType: "image/png", bytes: image.buffer }],
  });

  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "awaiting_seller",
      amountCents: 3000,
      reason: "Pedido incompleto",
      notes: "Solo llegó una de las dos ensaladas.",
      evidence: [{ url: expect.stringMatching(/^https?:\/\//), contentType: "image/png" }],
    },
  });
});
