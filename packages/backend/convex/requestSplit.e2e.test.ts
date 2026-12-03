import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import { allocateEqual, normalizeMxPhone, TEST_VERIFICATION_CODE } from "./lib/requestSplit";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const TOTAL = 100_001; // $1,000.01 in three: 33334 + 33334 + 33333
const PHONE_A = "644 123 4567";
const PHONE_B = "6441234568";

async function setup(t: BackendTest, options: { account?: boolean; groupSize?: number } = {}) {
  const requester = await createUser(t, {
    subject: "auth_split_requester",
    name: "Mariana López",
    email: "mariana@gmail.com",
    handle: "mariana",
  });

  if (options.account !== false) {
    await linkReceivingClabe(requester.client, {
      clabe: "012180015826225713",
      holderName: "Mariana López",
    });
  }

  const request = await requester.client.mutation(api.p2p.createRequest, {
    amountCents: TOTAL,
    note: "Cena del viernes",
  });

  if (options.groupSize !== 0) {
    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId: request.orderId,
      groupSize: options.groupSize ?? 3,
    });
  }

  return { requester, ...request };
}

const claim = (t: BackendTest, publicId: string, phone: string, amountCents: number) =>
  t.action(api.requestSplit.verifyAndClaim, {
    publicId,
    phone,
    code: TEST_VERIFICATION_CODE,
    amountCents,
  });

async function claimed(t: BackendTest, publicId: string, phone: string, amountCents: number) {
  const result = await claim(t, publicId, phone, amountCents);

  if (result.status === "unavailable") {
    throw new Error("expected a claim");
  }

  return result.sessionToken;
}

const paymentFor = async (t: BackendTest, amountCents: number) =>
  (await t.run((ctx) => ctx.db.query("payments").collect())).find(
    (payment) => payment.amountCents === amountCents && payment.status !== "succeeded",
  );

async function pay(t: BackendTest, amountCents: number) {
  const payment = await paymentFor(t, amountCents);

  return await sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: { codiQrId: payment?.peyCodiId ?? "", amount: amountCents / 100, currency: "MXN" },
  });
}

describe("equal split allocation", () => {
  test("is exact to the centavo, deterministic, and rejects unsupported splits", () => {
    expect(allocateEqual(TOTAL, 3)).toEqual([33_334, 33_334, 33_333]);
    expect(allocateEqual(10_000, 4)).toEqual([2500, 2500, 2500, 2500]);
    expect(allocateEqual(TOTAL, 3)).toEqual(allocateEqual(TOTAL, 3));

    for (const size of [2, 5, 7, 12]) {
      expect(allocateEqual(2_000_000 - 1, size)?.reduce((sum, cents) => sum + cents, 0)).toBe(
        2_000_000 - 1,
      );
    }

    expect(allocateEqual(TOTAL, 1)).toBeNull();
    expect(allocateEqual(TOTAL, 13)).toBeNull();
    expect(allocateEqual(TOTAL, 2.5)).toBeNull();
    expect(allocateEqual(3000, 3)).toEqual([1000, 1000, 1000]);
    expect(allocateEqual(2999, 3)).toBeNull();
  });

  test("normalizes Mexican mobile numbers", () => {
    expect(normalizeMxPhone("(644) 123-4567")).toBe("+526441234567");
    expect(normalizeMxPhone("+52 1 644 123 4567")).toBe("+526441234567");
    expect(normalizeMxPhone("12345")).toBeNull();
  });
});

describe("requester setup", () => {
  test("previews and stores the exact shares, editable until the first claim", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t);

    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, { orderId }),
    ).toMatchObject({
      groupSize: 3,
      shares: [
        { amountCents: 33_334, status: "available" },
        { amountCents: 33_334, status: "available" },
        { amountCents: 33_333, status: "available" },
      ],
      confirmedCents: 0,
      outstandingCents: TOTAL,
    });

    // A setup mistake is fixed on the same link.
    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId,
      groupSize: 2,
    });
    expect(
      (
        await requester.client.query(api.requestSplit.getRequesterProgress, { orderId })
      )?.shares.map((share) => share.amountCents),
    ).toEqual([50_001, 50_000]);

    await claim(t, publicId, PHONE_A, 50_001);

    await expect(
      requester.client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 4 }),
    ).rejects.toThrow("ya no se pueden cambiar");
  });

  test("only the requester can split, and not an unsupported size", async () => {
    const t = createTestBackend();
    const { requester, orderId } = await setup(t, { groupSize: 0 });

    const stranger = await createUser(t, {
      subject: "auth_split_stranger",
      name: "Pablo",
      email: "pablo@gmail.com",
      handle: "pablo",
    });

    await expect(
      stranger.client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 3 }),
    ).rejects.toThrow("Orden no encontrada");
    await expect(
      requester.client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 1 }),
    ).rejects.toThrow("Elige entre 2 y 12");
  });

  test("is refused once a whole-total code may have been shown", async () => {
    const t = createTestBackend();
    const { requester, orderId } = await setup(t, { groupSize: 0 });

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, { peyReference: "qr_live", peyCodiId: "qr_live" });
      }
    });

    await expect(
      requester.client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 3 }),
    ).rejects.toThrow("Ya se generó un cobro por el total");
  });
});

