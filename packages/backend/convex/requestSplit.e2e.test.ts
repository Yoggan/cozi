import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Id } from "./_generated/dataModel";
import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import {
  allocateEqual,
  customSplitProblem,
  normalizeMxPhone,
  TEST_VERIFICATION_CODE,
  unassignedCents,
} from "./lib/requestSplit";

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
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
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
        await requester.client.query(api.requestSplit.getRequesterProgress, {
          displayNow: Date.now(),
          orderId,
        })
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

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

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

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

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
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split
        ?.verification,
    ).toBe(false);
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
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId,
        sessionToken: first,
      }),
    ).toMatchObject({
      amountCents: 33_334,
    });
    expect(
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId,
        sessionToken: recovered,
      }),
    ).toMatchObject({ amountCents: 33_334, state: "open" });
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split
        ?.reservedCount,
    ).toBe(1);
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
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId: second.publicId,
        sessionToken: token,
      }),
    ).toBeNull();
    expect(
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId: one.publicId,
        sessionToken: "x",
      }),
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

    const before = await t.query(api.requestSplit.getShare, {
      displayNow: Date.now(),
      publicId,
      sessionToken: token,
    });

    expect(before).toMatchObject({ amountCents: 33_334, state: "open", unresolved: false });
    expect(before?.attempt?.qrString).toBeTruthy();

    // Not confirmed by a click or a pending attempt.
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))
        ?.confirmedCents,
    ).toBe(0);

    await pay(t, 33_334);

    expect(
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId,
        sessionToken: token,
      }),
    ).toMatchObject({
      state: "paid",
    });

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(checkout).toMatchObject({
      state: "open",
      confirmedCents: 33_334,
      outstandingCents: TOTAL - 33_334,
      split: { confirmedCount: 1, reservedCount: 0 },
    });

    const progress = await requester.client.query(api.requestSplit.getRequesterProgress, {
      displayNow: Date.now(),
      orderId,
    });

    expect(progress).toMatchObject({ confirmedCount: 1, confirmedCents: 33_334 });
    expect(JSON.stringify(progress)).not.toMatch(/phone|hash|6441234567|token/i);

    // A replayed confirmation counts once.
    await pay(t, 33_334).catch(() => undefined);
    expect(
      (
        await requester.client.query(api.requestSplit.getRequesterProgress, {
          displayNow: Date.now(),
          orderId,
        })
      )?.confirmedCount,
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
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.state,
    ).toBe("open");

    await pay(t, 50_000);

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
      confirmedCents: TOTAL,
      outstandingCents: 0,
    });
    expect((await requester.client.query(api.p2p.getOrder, { publicId }))?.status).toBe("paid");
    expect(
      await requester.client.query(api.requestSplit.getRequesterProgress, {
        displayNow: Date.now(),
        orderId,
      }),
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
      t.query(api.guestCheckout.getCheckout, {
        displayNow: Date.now(),
        publicId: share?.publicId ?? "",
      }),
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

  test("four recent share claims cannot hide their parent Request from the activity preview", async () => {
    const t = createTestBackend();
    const { requester, publicId } = await setup(t, { groupSize: 4 });

    await claimed(t, publicId, PHONE_A, 25_001);

    for (const phone of [PHONE_B, "6441234569", "6441234570"]) {
      await claimed(t, publicId, phone, 25_000);
    }

    const activity = await requester.client.query(api.p2p.listActivity, { limit: 4 });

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

// Custom amounts: $1,000.01 as 600.01 + 300.00 + 100.00 (all centavos, none equal).
const CUSTOM = [60_001, 30_000, 10_000];

const sharesOf = async (t: BackendTest, orderId: Id<"orders">) =>
  (
    await t.run((ctx) =>
      ctx.db
        .query("requestShares")
        .withIndex("by_parent", (q) => q.eq("parentId", orderId))
        .collect(),
    )
  ).map((share) => share.amountCents);

const versionOf = async (t: BackendTest, publicId: string) =>
  (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split
    ?.version ?? -1;

const claimAt = (
  t: BackendTest,
  publicId: string,
  phone: string,
  amountCents: number,
  version: number,
) =>
  t.action(api.requestSplit.verifyAndClaim, {
    publicId,
    phone,
    code: TEST_VERIFICATION_CODE,
    amountCents,
    version,
  });

describe("custom amounts validation", () => {
  test("adds up in centavos and reports what is still unassigned", () => {
    expect(customSplitProblem(TOTAL, CUSTOM)).toBeNull();
    expect(unassignedCents(TOTAL, [60_001, 30_000])).toBe(10_000);
    expect(unassignedCents(TOTAL, [60_001, 30_000, 10_001])).toBe(-1);
    expect(customSplitProblem(TOTAL, [60_001, 30_000])).toContain("Faltan $100.00 MXN");
    expect(customSplitProblem(TOTAL, [60_001, 30_000, 10_001])).toContain("Te pasaste por $0.01");
    // A single centavo short or over is never rounded away.
    expect(customSplitProblem(TOTAL, [60_001, 30_000, 9999])).toContain("Faltan $0.01");
  });

  test("rejects unsupported counts and amounts", () => {
    expect(customSplitProblem(TOTAL, [TOTAL])).toContain("entre 2 y 12");
    expect(
      customSplitProblem(
        26_000,
        Array.from({ length: 13 }, () => 2000),
      ),
    ).toContain("entre 2 y 12");
    expect(customSplitProblem(TOTAL, [TOTAL - 999, 999])).toContain("al menos $10");
    expect(customSplitProblem(TOTAL, [TOTAL - 1000.5, 1000.5])).toContain("centavos exactos");
    expect(customSplitProblem(TOTAL, [Number.NaN, TOTAL])).toContain("centavos exactos");
    expect(customSplitProblem(TOTAL, [TOTAL + 1000, -1000])).toContain("al menos $10");
  });
});

describe("custom setup and correction on the same link", () => {
  test("updates the total and exact shares together, and requires a fresh selection", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t);

    const checkout = () =>
      t.query(api.guestCheckout.getCheckout, { publicId, displayNow: Date.now() });

    const original = await checkout();

    const correctEqual = (totalCents: number) =>
      requester.client.mutation(api.requestSplit.configureEqualSplit, {
        orderId,
        totalCents,
        groupSize: 3,
      });

    await expect(correctEqual(99_999)).resolves.toEqual({
      publicId,
      shares: [33_333, 33_333, 33_333],
    });

    const correctCustom = (amountsCents: Array<number>) =>
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        totalCents: 90_001,
        amountsCents,
      });

    await expect(correctCustom([33_333, 56_667])).rejects.toThrow("Faltan");
    await expect(checkout()).resolves.toMatchObject({ totalCents: 99_999 });

    await expect(correctCustom([33_333, 56_668])).resolves.toEqual({
      publicId,
      shares: [33_333, 56_668],
    });
    const updated = await checkout();
    expect(updated).toMatchObject({ publicId, totalCents: 90_001, outstandingCents: 90_001 });

    const select = (version?: number) =>
      t.action(api.requestSplit.verifyAndClaim, {
        publicId,
        version,
        phone: PHONE_A,
        code: TEST_VERIFICATION_CODE,
        amountCents: 33_333,
      });

    await expect(select(original?.split?.version)).resolves.toEqual({
      status: "unavailable",
      changed: true,
    });
    await expect(select()).resolves.toEqual({ status: "unavailable", changed: true });
    await expect(select(updated?.split?.version)).resolves.toMatchObject({ status: "claimed" });
    await expect(correctEqual(95_000)).rejects.toThrow("ya reservó una parte");
    await expect(checkout()).resolves.toMatchObject({ totalCents: 90_001 });
  });

  test("stores exact custom shares and corrects them on the same link before any claim", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });
    expect(await sharesOf(t, orderId)).toEqual(CUSTOM);

    // Correct to another custom split, then back to equal: same Request, same link.
    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: [50_000, 50_001],
    });
    expect(await sharesOf(t, orderId)).toEqual([50_000, 50_001]);

    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId,
      groupSize: 3,
    });
    expect(await sharesOf(t, orderId)).toEqual([33_334, 33_334, 33_333]);
    expect((await requester.client.query(api.p2p.listActivity, {})).map((i) => i.publicId)).toEqual(
      [publicId],
    );
  });

  test("refuses bad sums with the unassigned amount and changes nothing", async () => {
    const t = createTestBackend();
    const { requester, orderId } = await setup(t, { groupSize: 0 });

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });

    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: [60_001, 30_000],
      }),
    ).rejects.toThrow("Faltan $100.00 MXN por asignar");
    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: [60_001, 30_000, 10_001],
      }),
    ).rejects.toThrow("Te pasaste por");
    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: [TOTAL - 999, 999],
      }),
    ).rejects.toThrow("al menos $10");

    expect(await sharesOf(t, orderId)).toEqual(CUSTOM);
  });

  test("only the requester can set custom amounts; the guest-visible view lists amounts only", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

    const stranger = await createUser(t, {
      subject: "auth_split_stranger2",
      name: "Pablo",
      email: "pablo2@gmail.com",
      handle: "pablo2",
    });

    await expect(
      stranger.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: CUSTOM,
      }),
    ).rejects.toThrow("Orden no encontrada");

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });

    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split,
    ).toMatchObject({
      groupSize: 3,
      amounts: [
        { amountCents: 60_001, available: 1 },
        { amountCents: 30_000, available: 1 },
        { amountCents: 10_000, available: 1 },
      ],
    });
  });

  test("locks at the first claim and the claimed amount is exactly what was confirmed", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });

    const version = await versionOf(t, publicId);
    const token = await claimAt(t, publicId, PHONE_A, 30_000, version);

    expect(token.status).toBe("claimed");
    await expect(
      requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: [50_000, 50_001],
      }),
    ).rejects.toThrow("ya no se pueden cambiar");
    await expect(
      requester.client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 2 }),
    ).rejects.toThrow("ya no se pueden cambiar");
    expect(await sharesOf(t, orderId)).toEqual(CUSTOM);

    if (token.status !== "claimed") {
      throw new Error("expected a claim");
    }

    expect(
      await t.query(api.requestSplit.getShare, {
        displayNow: Date.now(),
        publicId,
        sessionToken: token.sessionToken,
      }),
    ).toMatchObject({ amountCents: 30_000 });

    await t.action(api.pey.actions.createGuestShareCharge, {
      publicId,
      sessionToken: token.sessionToken,
    });
    expect(
      (await t.run((ctx) => ctx.db.query("payments").collect())).map((p) => p.amountCents),
    ).toEqual([30_000]);

    // A different custom amount is a separate share; the Request is paid only at the full total.
    const rest = await Promise.all([
      claimAt(t, publicId, PHONE_B, 60_001, version),
      claimAt(t, publicId, "6441234569", 10_000, version),
    ]);

    expect(rest.map((result) => result.status)).toEqual(["claimed", "claimed"]);
    expect(
      (await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }))?.split
        ?.amounts,
    ).toEqual([]);
  });
});

