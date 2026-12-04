import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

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

  return { t, seller, buyer, business, ...(await placePaidBusinessOrder(t, buyer, business)) };
}

async function placePaidBusinessOrder(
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

const originalPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";

const redactedPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGAAAAAHAALpEtlMAAAAAElFTkSuQmCC";

function pngBytes(encoded: string) {
  return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)).buffer;
}

async function submitRequest({ buyer, publicId }: Awaited<ReturnType<typeof paidBusinessOrder>>) {
  return await buyer.client.action(api.orders.requestRefund, {
    publicId,
    reason: "Pedido incompleto",
    reasonCode: "incomplete_order",
    notes: "Solo llegó una de las dos ensaladas.",
    evidence: [{ contentType: "image/png", bytes: pngBytes(originalPng) }],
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
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  await submitRequest(order);
  await seller.client.mutation(api.refunds.startRefund, { publicId });
  await support.mutation(api.refunds.claimSupportCase, { publicId });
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
    refund: null,
    refundActionNeeded: false,
  });
  await expect(support.query(api.refunds.getSupportCase, { publicId })).rejects.toThrow();
  await expect(support.mutation(api.refunds.issueMockInstruction, { publicId })).rejects.toThrow(
    "aún no están disponibles",
  );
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

test.each(["cron", "seller"])("seller expiry escalates once (%s first)", async (first) => {
  vi.useFakeTimers();
  const order = await paidBusinessOrder();
  const { t, buyer, seller, business, publicId } = order;

  const sellerActionPage = () =>
    seller.client.query(api.orders.listBusinessOrdersPage, {
      businessId: business.businessId,
      asOf: Date.now(),
      refundActionNeeded: true,
      paginationOpts: { numItems: 10, cursor: null },
    });

  vi.setSystemTime(Date.now() + 60_000);
  const sellerResponseDueAt = Date.now() + 48 * 60 * 60 * 1000;
  await submitRequest(order);
  const buyerAuth = { authUserId: "refund_buyer" };
  const token = "ExponentPushToken[RefundSellerDeadline]";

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

  vi.setSystemTime(sellerResponseDueAt - 1);
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { status: "awaiting_seller", sellerResponseDueAt },
  });
  await expect(sellerActionPage()).resolves.toMatchObject({ page: [{ publicId }] });

  vi.setSystemTime(sellerResponseDueAt);

  if (first === "cron") {
    await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(
      seller.client.mutation(api.orders.respondToRefundRequest, {
        publicId,
        decision: { kind: "approve" },
      }),
    ).resolves.toEqual({ applied: false, status: "support_review" });
  }

  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await expect(sellerActionPage()).resolves.toMatchObject({ page: [], isDone: true });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refund: null,
    refundRequest: {
      status: "support_review",
      escalationReason: "seller_deadline_elapsed",
      timeline: [
        { kind: "submitted" },
        { kind: "seller_deadline_elapsed", at: sellerResponseDueAt },
      ],
    },
  });
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  expect(send).toHaveBeenCalledTimes(1);
  const push = JSON.parse(String(send.mock.calls[0][1]?.body))[0];
  expect(push).toMatchObject({
    to: token,
    body: "Hay una actualización en tu solicitud de reembolso.",
  });
  await expect(
    buyer.client.query(api.mobileNotifications.resolveTarget, {
      ...buyerAuth,
      notificationId: push.data.coziNotificationId,
    }),
  ).resolves.toEqual({ kind: "refundUpdate", publicId });
});

test.each([
  ["accept", "closed_alternative_accepted", null],
  ["reject", "support_review", "buyer_rejected_alternative"],
] as const)(
  "the buyer can %s a seller's alternative",
  async (response, status, escalationReason) => {
    const order = await paidBusinessOrder();
    const { t, buyer, seller, publicId } = order;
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

    if (response === "reject") {
      const support = await refundSupport(t);

      await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
        request: { status: "support_review", alternativeResolution: "deliver_missing_items" },
      });
    }
  },
);

test.each([false, true])(
  "a buyer response stops a due alternative reminder (issued: %s)",
  async (issued) => {
    vi.useFakeTimers();
    const order = await paidBusinessOrder();
    const { t, buyer, seller, publicId } = order;
    await submitRequest(order);
    await seller.client.mutation(api.orders.respondToRefundRequest, {
      publicId,
      decision: { kind: "propose_alternative", resolution: "replace_items" },
    });
    const pending = await buyer.client.query(api.orders.getByPublicId, { publicId });
    const reminderAt = pending!.refundRequest!.alternative!.responseDueAt! - 12 * 60 * 60 * 1000;
    vi.setSystemTime(reminderAt);

    if (issued) {
      await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
    }

    await expect(
      buyer.client.mutation(api.orders.respondToRefundAlternative, {
        publicId,
        response: "accept",
      }),
    ).resolves.toEqual({ applied: true, status: "closed_alternative_accepted" });
    await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
    const detail = await buyer.client.query(api.orders.getByPublicId, { publicId });
    expect(detail?.refundRequest?.alternative?.reminderIssuedAt).toBe(issued ? reminderAt : null);
    expect(detail?.refundRequest?.timeline.map(({ kind }) => kind)).toEqual([
      "submitted",
      "alternative_proposed",
      ...(issued ? ["alternative_reminder_issued"] : []),
      "alternative_accepted",
    ]);
  },
);