describe("guest amount selection and claim", () => {
  test("shows available amounts before any phone and exposes no payer or full-checkout path", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(checkout).toMatchObject({
      state: "open",
      totalCents: TOTAL,
      confirmedCents: 0,
      outstandingCents: TOTAL,
      attempt: null,
      split: {
        groupSize: 3,
        amounts: [
          { amountCents: 33_334, available: 2 },
          { amountCents: 33_333, available: 1 },
        ],
        confirmedCount: 0,
        reservedCount: 0,
        verification: true,
      },
    });

    // No whole-total charge for anyone: guest, owner, or a direct issuance.
    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "se paga por partes",
    );
    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" }),
    ).rejects.toThrow("se paga por partes");
    await expect(
      t.mutation(internal.pey.mutations.beginPayment, {
        orderId,
        method: "codi_qr",
        attemptId: "whole-total",
        amountCents: TOTAL,
      }),
    ).rejects.toThrow("se paga por partes");
  });

  test("claims the chosen amount atomically; a taken amount refreshes the choices", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t);

    const results = await Promise.all([
      claim(t, publicId, PHONE_A, 33_333),
      claim(t, publicId, PHONE_B, 33_333),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual(["claimed", "unavailable"]);

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(checkout?.split).toMatchObject({
      amounts: [{ amountCents: 33_334, available: 2 }],
      reservedCount: 1,
      confirmedCount: 0,
    });
    // A reservation is not money: nothing is confirmed yet.
    expect(checkout?.confirmedCents).toBe(0);
  });

  test("claims need a correct code, and verification fails closed outside the test adapter", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t);

    await expect(
      t.action(api.requestSplit.verifyAndClaim, {
        publicId,
        phone: PHONE_A,
        code: "999999",
        amountCents: 33_334,
      }),
    ).rejects.toThrow("El código no es correcto");

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");

    await expect(claim(t, publicId, PHONE_A, 33_334)).rejects.toThrow(
      "La verificación de teléfono aún no está disponible",
    );
    expect((await t.query(api.guestCheckout.getCheckout, { publicId }))?.split?.verification).toBe(
      false,
    );
    expect(await t.run((ctx) => ctx.db.query("requestClaims").collect())).toHaveLength(0);
  });

  test("a requester without a verified receiving account cannot be claimed against", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t, { account: false });

    await expect(claim(t, publicId, PHONE_A, 33_334)).rejects.toThrow("no puede recibir pagos");
  });

  test("the same phone on a second device recovers the same share, never a second one", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t);

    const first = await claimed(t, publicId, PHONE_A, 33_334);
    const second = await claim(t, publicId, "+52 (644) 123-4567", 33_333);

    expect(second.status).toBe("recovered");

    const recovered = second.status === "recovered" ? second.sessionToken : "";

    expect(recovered).not.toBe(first);
    expect(
      await t.query(api.requestSplit.getShare, { publicId, sessionToken: first }),
    ).toMatchObject({
      amountCents: 33_334,
    });
    expect(
      await t.query(api.requestSplit.getShare, { publicId, sessionToken: recovered }),
    ).toMatchObject({ amountCents: 33_334, state: "open" });
    expect((await t.query(api.guestCheckout.getCheckout, { publicId }))?.split?.reservedCount).toBe(
      1,
    );
  });

  test("the phone proof is scoped to its Request and no raw phone is stored", async () => {
    const t = createTestBackend();
    const one = await setup(t);
    const token = await claimed(t, one.publicId, PHONE_A, 33_334);

    const other = await createUser(t, {
      subject: "auth_split_other",
      name: "Luis",
      email: "luis@gmail.com",
      handle: "luis",
    });

    await linkReceivingClabe(other.client, { clabe: "012180015826225713", holderName: "Luis" });

    const second = await other.client.mutation(api.p2p.createRequest, { amountCents: TOTAL });

    await other.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId: second.orderId,
      groupSize: 3,
    });

    // A token from one Request reads nothing on another, and nothing with a made-up token.
    expect(
      await t.query(api.requestSplit.getShare, { publicId: second.publicId, sessionToken: token }),
    ).toBeNull();
    expect(
      await t.query(api.requestSplit.getShare, { publicId: one.publicId, sessionToken: "x" }),
    ).toBeNull();

    // The same number on the other Request is a new, unrelated claim.
    expect((await claim(t, second.publicId, PHONE_A, 33_334)).status).toBe("claimed");

    const stored = JSON.stringify(
      await t.run(async (ctx) => ({
        claims: await ctx.db.query("requestClaims").collect(),
        orders: await ctx.db.query("orders").collect(),
      })),
    );

    expect(stored).not.toContain("6441234567");
  });
});