describe("stale choices after an edit", () => {
  test("a choice made before an edit claims and charges nothing, even if the amount still exists", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });

    const seen = await versionOf(t, publicId);

    // The requester corrects: 300.00 survives, but the group is no longer what the guest saw.
    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: [30_000, 35_000, 35_001],
    });

    const before = await t.run((ctx) => ctx.db.query("orders").collect());

    expect(await claimAt(t, publicId, PHONE_A, 30_000, seen)).toEqual({
      status: "unavailable",
      changed: true,
    });
    expect(await claimAt(t, publicId, PHONE_A, 60_001, seen)).toEqual({
      status: "unavailable",
      changed: true,
    });

    // Nothing was reserved, created or charged.
    expect(await t.run((ctx) => ctx.db.query("orders").collect())).toHaveLength(before.length);
    expect(await t.run((ctx) => ctx.db.query("requestClaims").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("payments").collect())).toEqual([]);

    // After seeing the new terms the guest confirms again and gets exactly that amount.
    const fresh = await versionOf(t, publicId);

    expect(fresh).toBeGreaterThan(seen);
    expect(await claimAt(t, publicId, PHONE_A, 60_001, fresh)).toEqual({
      status: "unavailable",
    });
    expect(await claimAt(t, publicId, PHONE_A, 35_001, fresh)).toMatchObject({ status: "claimed" });
  });

  test("an equal-split edit is also a new version", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t);
    const seen = await versionOf(t, publicId);

    await requester.client.mutation(api.requestSplit.configureEqualSplit, {
      orderId,
      groupSize: 3,
    });

    expect(await versionOf(t, publicId)).toBe(seen + 1);
    expect(await claimAt(t, publicId, PHONE_A, 33_334, seen)).toMatchObject({ changed: true });
  });

  test("rejects a stale choice for a claimed phone and still allows explicit recovery", async () => {
    const t = createTestBackend();
    const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: CUSTOM,
    });

    const seen = await versionOf(t, publicId);
    await requester.client.mutation(api.requestSplit.configureCustomSplit, {
      orderId,
      amountsCents: [30_000, 35_000, 35_001],
    });
    const version = await versionOf(t, publicId);
    await claimAt(t, publicId, PHONE_A, 30_000, version);
    expect(await claimAt(t, publicId, PHONE_A, 60_001, seen)).toEqual({
      status: "unavailable",
      changed: true,
    });
    expect(await claimAt(t, publicId, PHONE_A, 0, seen)).toMatchObject({
      status: "recovered",
    });
  });
});