test.each(["cron", "buyer"])("alternative closes once (%s first)", async (first) => {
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
      alternative: {
        responseDueAt: proposedAt + 7 * day,
        reminderIssuedAt: proposedAt + 6 * day,
      },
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

  if (first === "cron") {
    await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  }

  await expect(
    buyer.client.mutation(api.orders.respondToRefundAlternative, {
      publicId,
      response: "accept",
    }),
  ).resolves.toEqual({ applied: false, status: "closed_without_confirmation" });
  await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body))[0]).toMatchObject({
    to: token,
    body: "Hay una actualización en tu solicitud de reembolso.",
  });
  const closed = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(closed?.refundRequest?.timeline.slice(-2)).toEqual([
    { kind: "alternative_reminder_issued", at: proposedAt + 6 * day },
    { kind: "alternative_closed_without_confirmation", at: proposedAt + 7 * day },
  ]);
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

test("seller approval creates one separate refund and makes it visible to authorized Support", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const { requestId } = await submitRequest(order);
  const tokenIdentifier = "https://auth.example.com|refund_support";
  const support = t.withIdentity({ subject: "refund_support", tokenIdentifier });
  await t.run((ctx) => ctx.db.insert("refundSupportReviewers", { tokenIdentifier }));

  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "approve" },
  });

  const detail = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(detail).toMatchObject({
    refundRequest: { requestId, status: "refund_due" },
    refund: { status: "approved", requestId, amountCents: 3000, sellerActionDueAt: null },
  });
  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    refund: { status: "approved" },
    request: { requestId },
  });
  await expect(buyer.client.query(api.refunds.getSupportCase, { publicId })).rejects.toThrow();
});

async function refundSupport(
  t: Awaited<ReturnType<typeof paidBusinessOrder>>["t"],
  subject = "refund_reviewer",
) {
  const tokenIdentifier = `https://auth.example.com|${subject}`;
  const support = t.withIdentity({ subject, tokenIdentifier });
  await t.run((ctx) => ctx.db.insert("refundSupportReviewers", { tokenIdentifier }));

  return support;
}

test("seller action pages skip newer orders without refund work within the read budget", async () => {
  const order = await paidBusinessOrder();
  const { t, seller, buyer, business, publicId } = order;
  await submitRequest(order);
  const newer = await placePaidBusinessOrder(t, buyer, business);
  await submitRequest({ ...order, ...newer });
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId: newer.publicId,
    decision: { kind: "approve" },
  });
  await placePaidBusinessOrder(t, buyer, business);

  await expect(
    seller.client.query(api.orders.listBusinessOrdersPage, {
      businessId: business.businessId,
      asOf: Date.now(),
      refundActionNeeded: true,
      paginationOpts: { numItems: 1, cursor: null, maximumRowsRead: 1 },
    }),
  ).resolves.toMatchObject({
    page: [{ publicId, financialStatus: "paid", refundActionNeeded: true }],
  });
});

test("seller action pages count legacy refund request bytes even when the order is filtered out", async () => {
  const older = await paidBusinessOrder();
  const { t, buyer, seller, business } = older;
  await submitRequest(older);
  const newer = await placePaidBusinessOrder(t, buyer, business);
  await submitRequest({ ...older, ...newer });
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId: newer.publicId,
    decision: { kind: "propose_alternative", resolution: "replace_items" },
  });

  await t.run(async (ctx) => {
    const request = await ctx.db
      .query("refundRequests")
      .withIndex("by_order", (q) => q.eq("orderId", newer.orderId))
      .unique();

    await ctx.db.patch("refundRequests", request!._id, { notes: "x".repeat(12_000) });
    await ctx.db.patch("orders", newer.orderId, { refundActionNeeded: undefined });
  });

  const page = (cursor: string | null) =>
    seller.client.query(api.orders.listBusinessOrdersPage, {
      businessId: business.businessId,
      asOf: Date.now(),
      refundActionNeeded: true,
      paginationOpts: { cursor, numItems: 10, maximumBytesRead: 8000 },
    });

  const first = await page(null);
  expect(first).toMatchObject({ page: [], isDone: false, pageStatus: "SplitRequired" });
  await expect(page(first.continueCursor)).resolves.toMatchObject({
    page: [{ publicId: older.publicId, refundActionNeeded: true }],
    isDone: true,
  });
});

