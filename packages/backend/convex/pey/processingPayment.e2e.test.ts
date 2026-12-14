import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { BackendTest } from "../../test-utils/harness";
import { createTestBackend, createUser, linkReceivingClabe } from "../../test-utils/harness";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { TEST_VERIFICATION_CODE } from "../lib/requestSplit";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function setupRequest(t: BackendTest, payerHandle?: string) {
  const { client } = await createUser(t, {
    subject: "auth_processing_requester",
    name: "Mariana López",
    email: "mariana@gmail.com",
    handle: "mariana",
  });

  await linkReceivingClabe(client, { clabe: "012180015826225713", holderName: "Mariana López" });

  const request = await client.mutation(api.p2p.createRequest, {
    amountCents: 75_000,
    payerHandle,
  });

  return { client, ...request };
}

/** The bank reported the only payment as under way, before settling it. */
async function markProcessing(t: BackendTest) {
  return await t.run(async (ctx) => {
    const payment = await ctx.db.query("payments").first();

    if (!payment) {
      throw new Error("payment not found");
    }

    await ctx.db.patch(payment._id, { status: "processing" });

    return payment._id;
  });
}

const view = (t: BackendTest, publicId: string) =>
  t.query(api.guestCheckout.getCheckout, { displayNow: Date.now(), publicId });

test("a private Order tells both sides its payment is processing", async () => {
  const t = createTestBackend();

  const payer = await createUser(t, {
    subject: "auth_processing_payer",
    name: "Sofía Morales",
    email: "sofia@gmail.com",
    handle: "sofia_m",
  });

  const { client, orderId, publicId } = await setupRequest(t, "@sofia_m");

  await client.action(api.pey.actions.createCodiCharge, { orderId, method: "qr" });
  const paymentId = await markProcessing(t);

  for (const side of [client, payer.client]) {
    const order = await side.query(api.orders.getByPublicId, { publicId });

    expect(order?.codi).toMatchObject({ kind: "active", processing: true, paymentId });
  }
});

test("a cancelled public Request keeps confirming a payment that may still settle", async () => {
  const t = createTestBackend();
  const { client, orderId, publicId } = await setupRequest(t);

  await client.mutation(api.p2p.enablePublicCheckout, { orderId });
  await t.action(api.pey.actions.createGuestCodiCharge, { publicId });
  await client.mutation(api.orders.cancel, { orderId });

  const order = await client.query(api.orders.getByPublicId, { publicId });
  const p2p = await client.query(api.p2p.getOrder, { publicId });
  const paymentId = await t.run(async (ctx) => (await ctx.db.query("payments").first())?._id);

  expect(order).toMatchObject({ status: "cancelled", codi: { kind: "confirming", paymentId } });
  expect(p2p?.codi).toEqual(order?.codi);
});

test("a cancelled Request with no payment out stays closed", async () => {
  const t = createTestBackend();
  const { client, orderId, publicId } = await setupRequest(t);

  await client.mutation(api.p2p.enablePublicCheckout, { orderId });
  await client.mutation(api.orders.cancel, { orderId });

  expect((await client.query(api.orders.getByPublicId, { publicId }))?.codi).toEqual({
    kind: "closed",
  });
});

test("a guest's processing payment is never payable, even before Pey's reference is stored", async () => {
  const t = createTestBackend();
  const { client, orderId, publicId } = await setupRequest(t);

  await client.mutation(api.p2p.enablePublicCheckout, { orderId });
  await t.action(api.pey.actions.createGuestCodiCharge, { publicId });

  const paymentId: Id<"payments"> = await markProcessing(t);

  const waiting = {
    state: "open",
    attempt: null,
    push: null,
    unresolved: true,
    unresolvedMethod: "codi_qr",
  };

  expect(await view(t, publicId)).toMatchObject(waiting);

  await t.run(async (ctx) => {
    await ctx.db.patch(paymentId, {
      peyReference: undefined,
      createdAt: Date.now() - 60 * 60_000,
      expiresAt: Date.now() + 60 * 60_000,
    });
  });

  expect(await view(t, publicId)).toMatchObject(waiting);
});

test("a guest's processing Share is never payable", async () => {
  const t = createTestBackend();
  const { client, orderId, publicId } = await setupRequest(t);

  await client.mutation(api.requestSplit.configureEqualSplit, { orderId, groupSize: 3 });

  const claim = await t.action(api.requestSplit.verifyAndClaim, {
    publicId,
    phone: "6441234567",
    code: TEST_VERIFICATION_CODE,
    amountCents: 25_000,
  });

  if (claim.status === "unavailable") {
    throw new Error("expected a claim");
  }

  const session = { publicId, sessionToken: claim.sessionToken };

  await t.action(api.pey.actions.createGuestShareCharge, session);
  await markProcessing(t);

  expect(
    await t.query(api.requestSplit.getShare, { ...session, displayNow: Date.now() }),
  ).toMatchObject({ state: "open", attempt: null, push: null, unresolved: true });
});
