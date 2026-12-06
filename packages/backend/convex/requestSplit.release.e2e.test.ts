import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import { SHARE_ABANDONED_MS } from "./lib/shareRelease";
import { TEST_VERIFICATION_CODE } from "./lib/requestSplit";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const TOTAL = 100_000; // four equal shares of $250.00
const SHARE = 25_000;
const PHONE_A = "6441234567";
const PHONE_B = "6441234568";
const PHONE_C = "6441234569";

async function setup(t: BackendTest, groupSize = 4) {
  const requester = await createUser(t, {
    subject: "auth_release_requester",
    name: "Mariana López",
    email: "mariana@gmail.com",
    handle: "mariana",
  });

  await linkReceivingClabe(requester.client, {
    clabe: "012180015826225713",
    holderName: "Mariana López",
  });

  const request = await requester.client.mutation(api.p2p.createRequest, {
    amountCents: TOTAL,
    note: "Cena del viernes",
  });

  await requester.client.mutation(api.requestSplit.configureEqualSplit, {
    orderId: request.orderId,
    groupSize,
  });

  return { requester, ...request };
}

const claim = (t: BackendTest, publicId: string, phone: string, amountCents = SHARE) =>
  t.action(api.requestSplit.verifyAndClaim, {
    publicId,
    phone,
    code: TEST_VERIFICATION_CODE,
    amountCents,
  });

async function claimed(t: BackendTest, publicId: string, phone: string, amountCents = SHARE) {
  const result = await claim(t, publicId, phone, amountCents);

  if (result.status === "unavailable") {
    throw new Error("expected a claim");
  }

  return result.sessionToken;
}

const charge = (t: BackendTest, publicId: string, sessionToken: string) =>
  t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken });

const getShare = (t: BackendTest, publicId: string, sessionToken: string) =>
  t.query(api.requestSplit.getShare, { displayNow: Date.now(), publicId, sessionToken });

const allPayments = (t: BackendTest) => t.run((ctx) => ctx.db.query("payments").collect());
const allClaims = (t: BackendTest) => t.run((ctx) => ctx.db.query("requestClaims").collect());

const paymentOf = async (t: BackendTest, token: string) => {
  const session = await t.run((ctx) =>
    ctx.db
      .query("requestSessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique(),
  );

  const found = await t.run((ctx) => ctx.db.get(session!.claimId));

  return (await allPayments(t)).find((payment) => payment.orderId === found?.shareOrderId)!;
};

const settle = (t: BackendTest, payment: { peyCodiId?: string; amountCents: number }) =>
  sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: { codiQrId: payment.peyCodiId ?? "", amount: payment.amountCents / 100, currency: "MXN" },
  });

/** Moves every claim and attempt into the past; the clock itself cannot be advanced here. */
const age = (t: BackendTest, ms: number) =>
  t.run(async (ctx) => {
    for (const row of await ctx.db.query("requestClaims").collect()) {
      await ctx.db.patch(row._id, { createdAt: row.createdAt - ms });
    }

    for (const row of await ctx.db.query("payments").collect()) {
      await ctx.db.patch(row._id, {
        createdAt: row.createdAt - ms,
        updatedAt: row.updatedAt - ms,
        expiresAt: row.expiresAt === undefined ? undefined : row.expiresAt - ms,
      });
    }
  });