test("seller action pages keep order and status filters across a legacy backfill", async () => {
  const legacy = await paidBusinessOrder();
  const { t, seller, buyer, business } = legacy;
  const support = await refundSupport(t);
  await submitRequest(legacy);
  await t.run((ctx) => ctx.db.patch("orders", legacy.orderId, { refundActionNeeded: undefined }));

  const instructed = await placePaidBusinessOrder(t, buyer, business);
  await seller.client.mutation(api.orders.fulfill, { orderId: instructed.orderId });
  await seller.client.mutation(api.refunds.startRefund, { publicId: instructed.publicId });
  await support.mutation(api.refunds.claimSupportCase, { publicId: instructed.publicId });
  await support.mutation(api.refunds.issueMockInstruction, { publicId: instructed.publicId });
  await support.mutation(api.refunds.requestEvidence, {
    publicId: instructed.publicId,
    from: "seller",
  });

  const evidence = await placePaidBusinessOrder(t, buyer, business);
  await seller.client.mutation(api.refunds.startRefund, { publicId: evidence.publicId });
  await support.mutation(api.refunds.claimSupportCase, { publicId: evidence.publicId });
  await support.mutation(api.refunds.requestEvidence, {
    publicId: evidence.publicId,
    from: "buyer",
  });

  const args = { businessId: business.businessId, asOf: Date.now(), refundActionNeeded: true };

  const page = (cursor: string | null, status?: "paid" | "fulfilled" | "expired", numItems = 1) =>
    seller.client.query(api.orders.listBusinessOrdersPage, {
      ...args,
      status,
      paginationOpts: { cursor, numItems },
    });

  await expect(page(null, "paid", 10)).resolves.toMatchObject({
    page: [{ publicId: legacy.publicId, refundActionNeeded: true }],
    isDone: true,
  });
  await support.mutation(api.refunds.requestEvidence, {
    publicId: evidence.publicId,
    from: "seller",
  });

  const unrelated = await placePaidBusinessOrder(t, buyer, business);
  await t.run((ctx) =>
    ctx.db.patch("orders", unrelated.orderId, { refundActionNeeded: undefined }),
  );

  const first = await page(null);
  const firstPaid = await page(null, "paid");
  expect(first.page).toMatchObject([{ publicId: evidence.publicId, status: "paid" }]);
  expect(first.isDone).toBe(false);
  await t.mutation(internal.refunds.backfillSellerActions, {});
  await expect(
    seller.client.query(api.orders.listBusinessOrdersPage, {
      ...args,
      paginationOpts: { cursor: null, numItems: 1, maximumRowsRead: 1 },
    }),
  ).resolves.toMatchObject({ page: [{ publicId: evidence.publicId }] });
  await expect(page(firstPaid.continueCursor, "paid", 10)).resolves.toMatchObject({
    page: [{ publicId: legacy.publicId, status: "paid" }],
    isDone: true,
  });
  const second = await page(first.continueCursor);
  expect(second.page).toMatchObject([{ publicId: instructed.publicId, status: "fulfilled" }]);
  expect(second.isDone).toBe(false);
  await expect(page(second.continueCursor, undefined, 10)).resolves.toMatchObject({
    page: [{ publicId: legacy.publicId, status: "paid" }],
    isDone: true,
  });
  await expect(page(null, "fulfilled", 10)).resolves.toMatchObject({
    page: [{ publicId: instructed.publicId }],
    isDone: true,
  });
  await expect(page(null, "expired")).resolves.toMatchObject({ page: [], isDone: true });
  await expect(
    buyer.client.query(api.orders.listBusinessOrdersPage, {
      ...args,
      paginationOpts: { cursor: null, numItems: 10 },
    }),
  ).rejects.toThrow("Negocio no encontrado");

  await seller.client.mutation(api.refunds.completeSellerAction, { publicId: instructed.publicId });
  await expect(page(null, "fulfilled", 10)).resolves.toMatchObject({
    page: [{ publicId: instructed.publicId }],
  });
  await seller.client.action(api.refunds.submitEvidence, {
    publicId: instructed.publicId,
    uploadKey: "seller-action-page-proof",
    visibility: "private",
    files: [{ contentType: "application/pdf", bytes: new Uint8Array([1, 2, 3]).buffer }],
  });
  await expect(page(null, "fulfilled", 10)).resolves.toMatchObject({ page: [], isDone: true });

  vi.stubEnv("PEY_MODE", "live");
  await expect(page(null, undefined, 10)).resolves.toMatchObject({ page: [], isDone: true });
});

test("refund navigation exposes only authorized and currently available entry points", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId, business } = order;
  const support = await refundSupport(t);

  await expect(support.query(api.refunds.getViewerAccess, {})).resolves.toEqual({
    enabled: true,
    canReview: true,
  });
  await expect(buyer.client.query(api.refunds.getViewerAccess, {})).resolves.toEqual({
    enabled: true,
    canReview: false,
  });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEvidenceCanSubmit: false,
  });

  const actionNeededArgs = {
    businessId: business.businessId,
    asOf: Date.now(),
    refundActionNeeded: true,
    paginationOpts: { numItems: 10, cursor: null },
  };

  await expect(
    seller.client.query(api.orders.listBusinessOrdersPage, actionNeededArgs),
  ).resolves.toMatchObject({ page: [] });
  await submitRequest(order);
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEvidenceCanSubmit: true,
    refundActionNeeded: true,
  });
  await expect(
    seller.client.query(api.orders.listBusinessOrdersPage, actionNeededArgs),
  ).resolves.toMatchObject({
    page: [{ publicId, financialStatus: "paid", refundActionNeeded: true }],
  });

  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "approve" },
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEvidenceCanSubmit: true,
  });
  await expect(
    seller.client.query(api.orders.listBusinessOrdersPage, actionNeededArgs),
  ).resolves.toMatchObject({ page: [] });

  vi.stubEnv("PEY_MODE", " MoCK ");
  await expect(buyer.client.query(api.refunds.getViewerAccess, {})).resolves.toMatchObject({
    enabled: true,
  });
  vi.stubEnv("PEY_MODE", "");
  await expect(buyer.client.query(api.refunds.getViewerAccess, {})).resolves.toMatchObject({
    enabled: false,
  });
  vi.stubEnv("PEY_MODE", "live");
  await expect(support.query(api.refunds.getViewerAccess, {})).resolves.toEqual({
    enabled: false,
    canReview: false,
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEvidenceCanSubmit: false,
  });
});

