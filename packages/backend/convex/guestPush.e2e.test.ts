import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api } from "./_generated/api";
import { TEST_VERIFICATION_CODE } from "./lib/requestSplit";

// Guest CoDi notifications (#60) exist only against the explicit stub: no real bank, no
// provider, no live call. The live-disabled tests assert they never even reach the provider.
beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PHONE = "6621234567";
const OTHER_PHONE = "6629876543";
const TOTAL = 75_000;
const GROUP_TOTAL = 90_000;

async function setupFull(t: BackendTest) {
  const requester = await createUser(t, {
    subject: "auth_push_requester",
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

  await requester.client.mutation(api.p2p.enablePublicCheckout, { orderId: request.orderId });

  return { requester, ...request };
}

async function setupSplit(t: BackendTest) {
  const requester = await createUser(t, {
    subject: "auth_push_split_requester",
    name: "Mariana López",
    email: "mariana@gmail.com",
    handle: "mariana",
  });

  await linkReceivingClabe(requester.client, {
    clabe: "012180015826225713",
    holderName: "Mariana López",
  });

  const request = await requester.client.mutation(api.p2p.createRequest, {
    amountCents: GROUP_TOTAL,
    note: "Cena del viernes",
  });

  await requester.client.mutation(api.requestSplit.configureEqualSplit, {
    orderId: request.orderId,
    groupSize: 3,
  });

  return { requester, ...request };
}

async function claimShare(t: BackendTest, publicId: string, phone: string) {
  const result = await t.action(api.requestSplit.verifyAndClaim, {
    publicId,
    phone,
    code: TEST_VERIFICATION_CODE,
    amountCents: GROUP_TOTAL / 3,
  });

  if (result.status === "unavailable") {
    throw new Error("expected a claim");
  }

  return result.sessionToken;
}

const payments = async (t: BackendTest) => await t.run((ctx) => ctx.db.query("payments").collect());

const push = (t: BackendTest, publicId: string, phone = PHONE) =>
  t.action(api.pey.actions.createGuestPushCharge, { publicId, phone, optIn: true });

const qr = (t: BackendTest, publicId: string) =>
  t.action(api.pey.actions.createGuestCodiCharge, { publicId });

const sharePush = (t: BackendTest, publicId: string, sessionToken: string, phone = PHONE) =>
  t.action(api.pey.actions.createGuestSharePushCharge, {
    publicId,
    sessionToken,
    phone,
    optIn: true,
  });

async function everyStoredRow(t: BackendTest) {
  return await t.run(async (ctx) =>
    JSON.stringify([
      await ctx.db.query("payments").collect(),
      await ctx.db.query("orders").collect(),
      await ctx.db.query("requestClaims").collect(),
      await ctx.db.query("requestSessions").collect(),
      await ctx.db.query("requestShares").collect(),
    ]),
  );
}

async function lapse(t: BackendTest) {
  await t.run(async (ctx) => {
    for (const payment of await ctx.db.query("payments").collect()) {
      await ctx.db.patch(payment._id, { expiresAt: Date.now() - 60 * 60_000 });
    }
  });
}

async function received(t: BackendTest, amountCents: number) {
  const payment = (await payments(t)).find((item) => item.status !== "succeeded");

  return await sendSignedPeyWebhook(t, {
    type: "codi.pn.payment_received",
    data: { codiQrId: payment?.peyCodiId ?? "", amount: amountCents / 100, currency: "MXN" },
  });
}

describe("guest bank notification for a full payment", () => {
  test("needs an explicit opt-in and a usable CoDi number before anything is sent", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    await expect(
      // @ts-expect-error the opt-in is a literal `true`, never implied
      t.action(api.pey.actions.createGuestPushCharge, { publicId, phone: PHONE, optIn: false }),
    ).rejects.toThrow();

    await expect(push(t, publicId, "12345")).rejects.toThrow("celular de 10 dígitos");

    expect(await payments(t)).toHaveLength(0);
    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      pushAvailable: true,
      push: null,
      attempt: null,
    });
  });

  test("mock lifecycle: sent, retry reuses it, unresolved while processing, then confirmed", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    expect(await push(t, publicId)).toEqual({ reused: false });

    const [payment] = await payments(t);

    expect(payment).toMatchObject({
      method: "codi_push",
      guestNotification: true,
      status: "pending",
      amountCents: TOTAL,
    });

    // Waiting for the guest's approval: an actionable state, never a QR and never "unresolved".
    const waiting = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(waiting).toMatchObject({
      state: "open",
      attempt: null,
      unresolved: false,
      push: { expiresAt: expect.any(Number) },
    });

    // A retry or reload reuses the attempt: one payable attempt, no second notification.
    expect(await push(t, publicId)).toEqual({ reused: true });
    expect(await push(t, publicId, OTHER_PHONE)).toEqual({ reused: true });
    expect(await payments(t)).toHaveLength(1);

    await t.run(async (ctx) => await ctx.db.patch(payment!._id, { status: "processing" }));

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      push: null,
      unresolved: true,
      unresolvedMethod: "codi_push",
      state: "open",
    });

    expect((await received(t, TOTAL)).status).toBe(200);

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
      confirmedCents: TOTAL,
      push: null,
    });
    expect((await payments(t))[0]?.status).toBe("succeeded");
  });

  test("the number is never stored or returned", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    await push(t, publicId, "(662) 123-4567");

    const everything =
      (await everyStoredRow(t)) +
      JSON.stringify(
        await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
      );

    expect(everything).not.toMatch(/6621234567|662\) 123|\+526621234567/);
  });

  test("a lapsed window or an empty result never frees the Request for another method", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    await push(t, publicId);
    await lapse(t);

    // The notification may still be approved: it is neither shown as payable nor replaced.
    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      push: null,
      attempt: null,
      unresolved: true,
      unresolvedMethod: "codi_push",
    });

    await expect(qr(t, publicId)).rejects.toThrow("pago anterior por confirmar");
    await expect(push(t, publicId)).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t)).toHaveLength(1);

    // A failed or expired report is undocumented for CoDi and is not proof either.
    for (const type of ["codi.pn.expired", "codi.pn.failed"]) {
      const row = (await payments(t))[0];

      await sendSignedPeyWebhook(t, {
        type,
        data: { codiQrId: row?.peyCodiId ?? "", amount: TOTAL / 100, currency: "MXN" },
      });
    }

    await expect(qr(t, publicId)).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t)).toHaveLength(1);

    // Late approval still settles it.
    expect((await received(t, TOTAL)).status).toBe(200);
    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
    });
  });

  test("a published QR cannot switch to a notification, and the reverse", async () => {
    const t = createTestBackend();
    const first = await setupFull(t);

    await qr(t, first.publicId);
    await expect(push(t, first.publicId)).rejects.toThrow("Ya generamos un código QR");
    expect(await payments(t)).toHaveLength(1);

    // Even after its local expiry and a lookup that finds nothing.
    await t.run(async (ctx) => {
      for (const payment of await ctx.db.query("payments").collect()) {
        await ctx.db.patch(payment._id, {
          expiresAt: Date.now() - 60 * 60_000,
          peyReference: "qr_live",
          peyCodiId: "qr_live",
        });
      }
    });
    await expect(push(t, first.publicId)).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t)).toHaveLength(1);

    const t2 = createTestBackend();
    const second = await setupFull(t2);

    await push(t2, second.publicId);
    await expect(qr(t2, second.publicId)).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t2)).toHaveLength(1);
  });

  test("a QR and a notification requested together yield exactly one attempt", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    const outcomes = await Promise.allSettled([qr(t, publicId), push(t, publicId)]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect(await payments(t)).toHaveLength(1);

    const t2 = createTestBackend();
    const other = await setupFull(t2);

    // Two taps on the notification button, or two devices: one notification.
    await Promise.all([push(t2, other.publicId), push(t2, other.publicId, OTHER_PHONE)]);
    expect(await payments(t2)).toHaveLength(1);
  });

  test("the requester's own push is never the guest's notification", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupFull(t);

    await requester.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "push",
      payerPhone: "6621112233",
    });

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      push: null,
      unresolved: true,
    });

    await expect(push(t, publicId)).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t)).toHaveLength(1);
  });

  test("at most a few notifications per number", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    for (let index = 0; index < 3; index += 1) {
      await push(t, publicId);
    }

    await expect(push(t, publicId)).rejects.toThrow("varias notificaciones");
    // Another number is counted apart; it only reuses the attempt.
    expect(await push(t, publicId, OTHER_PHONE)).toEqual({ reused: true });
  });
});

