import { afterEach, expect, test, vi } from "vitest";

import {
  createTestBackend,
  createUser,
  sendSignedPeyWebhook,
  setupMealBusiness,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function paidBusinessOrder() {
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

  return { t, seller, buyer, orderId, publicId };
}

async function submitRequest({ buyer, publicId }: Awaited<ReturnType<typeof paidBusinessOrder>>) {
  const image = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=",
    ),
    (character) => character.charCodeAt(0),
  );

  return await buyer.client.action(api.orders.requestRefund, {
    publicId,
    reason: "Pedido incompleto",
    reasonCode: "incomplete_order",
    notes: "Solo llegó una de las dos ensaladas.",
    evidence: [{ contentType: "image/png", bytes: image.buffer }],
  });
}

test("a seller sees the full request without access to the buyer's unreviewed evidence", async () => {
  const order = await paidBusinessOrder();
  const { seller, publicId } = order;
  await submitRequest(order);

  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "awaiting_seller",
      amountCents: 3000,
      reason: null,
      reasonCode: "incomplete_order",
      notes: null,
      evidence: [],
      evidencePendingReview: true,
    },
  });
});

test("concurrent buyer submissions return the same request and a single submission event", async () => {
  const order = await paidBusinessOrder();
  const { buyer, publicId } = order;
  const results = await Promise.all([submitRequest(order), submitRequest(order)]);
  expect(results.filter((result) => result.created)).toHaveLength(1);
  expect(results[0].requestId).toBe(results[1].requestId);
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      requestId: results[0].requestId,
      timeline: [{ kind: "submitted" }],
    },
  });
});

test("a paid order with a mismatched settlement cannot accept a full refund request", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, orderId, publicId } = order;
  await t.run(async (ctx) => {
    const row = await ctx.db.get("orders", orderId);
    await ctx.db.patch("payments", row!.paymentId!, { amountCents: 1500 });
  });

  await expect(submitRequest(order)).rejects.toThrow();
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEligibility: null,
    refundRequest: null,
  });
});

test("live mode hides eligibility and existing requests and blocks participant actions", async () => {
  const order = await paidBusinessOrder();
  const { buyer, seller, publicId } = order;
  await submitRequest(order);
  vi.stubEnv("PEY_MODE", "live");

  await expect(submitRequest(order)).rejects.toThrow("aún no están disponibles");
  await expect(
    seller.client.mutation(api.orders.respondToRefundRequest, {
      publicId,
      decision: { kind: "approve" },
    }),
  ).rejects.toThrow("aún no están disponibles");
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEligibility: null,
    refundRequest: null,
  });
});

test("a seller decline sends the buyer's request to Support review", async () => {
  const order = await paidBusinessOrder();
  const { buyer, seller, publicId } = order;
  await submitRequest(order);

  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: {
      kind: "decline",
      note: "The missing item was delivered separately.",
      reason: "issue_already_resolved",
    },
  });

  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "support_review",
      escalationReason: "seller_declined",
      sellerDeclineReason: "issue_already_resolved",
      sellerNote: null,
    },
  });
});

test("the seller deadline sends an unanswered request to Support exactly once", async () => {
  vi.useFakeTimers();
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  vi.setSystemTime(Date.now() + 60_000);
  const sellerResponseDueAt = Date.now() + 48 * 60 * 60 * 1000;
  await submitRequest(order);

  vi.setSystemTime(sellerResponseDueAt - 1);
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { status: "awaiting_seller", sellerResponseDueAt },
  });

  vi.setSystemTime(sellerResponseDueAt);
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "support_review",
      escalationReason: "seller_deadline_elapsed",
      timeline: [{ kind: "submitted" }, { kind: "seller_deadline_elapsed" }],
    },
  });
});