test("a seller-started refund can only be linked to its own order and escalates the buyer request", async () => {
  const order = await paidBusinessOrder();
  const { t, seller, buyer, publicId } = order;
  const support = await refundSupport(t);
  const first = await seller.client.mutation(api.refunds.startRefund, { publicId });
  const otherOrder = await placePaidBusinessOrder(t, buyer, order.business);
  await submitRequest(order);
  await submitRequest({ ...order, ...otherOrder });

  await expect(
    seller.client.mutation(api.refunds.linkRefund, {
      publicId: otherOrder.publicId,
      refundId: first.refundId,
      note: "Refund already started",
    }),
  ).rejects.toThrow("de esta orden");
  await expect(
    buyer.client.mutation(api.refunds.linkRefund, {
      publicId,
      refundId: first.refundId,
      note: "Refund already started",
    }),
  ).rejects.toThrow();

  const linkResponse = {
    publicId,
    uploadKey: "seller-link-proof",
    visibility: "shareable" as const,
    files: [{ contentType: "image/png" as const, bytes: pngBytes(originalPng) }],
    link: { refundId: first.refundId, note: "Refund already started" },
  };

  const attempts = await Promise.all([
    seller.client.action(api.refunds.submitEvidence, linkResponse),
    seller.client.action(api.refunds.submitEvidence, linkResponse),
  ]);

  const accepted = attempts.find(({ outcome }) => outcome === "accepted");
  expect(accepted).toEqual({
    outcome: "accepted",
    evidenceId: expect.any(String),
    status: "support_review",
  });
  expect(attempts).toContainEqual({ ...accepted, outcome: "replayed" });
  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    refund: { refundId: first.refundId },
    request: { status: "support_review", sellerLinkNote: "Refund already started" },
    submissions: [
      {
        evidenceId: accepted?.evidenceId,
        visibility: "shareable",
        role: "seller",
        files: [{ url: expect.any(String) }],
      },
    ],
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refund: { refundId: first.refundId },
    refundRequest: {
      status: "support_review",
      escalationReason: "seller_linked_refund",
      sellerNote: null,
    },
  });
});

test.each([
  ["seller deadline", "support_review", "seller_deadline_elapsed", false],
  ["seller deadline", "support_review", "seller_deadline_elapsed", true],
  [
    "alternative deadline",
    "closed_without_confirmation",
    "alternative_closed_without_confirmation",
    false,
  ],
  [
    "alternative deadline",
    "closed_without_confirmation",
    "alternative_closed_without_confirmation",
    true,
  ],
] as const)(
  "a link submitted at the %s reports %s with %s (cron runs first: %s)",
  async (deadline, status, event, cronFirst) => {
    vi.useFakeTimers();
    const order = await paidBusinessOrder();
    const { t, seller, buyer, publicId } = order;
    const support = await refundSupport(t);
    const { refundId } = await seller.client.mutation(api.refunds.startRefund, { publicId });
    vi.setSystemTime(Date.now() + 60_000);
    await submitRequest(order);

    if (deadline === "alternative deadline") {
      await seller.client.mutation(api.orders.respondToRefundRequest, {
        publicId,
        decision: { kind: "propose_alternative", resolution: "replace_items" },
      });
    }

    const detail = await seller.client.query(api.orders.getByPublicId, { publicId });

    const dueAt =
      deadline === "seller deadline"
        ? detail?.refundRequest?.sellerResponseDueAt
        : detail?.refundRequest?.alternative?.responseDueAt;

    expect(dueAt).toEqual(expect.any(Number));
    vi.setSystemTime(dueAt!);
    const link = { refundId, note: "This refund was started separately." };

    if (cronFirst) {
      await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
    }

    await expect(
      seller.client.action(api.refunds.submitEvidence, {
        publicId,
        uploadKey: "late-seller-link",
        visibility: "shareable",
        files: [{ contentType: "image/png", bytes: pngBytes(originalPng) }],
        link,
      }),
    ).resolves.toEqual({ outcome: "rejected", evidenceId: null, status });
    await expect(
      seller.client.mutation(api.refunds.linkRefund, { publicId, ...link }),
    ).resolves.toEqual({ applied: false, linked: false, status });

    await t.mutation(internal.orders.advanceRefundRequestDeadlines, {});
    const after = await buyer.client.query(api.orders.getByPublicId, { publicId });
    expect(after).toMatchObject({
      refund: { requestId: null },
      refundRequest: { status, refundId: null, sellerNote: null },
    });
    expect(after?.refundRequest?.timeline.filter(({ kind }) => kind === event)).toEqual([
      { kind: event, at: dueAt },
    ]);
    expect(after?.refundRequest?.alternative?.reminderIssuedAt ?? null).toBeNull();
    await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
      submissions: [],
    });
  },
);

