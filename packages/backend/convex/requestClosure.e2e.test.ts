import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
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
const PHONES = ["6441234567", "6441234568", "6441234569", "6441234560"];

async function setup(t: BackendTest, groupSize = 4) {
  const requester = await createUser(t, {
    subject: "auth_closure_requester",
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

const claimOf = async (t: BackendTest, token: string) => {
  const session = await t.run((ctx) =>
    ctx.db
      .query("requestSessions")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique(),
  );

  return (await t.run((ctx) => ctx.db.get(session!.claimId)))!;
};

const paymentOf = async (t: BackendTest, token: string) => {
  const found = await claimOf(t, token);

  return (await allPayments(t)).find((payment) => payment.orderId === found.shareOrderId)!;
};

const settle = (t: BackendTest, payment: { peyCodiId?: string; amountCents: number }) =>
  sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: { codiQrId: payment.peyCodiId ?? "", amount: payment.amountCents / 100, currency: "MXN" },
  });

/** A guest claims a share, gets a published QR, and (optionally) pays it. */
async function guest(t: BackendTest, publicId: string, phone: string, pay: boolean) {
  const token = await claimed(t, publicId, phone);

  await charge(t, publicId, token);

  if (pay) {
    await settle(t, await paymentOf(t, token));
  }

  return token;
}

const progress = (
  requester: Awaited<ReturnType<typeof setup>>["requester"],
  orderId: Id<"orders">,
) =>
  requester.client.query(api.requestSplit.getRequesterProgress, {
    displayNow: Date.now(),
    orderId,
  });

const checkout = (t: BackendTest, publicId: string) =>
  t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

describe("stopping collection of a partially paid Request", () => {
  test("keeps paid shares and history, closes at once when nothing is outstanding, and refuses new claims", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);

    const paidA = await guest(t, publicId, PHONES[0]!, true);

    await guest(t, publicId, PHONES[1]!, true);

    const stopped = await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    expect(stopped).toEqual({ closed: true, pendingPayments: 0 });

    // Original history stays: both payments and share orders are still paid.
    const payments = await allPayments(t);

    expect(payments.filter((payment) => payment.status === "succeeded")).toHaveLength(2);
    expect(await getShare(t, publicId, paidA)).toMatchObject({
      state: "paid",
      amountCents: SHARE,
      canPayAnother: false,
    });

    const original = await t.run((ctx) => ctx.db.get(orderId));

    expect(original).toMatchObject({
      status: "cancelled",
      closure: {
        confirmedCents: 2 * SHARE,
        confirmedCount: 2,
        shareCount: 4,
        remainingCents: 2 * SHARE,
      },
    });

    // The original link says closed and shows the confirmed share count, with nothing to claim.
    expect(await checkout(t, publicId)).toMatchObject({
      state: "closed",
      confirmedCents: 2 * SHARE,
      outstandingCents: 2 * SHARE,
      closure: { final: true, confirmedCount: 2, groupSize: 4 },
      split: { amounts: [], confirmedCount: 2 },
    });
    await expect(claim(t, publicId, PHONES[2]!)).rejects.toThrow("dejó de cobrar");

    expect(await progress(requester, orderId)).toMatchObject({
      confirmedCount: 2,
      closure: { state: "closed", remainingCents: 2 * SHARE, pendingPaymentIds: [] },
    });
  });

  test("repeating the stop changes nothing, and only the owner can stop", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);

    const stranger = await createUser(t, {
      subject: "auth_closure_stranger",
      name: "Pedro",
      email: "pedro@gmail.com",
      handle: "pedro",
    });

    await guest(t, publicId, PHONES[0]!, true);
    await expect(
      stranger.client.mutation(api.requestClosure.stopCollecting, { orderId }),
    ).rejects.toThrow("Orden no encontrada");

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    const first = await t.run((ctx) => ctx.db.get(orderId));

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });
    expect(await t.run((ctx) => ctx.db.get(orderId))).toEqual(first);
  });

  test("a stopped parent is only stopped through its own flow, never plain cancel", async () => {
    const t = createTestBackend();
    const { orderId, requester } = await setup(t);

    await expect(requester.client.mutation(api.orders.cancel, { orderId })).rejects.toThrow(
      "Dejar de cobrar",
    );
  });

  test("a Request that is not split, or is already fully paid, cannot be stopped this way", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setup(t, 2);
    const plain = await requester.client.mutation(api.p2p.createRequest, { amountCents: 50_000 });

    await expect(
      requester.client.mutation(api.requestClosure.stopCollecting, { orderId: plain.orderId }),
    ).rejects.toThrow("dividido en partes");

    const a = await claimed(t, publicId, PHONES[0]!, 50_000);
    const b = await claimed(t, publicId, PHONES[1]!, 50_000);

    await charge(t, publicId, a);
    await charge(t, publicId, b);
    await settle(t, await paymentOf(t, a));
    await settle(t, await paymentOf(t, b));

    await expect(
      requester.client.mutation(api.requestClosure.stopCollecting, { orderId }),
    ).rejects.toThrow("ya está pagado");
  });
});