describe("claimed share payment and progress", () => {
  test("charges only the share, confirms it independently and reports aggregate progress", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t);
    const token = await claimed(t, publicId, PHONE_A, 33_334);

    await t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken: token });
    // Retry reuses the attempt.
    await t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken: token });

    const attempts = await t.run((ctx) => ctx.db.query("payments").collect());

    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ amountCents: 33_334, method: "codi_qr" });
    expect(attempts[0]?.bankAccountId).toBeDefined();

    const before = await t.query(api.requestSplit.getShare, { publicId, sessionToken: token });

    expect(before).toMatchObject({ amountCents: 33_334, state: "open", unresolved: false });
    expect(before?.attempt?.qrString).toBeTruthy();

    // Not confirmed by a click or a pending attempt.
    expect((await t.query(api.guestCheckout.getCheckout, { publicId }))?.confirmedCents).toBe(0);

    await pay(t, 33_334);

    expect(
      await t.query(api.requestSplit.getShare, { publicId, sessionToken: token }),
    ).toMatchObject({
      state: "paid",
    });

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(checkout).toMatchObject({
      state: "open",
      confirmedCents: 33_334,
      outstandingCents: TOTAL - 33_334,
      split: { confirmedCount: 1, reservedCount: 0 },
    });

    const progress = await requester.client.query(api.requestSplit.getRequesterProgress, {
      orderId,
    });

    expect(progress).toMatchObject({ confirmedCount: 1, confirmedCents: 33_334 });
    expect(JSON.stringify(progress)).not.toMatch(/phone|hash|6441234567|token/i);

    // A replayed confirmation counts once.
    await pay(t, 33_334).catch(() => undefined);
    expect(
      (await requester.client.query(api.requestSplit.getRequesterProgress, { orderId }))
        ?.confirmedCount,
    ).toBe(1);
  });

  test("the Request is paid only when every share is confirmed", async () => {
    const t = createTestBackend();
    const { publicId, orderId, requester } = await setup(t, { groupSize: 2 });
    const first = await claimed(t, publicId, PHONE_A, 50_001);
    const second = await claimed(t, publicId, PHONE_B, 50_000);

    for (const token of [first, second]) {
      await t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken: token });
    }

    await pay(t, 50_001);
    expect((await t.query(api.guestCheckout.getCheckout, { publicId }))?.state).toBe("open");

    await pay(t, 50_000);

    expect(await t.query(api.guestCheckout.getCheckout, { publicId })).toMatchObject({
      state: "paid",
      confirmedCents: TOTAL,
      outstandingCents: 0,
    });
    expect((await requester.client.query(api.p2p.getOrder, { publicId }))?.status).toBe("paid");
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, { orderId }),
    ).toMatchObject({
      confirmedCount: 2,
      confirmedCents: TOTAL,
    });
  });

  test("a share is never reachable as its own full checkout or owner whole-total QR", async () => {
    const t = createTestBackend();
    const { publicId, requester } = await setup(t);

    await claimed(t, publicId, PHONE_A, 33_334);

    const share = await t.run(async (ctx) =>
      (await ctx.db.query("orders").collect()).find((order) => order.splitRole === "share"),
    );

    expect(share?.customer).toEqual({});
    await expect(
      t.query(api.guestCheckout.getCheckout, { publicId: share?.publicId ?? "" }),
    ).resolves.toBeNull();
    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, {
        orderId: share!._id,
        method: "qr",
      }),
    ).rejects.toThrow("se paga por partes");
    await expect(
      t.action(api.pey.actions.createGuestCodiCharge, { publicId: share?.publicId ?? "" }),
    ).rejects.toThrow("No encontramos este cobro");

    // The claimed share is bookkeeping of the split, not a movement of its own.
    const activity = await requester.client.query(api.p2p.listActivity, {});

    expect(activity.map((item) => item.publicId)).toEqual([publicId]);
  });

  test("a session from before the phone was verified cannot charge", async () => {
    const t = createTestBackend();
    const { publicId } = await setup(t);

    await claimed(t, publicId, PHONE_A, 33_334);
    await expect(
      t.action(api.pey.actions.createGuestShareCharge, { publicId, sessionToken: "guess" }),
    ).rejects.toThrow("Verifica tu teléfono");
  });
});
