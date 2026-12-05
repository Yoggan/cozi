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

// The development stub is explicit (`PEY_MODE=mock`); tests that go live override it.
beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// Sharing is the owner's explicit choice; `share: false` is a legacy unassigned Request.
async function setupRequest(
  t: BackendTest,
  options: { account?: boolean; payer?: string; share?: boolean } = {},
) {
  const requester = await createUser(t, {
    subject: "auth_guest_requester",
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
    amountCents: 75_000,
    note: "Cena del viernes",
    payerHandle: options.payer,
  });

  if (!options.payer && options.share !== false) {
    await requester.client.mutation(api.p2p.enablePublicCheckout, { orderId: request.orderId });
  }

  return { requester, ...request };
}

const payments = async (t: BackendTest) => await t.run((ctx) => ctx.db.query("payments").collect());

async function qrPaid(t: BackendTest, amount: number) {
  const [payment] = await payments(t);

  return await sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: { codiQrId: payment?.peyCodiId ?? "", amount, currency: "MXN" },
  });
}

async function lapseQr(t: BackendTest, msAgo: number) {
  await t.run(async (ctx) => {
    const [payment] = await ctx.db.query("payments").order("asc").take(1);

    if (payment) {
      await ctx.db.patch(payment._id, {
        expiresAt: Date.now() - msAgo,
        peyReference: "qr_live",
        peyCodiId: "qr_live",
      });
    }
  });
}

async function expireOrder(t: BackendTest) {
  await t.run(async (ctx) => {
    const order = await ctx.db.query("orders").first();

    if (order) {
      await ctx.db.patch(order._id, { expiresAt: Date.now() - 1000 });
    }
  });
}

/** Live Pey with the guest gate open; every GET (QR history) answers with `body`. */
function goLive(body: unknown) {
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? Response.json(body, { status: 201 }) : Response.json(body),
    ),
  );
}

// Owner issuance as the action does it: the mutation re-reads the Request, whatever the caller saw.
const issue = (t: BackendTest, orderId: Id<"orders">, attemptId: string) =>
  t.mutation(internal.pey.mutations.beginPayment, {
    orderId,
    method: "codi_qr",
    attemptId,
    amountCents: 75_000,
    requireOpenDeadline: true,
  });