describe("stopping against concurrent claims and attempts", () => {
  test("a claim made after the stop is refused; a claim made before it holds nothing payable", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const before = await claimed(t, publicId, PHONES[0]!, 50_000);

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    // Claim before the stop: the guest keeps a read-only session, but nothing new can be issued.
    expect(await getShare(t, publicId, before)).toMatchObject({ state: "closed", attempt: null });
    await expect(charge(t, publicId, before)).rejects.toThrow("dejó de cobrar");
    await expect(claim(t, publicId, PHONES[1]!, 50_000)).rejects.toThrow("dejó de cobrar");
    expect(await allPayments(t)).toHaveLength(0);

    // The share the guest held but never paid is not collected, and not offered to anyone.
    expect(await checkout(t, publicId)).toMatchObject({
      state: "closed",
      closure: { final: true, confirmedCount: 0 },
      split: { amounts: [] },
    });
  });

  test("an attempt created but not yet published is closed by the stop and can never be published", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONES[0]!, 50_000);
    const found = await claimOf(t, token);

    // beginPayment ran, the provider call has not come back yet.
    await t.mutation(internal.pey.mutations.beginPayment, {
      orderId: found.shareOrderId,
      method: "codi_qr",
      attemptId: "attempt-in-flight",
      amountCents: 50_000,
      shareCharge: true,
    });

    const stopped = await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    expect(stopped).toEqual({ closed: true, pendingPayments: 0 });

    const payment = (await allPayments(t))[0]!;

    expect(payment.status).toBe("failed");

    // The late provider response is ignored: no code is ever attached or shown.
    await t.mutation(internal.pey.mutations.attachProvider, {
      paymentId: payment._id,
      status: "pending",
      peyReference: "late_ref",
      qrString: '{"IDC":"late"}',
    });

    const afterLate = (await allPayments(t))[0]!;

    expect(afterLate.status).toBe("failed");
    expect(afterLate.qrString).toBeUndefined();
    expect(afterLate.peyReference).toBeUndefined();
    expect(await getShare(t, publicId, token)).toMatchObject({ attempt: null });
    await expect(
      t.mutation(internal.pey.mutations.beginPayment, {
        orderId: found.shareOrderId,
        method: "codi_qr",
        attemptId: "attempt-after-stop",
        amountCents: 50_000,
        shareCharge: true,
      }),
    ).rejects.toThrow("dejó de cobrar");
  });

  test("a bank notification in flight can still be reconciled after the stop", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);
    const token = await claimed(t, publicId, PHONES[0]!);
    const { shareOrderId } = await claimOf(t, token);

    const { payment } = await t.mutation(internal.pey.mutations.beginPayment, {
      orderId: shareOrderId,
      method: "codi_push",
      attemptId: "notification-in-flight",
      amountCents: SHARE,
      shareCharge: true,
      guestNotification: true,
    });

    expect(await requester.client.mutation(api.requestClosure.stopCollecting, { orderId })).toEqual(
      { closed: false, pendingPayments: 1 },
    );

    // The bank notification can already be visible before the provider responds.
    const peyCodiId = "notification-reference";

    const attached = await t.mutation(internal.pey.mutations.attachProvider, {
      paymentId: payment._id,
      status: "pending",
      peyReference: peyCodiId,
      peyCodiId,
    });

    expect(attached).toMatchObject({ status: "pending", peyCodiId });
    expect(await getShare(t, publicId, token)).toMatchObject({
      state: "closed",
      unresolved: true,
      attempt: null,
    });

    const webhook = await sendSignedPeyWebhook(t, {
      type: "codi.pn.payment_received",
      data: { codiQrId: peyCodiId, amount: SHARE / 100, currency: "MXN" },
    });

    expect(webhook.body).toEqual({ ok: true, outcome: "processed" });
    expect(await progress(requester, orderId)).toMatchObject({
      confirmedCount: 1,
      closure: { state: "closed", remainingCents: TOTAL - SHARE },
    });
  });
});