test("Support can release a reviewed summary of intake while private evidence stays private", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  await submitRequest(order);
  await support.mutation(api.refunds.claimSupportCase, { publicId });
  const raw = await support.query(api.refunds.getSupportCase, { publicId });
  expect(raw?.request?.evidence[0]).toMatchObject({ url: expect.any(String) });

  const privateUpload = await buyer.client.action(api.refunds.submitEvidence, {
    publicId,
    uploadKey: "refund-private-1",
    visibility: "private",
    files: [{ contentType: "image/png", bytes: new Uint8Array([1, 2, 3]).buffer }],
  });

  if (!privateUpload.evidenceId) {
    throw new Error("Expected a private submission");
  }

  await expect(
    support.mutation(api.refunds.releaseEvidence, {
      publicId,
      source: { kind: "submission", evidenceId: privateUpload.evidenceId },
      summary: "Private information",
    }),
  ).rejects.toThrow();
  await expect(
    support.action(api.refunds.releaseEvidenceWithImage, {
      publicId,
      source: { kind: "buyer_intake" },
      summary: "The buyer received one of two items.",
      image: pngBytes(originalPng),
    }),
  ).rejects.toThrow("copia");
  await support.action(api.refunds.releaseEvidenceWithImage, {
    publicId,
    source: { kind: "buyer_intake" },
    summary: "The buyer received one of two items.",
    image: pngBytes(redactedPng),
  });
  const detail = await seller.client.query(api.orders.getByPublicId, { publicId });
  expect(detail?.refundRequest).toMatchObject({
    notes: "The buyer received one of two items.",
    evidencePendingReview: false,
    evidence: [
      {
        source: "buyer_intake",
        summary: "The buyer received one of two items.",
        imageUrl: expect.any(String),
      },
    ],
  });
  expect(JSON.stringify(detail)).not.toContain(raw!.request!.evidence[0].url);
  expect(JSON.stringify(detail)).not.toContain(privateUpload.evidenceId);
  await support.mutation(api.refunds.releaseEvidence, {
    publicId,
    source: { kind: "buyer_intake" },
    summary: null,
  });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundEvidence: [],
  });
});

test("Support can claim a closed case with staged evidence and publish only a reviewed summary", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  const other = await refundSupport(t, "other_refund_reviewer");
  await submitRequest(order);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "propose_alternative", resolution: "replace_items" },
  });
  await buyer.client.mutation(api.orders.respondToRefundAlternative, {
    publicId,
    response: "accept",
  });

  const review = {
    publicId,
    source: { kind: "buyer_intake" as const },
    summary: "The order was incomplete.",
  };

  await expect(other.mutation(api.refunds.releaseEvidence, review)).rejects.toThrow();
  await expect(
    support.query(api.refunds.listSupportCases, {
      open: false,
      paginationOpts: { numItems: 1, cursor: null },
    }),
  ).resolves.toMatchObject({ page: [{ publicId, evidencePendingReview: true }] });
  await support.mutation(api.refunds.claimSupportCase, { publicId });
  await expect(
    support.mutation(api.refunds.requestEvidence, { publicId, from: "buyer" }),
  ).rejects.toThrow();
  await support.mutation(api.refunds.releaseEvidence, review);
  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    open: false,
    assignedToMe: true,
    evidencePendingReview: false,
  });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { reason: null, notes: review.summary, status: "closed_alternative_accepted" },
  });
});

test("the buyer sees the Other decline reason and its reviewed explanation after a refund link", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  const { refundId } = await seller.client.mutation(api.refunds.startRefund, { publicId });
  await submitRequest(order);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "decline", reason: "other", note: "Private explanation" },
  });
  await support.mutation(api.refunds.claimSupportCase, { publicId });
  await support.mutation(api.refunds.releaseEvidence, {
    publicId,
    source: { kind: "seller_note" },
    summary: "The seller disputed the original claim.",
  });
  await seller.client.mutation(api.refunds.linkRefund, {
    publicId,
    refundId,
    note: "Private link note",
  });
  const detail = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(detail?.refundRequest).toMatchObject({
    sellerDeclineReason: "other",
    sellerNote: "The seller disputed the original claim.",
  });
  expect(JSON.stringify(detail)).not.toContain("Private");
});

test("refund ownership accepts existing Cozi profiles and rejects a matching subject from another issuer", async () => {
  const order = await paidBusinessOrder();
  const { t, seller, buyer, publicId } = order;

  const foreignBuyer = t.withIdentity({
    issuer: "https://foreign.example.com",
    subject: "refund_buyer",
  });

  const foreignSeller = t.withIdentity({
    issuer: "https://foreign.example.com",
    subject: "refund_seller",
  });

  await submitRequest(order);

  await expect(foreignSeller.mutation(api.refunds.startRefund, { publicId })).rejects.toThrow();
  await expect(
    foreignSeller.mutation(api.orders.respondToRefundRequest, {
      publicId,
      decision: { kind: "approve" },
    }),
  ).rejects.toThrow();
  expect(
    (await foreignBuyer.query(api.orders.getByPublicId, { publicId }))?.refundRequest ?? null,
  ).toBeNull();
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { status: "awaiting_seller" },
  });
  await expect(
    seller.client.mutation(api.refunds.startRefund, { publicId }),
  ).resolves.toMatchObject({
    created: true,
  });
});

