import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  originalPng,
  paidBusinessOrder,
  pngBytes,
  redactedPng,
  refundSupport,
  submitRequest,
} from "../test-utils/refunds";
import { api, internal } from "./_generated/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