describe("guest checkout opt-in", () => {
  test("an unassigned Request nobody opted in keeps the legacy owner flow and has no public checkout", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t, { share: false });

    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();
    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "No encontramos este cobro",
    );

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
    await lapseQr(t, 60 * 60_000);
    await expireOrder(t);

    // Renewal as before: nothing is unresolved, and a new code is issued.
    expect(await requester.client.query(api.p2p.getOrder, { publicId })).toMatchObject({
      canRenew: true,
      publicCheckout: false,
      unresolvedPaymentId: null,
    });

    await requester.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "qr",
      expiresInMinutes: 60,
    });

    expect(await payments(t)).toHaveLength(2);
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();
  });

  test("only the owner of an unassigned Request can opt in, and it asks for no payer info", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t, { share: false });

    const stranger = await createUser(t, {
      subject: "auth_guest_stranger",
      name: "Rosa Díaz",
      email: "rosa@gmail.com",
      handle: "rosa_d",
    });

    await expect(
      stranger.client.mutation(api.p2p.enablePublicCheckout, { orderId }),
    ).rejects.toThrow("Orden no encontrada");

    await expect(t.mutation(api.p2p.enablePublicCheckout, { orderId })).rejects.toThrow();
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();

    await requester.client.mutation(api.p2p.enablePublicCheckout, { orderId });

    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toMatchObject({
      state: "open",
    });

    const order = await t.run((ctx) => ctx.db.get(orderId));

    expect(order).toMatchObject({ publicCheckout: true, customer: {} });
    expect(order?.buyerId).toBeUndefined();
  });

  test("an assigned Request can never be opted in and stays private", async () => {
    const t = createTestBackend();

    await createUser(t, {
      subject: "auth_guest_friend",
      name: "Luis Pérez",
      email: "luis@gmail.com",
      handle: "luis_p",
    });

    const { requester, publicId, orderId } = await setupRequest(t, { payer: "@luis_p" });

    await expect(
      requester.client.mutation(api.p2p.enablePublicCheckout, { orderId }),
    ).rejects.toThrow("sin pagador asignado");
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();
  });

  test("opting in again is harmless and the safeguards stay on while an attempt is out", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);
    await expireOrder(t);
    await requester.client.mutation(api.p2p.enablePublicCheckout, { orderId });

    expect(await requester.client.query(api.p2p.getOrder, { publicId })).toMatchObject({
      publicCheckout: true,
      canRenew: false,
    });
    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, {
        orderId,
        method: "qr",
        expiresInMinutes: 60,
      }),
    ).rejects.toThrow("pago anterior por confirmar");
    expect(await payments(t)).toHaveLength(1);
  });

  test("an attempt made before the link existed is never exposed by opting in", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t, { share: false });

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });

    await expect(
      requester.client.mutation(api.p2p.enablePublicCheckout, { orderId }),
    ).rejects.toThrow("no podemos asegurar");
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();

    // A resolved attempt does not block it, and the guest still sees no old QR.
    await qrPaid(t, 750);
    await expect(
      requester.client.mutation(api.p2p.enablePublicCheckout, { orderId }),
    ).rejects.toThrow("ya no está abierto");
  });

  test("a legacy code that expired only locally still blocks opt-in and settles as a private payment", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t, { share: false });

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
    await lapseQr(t, 60 * 60_000);
    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, { status: "expired" });
      }
    });

    // The QR was shown, and a local "expired" proves nothing about the bank: nothing to expose.
    await expect(
      requester.client.mutation(api.p2p.enablePublicCheckout, { orderId }),
    ).rejects.toThrow("no podemos asegurar");
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();

    // It can still be paid late: the Request settles as the private one it always was.
    await qrPaid(t, 750);

    expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: "paid" });
    expect(await payments(t)).toHaveLength(1);
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();
  });

  test("an unpublished code left behind is closed when the Request goes public", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t, { share: false });

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, {
          peyReference: undefined,
          createdAt: Date.now() - 24 * 60 * 60_000,
        });
      }
    });

    await requester.client.mutation(api.p2p.enablePublicCheckout, { orderId });

    expect((await payments(t))[0]?.status).toBe("failed");
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toMatchObject({
      attempt: null,
    });
  });

  test("issuance and opt-in serialize: whichever commits first wins, never both", async () => {
    // Issuance first: the opt-in sees the attempt and refuses.
    const first = createTestBackend();
    const a = await setupRequest(first, { share: false });
    const started = await issue(first, a.orderId, "attempt_before");

    expect(started).toMatchObject({ existing: false, publicObligation: false });
    await expect(
      a.requester.client.mutation(api.p2p.enablePublicCheckout, { orderId: a.orderId }),
    ).rejects.toThrow("no podemos asegurar");

    // Opt-in first: an issuance that read the Request earlier is judged public, in-transaction.
    const second = createTestBackend();
    const b = await setupRequest(second);

    expect(await issue(second, b.orderId, "attempt_after")).toMatchObject({
      publicObligation: true,
    });
    await expect(issue(second, b.orderId, "attempt_other")).resolves.toMatchObject({
      existing: true,
    });
  });
});

