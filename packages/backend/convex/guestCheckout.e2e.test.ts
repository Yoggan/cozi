import { afterEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setupRequest(t: BackendTest, options: { account?: boolean; payer?: string } = {}) {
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

describe("guest checkout for an unassigned Request", () => {
  test("a guest reads the summary without signing in and opening it creates no attempt", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(checkout).toEqual({
      publicId,
      requester: { name: "Mariana López", handle: "mariana" },
      note: "Cena del viernes",
      totalCents: 75_000,
      confirmedCents: 0,
      outstandingCents: 75_000,
      state: "open",
      live: true,
      unresolved: false,
      reference: `Cozi P2P · ${publicId.slice(0, 8).toUpperCase()}`,
      attempt: null,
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

    await expect(t.query(api.guestCheckout.getCheckout, { publicId })).resolves.toBeNull();
    await expect(t.query(api.guestCheckout.getCheckout, { publicId: "nope" })).resolves.toBeNull();

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "No encontramos este cobro",
    );
  });

  test("a requester without a verified receiving account cannot collect", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t, { account: false });

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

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

    const waiting = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(waiting?.state).toBe("open");
    expect(waiting?.confirmedCents).toBe(0);
    expect(waiting?.attempt).toMatchObject({ confirming: false });
    expect(waiting?.attempt?.qrString).toContain("stub");

    // Nothing private reaches the guest: no phone, provider ids or payment ids.
    expect(JSON.stringify(waiting)).not.toMatch(/peyReference|paymentId|phone|clabe/i);

    const settled = await qrPaid(t, 750);

    expect(settled.body).toEqual({ ok: true, outcome: "processed" });

    const paid = await t.query(api.guestCheckout.getCheckout, { publicId });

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

    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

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
    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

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

  test("a replacement is allowed only after the provider itself closes the attempt", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await lapseQr(t, 60 * 60_000);
    goLive({ id: "qr_live_2", qrString: '{"IDC":"qr_live_2"}' });

    const [first] = await payments(t);

    // A signed provider event reporting the QR closed is the evidence a replacement needs.
    const closed = await sendSignedPeyWebhook(t, {
      type: "codi.qr.expired",
      data: { codiQrId: first?.peyCodiId ?? "", status: "expired" },
    });

    expect(closed.body).toMatchObject({ ok: true });

    const replacement = await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    expect(replacement.reused).toBe(false);
    expect(await payments(t)).toHaveLength(2);
  });

  test("an owner push for the same Request is never shown to a guest as a QR", async () => {
    const t = createTestBackend();
    const { requester, publicId, orderId } = await setupRequest(t);

    await requester.client.action(api.pey.actions.createCodiCharge, {
      orderId,
      method: "push",
      payerPhone: "6621234567",
    });

    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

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

    expect(await t.query(api.guestCheckout.getCheckout, { publicId })).toMatchObject({
      unresolved: true,
      attempt: null,
    });
    expect(await payments(t)).toHaveLength(1);
  });

  test("a definitive Pey rejection of an owner push frees the Request for the guest", async () => {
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

    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(view?.unresolved).toBe(false);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).resolves.toEqual({
      reused: false,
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
    const gated = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(gated).toMatchObject({ live: false, attempt: null });
    expect(JSON.stringify(gated)).not.toContain("qr_owner");

    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");

    const open = await t.query(api.guestCheckout.getCheckout, { publicId });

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
    expect(JSON.stringify(await t.query(api.guestCheckout.getCheckout, { publicId }))).not.toMatch(
      new RegExp(`${account?._id}|bankAccount`),
    );
  });

  test("a deadline that passes with an attempt out reads as unresolved, and a late webhook settles", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
    await expireOrder(t);

    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(view).toMatchObject({ state: "expired", unresolved: true, attempt: null });
    expect(view?.confirmedCents).toBe(0);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "ya no está disponible",
    );

    expect((await qrPaid(t, 750)).body).toEqual({ ok: true, outcome: "processed" });

    expect(await t.query(api.guestCheckout.getCheckout, { publicId })).toMatchObject({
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

    const view = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(view).toMatchObject({ state: "closed", unresolved: true, attempt: null });

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "ya no está disponible",
    );

    await qrPaid(t, 750);

    expect(await t.query(api.guestCheckout.getCheckout, { publicId })).toMatchObject({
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

    expect(await t.query(api.guestCheckout.getCheckout, { publicId })).toMatchObject({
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

    const checkout = await t.query(api.guestCheckout.getCheckout, { publicId });

    expect(checkout?.live).toBe(false);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "aún no están disponibles",
    );

    expect(fetchPey).not.toHaveBeenCalled();
    expect(await payments(t)).toHaveLength(0);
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