test.each(["cron", "commands"])("late settlement records deadlines (%s first)", async (first) => {
  vi.useFakeTimers();
  const order = await paidBusinessOrder();
  const { t, orderId, buyer, seller, business, publicId } = order;

  const sellerActionPage = () =>
    seller.client.query(api.orders.listBusinessOrdersPage, {
      businessId: business.businessId,
      asOf: Date.now(),
      refundActionNeeded: true,
      status: "fulfilled",
      paginationOpts: { numItems: 10, cursor: null },
    });

  const support = await refundSupport(t);
  const other = await refundSupport(t, "other_refund_reviewer");
  await submitRequest(order);
  await seller.client.mutation(api.orders.fulfill, { orderId });
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "approve" },
  });
  await support.mutation(api.refunds.claimSupportCase, { publicId });
  await expect(other.mutation(api.refunds.claimSupportCase, { publicId })).rejects.toThrow();
  await expect(
    seller.client.mutation(api.refunds.completeSellerAction, { publicId }),
  ).rejects.toThrow();

  const instructionAt = Date.now() + 60 * 60 * 1000;
  vi.setSystemTime(instructionAt);
  await support.mutation(api.refunds.issueMockInstruction, { publicId });
  const sellerActionDueAt = instructionAt + 48 * 60 * 60 * 1000;
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundActionNeeded: true,
    refund: {
      status: "awaiting_seller_action",
      sellerActionDueAt,
      instruction: { mode: "mock" },
    },
    financialStatus: "paid",
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refund: { instruction: null },
  });
  await expect(seller.client.mutation(api.refunds.markMockSent, { publicId })).rejects.toThrow();
  await expect(
    buyer.client.mutation(api.refunds.respondToReceipt, { publicId, response: "received" }),
  ).rejects.toThrow();

  vi.setSystemTime(sellerActionDueAt);

  if (first === "cron") {
    await t.mutation(internal.refunds.advanceDeadlines, {});
    await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
      assignedToMe: true,
      refund: { status: "awaiting_seller_action", followUp: "seller_action_overdue" },
    });
  }

  await expect(sellerActionPage()).resolves.toMatchObject({ page: [{ publicId }] });

  await seller.client.mutation(api.refunds.completeSellerAction, { publicId });
  await expect(sellerActionPage()).resolves.toMatchObject({ page: [], isDone: true });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refund: { status: "processing", followUp: null },
  });

  const providerDueAt = sellerActionDueAt + 48 * 60 * 60 * 1000;
  vi.setSystemTime(providerDueAt);

  if (first === "cron") {
    await t.mutation(internal.refunds.advanceDeadlines, {});
  }

  await support.mutation(api.refunds.markMockSent, { publicId });
  await support.mutation(api.refunds.markMockSent, { publicId });
  await t.mutation(internal.refunds.advanceDeadlines, {});
  const sent = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(sent).toMatchObject({
    status: "fulfilled",
    financialStatus: "refund_sent",
    refund: {
      followUp: null,
      receipt: { amountCents: 3000, sentAt: providerDueAt, receivedAt: null },
    },
    refundRequest: { status: "refund_due" },
  });
  expect(sent?.refund?.timeline).toEqual([
    { kind: "approved", at: expect.any(Number) },
    { kind: "instruction_available", at: instructionAt },
    { kind: "seller_action_overdue", at: sellerActionDueAt },
    { kind: "seller_action_completed", at: sellerActionDueAt },
    { kind: "provider_delayed", at: providerDueAt },
    { kind: "transfer_sent", at: providerDueAt },
  ]);
  await buyer.client.mutation(api.refunds.respondToReceipt, { publicId, response: "received" });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    financialStatus: "refunded",
    status: "fulfilled",
    refund: {
      status: "refunded",
      receipt: { confirmedBy: "buyer", receivedAt: expect.any(Number) },
    },
    refundRequest: { status: "resolved_refunded" },
    payment: { status: "succeeded" },
  });
  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    open: false,
    assignedToMe: true,
  });
  await support.mutation(api.refunds.releaseEvidence, {
    publicId,
    source: { kind: "buyer_intake" },
    summary: "The order was incomplete.",
  });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { status: "resolved_refunded", notes: "The order was incomplete." },
  });
});

test.each(["received", "not_received"] as const)(
  "a receipt response of %s clears a reminder due before the deadline job runs",
  async (response) => {
    vi.useFakeTimers();
    const { t, buyer, seller, publicId } = await paidBusinessOrder();
    const support = await refundSupport(t);
    await seller.client.mutation(api.refunds.startRefund, { publicId });
    await support.mutation(api.refunds.claimSupportCase, { publicId });
    await support.mutation(api.refunds.issueMockInstruction, { publicId });
    await seller.client.mutation(api.refunds.completeSellerAction, { publicId });
    await support.mutation(api.refunds.markMockSent, { publicId });
    const sent = await buyer.client.query(api.orders.getByPublicId, { publicId });
    vi.setSystemTime(sent!.refund!.receiptDueAt! - 12 * 60 * 60 * 1000);

    await expect(
      buyer.client.mutation(api.refunds.respondToReceipt, { publicId, response }),
    ).resolves.toMatchObject({ applied: true });
    await t.mutation(internal.refunds.advanceDeadlines, {});
    const detail = await buyer.client.query(api.orders.getByPublicId, { publicId });
    expect(detail?.refund?.receiptReminderAt).toBeNull();
    expect(detail?.refund?.timeline.map(({ kind }) => kind)).not.toContain(
      "receipt_reminder_issued",
    );
    expect(detail?.refund?.timeline.at(-1)?.kind).toBe(
      response === "received" ? "receipt_confirmed" : "buyer_reported_nonreceipt",
    );
  },
);

