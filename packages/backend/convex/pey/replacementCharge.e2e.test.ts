import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { AuthedClient, BackendTest } from "../../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  setupMealBusiness,
} from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { UNRESOLVED_ATTEMPT_MESSAGE } from "../lib/guestCheckout";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

type PrivateOrder = { client: AuthedClient; orderId: Id<"orders">; publicId: string };

async function setupP2p(t: BackendTest): Promise<PrivateOrder> {
  const sender = await createUser(t, {
    subject: "auth_replacement_sender",
    name: "Sofía Morales",
    email: "sofia@gmail.com",
    handle: "sofia_m",
  });

  const receiver = await createUser(t, {
    subject: "auth_replacement_receiver",
    name: "Jorge Castro",
    email: "jorge@gmail.com",
    handle: "jorge_c",
  });

  await linkReceivingClabe(receiver.client, {
    clabe: "014180015826225719",
    holderName: "Jorge Castro",
  });

  const transfer = await sender.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@jorge_c",
    amountCents: 25_000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  return { client: sender.client, orderId: transfer.orderId, publicId: transfer.publicId };
}

async function setupBusinessOrder(t: BackendTest): Promise<PrivateOrder> {
  const { client } = await createUser(t, {
    subject: "auth_replacement_owner",
    name: "Rosa Ibarra",
    email: "rosa@fondarosa.mx",
    handle: "rosa_fonda",
  });

  const business = await setupMealBusiness(client, {
    name: "Fonda Rosa",
    handle: "fonda_rosa",
    clabe: "012180015826225713",
    menu: [{ name: "Pozole", priceCents: 9900 }],
  });

  const { orderId } = await client.mutation(api.orders.createBusinessOrder, {
    businessId: business.businessId,
    channel: "pos",
    items: [{ productId: business.products[0].productId, quantity: 1 }],
  });

  const publicId = await t.run(async (ctx) => (await ctx.db.get(orderId))?.publicId ?? "");

  return { client, orderId, publicId };
}

const charge = (order: PrivateOrder, expiresInMinutes?: number) =>
  order.client.action(api.pey.actions.createCodiCharge, {
    orderId: order.orderId,
    method: "qr",
    expiresInMinutes,
  });

const patchPayment = (t: BackendTest, id: Id<"payments">, fields: Partial<Doc<"payments">>) =>
  t.run(async (ctx) => await ctx.db.patch(id, fields));

const listPayments = (t: BackendTest) =>
  t.run(async (ctx) => await ctx.db.query("payments").collect());

/** Charges the Order, then leaves that Payment past its deadline with the given fields. */
async function lapsedCharge(t: BackendTest, order: PrivateOrder, fields: Partial<Doc<"payments">>) {
  const { paymentId } = await charge(order);
  await patchPayment(t, paymentId, { expiresAt: Date.now() - 60_000, ...fields });

  return paymentId;
}

async function readViews({ client, publicId }: PrivateOrder) {
  const order = await client.query(api.orders.getByPublicId, { publicId });
  const p2p = await client.query(api.p2p.getOrder, { publicId });

  return [order, p2p];
}

describe.each([
  { name: "P2P", setup: setupP2p },
  { name: "business", setup: setupBusinessOrder },
])("a private $name Order", ({ setup }) => {
  test("refuses a replacement while the lapsed Payment is processing", async () => {
    const t = createTestBackend();
    const order = await setup(t);
    const paymentId = await lapsedCharge(t, order, { status: "processing" });

    await expect(charge(order)).rejects.toThrow(UNRESOLVED_ATTEMPT_MESSAGE);

    for (const view of await readViews(order)) {
      expect(view).toMatchObject({
        canRenew: false,
        unresolvedPaymentId: paymentId,
        codi: { kind: "confirming", paymentId },
      });
    }

    // Once the Order's own deadline passes too, neither charging nor renewing may replace it.
    await t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { expiresAt: Date.now() - 1000 });
    });

    await expect(charge(order)).rejects.toThrow(UNRESOLVED_ATTEMPT_MESSAGE);
    await expect(charge(order, 60)).rejects.toThrow(UNRESOLVED_ATTEMPT_MESSAGE);

    for (const view of await readViews(order)) {
      expect(view).toMatchObject({ canRenew: false, codi: { kind: "confirming", paymentId } });
    }

    expect(await listPayments(t)).toHaveLength(1);
  });

  test("still reuses a processing Payment that has not lapsed", async () => {
    const t = createTestBackend();
    const order = await setup(t);
    const { paymentId } = await charge(order);
    await patchPayment(t, paymentId, { status: "processing" });

    expect(await charge(order)).toMatchObject({ paymentId, reused: true });
  });

  test("replaces a lapsed pending Payment", async () => {
    const t = createTestBackend();
    const order = await setup(t);
    await lapsedCharge(t, order, {});

    expect((await charge(order)).reused).toBe(false);
  });

  test("replaces a processing Payment that reconciliation handed to support", async () => {
    const t = createTestBackend();
    const order = await setup(t);
    await lapsedCharge(t, order, { status: "processing", reconciliationIssue: "retry_limit" });

    for (const view of await readViews(order)) {
      expect(view).toMatchObject({ unresolvedPaymentId: null, codi: { kind: "charge" } });
    }

    expect((await charge(order)).reused).toBe(false);
  });

  test("refuses a replacement when Pey starts processing a Payment already handed to support", async () => {
    const t = createTestBackend();
    const order = await setup(t);

    const paymentId = await lapsedCharge(t, order, {
      reconciliationAttempts: 6,
      reconciliationIssue: "retry_limit",
    });

    await t.mutation(internal.pey.mutations.applyProviderStatus, {
      paymentId,
      status: "processing",
    });

    await expect(charge(order)).rejects.toThrow(UNRESOLVED_ATTEMPT_MESSAGE);
  });

  test.each(["failed", "expired"] as const)(
    "replaces a processing Payment once Pey reports it %s",
    async (status) => {
      const t = createTestBackend();
      const order = await setup(t);
      const paymentId = await lapsedCharge(t, order, { status: "processing" });

      await t.mutation(internal.pey.mutations.applyProviderStatus, { paymentId, status });

      expect((await charge(order)).reused).toBe(false);
    },
  );

  test("keeps a processing legacy link instead of closing it to charge by CoDi", async () => {
    const t = createTestBackend();
    const order = await setup(t);
    const { paymentId } = await charge(order);

    await patchPayment(t, paymentId, {
      method: "payment_link",
      status: "processing",
      peyPaymentLinkId: "link_legacy",
      peyCodiId: undefined,
    });

    await expect(charge(order)).rejects.toThrow(UNRESOLVED_ATTEMPT_MESSAGE);

    expect(await listPayments(t)).toMatchObject([{ method: "payment_link", status: "processing" }]);
  });
});