describe("editing racing a claim", () => {
  test("whichever commits first wins; the loser never changes or charges a different amount", async () => {
    for (const edit of [true, false]) {
      const t = createTestBackend();
      const { requester, orderId, publicId } = await setup(t, { groupSize: 0 });

      await requester.client.mutation(api.requestSplit.configureCustomSplit, {
        orderId,
        amountsCents: CUSTOM,
      });

      const seen = await versionOf(t, publicId);

      const attempts = [
        requester.client
          .mutation(api.requestSplit.configureCustomSplit, {
            orderId,
            amountsCents: [30_000, 35_000, 35_001],
          })
          .then(
            () => "edited" as const,
            () => "locked" as const,
          ),
        claimAt(t, publicId, PHONE_A, 30_000, seen).then((result) => result),
      ];

      const [editResult, claimResult] = await Promise.all(edit ? attempts : attempts.toReversed());

      const claim = edit ? claimResult : editResult;
      const outcome = edit ? editResult : claimResult;
      const shares = await sharesOf(t, orderId);
      const claims = await t.run((ctx) => ctx.db.query("requestClaims").collect());

      if (typeof claim === "string" || typeof outcome !== "string") {
        throw new Error("unexpected shape");
      }

      if (claim.status === "claimed") {
        // The claim committed first: terms are locked at what the guest confirmed.
        expect(outcome).toBe("locked");
        expect(shares).toEqual(CUSTOM);
        expect(claims).toHaveLength(1);
      } else {
        // The edit committed first: the stale choice claimed nothing.
        expect(outcome).toBe("edited");
        expect(claim).toEqual({ status: "unavailable", changed: true });
        expect(shares).toEqual([30_000, 35_000, 35_001]);
        expect(claims).toHaveLength(0);
      }
    }
  });
});

describe("backward compatibility", () => {
  test("a Request split before versions existed and clients that send none still work", async () => {
    const t = createTestBackend();
    const { orderId, publicId } = await setup(t);

    await t.run(async (ctx) => {
      await ctx.db.patch(orderId, { splitVersion: undefined });
    });

    expect(await versionOf(t, publicId)).toBe(0);
    // An older client sends no version: the amount it confirmed is still the amount claimed.
    expect(await claim(t, publicId, PHONE_A, 33_334)).toMatchObject({ status: "claimed" });
    expect(await claimAt(t, publicId, PHONE_B, 33_334, 0)).toMatchObject({ status: "claimed" });
  });

  test("equal split keeps its arguments and result", async () => {
    const t = createTestBackend();
    const { requester, orderId } = await setup(t, { groupSize: 0 });

    expect(
      await requester.client.mutation(api.requestSplit.configureEqualSplit, {
        orderId,
        groupSize: 3,
      }),
    ).toMatchObject({ shares: [33_334, 33_334, 33_333] });
  });
});