test.each([
  ["accept", "closed_alternative_accepted", null],
  ["reject", "support_review", "buyer_rejected_alternative"],
] as const)(
  "the buyer can %s a seller's alternative",
  async (response, status, escalationReason) => {
    const order = await paidBusinessOrder();
    const { buyer, seller, publicId } = order;
    await submitRequest(order);
    await seller.client.mutation(api.orders.respondToRefundRequest, {
      publicId,
      decision: { kind: "propose_alternative", resolution: "deliver_missing_items" },
    });

    await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject(
      {
        refundRequest: {
          status: "awaiting_buyer",
          alternative: { resolution: "deliver_missing_items", responseDueAt: expect.any(Number) },
        },
      },
    );
    await buyer.client.mutation(api.orders.respondToRefundAlternative, { publicId, response });
    await expect(
      seller.client.query(api.orders.getByPublicId, { publicId }),
    ).resolves.toMatchObject({
      refundRequest: { status, escalationReason },
    });
  },
);

test("an unanswered alternative reminds the buyer once, closes after seven days and can reopen into Support", async () => {
  vi.useFakeTimers();
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  await submitRequest(order);
  const buyerAuth = { authUserId: "refund_buyer" };
  const token = "ExponentPushToken[RefundBuyer]";
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ status: "ok" }] }));
  vi.stubGlobal("fetch", send);
  await buyer.client.mutation(api.mobileNotifications.setPreferences, {
    ...buyerAuth,
    kind: "refundUpdates",
    enabled: true,
  });
  await buyer.client.mutation(api.mobileNotifications.registerDevice, {
    ...buyerAuth,
    token,
    revision: 1,
    installationKey: "965c42a1-01a2-480e-9f17-12fd541f979c",
  });

  const proposedAt = Date.now() + 60_000;
  vi.setSystemTime(proposedAt);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "propose_alternative", resolution: "replace_items" },
  });
  const day = 24 * 60 * 60 * 1000;
  vi.setSystemTime(proposedAt + 6 * day);
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "awaiting_buyer",
      alternative: { responseDueAt: proposedAt + 7 * day, reminderIssuedAt: proposedAt + 6 * day },
      timeline: [
        { kind: "submitted" },
        { kind: "alternative_proposed" },
        { kind: "alternative_reminder_issued" },
      ],
    },
  });

  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  expect(send).toHaveBeenCalledTimes(1);
  const push = JSON.parse(String(send.mock.calls[0][1]?.body))[0];
  expect(push).toMatchObject({
    to: token,
    body: "Revisa la propuesta para resolver tu solicitud de reembolso.",
  });
  await expect(
    buyer.client.query(api.mobileNotifications.resolveTarget, {
      ...buyerAuth,
      notificationId: push.data.coziNotificationId,
    }),
  ).resolves.toEqual({ kind: "refundProposalReminder", publicId });
  await expect(
    seller.client.query(api.mobileNotifications.resolveTarget, {
      authUserId: "refund_seller",
      notificationId: push.data.coziNotificationId,
    }),
  ).resolves.toBeNull();

  vi.setSystemTime(proposedAt + 7 * day);
  await expect(
    buyer.client.mutation(api.orders.respondToRefundAlternative, {
      publicId,
      response: "accept",
    }),
  ).resolves.toEqual({ applied: false, status: "closed_without_confirmation" });
  await expect(
    seller.client.mutation(api.orders.reopenRefundRequest, { publicId }),
  ).rejects.toThrow();
  await buyer.client.mutation(api.orders.reopenRefundRequest, { publicId });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: {
      status: "support_review",
      escalationReason: "reopened_after_silence",
      evidencePendingReview: true,
    },
  });
});

test("seller approval establishes the full refund due once without changing fulfillment", async () => {
  const order = await paidBusinessOrder();
  const { buyer, seller, publicId, orderId } = order;
  await submitRequest(order);
  await seller.client.mutation(api.orders.fulfill, { orderId });

  const approve = { publicId, decision: { kind: "approve" as const } };
  await expect(buyer.client.mutation(api.orders.respondToRefundRequest, approve)).rejects.toThrow();

  const results = await Promise.all([
    seller.client.mutation(api.orders.respondToRefundRequest, approve),
    seller.client.mutation(api.orders.respondToRefundRequest, approve),
  ]);

  expect(results.filter((result) => result.applied)).toHaveLength(1);

  const detail = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(detail).toMatchObject({
    status: "fulfilled",
    refundRequest: {
      status: "refund_due",
      amountCents: 3000,
      paymentId: detail?.payment?.paymentId,
      timeline: [{ kind: "submitted" }, { kind: "seller_approved" }],
    },
  });
});
