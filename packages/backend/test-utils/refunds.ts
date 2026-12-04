import { expect } from "vitest";

import { api } from "../convex/_generated/api";
import { createTestBackend, createUser, sendSignedPeyWebhook, setupMealBusiness } from "./harness";

export async function paidBusinessOrder() {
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

  return { t, seller, buyer, business, ...(await placePaidBusinessOrder(t, buyer, business)) };
}

export async function placePaidBusinessOrder(
  t: ReturnType<typeof createTestBackend>,
  buyer: Awaited<ReturnType<typeof createUser>>,
  business: Awaited<ReturnType<typeof setupMealBusiness>>,
) {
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

  return { orderId, publicId };
}

export const originalPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";

export const redactedPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGAAAAAHAALpEtlMAAAAAElFTkSuQmCC";

export function pngBytes(encoded: string) {
  return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)).buffer;
}

export async function submitRequest({
  buyer,
  publicId,
}: Awaited<ReturnType<typeof paidBusinessOrder>>) {
  return await buyer.client.action(api.orders.requestRefund, {
    publicId,
    reason: "Pedido incompleto",
    reasonCode: "incomplete_order",
    notes: "Solo llegó una de las dos ensaladas.",
    evidence: [{ contentType: "image/png", bytes: pngBytes(originalPng) }],
  });
}

export async function refundSupport(
  t: Awaited<ReturnType<typeof paidBusinessOrder>>["t"],
  subject = "refund_reviewer",
) {
  const tokenIdentifier = `https://auth.example.com|${subject}`;
  const support = t.withIdentity({ subject, tokenIdentifier });
  await t.run((ctx) => ctx.db.insert("refundSupportReviewers", { tokenIdentifier }));

  return support;
}