test.each(["cron", "buyer"])("receipt expiry allows verification (%s first)", async (first) => {
  vi.useFakeTimers();
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  await submitRequest(order);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "decline", note: "The full order was delivered" },
  });
  await support.mutation(api.refunds.claimSupportCase, { publicId });
  await support.mutation(api.refunds.decideRequest, {
    publicId,
    decision: { kind: "approve", reason: "order_issue_confirmed" },
  });
  await support.mutation(api.refunds.issueMockInstruction, { publicId });
  await seller.client.mutation(api.refunds.completeSellerAction, { publicId });
  const processing = await seller.client.query(api.orders.getByPublicId, { publicId });
  vi.setSystemTime(processing!.refund!.sellerActionCompletedAt! + 48 * 60 * 60 * 1000);
  await t.mutation(internal.refunds.advanceDeadlines, {});
  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    assignedToMe: true,
    refund: { status: "processing", followUp: "provider_delayed" },
  });

  const pushFetch = vi.fn<typeof fetch>().mockImplementation(async (input) =>
    Response.json({
      data: String(input).endsWith("/send")
        ? [{ status: "ok", id: "mock-ticket" }]
        : { "mock-ticket": { status: "ok" } },
    }),
  );

  vi.stubGlobal("fetch", pushFetch);
  const buyerAuth = { authUserId: "refund_buyer" };
  await buyer.client.mutation(api.mobileNotifications.setPreferences, {
    ...buyerAuth,
    kind: "refundUpdates",
    enabled: true,
  });
  await buyer.client.mutation(api.mobileNotifications.registerDevice, {
    ...buyerAuth,
    token: "ExponentPushToken[RefundBuyerReceipt]",
    revision: 1,
    installationKey: "965c42a1-01a2-480e-9f17-12fd541f979c",
  });
  const sellerAuth = { authUserId: "refund_seller" };
  const sellerToken = "ExponentPushToken[RefundSellerReceipt]";
  await seller.client.mutation(api.mobileNotifications.setPreferences, {
    ...sellerAuth,
    kind: "refundUpdates",
    enabled: true,
  });
  await seller.client.mutation(api.mobileNotifications.registerDevice, {
    ...sellerAuth,
    token: sellerToken,
    revision: 1,
    installationKey: "965c42a1-01a2-480e-9f17-12fd541f979d",
  });
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  pushFetch.mockClear();

  const pushBatch = z.array(
    z.object({
      to: z.string(),
      body: z.string(),
      data: z.strictObject({ coziNotificationId: z.string() }),
    }),
  );

  const pushes = () =>
    pushFetch.mock.calls
      .filter(([input]) => String(input).endsWith("/send"))
      .flatMap(([, init]) => pushBatch.parse(JSON.parse(String(init?.body))));

  await support.mutation(api.refunds.markMockSent, { publicId });
  await support.mutation(api.refunds.markMockSent, { publicId });
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  const sentPush = pushes().find(({ to }) => to === sellerToken);
  expect(sentPush?.body).toBe("Se envió el reembolso de tu pedido.");
  await expect(
    seller.client.query(api.mobileNotifications.resolveTarget, {
      ...sellerAuth,
      notificationId: sentPush!.data.coziNotificationId,
    }),
  ).resolves.toEqual({ kind: "refundUpdate", publicId });
  const sent = await buyer.client.query(api.orders.getByPublicId, { publicId });
  const due = sent!.refund!.receiptDueAt!;
  vi.setSystemTime(due - 24 * 60 * 60 * 1000);
  await t.mutation(internal.refunds.advanceDeadlines, {});
  await t.mutation(internal.refunds.advanceDeadlines, {});
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  expect(pushes()).toHaveLength(3);

  const reminderPush = pushes().find(
    ({ body }) => body === "Recuerda confirmar si recibiste tu reembolso.",
  );

  expect(reminderPush?.body).toBe("Recuerda confirmar si recibiste tu reembolso.");
  await expect(
    buyer.client.query(api.mobileNotifications.resolveTarget, {
      ...buyerAuth,
      notificationId: reminderPush!.data.coziNotificationId,
    }),
  ).resolves.toEqual({ kind: "refundUpdate", publicId });
  const reminded = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(
    reminded!.refund!.timeline.filter(({ kind }) => kind === "receipt_reminder_issued"),
  ).toHaveLength(1);
  vi.setSystemTime(due);

  if (first === "cron") {
    await t.mutation(internal.refunds.advanceDeadlines, {});
    await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
      assignedToMe: true,
      refund: { status: "sent", followUp: "receipt_deadline_elapsed" },
    });
  }

  await buyer.client.mutation(api.refunds.respondToReceipt, {
    publicId,
    response: "not_received",
  });
  await buyer.client.mutation(api.refunds.respondToReceipt, {
    publicId,
    response: "not_received",
  });
  await t.mutation(internal.refunds.advanceDeadlines, {});
  const reported = await buyer.client.query(api.orders.getByPublicId, { publicId });
  expect(reported?.refund?.timeline.slice(-3)).toEqual([
    { kind: "receipt_reminder_issued", at: due - 24 * 60 * 60 * 1000 },
    { kind: "receipt_deadline_elapsed", at: due },
    { kind: "buyer_reported_nonreceipt", at: due },
  ]);
  await t.finishAllScheduledFunctions(vi.runOnlyPendingTimers);
  const sellerPushes = pushes().filter(({ to }) => to === sellerToken);
  expect(sellerPushes.map(({ body }) => body)).toHaveLength(3);
  expect(sellerPushes.map(({ body }) => body)).toEqual(
    expect.arrayContaining([
      "Se envió el reembolso de tu pedido.",
      "Soporte está revisando un reembolso sin confirmación de recepción.",
      "El comprador reportó que no recibió el reembolso.",
    ]),
  );

  for (const push of sellerPushes.filter(
    ({ data }) => data.coziNotificationId !== sentPush?.data.coziNotificationId,
  )) {
    await expect(
      seller.client.query(api.mobileNotifications.resolveTarget, {
        ...sellerAuth,
        notificationId: push.data.coziNotificationId,
      }),
    ).resolves.toEqual({ kind: "refundUpdate", publicId });
  }

  await expect(support.query(api.refunds.getSupportCase, { publicId })).resolves.toMatchObject({
    open: true,
    refund: { status: "sent", followUp: "buyer_reported_nonreceipt" },
  });
  await support.mutation(api.refunds.requestEvidence, { publicId, from: "seller" });
  await expect(seller.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundActionNeeded: true,
    refundEvidenceRequestedAt: expect.any(Number),
  });

  const { evidenceId } = await seller.client.action(api.refunds.submitEvidence, {
    publicId,
    uploadKey: "receipt-proof-seller",
    visibility: "private",
    files: [{ contentType: "application/pdf", bytes: new Uint8Array([1, 2, 3]).buffer }],
  });

  if (!evidenceId) {
    throw new Error("Expected private receipt evidence");
  }

  await expect(
    seller.client.mutation(api.refunds.verifyReceipt, { publicId, evidenceId }),
  ).rejects.toThrow();
  await support.mutation(api.refunds.verifyReceipt, { publicId, evidenceId });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    financialStatus: "refunded",
    refund: { receipt: { confirmedBy: "support" } },
    refundRequest: {
      status: "resolved_refunded",
      supportDecision: { decision: { kind: "approve", reason: "order_issue_confirmed" } },
    },
  });
});