describe("guest checkout for an unassigned Request", () => {
  test("corrects the total on the same link and charges only the newly confirmed amount", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    const checkout = () =>
      t.query(api.guestCheckout.getCheckout, { publicId, displayNow: Date.now() });

    await expect(checkout()).resolves.toMatchObject({ totalCents: 75_000 });
    await requester.client.mutation(api.p2p.correctRequestTotal, { orderId, totalCents: 80_001 });
    await expect(checkout()).resolves.toMatchObject({
      publicId,
      totalCents: 80_001,
      outstandingCents: 80_001,
    });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "Cambió el monto",
    );
    await expect(
      t.action(api.pey.actions.createGuestCodiCharge, { publicId, expectedAmountCents: 75_000 }),
    ).rejects.toThrow("Cambió el monto");
    await expect(
      t.action(api.pey.actions.createGuestPushCharge, {
        publicId,
        expectedAmountCents: 75_000,
        phone: "6441234567",
        optIn: true,
      }),
    ).rejects.toThrow("Cambió el monto");
    expect(await payments(t)).toHaveLength(0);

    await t.action(api.pey.actions.createGuestCodiCharge, {
      publicId,
      expectedAmountCents: 80_001,
    });
    await qrPaid(t, 800.01);
    await expect(checkout()).resolves.toMatchObject({
      state: "paid",
      confirmedCents: 80_001,
      outstandingCents: 0,
    });
  });

  test("a published QR still blocks a total correction after local expiry", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);
    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 1000);

    await expect(
      requester.client.mutation(api.p2p.correctRequestTotal, { orderId, totalCents: 80_001 }),
    ).rejects.toThrow("todavía podría pagarse");
    expect(await payments(t)).toHaveLength(1);
    await expect(
      t.query(api.guestCheckout.getCheckout, { publicId, displayNow: Date.now() }),
    ).resolves.toMatchObject({ totalCents: 75_000, unresolved: true });

    await qrPaid(t, 750);
    await expect(
      t.query(api.guestCheckout.getCheckout, { publicId, displayNow: Date.now() }),
    ).resolves.toMatchObject({ state: "paid", confirmedCents: 75_000 });
  });

  test("correction and payment initiation recheck the same total in the write transaction", async () => {
    const t = createTestBackend();
    const { requester, orderId } = await setupRequest(t);

    const correct = () =>
      requester.client.mutation(api.p2p.correctRequestTotal, { orderId, totalCents: 80_001 });

    const first = await issue(t, orderId, "before_correction");

    await expect(correct()).rejects.toThrow("todavía podría pagarse");
    await t.run((ctx) =>
      ctx.db.patch(first.payment._id, { createdAt: Date.now() - 24 * 60 * 60_000 }),
    );
    await expect(correct()).resolves.toBeNull();
    await expect(issue(t, orderId, "stale_after_correction")).rejects.toThrow(
      "El monto no coincide",
    );
    expect(await payments(t)).toMatchObject([{ status: "failed", amountCents: 75_000 }]);
  });

  test("a guest reads the summary without signing in and opening it creates no attempt", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(checkout).toEqual({
      publicId,
      requester: { name: "Mariana López", handle: "mariana" },
      note: "Cena del viernes",
      totalCents: 75_000,
      confirmedCents: 0,
      outstandingCents: 75_000,
      closure: null,
      state: "open",
      live: true,
      mock: true,
      unresolved: false,
      unresolvedMethod: null,
      pushAvailable: true,
      reference: `Cozi P2P · ${publicId.slice(0, 8).toUpperCase()}`,
      attempt: null,
      push: null,
      split: null,
    });

    expect(await payments(t)).toHaveLength(0);
  });

  test("assigned Requests and unknown links stay private", async () => {
    const t = createTestBackend();

    await createUser(t, {
      subject: "auth_guest_friend",
      name: "Luis Pérez",
      email: "luis@gmail.com",
      handle: "luis_p",
    });

    const { publicId } = await setupRequest(t, { payer: "@luis_p" });

    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).resolves.toBeNull();
    await expect(
      t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId: "nope" }),
    ).resolves.toBeNull();

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "No encontramos este cobro",
    );
  });

  test("a requester without a verified receiving account cannot collect", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t, { account: false });

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(checkout?.state).toBe("unavailable");

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "aún no puede recibir pagos",
    );
  });

  test("a guest pays with a reusable QR and settlement comes from the provider", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    const first = await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    const second = await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(await payments(t)).toHaveLength(1);

    const waiting = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(waiting?.state).toBe("open");
    expect(waiting?.confirmedCents).toBe(0);
    expect(waiting?.attempt).toMatchObject({ confirming: false });
    expect(waiting?.attempt?.qrString).toContain("stub");

    // Nothing private reaches the guest: no phone, provider ids or payment ids.
    expect(JSON.stringify(waiting)).not.toMatch(/peyReference|paymentId|phone|clabe/i);

    const settled = await qrPaid(t, 750);

    expect(settled.body).toEqual({ ok: true, outcome: "processed" });

    const paid = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(paid).toMatchObject({
      state: "paid",
      confirmedCents: 75_000,
      outstandingCents: 0,
      attempt: null,
    });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "ya está pagado",
    );

    expect(await payments(t)).toHaveLength(1);
  });

  test("a payment the provider has not confirmed never shows as paid", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, { status: "processing" });
      }
    });

    const view = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(view).toMatchObject({ state: "open", confirmedCents: 0 });
    expect(view?.attempt?.confirming).toBe(true);
  });

  test("a lapsed local timer and an empty Pey lookup never release the old QR", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);

    // The QR lookup only reports paid or pending: an empty history is not proof of closure.
    goLive({ items: [] });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "pago anterior por confirmar",
    );

    expect(await t.action(api.pey.actions.refreshGuestPayment, { publicId })).toEqual({
      status: "pending",
    });

    expect((await payments(t)).map((payment) => payment.status)).toEqual(["pending"]);

    // The guest sees a non-payable unresolved state, not the lapsed QR and not a start button.
    const view = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(view).toMatchObject({ state: "open", unresolved: true, attempt: null });

    // Reconciliation cannot infer expiry from the clock for a public obligation either.
    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, { createdAt: Date.now() - 10 * 60_000 });
      }
    });

    const batch = await t.mutation(internal.pey.reconciliation.claimReconciliationBatch, {});

    expect(batch).toHaveLength(1);
    expect(batch[0]?.expiresAt).toBeUndefined();
  });

  test("no provider failed or expired report closes a public attempt, by any identifier", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);
    goLive({ id: "qr_live_2", qrString: '{"IDC":"qr_live_2"}' });

    const [first] = await payments(t);

    // CoDi failed/expired events are undocumented: matched by QR id or by the Request
    // reference alone, none of them proves the code can no longer be paid.
    const reports = [
      { type: "codi.qr.expired", data: { codiQrId: first?.peyCodiId ?? "", status: "expired" } },
      { type: "codi.qr.failed", data: { codiQrId: first?.peyCodiId ?? "", status: "failed" } },
      { type: "payment.failed", data: { reference: publicId, status: "failed" } },
      { type: "payment.expired", data: { reference: publicId, status: "expired" } },
    ];

    for (const report of reports) {
      const result = await sendSignedPeyWebhook(t, report);

      expect(result.body).toMatchObject({ ok: true, outcome: "ignored" });
    }

    // A provider lookup reporting the same is equally inconclusive.
    await t.mutation(internal.pey.mutations.applyProviderStatus, {
      paymentId: first!._id,
      status: "expired",
    });

    expect((await payments(t)).map((payment) => payment.status)).toEqual(["pending"]);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "pago anterior por confirmar",
    );

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      unresolved: true,
      attempt: null,
    });

    // The confirmed payment still settles it, matched by either identifier.
    const paid = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: { codiQrId: first?.peyCodiId ?? "", amount: 750, currency: "MXN" },
    });

    expect(paid.body).toEqual({ ok: true, outcome: "processed" });
    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
    });
  });

  test("an owner push for the same Request is never shown to a guest as a QR", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await requester.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "push",
      payerPhone: "6621234567",
    });

    const view = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(view).toMatchObject({ state: "open", unresolved: true, attempt: null });
    expect(JSON.stringify(view)).not.toMatch(/codi:\/\/|6621234567/);

    // Starting a guest QR would hand over the owner's push: refused, no second attempt.
    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "pago anterior por confirmar",
    );

    expect(await payments(t)).toHaveLength(1);
  });

  test("an owner can not replace an unresolved guest attempt, even after renewing", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);

    for (const method of ["qr", "push"] as const) {
      await expect(
        requester.client.action(api.pey.actions.createCodiCharge, {
          orderId,
          method,
          payerPhone: method === "push" ? "6621234567" : undefined,
          expiresInMinutes: 60,
        }),
      ).rejects.toThrow("pago anterior por confirmar");
    }

    // The owner's own refresh also refuses to read the clock as closure.
    const [payment] = await payments(t);

    goLive({ items: [] });

    await expect(
      requester.client.action(api.pey.actions.refreshPayment, { paymentId: payment?._id }),
    ).resolves.toEqual({ status: "pending" });

    expect(await payments(t)).toHaveLength(1);
  });

  test("an ambiguous owner push keeps the Request unresolved for guest and owner", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream down", { status: 503 })),
    );

    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, {
        orderId,
        method: "push",
        payerPhone: "6621234567",
      }),
    ).rejects.toThrow("No se pudo generar el cobro CoDi");

    // Pey may have sent the push: the attempt stays pending and blocks any replacement.
    expect((await payments(t)).map((payment) => payment.status)).toEqual(["pending"]);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "pago anterior por confirmar",
    );

    // The owner gets the same in-flight attempt back, never a second one.
    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" }),
    ).resolves.toMatchObject({ reused: true, method: "codi_push" });

    expect(await payments(t)).toHaveLength(1);

    // Long after its in-flight window the push is still unresolved: nothing replaces it.
    await t.run(async (ctx) => {
      const [payment] = await ctx.db.query("payments").collect();

      if (payment) {
        await ctx.db.patch(payment._id, { createdAt: Date.now() - 60 * 60_000 });
      }
    });

    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" }),
    ).rejects.toThrow("pago anterior por confirmar");

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      unresolved: true,
      attempt: null,
    });
    expect(await payments(t)).toHaveLength(1);
  });

  test("a Pey 4xx on an owner push is not proof it never reached the bank", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST" && String(_url).includes("/codi/pn")
          ? new Response("invalid phone", { status: 422 })
          : Response.json({ id: "qr_live_3", qrString: '{"IDC":"qr_live_3"}' }, { status: 201 }),
      ),
    );

    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, {
        orderId,
        method: "push",
        payerPhone: "6621234567",
      }),
    ).rejects.toThrow("No se pudo generar el cobro CoDi");

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      unresolved: true,
      attempt: null,
    });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "pago anterior por confirmar",
    );

    expect(await payments(t)).toHaveLength(1);
  });

  test("a QR whose creation response never arrived was never shown, so it can be retried", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);
    let calls = 0;

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;

        return calls === 1
          ? new Response("upstream down", { status: 503 })
          : Response.json({ id: "qr_retry", qrString: '{"IDC":"qr_retry"}' }, { status: 201 });
      }),
    );

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "No se pudo generar el cobro CoDi",
    );

    expect((await payments(t)).map((payment) => payment.status)).toEqual(["failed"]);
    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      unresolved: false,
    });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).resolves.toEqual({
      reused: false,
    });
  });

  test("the owner is told to wait, never to renew, while an attempt may still settle", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);
    await expireOrder(t);

    const [payment] = await payments(t);

    for (const view of [
      await requester.client.query(api.orders.getByPublicId, { publicId }),
      await requester.client.query(api.p2p.getOrder, { publicId }),
    ]) {
      expect(view).toMatchObject({
        canRenew: false,
        unresolvedPaymentId: payment?._id,
        payment: null,
      });
    }

    // Enforced in the action, not only hidden in the UI: no "venció, pide otro enlace".
    for (const expiresInMinutes of [undefined, 60]) {
      await expect(
        requester.client.action(api.pey.actions.createCodiCharge, {
          orderId,
          method: "qr",
          expiresInMinutes,
        }),
      ).rejects.toThrow("pago anterior por confirmar");
    }

    expect(await payments(t)).toHaveLength(1);

    // Once paid, nothing is left to wait for.
    await qrPaid(t, 750);

    expect(await requester.client.query(api.p2p.getOrder, { publicId })).toMatchObject({
      unresolvedPaymentId: null,
    });
  });

  test("an owner QR is the guest's QR, and the live gate hides it until enabled", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ id: "qr_owner", qrString: '{"IDC":"qr_owner"}' }, { status: 201 }),
      ),
    );

    await requester.client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });

    // Gate off: the public read exposes neither the owner's QR nor a start option.
    const gated = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(gated).toMatchObject({ live: false, attempt: null });
    expect(JSON.stringify(gated)).not.toContain("qr_owner");

    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");

    const open = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(open?.attempt?.qrString).toContain("qr_owner");
    expect(open?.unresolved).toBe(false);

    // The guest reuses the owner's attempt: one payable attempt for the obligation.
    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).resolves.toEqual({
      reused: true,
    });

    expect(await payments(t)).toHaveLength(1);
  });

  test("the receiving destination is recorded privately and never reaches the guest", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    const [payment] = await payments(t);
    const account = await t.run(async (ctx) => await ctx.db.query("bankAccounts").first());

    expect(payment?.bankAccountId).toBe(account?._id);
    expect(
      JSON.stringify(
        await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
      ),
    ).not.toMatch(new RegExp(`${account?._id}|bankAccount`));
  });

  test("a deadline that passes with an attempt out reads as unresolved, and a late webhook settles", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await expireOrder(t);

    const view = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(view).toMatchObject({ state: "expired", unresolved: true, attempt: null });
    expect(view?.confirmedCents).toBe(0);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "ya no está disponible",
    );

    expect((await qrPaid(t, 750)).body).toEqual({ ok: true, outcome: "processed" });

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
      confirmedCents: 75_000,
      unresolved: false,
    });
  });

  test("closing the Request with an attempt out reads as unresolved, and a late webhook settles", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await requester.client.mutation(api.orders.cancel, { orderId });

    const view = await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

    expect(view).toMatchObject({ state: "closed", unresolved: true, attempt: null });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "ya no está disponible",
    );

    await qrPaid(t, 750);

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "paid",
      confirmedCents: 75_000,
    });
  });

  test("the guest attempt state comes only from the provider, never from the page", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    // Refreshing in the stub never settles or advances anything by itself.
    await t.action(api.pey.actions.refreshGuestPayment, { publicId });

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      state: "open",
      confirmedCents: 0,
      attempt: { confirming: false },
    });
  });

  test("live collections stay gated until the pilot enables them", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);
    const fetchPey = vi.fn();

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubGlobal("fetch", fetchPey);

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      displayNow: Date.now(),
      publicId,
    });

    expect(checkout).toMatchObject({ live: false, mock: false });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "aún no están disponibles",
    );

    expect(fetchPey).not.toHaveBeenCalled();
    expect(await payments(t)).toHaveLength(0);
  });

  test("a missing Pey key is a misconfiguration, never an implicit mock for guests", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    vi.stubEnv("PEY_MODE", "");
    vi.stubEnv("PEY_API_KEY", "");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");

    expect(
      await t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId }),
    ).toMatchObject({
      live: false,
      mock: false,
    });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "aún no están disponibles",
    );
  });

  test("guest charge creation is rate limited per Request", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    }

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "Demasiados intentos",
    );
  });
});
