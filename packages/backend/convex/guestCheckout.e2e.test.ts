import { afterEach, describe, expect, test, vi } from "vitest";

import type { BackendTest } from "../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api } from "./_generated/api";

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

  test("an old QR is only replaced once the provider closes it", async () => {
    const t = createTestBackend();
    const { publicId } = await setupRequest(t);

    await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    const lapse = async (msAgo: number) =>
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

    // The provider still reports it open: no second charge may be issued.
    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ items: [] })),
    );

    await lapse(30_000);

    await expect(t.action(api.pey.actions.createGuestCodiCharge, { publicId })).rejects.toThrow(
      "Estamos confirmando tu pago anterior",
    );

    expect(await payments(t)).toHaveLength(1);

    // Once the provider-backed expiry passes the grace window, a replacement is allowed.
    await lapse(10 * 60_000);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ id: "qr_live_2", qrString: '{"IDC":"qr_live_2"}' }, { status: 201 })
          : Response.json({ items: [] }),
      ),
    );

    const replacement = await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

    expect(replacement.reused).toBe(false);
    expect(await payments(t)).toHaveLength(2);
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