test("Support denial closes an escalated request and publishes the reason without creating a refund", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  await submitRequest(order);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "decline", note: "This contains unreleased case material" },
  });
  await support.mutation(api.refunds.claimSupportCase, { publicId });

  const privateProof = {
    publicId,
    uploadKey: "seller-private-before-denial",
    visibility: "private" as const,
    files: [{ contentType: "image/png" as const, bytes: pngBytes(originalPng) }],
  };

  const accepted = await seller.client.action(api.refunds.submitEvidence, privateProof);
  expect(accepted).toEqual({
    outcome: "accepted",
    evidenceId: expect.any(String),
    status: "support_review",
  });
  const decision = { kind: "deny", reason: "claim_not_supported" } as const;
  await support.mutation(api.refunds.decideRequest, { publicId, decision });
  await expect(seller.client.action(api.refunds.submitEvidence, privateProof)).resolves.toEqual({
    ...accepted,
    outcome: "replayed",
    status: "closed_support_denied",
  });
  await expect(buyer.client.action(api.refunds.submitEvidence, privateProof)).resolves.toEqual({
    outcome: "rejected",
    evidenceId: null,
    status: "closed_support_denied",
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refund: null,
    refundRequest: {
      status: "closed_support_denied",
      supportDecision: { decision },
      sellerNote: null,
    },
  });
  await expect(
    buyer.client.mutation(api.orders.reopenRefundRequest, { publicId }),
  ).resolves.toMatchObject({
    applied: false,
    status: "closed_support_denied",
  });

  const queue = await support.query(api.refunds.listSupportCases, {
    paginationOpts: { cursor: null, numItems: 10 },
  });

  expect(queue.page).toEqual([]);
});

test("a pre-existing approved request gains a linked refund and one Support case", async () => {
  const order = await paidBusinessOrder();
  const { t, buyer, seller, publicId } = order;
  const support = await refundSupport(t);
  const { requestId } = await submitRequest(order);
  await seller.client.mutation(api.orders.respondToRefundRequest, {
    publicId,
    decision: { kind: "approve" },
  });
  const details = await support.query(api.refunds.getSupportCase, { publicId });
  await t.run(async (ctx) => {
    await ctx.db.patch("refundRequests", requestId, { supportCaseId: undefined });
    await ctx.db.delete("refundSupportCases", details!.caseId);
    await ctx.db.delete("refunds", details!.refund!.refundId);
  });

  await t.mutation(internal.refunds.materializePriorCases, {});
  await t.mutation(internal.refunds.materializePriorCases, {});
  const restored = await support.query(api.refunds.getSupportCase, { publicId });
  expect(restored).toMatchObject({
    request: { requestId, status: "refund_due" },
    refund: { requestId, status: "approved", sellerActionDueAt: null },
  });
  await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject({
    refundRequest: { refundId: restored!.refund!.refundId },
    refund: { refundId: restored!.refund!.refundId },
  });

  const queue = await support.query(api.refunds.listSupportCases, {
    paginationOpts: { cursor: null, numItems: 10 },
  });

  expect(queue.page.map((item) => item.caseId)).toEqual([restored!.caseId]);
});