/** Live Pey with every flag on; the stubbed `fetch` records any call that reaches the provider. */
function goLive() {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");

  const fetchMock = vi.fn(async () => Response.json({}, { status: 201 }));

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

describe("guest bank notification stays fail-closed against the real provider", () => {
  test("no flag enables it: nothing reaches the provider and nothing is created", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);
    const fetchMock = goLive();

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      live: true,
      mock: false,
      pushAvailable: false,
    });

    await expect(push(t, publicId)).rejects.toThrow("aún no están disponibles");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await payments(t)).toHaveLength(0);
  });

  test("a notification row is never shown to a guest live, even if one existed", async () => {
    const t = createTestBackend();
    const { publicId } = await setupFull(t);

    await push(t, publicId);
    goLive();

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      push: null,
      attempt: null,
      unresolved: true,
      pushAvailable: false,
    });
  });

  test("a split share cannot get one live either", async () => {
    const t = createTestBackend();
    const { publicId } = await setupSplit(t);
    const token = await claimShare(t, publicId, PHONE);

    goLive();

    await expect(sharePush(t, publicId, token)).rejects.toThrow("aún no están disponibles");
    expect(await payments(t)).toHaveLength(0);
  });
});

describe("guest bank notification for a claimed share", () => {
  test("is scoped to the share, asks for the number again and never stores it", async () => {
    const t = createTestBackend();
    const { publicId } = await setupSplit(t);
    const token = await claimShare(t, publicId, PHONE);

    // The enrolled number may differ from the verified one; either way it is typed again.
    expect(await sharePush(t, publicId, token, OTHER_PHONE)).toEqual({ reused: false });

    const [payment] = await payments(t);

    expect(payment).toMatchObject({
      method: "codi_push",
      guestNotification: true,
      amountCents: GROUP_TOTAL / 3,
    });

    const share = await t.query(api.requestSplit.getShare, {
      displayNow: Date.now(),
      publicId,
      sessionToken: token,
    });

    expect(share).toMatchObject({
      state: "open",
      pushAvailable: true,
      attempt: null,
      unresolved: false,
      push: { expiresAt: expect.any(Number) },
    });

    // Neither the verified nor the enrolled number is anywhere: only the scoped hash exists.
    const everything = (await everyStoredRow(t)) + JSON.stringify(share);

    expect(everything).not.toMatch(/6621234567|6629876543/);
    expect(await sharePush(t, publicId, token, PHONE)).toEqual({ reused: true });
    expect(await payments(t)).toHaveLength(1);

    expect((await received(t, GROUP_TOTAL / 3)).status).toBe(200);
    expect(
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId,
        sessionToken: token,
      }),
    ).toMatchObject({ state: "paid", push: null });
  });

  test("needs the guest's own verified session", async () => {
    const t = createTestBackend();
    const { publicId } = await setupSplit(t);

    await claimShare(t, publicId, PHONE);

    await expect(sharePush(t, publicId, "not-a-session")).rejects.toThrow("Verifica tu teléfono");
    expect(await payments(t)).toHaveLength(0);
  });

  test("a share's QR and notification are one attempt, in either order or together", async () => {
    const t = createTestBackend();
    const { publicId } = await setupSplit(t);
    const token = await claimShare(t, publicId, PHONE);

    await t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken: token });
    await expect(sharePush(t, publicId, token)).rejects.toThrow("Ya generamos un código QR");
    expect(await payments(t)).toHaveLength(1);

    const t2 = createTestBackend();
    const other = await setupSplit(t2);
    const token2 = await claimShare(t2, other.publicId, PHONE);

    const outcomes = await Promise.allSettled([
      t2.action(api.pey.actions.createGuestShareCharge, {
        publicId: other.publicId,
        sessionToken: token2,
      }),
      sharePush(t2, other.publicId, token2),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(await payments(t2)).toHaveLength(1);

    // The whole-total path stays closed for a split Request.
    await expect(push(t2, other.publicId)).rejects.toThrow("se paga por partes");
  });
});