const available = async (t: BackendTest, publicId: string) =>
  (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split
    ?.amounts ?? [];

describe("releasing an abandoned share", () => {
  test("refreshes timed displays without releasing either claim", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const published = await claimed(t, publicId, PHONE_A, 50_000);
    await charge(t, publicId, published);
    await claimed(t, publicId, PHONE_B, 50_000);

    const now = Date.now();

    const checkout = (displayNow: number) =>
      t.query(api.guestCheckout.getCheckout, { publicId, displayNow });

    const share = (displayNow: number) =>
      t.query(api.requestSplit.getShare, { publicId, sessionToken: published, displayNow });

    const afterIdle = now + SHARE_ABANDONED_MS + 60_000;

    expect((await checkout(now))?.split?.amounts).toEqual([]);
    expect((await share(now))?.attempt).toBeTruthy();
    expect((await checkout(afterIdle))?.split?.amounts).toEqual([
      { amountCents: 50_000, available: 1 },
    ]);
    expect(await share(afterIdle)).toMatchObject({ attempt: null, unresolved: true });
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        orderId,
        displayNow: afterIdle,
      }),
    ).toMatchObject({ reservedCount: 1, hasClaim: true });

    // A display value cannot free a share early or end an outstanding payment.
    expect((await claim(t, publicId, PHONE_C, 50_000)).status).toBe("unavailable");
    expect((await allClaims(t)).filter((row) => row.releasedAt !== undefined)).toEqual([]);
  });

  test("a claim that never issued a code is held, then released and reused", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const old = await claimed(t, publicId, PHONE_A, 50_000);

    await claimed(t, publicId, PHONE_B, 50_000);
    expect(await available(t, publicId)).toEqual([]);

    // Elapsed time alone proves nothing, and inside the window the shares stay reserved.
    await age(t, SHARE_ABANDONED_MS - 60_000);
    expect(await available(t, publicId)).toEqual([]);
    expect((await claim(t, publicId, PHONE_C, 50_000)).status).toBe("unavailable");

    // Neither claim ever issued a code, so nobody can pay: both shares reopen.
    await age(t, 2 * 60_000);
    expect(await available(t, publicId)).toEqual([{ amountCents: 50_000, available: 2 }]);

    const next = await claimed(t, publicId, PHONE_C, 50_000);

    // The released claim's session reads nothing and opens no payment path.
    expect(await getShare(t, publicId, old)).toBeNull();
    await expect(charge(t, publicId, old)).rejects.toThrow("Verifica tu teléfono");
    expect(await getShare(t, publicId, next)).toMatchObject({ amountCents: 50_000, state: "open" });

    const released = (await allClaims(t)).filter((row) => row.releasedAt !== undefined);

    expect(released).toHaveLength(2);
    expect(released.every((row) => row.releaseReason === "never_issued")).toBe(true);

    for (const row of released) {
      expect((await t.run((ctx) => ctx.db.get(row.shareOrderId)))?.status).toBe("cancelled");
    }

    // One live claim holds exactly one share.
    const shares = await t.run((ctx) => ctx.db.query("requestShares").collect());

    expect(shares.filter((share) => share.claimId)).toHaveLength(1);
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 0, reservedCount: 1, confirmedCents: 0 });
  });

  test("a released phone starts over, and its old session never reaches the new share", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const old = await claimed(t, publicId, PHONE_A, 50_000);

    await age(t, SHARE_ABANDONED_MS + 1000);
    await claimed(t, publicId, PHONE_B, 50_000);

    const again = await claim(t, publicId, PHONE_A, 50_000);

    expect(again.status).toBe("claimed");
    expect(await getShare(t, publicId, old)).toBeNull();
    expect((await claim(t, publicId, "6449990000", 50_000)).status).toBe("unavailable");
  });

  test("the first claim locks the terms even after every share becomes available again", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const old = await claimed(t, publicId, PHONE_A, 50_000);

    await age(t, SHARE_ABANDONED_MS + 1000);
    expect((await claim(t, publicId, PHONE_B, 40_000)).status).toBe("unavailable");
    expect(await getShare(t, publicId, old)).toBeNull();
    expect(await available(t, publicId)).toEqual([{ amountCents: 50_000, available: 2 }]);

    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: [40_000, 60_000],
      }),
    ).rejects.toThrow("ya no se pueden cambiar");
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        orderId,
        displayNow: Date.now(),
      }),
    ).toMatchObject({ reservedCount: 0, hasClaim: true });
    expect((await claim(t, publicId, PHONE_B, 50_000)).status).toBe("claimed");
  });

  test("a published QR is never released by time, a local expiry or a failed/expired report", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    expect(payment.peyReference).toBeTruthy();

    await age(t, 3 * SHARE_ABANDONED_MS);

    // The provider (mock) reports it failed and expired: undocumented for CoDi, so not proof.
    for (const status of ["failed", "expired"] as const) {
      await t.mutation(internal.pey.mutations.applyProviderStatus, {
        paymentId: payment._id,
        status,
      });
    }

    expect(await available(t, publicId)).toEqual([{ amountCents: 50_000, available: 1 }]);
    expect(await getShare(t, publicId, token)).toMatchObject({ state: "open" });
    expect((await claim(t, publicId, PHONE_B, 50_000)).status).toBe("claimed");
    expect((await claim(t, publicId, PHONE_C, 50_000)).status).toBe("unavailable");
    expect((await allClaims(t)).filter((row) => row.releasedAt)).toHaveLength(0);

    // Still payable by the original payer.
    await settle(t, payment);
    expect(await getShare(t, publicId, token)).toMatchObject({ state: "paid" });
  });

  test("an unpublished attempt is closed with the release and can no longer be published", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    const session = await t.run((ctx) =>
      ctx.db
        .query("requestSessions")
        .withIndex("by_token", (q) => q.eq("token", token))
        .unique(),
    );

    const oldClaim = await t.run((ctx) => ctx.db.get(session!.claimId));

    // An attempt row that never got a Pey reference: no payer ever saw a code.
    const begun = await t.mutation(internal.pey.mutations.beginPayment, {
      orderId: oldClaim!.shareOrderId,
      method: "codi_qr",
      attemptId: "attempt-unpublished",
      amountCents: 50_000,
      shareCharge: true,
    });

    await age(t, SHARE_ABANDONED_MS + 1000);
    await claimed(t, publicId, PHONE_B, 50_000);

    const closed = await t.run((ctx) => ctx.db.get(begun.payment._id));

    expect(closed?.status).toBe("failed");

    // A late publication of the closed attempt attaches nothing payable.
    await t.mutation(internal.pey.mutations.attachProvider, {
      paymentId: begun.payment._id,
      status: "pending",
      peyReference: "late-ref",
      qrString: "late-qr",
    });
    expect((await t.run((ctx) => ctx.db.get(begun.payment._id)))?.qrString).toBeUndefined();
    expect(await getShare(t, publicId, token)).toBeNull();
  });

  test("provider-closed evidence (test simulation only) frees a published share at once", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    await t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: payment._id });
    await claimed(t, publicId, PHONE_B, 50_000);

    expect((await allClaims(t)).find((row) => row.releasedAt)).toMatchObject({
      releaseReason: "provider_closed",
    });
    expect(await getShare(t, publicId, token)).toBeNull();
  });

  test("the simulation does not exist outside the explicit mock stub", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    vi.stubEnv("PEY_MODE", "live");
    await expect(
      t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: payment._id }),
    ).rejects.toThrow("modo de pruebas");
  });

  test("money arriving late for a released share is a support exception and counts once, never", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    await t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: payment._id });
    await claimed(t, publicId, PHONE_B, 50_000);

    // The provider said closed, and then the money arrives anyway (twice).
    await settle(t, payment);
    await settle(t, payment);

    const after = (await allPayments(t)).find((row) => row._id === payment._id);
    const order = await t.run((ctx) => ctx.db.get(payment.orderId!));

    expect(after).toMatchObject({
      status: "succeeded",
      settlementException: "succeeded_after_release",
    });
    expect(order).toMatchObject({
      status: "cancelled",
      settlementException: { kind: "succeeded_after_release" },
    });
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 0, confirmedCents: 0 });
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))
        ?.confirmedCents,
    ).toBe(0);
  });

  test("a paid share is never released and a late event cannot undo it", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    await settle(t, payment);
    await age(t, 10 * SHARE_ABANDONED_MS);
    await t.mutation(internal.pey.mutations.applyProviderStatus, {
      paymentId: payment._id,
      status: "failed",
    });
    await claimed(t, publicId, PHONE_B, 50_000);

    expect((await allClaims(t)).filter((row) => row.releasedAt)).toHaveLength(0);
    expect(await getShare(t, publicId, token)).toMatchObject({ state: "paid" });
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))
        ?.confirmedCents,
    ).toBe(50_000);
  });

  test("distinct transfers on the same Share QR count the Share once and retain each extra receipt for Support", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);
    const firstPaidAt = 1_790_724_818;
    const secondPaidAt = 1_790_724_900;

    const first = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: payment.peyCodiId ?? "",
        transactionId: "tx_share_1",
        amount: 500,
        currency: "MXN",
        datePaid: firstPaidAt,
      },
    });

    expect(first.body).toEqual({ ok: true, outcome: "processed" });

    // A second transfer arrives on the same saved QR with a distinct transactionId.
    const second = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: payment.peyCodiId ?? "",
        transactionId: "tx_share_2",
        amount: 500,
        currency: "MXN",
        datePaid: secondPaidAt,
      },
    });

    expect(second.body).toEqual({ ok: true, outcome: "settlement_exception" });

    // Replaying the second transfer under a new webhook-id does not create a third row.
    const replaySecond = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: payment.peyCodiId ?? "",
        transactionId: "tx_share_2",
        amount: 500,
        currency: "MXN",
        datePaid: secondPaidAt,
      },
    });

    expect(replaySecond.body).toEqual({ ok: true, outcome: "settlement_exception" });

    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 1, confirmedCents: 50_000 });
    expect(await getShare(t, publicId, token)).toMatchObject({
      state: "paid",
      paidCents: 50_000,
    });

    const payments = await allPayments(t);
    const anchor = payments.find((row) => row._id === payment._id);
    expect(payments).toHaveLength(2);
    expect(anchor).toMatchObject({
      status: "succeeded",
      peyTransactionId: "tx_share_1",
      paidAt: firstPaidAt * 1000,
    });
    expect(anchor?.settlementException).toBeUndefined();

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(exceptions.page).toEqual([
      expect.objectContaining({
        orderId: payment.orderId,
        exception: "duplicate_payment",
        amountCents: 50_000,
        paidAt: secondPaidAt * 1000,
        peyCodiId: payment.peyCodiId,
        peyTransactionId: "tx_share_2",
      }),
    ]);
  });

  test("distinct late transfers on a released Share QR preserve every receipt for Support", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONE_A, 50_000);

    await charge(t, publicId, token);

    const payment = await paymentOf(t, token);

    await t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: payment._id });
    await claimed(t, publicId, PHONE_B, 50_000);

    const firstLate = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: payment.peyCodiId ?? "",
        transactionId: "tx_late_1",
        amount: 500,
        currency: "MXN",
      },
    });

    const secondLate = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: payment.peyCodiId ?? "",
        transactionId: "tx_late_2",
        amount: 500,
        currency: "MXN",
      },
    });

    expect(firstLate.body).toEqual({ ok: true, outcome: "settlement_exception" });
    expect(secondLate.body).toEqual({ ok: true, outcome: "settlement_exception" });

    // Neither late receipt counts toward the Request totals, and the first pointer stays intact.
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 0, confirmedCents: 0 });
    expect(await t.run((ctx) => ctx.db.get(payment.orderId!))).toMatchObject({
      status: "cancelled",
      settlementException: { kind: "succeeded_after_release", paymentId: payment._id },
    });

    const exceptions = await t.query(internal.pey.queries.listSettlementExceptions, {
      paginationOpts: { cursor: null, numItems: 20 },
    });

    expect(
      exceptions.page
        .map((row) => row.peyTransactionId ?? "")
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["tx_late_1", "tx_late_2"]);
    expect(exceptions.page.every((row) => row.exception === "succeeded_after_release")).toBe(true);
  });
});

