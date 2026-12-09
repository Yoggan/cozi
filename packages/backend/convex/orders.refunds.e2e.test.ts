import { afterEach, expect, test, vi } from "vitest";

import {
  originalPng,
  paidBusinessOrder,
  placePaidBusinessOrder,
  pngBytes,
  refundSupport,
  submitRequest,
} from "../test-utils/refunds";
import { api, internal } from "./_generated/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

test.each(["live", undefined])(
  "Pey mode %s hides and blocks both refund entry points",
  async (mode) => {
    const order = await paidBusinessOrder();
    const { t, buyer, seller, publicId, business } = order;
    const support = await refundSupport(t);
    const newOrder = await placePaidBusinessOrder(t, buyer, business);
    await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject(
      {
        refundEligibility: { canRequest: true, canStart: false },
      },
    );
    await expect(
      seller.client.query(api.orders.getByPublicId, { publicId }),
    ).resolves.toMatchObject({
      refundEligibility: { canRequest: false, canStart: true },
    });

    await submitRequest(order);
    await seller.client.mutation(api.refunds.startRefund, { publicId });
    await support.mutation(api.refunds.claimSupportCase, { publicId });
    vi.stubEnv("PEY_MODE", mode);

    await expect(submitRequest({ ...order, ...newOrder })).rejects.toThrow(
      "aún no están disponibles",
    );
    await expect(
      seller.client.mutation(api.refunds.startRefund, { publicId: newOrder.publicId }),
    ).rejects.toThrow("aún no están disponibles");
    await expect(
      seller.client.mutation(api.orders.respondToRefundRequest, {
        publicId,
        decision: { kind: "approve" },
      }),
    ).rejects.toThrow("aún no están disponibles");

    const hiddenRefundDetails = {
      refundEligibility: null,
      refundRequest: null,
      refund: null,
      refundActionNeeded: false,
    };

    await expect(buyer.client.query(api.orders.getByPublicId, { publicId })).resolves.toMatchObject(
      hiddenRefundDetails,
    );
    await expect(
      seller.client.query(api.orders.getByPublicId, { publicId }),
    ).resolves.toMatchObject(hiddenRefundDetails);
    await expect(support.query(api.refunds.getSupportCase, { publicId })).rejects.toThrow();
    await expect(support.mutation(api.refunds.issueMockInstruction, { publicId })).rejects.toThrow(
      "aún no están disponibles",
    );
  },
);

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
  await support.mutation(api.users.ensureProfile, { supportsHandlePicker: true });

  await expect(support.query(api.users.getMe, {})).resolves.toMatchObject({
    refundAccess: {
      enabled: true,
      canReview: true,
    },
  });
  await expect(buyer.client.query(api.users.getMe, {})).resolves.toMatchObject({
    refundAccess: {
      enabled: true,
      canReview: false,
    },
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
  await expect(buyer.client.query(api.users.getMe, {})).resolves.toMatchObject({
    refundAccess: { enabled: true },
  });
  vi.stubEnv("PEY_MODE", "");
  await expect(buyer.client.query(api.users.getMe, {})).resolves.toMatchObject({
    refundAccess: { enabled: false },
  });
  vi.stubEnv("PEY_MODE", "live");
  await expect(support.query(api.users.getMe, {})).resolves.toMatchObject({
    refundAccess: {
      enabled: false,
      canReview: false,
    },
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