describe("outstanding published attempts", () => {
  test("keep the Request reconciling, and a late settlement counts in the final totals", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);

    await guest(t, publicId, PHONES[0]!, true);

    const late = await guest(t, publicId, PHONES[1]!, false);
    const attempt = await paymentOf(t, late);

    const stopped = await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    expect(stopped).toEqual({ closed: false, pendingPayments: 1 });

    // Still reconciling: not closed, no frozen totals, no QR re-shown, no replacement yet.
    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: "draft" });
    expect(await checkout(t, publicId)).toMatchObject({
      state: "closed",
      closure: { final: false },
      confirmedCents: SHARE,
    });
    expect(await getShare(t, publicId, late)).toMatchObject({
      state: "closed",
      unresolved: true,
      attempt: null,
    });
    expect(await progress(requester, orderId)).toMatchObject({
      closure: { state: "closing", pendingPaymentIds: [attempt._id], remainingCents: null },
    });
    await expect(
      requester.client.mutation(api.requestClosure.createReplacement, { orderId }),
    ).rejects.toThrow("confirmando pagos pendientes");

    // The provider confirms it during closure: counted, then the Request closes.
    await settle(t, attempt);

    expect(await getShare(t, publicId, late)).toMatchObject({ state: "paid" });
    expect(await checkout(t, publicId)).toMatchObject({
      state: "closed",
      confirmedCents: 2 * SHARE,
      closure: { final: true, confirmedCount: 2, groupSize: 4 },
    });
    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({
      status: "cancelled",
      closure: { confirmedCents: 2 * SHARE, confirmedCount: 2, remainingCents: 2 * SHARE },
    });

    const replacement = await requester.client.mutation(api.requestClosure.createReplacement, {
      orderId,
    });

    expect(replacement.amountCents).toBe(2 * SHARE);
  });

  test("a settlement replay or a duplicate transfer after closing counts once", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);
    const token = await guest(t, publicId, PHONES[0]!, false);
    const attempt = await paymentOf(t, token);

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });
    await settle(t, attempt);
    await settle(t, attempt);

    expect(await progress(requester, orderId)).toMatchObject({
      confirmedCount: 1,
      confirmedCents: SHARE,
      closure: { state: "closed", remainingCents: 3 * SHARE },
    });
    expect((await allPayments(t)).filter((payment) => payment.status === "succeeded")).toHaveLength(
      1,
    );
  });

  test("never close on time, a local expiry or a failed/expired report; only provider proof does", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONES[0]!, 50_000);

    await charge(t, publicId, token);

    const attempt = await paymentOf(t, token);

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });

    // Age every record far past any window, then let the provider "report" it failed and expired.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("requestClaims").collect()) {
        await ctx.db.patch(row._id, { createdAt: row.createdAt - 10 * SHARE_ABANDONED_MS });
      }

      for (const row of await ctx.db.query("payments").collect()) {
        await ctx.db.patch(row._id, {
          createdAt: row.createdAt - 10 * SHARE_ABANDONED_MS,
          updatedAt: row.updatedAt - 10 * SHARE_ABANDONED_MS,
          expiresAt: (row.expiresAt ?? 0) - 10 * SHARE_ABANDONED_MS,
        });
      }
    });

    for (const status of ["failed", "expired"] as const) {
      await t.mutation(internal.pey.mutations.applyProviderStatus, {
        paymentId: attempt._id,
        status,
      });
    }

    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: "draft" });
    expect(await progress(requester, orderId)).toMatchObject({
      closure: { state: "closing", pendingPaymentIds: [attempt._id] },
    });
    await expect(
      requester.client.mutation(api.requestClosure.createReplacement, { orderId }),
    ).rejects.toThrow("confirmando pagos pendientes");

    // Recorded provider closure (mock-only evidence) is what finally lets it close.
    await t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: attempt._id });

    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({
      status: "cancelled",
      closure: { confirmedCount: 0, remainingCents: TOTAL },
    });
    expect(await getShare(t, publicId, token)).toMatchObject({ state: "closed" });
  });

  test("money for a share proven closed arrives after finalization: a support exception, totals stay frozen", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const token = await claimed(t, publicId, PHONES[0]!, 50_000);

    await charge(t, publicId, token);

    const attempt = await paymentOf(t, token);

    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });
    await t.mutation(internal.requestSplit.simulateProviderClosure, { paymentId: attempt._id });
    await settle(t, attempt);

    expect((await allPayments(t))[0]).toMatchObject({
      status: "succeeded",
      settlementException: "succeeded_after_release",
    });
    expect(await progress(requester, orderId)).toMatchObject({
      confirmedCount: 0,
      confirmedCents: 0,
      closure: { state: "closed", remainingCents: TOTAL },
    });
  });

  test("the last outstanding share paying during closure leaves a fully paid Request, not a closed one", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, 2);
    const a = await claimed(t, publicId, PHONES[0]!, 50_000);
    const b = await claimed(t, publicId, PHONES[1]!, 50_000);

    await charge(t, publicId, a);
    await charge(t, publicId, b);
    await settle(t, await paymentOf(t, a));
    await requester.client.mutation(api.requestClosure.stopCollecting, { orderId });
    expect(await progress(requester, orderId)).toMatchObject({ closure: { state: "closing" } });
    await settle(t, await paymentOf(t, b));

    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: "paid" });
    expect(await checkout(t, publicId)).toMatchObject({ state: "paid", closure: null });
    expect(await progress(requester, orderId)).toMatchObject({ closure: null });
    await expect(
      requester.client.mutation(api.requestClosure.createReplacement, { orderId }),
    ).rejects.toThrow("ya está pagado");
  });
});