async function paidFirst(t: BackendTest) {
  const ctx = await setup(t);
  const token = await claimed(t, ctx.publicId, PHONE_A);

  await charge(t, ctx.publicId, token);
  await settle(t, await paymentOf(t, token));

  return { ...ctx, token };
}

const another = (
  t: BackendTest,
  publicId: string,
  sessionToken: string,
  overrides: Partial<{
    amountCents: number;
    confirmedPaidCents: number;
    operationKey: string;
  }> = {},
) =>
  t.mutation(api.requestSplit.claimAnotherShare, {
    publicId,
    sessionToken,
    amountCents: SHARE,
    confirmedPaidCents: SHARE,
    operationKey: "operation-one",
    ...overrides,
  });

describe("Pagar otra parte", () => {
  test("a returning guest sees their share paid and what they have already covered", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);

    expect(await getShare(t, publicId, token)).toMatchObject({
      state: "paid",
      amountCents: SHARE,
      paidCents: SHARE,
      canPayAnother: true,
    });
  });

  test("needs a paid share and the exact confirmed previous amount", async () => {
    const t = createTestBackend();
    const open = await setup(t);
    const unpaid = await claimed(t, open.publicId, PHONE_A);

    // An unpaid own share is resumed, never a second one on top of it.
    expect(await another(t, open.publicId, unpaid)).toEqual({
      status: "resumed",
      sessionToken: unpaid,
    });
    expect(await allClaims(t)).toHaveLength(1);

    const t2 = createTestBackend();
    const { publicId, token } = await paidFirst(t2);

    await expect(another(t2, publicId, token, { confirmedPaidCents: SHARE + 1 })).rejects.toThrow(
      "Tus pagos cambiaron",
    );
    await expect(another(t2, publicId, token, { operationKey: "x" })).rejects.toThrow(
      "Operación inválida",
    );
    await expect(another(t2, publicId, "guess")).rejects.toThrow("Verifica tu teléfono");
    // A session is scoped to its own Request.
    await expect(another(t2, "otro-cobro", token)).rejects.toThrow("Verifica tu teléfono");
    expect((await allClaims(t2)).length).toBe(1);
  });

  test("claims only an exact available amount and then pays it independently", async () => {
    const t = createTestBackend();
    const { publicId, token, requester, orderId } = await paidFirst(t);

    expect(await another(t, publicId, token, { amountCents: SHARE + 1 })).toEqual({
      status: "unavailable",
    });

    const result = await another(t, publicId, token);

    if (result.status === "unavailable") {
      throw new Error("expected a claim");
    }

    expect(result.status).toBe("claimed");
    // Nothing is confirmed by claiming, and the new share is its own payment order.
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))
        ?.confirmedCents,
    ).toBe(SHARE);

    await charge(t, publicId, result.sessionToken);
    await settle(t, await paymentOf(t, result.sessionToken));

    expect(await getShare(t, publicId, result.sessionToken)).toMatchObject({
      state: "paid",
      paidCents: SHARE * 2,
    });
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 2, confirmedCents: SHARE * 2 });
  });

  test("a retry or reload of the same confirmation resumes it and never takes a third share", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);
    const first = await another(t, publicId, token);

    if (first.status === "unavailable") {
      throw new Error("expected a claim");
    }

    // Same key, while the new share is unpaid and after it is paid.
    expect(await another(t, publicId, token)).toEqual({
      status: "resumed",
      sessionToken: first.sessionToken,
    });
    // A different key (a reload minted a new one) still resumes the unpaid claim.
    expect(await another(t, publicId, token, { operationKey: "operation-two" })).toEqual({
      status: "resumed",
      sessionToken: first.sessionToken,
    });

    await charge(t, publicId, first.sessionToken);
    await settle(t, await paymentOf(t, first.sessionToken));

    expect(await another(t, publicId, token, { confirmedPaidCents: SHARE * 2 })).toEqual({
      status: "resumed",
      sessionToken: first.sessionToken,
    });
    expect((await allClaims(t)).length).toBe(2);
    expect(
      (await t.run((ctx) => ctx.db.query("orders").collect())).filter(
        (order) => order.splitRole === "share",
      ),
    ).toHaveLength(2);
  });

  test("a retry after the additional claim was released must be confirmed again", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);
    const first = await another(t, publicId, token);

    if (first.status === "unavailable") {
      throw new Error("expected a claim");
    }

    await age(t, SHARE_ABANDONED_MS + 1000);
    await claimed(t, publicId, PHONE_B);
    expect(await getShare(t, publicId, first.sessionToken)).toBeNull();

    // Identically priced shares are still available, but the old confirmation is spent.
    expect(await available(t, publicId)).toEqual([{ amountCents: SHARE, available: 2 }]);
    expect(await another(t, publicId, token)).toEqual({ status: "unavailable" });
    expect(await allClaims(t)).toHaveLength(3);

    expect(await another(t, publicId, token, { operationKey: "operation-two" })).toMatchObject({
      status: "claimed",
    });
  });

  test("the same phone recovers its unpaid extra share, not the paid one", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);
    const extra = await another(t, publicId, token);

    if (extra.status === "unavailable") {
      throw new Error("expected a claim");
    }

    const recovered = await claim(t, publicId, PHONE_A);

    expect(recovered.status).toBe("recovered");

    if (recovered.status === "unavailable") {
      throw new Error("expected recovery");
    }

    expect(await getShare(t, publicId, recovered.sessionToken)).toMatchObject({
      state: "open",
      amountCents: SHARE,
    });
    expect((await allClaims(t)).length).toBe(2);
  });

  test("two devices racing the same confirmation take one share", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);

    const results = await Promise.all([another(t, publicId, token), another(t, publicId, token)]);

    expect(results.map((result) => result.status).sort()).toEqual(["claimed", "resumed"]);
    expect((await allClaims(t)).length).toBe(2);
  });

  test("a guest racing another for the last matching share leaves exactly one winner", async () => {
    const t = createTestBackend();
    const { publicId, token } = await paidFirst(t);
    // Leave a single share of this amount: B and C take the other two.
    await claimed(t, publicId, PHONE_B);
    await claimed(t, publicId, PHONE_C);

    const results = await Promise.all([
      another(t, publicId, token),
      claim(t, publicId, "6445550000"),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(["claimed", "unavailable"]);

    const holders = (await t.run((ctx) => ctx.db.query("requestShares").collect())).filter(
      (share) => share.claimId,
    );

    expect(holders).toHaveLength(4);
    expect(new Set(holders.map((share) => share.claimId)).size).toBe(4);
  });

  test("repeated amounts: every share is counted once, and the Request closes at the exact total", async () => {
    const t = createTestBackend();
    const { publicId, token, orderId, requester } = await paidFirst(t);
    let current = token;
    let key = 0;

    for (const paid of [SHARE, SHARE * 2, SHARE * 3]) {
      const result = await another(t, publicId, current, {
        confirmedPaidCents: paid,
        operationKey: `operation-${(key += 1)}`,
      });

      if (result.status === "unavailable") {
        throw new Error("expected a claim");
      }

      await charge(t, publicId, result.sessionToken);

      const payment = await paymentOf(t, result.sessionToken);

      await settle(t, payment);
      await settle(t, payment);
      current = result.sessionToken;
    }

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
      confirmedCents: TOTAL,
      outstandingCents: 0,
    });
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
    ).toMatchObject({ confirmedCount: 4, confirmedCents: TOTAL });
    // Nothing left to cover: no further extra share.
    expect(await getShare(t, publicId, current)).toMatchObject({ canPayAnother: false });
    await expect(
      another(t, publicId, current, { confirmedPaidCents: TOTAL, operationKey: "operation-z1" }),
    ).rejects.toThrow("ya no está disponible");
  });
});
