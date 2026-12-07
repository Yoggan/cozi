import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { api } from "./_generated/api";
import { TEST_VERIFICATION_CODE } from "./lib/requestSplit";

beforeEach(() => {
  vi.stubEnv("PEY_MODE", "mock");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test.each([
  { groupSize: 2, guestShareCents: 60_000 },
  { groupSize: 4, guestShareCents: 30_000 },
])(
  "the original payer can share one reimbursement link for $groupSize people and track settlement",
  async ({ groupSize, guestShareCents }) => {
    const t = createTestBackend();

    const payer = await createUser(t, {
      subject: "reimbursement_payer",
      name: "Ana",
      email: "ana@example.com",
      handle: "ana",
    });

    const recipient = await createUser(t, {
      subject: "reimbursement_recipient",
      name: "Luis",
      email: "luis@example.com",
      handle: "luis",
    });

    const source = await recipient.client.mutation(api.p2p.createRequest, {
      payerHandle: "ana",
      amountCents: 120_001,
      note: "Private source note",
    });

    const args = { sourceOrderId: source.orderId, groupSize };
    const guestCount = groupSize - 1;

    await expect(payer.client.mutation(api.splits.createSharedForOrder, args)).rejects.toThrow(
      "después del pago",
    );
    await t.run((ctx) => ctx.db.patch(source.orderId, { status: "paid" }));
    await expect(recipient.client.mutation(api.splits.createSharedForOrder, args)).rejects.toThrow(
      "Solo quien pagó",
    );
    await expect(payer.client.mutation(api.splits.createSharedForOrder, args)).rejects.toThrow(
      "cuenta verificada",
    );
    await linkReceivingClabe(payer.client, { clabe: "012180015826225713", holderName: "Ana" });

    vi.stubEnv("PEY_MODE", "live");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("COZI_GUEST_CHECKOUT_LIVE", "true");
    await expect(payer.client.mutation(api.splits.createSharedForOrder, args)).rejects.toThrow(
      "La verificación de celular aún no está disponible",
    );
    vi.stubEnv("PEY_MODE", "mock");

    const [first, retry] = await Promise.all([
      payer.client.mutation(api.splits.createSharedForOrder, args),
      payer.client.mutation(api.splits.createSharedForOrder, args),
    ]);

    expect(retry).toEqual(first);
    const { publicId } = first;

    const checkout = await t.query(api.guestCheckout.getCheckout, {
      publicId,
      displayNow: Date.now(),
    });

    expect(checkout).toMatchObject({
      requester: { handle: "ana" },
      totalCents: guestShareCents * guestCount,
      split: {
        groupSize: guestCount,
        amounts: [{ amountCents: guestShareCents, available: guestCount }],
      },
    });
    expect(JSON.stringify(checkout)).not.toContain("Private source note");
    expect(JSON.stringify(checkout)).not.toContain(source.publicId);

    await expect(
      payer.client.mutation(api.splits.createForOrder, {
        sourceOrderId: source.orderId,
        mode: "equal",
        participants: [{ handle: "luis" }],
      }),
    ).rejects.toThrow("división con enlace");

    const claim = await t.action(api.requestSplit.verifyAndClaim, {
      publicId,
      phone: "6441234567",
      code: TEST_VERIFICATION_CODE,
      amountCents: guestShareCents,
    });

    if (claim.status !== "claimed") {
      throw new Error("Expected to claim one reimbursement share");
    }

    const session = { publicId, sessionToken: claim.sessionToken };
    await t.action(api.pey.actions.createGuestShareCharge, session);
    const payment = await t.run((ctx) => ctx.db.query("payments").first());
    await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: { codiQrId: payment?.peyCodiId ?? "", amount: guestShareCents / 100, currency: "MXN" },
    });

    const progressArgs = { sourceOrderId: source.orderId, displayNow: Date.now() };
    await expect(
      payer.client.query(api.splits.getSharedForOrder, progressArgs),
    ).resolves.toMatchObject({
      guestPaymentsAvailable: true,
      split: {
        publicId,
        guestCount,
        confirmedCount: 1,
        confirmedCents: guestShareCents,
        payerShareCents: guestShareCents + 1,
      },
    });
    await expect(
      recipient.client.query(api.splits.getSharedForOrder, progressArgs),
    ).resolves.toBeNull();
  },
);

test.each([
  { label: "cancelled", kill: { status: "cancelled" as const } },
  { label: "expired", kill: { expiresAt: 1 } },
])(
  "$label shared link with no money collected is replaced instead of returned forever",
  async ({ kill }) => {
    const t = createTestBackend();

    const payer = await createUser(t, {
      subject: "dead_link_payer",
      name: "Ana",
      email: "ana.dead@example.com",
      handle: "anadead",
    });

    const recipient = await createUser(t, {
      subject: "dead_link_recipient",
      name: "Luis",
      email: "luis.dead@example.com",
      handle: "luisdead",
    });

    const source = await recipient.client.mutation(api.p2p.createRequest, {
      payerHandle: "anadead",
      amountCents: 120_000,
    });

    await t.run((ctx) => ctx.db.patch(source.orderId, { status: "paid" }));
    await linkReceivingClabe(payer.client, { clabe: "012180015826225713", holderName: "Ana" });

    const args = { sourceOrderId: source.orderId, groupSize: 2 };
    const dead = await payer.client.mutation(api.splits.createSharedForOrder, args);

    const parent = await t.run((ctx) =>
      ctx.db
        .query("orders")
        .withIndex("by_public_id", (q) => q.eq("publicId", dead.publicId))
        .unique(),
    );

    if (!parent) {
      throw new Error("Expected the shared Request to exist");
    }

    await t.run((ctx) => ctx.db.patch(parent._id, kill));

    const fresh = await payer.client.mutation(api.splits.createSharedForOrder, args);

    expect(fresh.publicId).not.toBe(dead.publicId);
    await expect(payer.client.mutation(api.splits.createSharedForOrder, args)).resolves.toEqual(
      fresh,
    );
    await expect(
      t.query(api.guestCheckout.getCheckout, {
        publicId: fresh.publicId,
        displayNow: Date.now(),
      }),
    ).resolves.toMatchObject({
      totalCents: 60_000,
      split: { groupSize: 1, amounts: [{ amountCents: 60_000, available: 1 }] },
    });
  },
);