async function closedAfterPartialPayment() {
  const t = createTestBackend();
  const context = await setup(t, 4);

  await guest(t, context.publicId, PHONES[0]!, true);
  await guest(t, context.publicId, PHONES[1]!, true);
  await context.requester.client.mutation(api.requestClosure.stopCollecting, {
    orderId: context.orderId,
  });

  return { t, ...context };
}

describe("a replacement Request", () => {
  test("is explicit, prefilled with the final unpaid balance, and takes corrected equal or custom shares", async () => {
    const { t, publicId, orderId, requester } = await closedAfterPartialPayment();

    const first = await requester.client.mutation(api.requestClosure.createReplacement, {
      orderId,
    });

    expect(first.amountCents).toBe(2 * SHARE);

    const fresh = await t.run((ctx) => ctx.db.get(first.orderId));

    // A brand-new, still private Request, linked to the one it replaces.
    expect(fresh).toMatchObject({
      status: "draft",
      totalCents: 2 * SHARE,
      note: "Cena del viernes",
      replacesOrderId: orderId,
    });
    expect(fresh?.publicCheckout).toBeUndefined();
    expect(first.publicId).not.toBe(publicId);

    // Corrected shares: custom amounts that add up to the balance...
    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId: first.orderId,
        amountsCents: [30_000, 10_000],
      }),
    ).rejects.toThrow("Faltan");
    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId: first.orderId,
      amountsCents: [30_000, 20_000],
    });
    // ...or equal ones.
    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId: first.orderId,
      groupSize: 2,
    });

    // Asking again resumes the same replacement instead of creating another.
    expect(
      await requester.client.mutation(api.requestClosure.createReplacement, { orderId }),
    ).toEqual(first);
    expect(
      (await t.run((ctx) => ctx.db.query("orders").collect())).filter(
        (order) => order.replacesOrderId === orderId,
      ),
    ).toHaveLength(1);

    // The old link stays closed with its history; the new link is the one that collects.
    expect(await checkout(t, publicId)).toMatchObject({
      state: "closed",
      confirmedCents: 2 * SHARE,
    });
    expect(await checkout(t, first.publicId)).toMatchObject({
      state: "open",
      totalCents: 2 * SHARE,
      split: { groupSize: 2 },
    });
    expect(await progress(requester, orderId)).toMatchObject({
      closure: { replacementPublicId: first.publicId },
    });
  });

  test("only its owner can create one, and a Request with nothing left cannot", async () => {
    const { t, orderId, requester } = await closedAfterPartialPayment();

    const stranger = await createUser(t, {
      subject: "auth_closure_stranger_2",
      name: "Pedro",
      email: "pedro2@gmail.com",
      handle: "pedro2",
    });

    await expect(
      stranger.client.mutation(api.requestClosure.createReplacement, { orderId }),
    ).rejects.toThrow("Orden no encontrada");

    // Not stopped at all: nothing to replace yet.
    const open = await requester.client.mutation(api.p2p.createRequest, { amountCents: 50_000 });

    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId: open.orderId,
      groupSize: 2,
    });
    await expect(
      requester.client.mutation(api.requestClosure.createReplacement, { orderId: open.orderId }),
    ).rejects.toThrow("Primero deja de cobrar");
  });
});

test("a published share QR can still settle after the split deadline", async () => {
  const t = createTestBackend();
  const { publicId, orderId } = await setup(t);
  const token = await guest(t, publicId, PHONES[0]!, false);
  const claim = await claimOf(t, token);
  const payment = await paymentOf(t, token);
  const expiresAt = Date.now() - 60_000;

  await t.run(async (ctx) => {
    await ctx.db.patch(orderId, { expiresAt });
    await ctx.db.patch(claim.shareOrderId, { expiresAt });
  });

  expect(await checkout(t, publicId)).toMatchObject({ state: "expired", confirmedCents: 0 });
  expect(await getShare(t, publicId, token)).toMatchObject({
    state: "closed",
    unresolved: true,
    attempt: null,
    canPayAnother: false,
  });
  await expect(charge(t, publicId, token)).rejects.toThrow();
  expect(await allPayments(t)).toHaveLength(1);

  expect((await settle(t, payment)).body).toEqual({ ok: true, outcome: "processed" });

  expect(await checkout(t, publicId)).toMatchObject({ state: "expired", confirmedCents: SHARE });
  expect(await getShare(t, publicId, token)).toMatchObject({
    state: "paid",
    unresolved: false,
    canPayAnother: false,
  });
});
