import { expect, test, vi } from "vitest";
import { createTestBackend, createUser, setupMealBusiness } from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import { merchantQr, readMerchantQr } from "../lib/merchantQr";
import { parsePeyWebhook } from "./webhook";

async function setup(assigned = false) {
  const t = createTestBackend();

  const user = (handle: string) =>
    createUser(t, { subject: handle, name: handle, email: handle + "@cozi.test", handle });

  const owner = await user("merchant");
  const buyer = await user("cliente");
  const other = await user("segundo");

  const shop = await setupMealBusiness(owner.client, {
    name: "Fonda Rosa",
    handle: "fonda_rosa",
    clabe: "012180015826225713",
    menu: [{ name: "Pozole", priceCents: 12_345, stock: 4 }],
  });

  const order = await owner.client.mutation(api.orders.createBusinessOrder, {
    businessId: shop.businessId,
    buyerHandle: assigned ? "cliente" : undefined,
    items: [{ productId: shop.products[0].productId, quantity: 1 }],
  });

  const token = await owner.client.mutation(api.orders.prepareMerchantQr, {
    orderId: order.orderId,
  });

  const args = { token, totalCents: 12_345, merchant: "Fonda Rosa", lastFour: "1234" };

  const verify = async () =>
    await t.run(async (ctx) => {
      for (const u of [buyer, other]) {
        await ctx.db.patch(u.userId, {
          phoneVerified: true,
          phone: u === buyer ? "+525511111234" : "+525522221234",
        });
      }
    });

  return { t, owner, buyer, other, order, token, args, verify };
}

test("a Cozi QR grants only an eligible buyer a minimal preview, without claiming or charging", async () => {
  const { t, owner, buyer, other, order, token, args, verify } = await setup(true);
  expect(readMerchantQr(merchantQr(token))).toBe(token);
  expect(readMerchantQr("https://example.com/" + token)).toBeNull();
  expect(readMerchantQr('{"IDC":"bank"}')).toBeNull();
  const preview = api.pey.queries.previewMerchantQr;
  expect(await t.query(preview, { token })).toBeNull();

  for (const u of [owner, other]) {
    expect(await u.client.query(preview, { token })).toBeNull();
  }

  await expect(
    other.client.mutation(api.orders.prepareMerchantQr, { orderId: order.orderId }),
  ).rejects.toThrow();
  await t.run((ctx) => ctx.db.patch(buyer.userId, { phoneVerified: false }));
  expect(await buyer.client.query(preview, { token })).toEqual({
    kind: "ready",
    merchant: args.merchant,
    totalCents: 12_345,
    lastFour: null,
  });
  await expect(buyer.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
  await verify();
  await expect(other.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
  await expect(
    buyer.client.action(api.pey.actions.payMerchantQr, { ...args, totalCents: 1 }),
  ).rejects.toThrow();
  expect(await t.run((ctx) => ctx.db.query("payments").collect())).toHaveLength(0);
});

test("competing walk-ins and repeat taps produce one push, with no replacement after a timeout", async () => {
  const { t, owner, buyer, other, order, token, args, verify } = await setup();
  await verify();
  expect(await buyer.client.query(api.pey.queries.previewMerchantQr, { token })).toMatchObject({
    lastFour: "1234",
  });
  expect((await t.run((ctx) => ctx.db.get(order.orderId)))?.buyerId).toBeUndefined();

  const results = await Promise.allSettled(
    [buyer, other, buyer].map((u) => u.client.action(api.pey.actions.payMerchantQr, args)),
  );

  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const claimed = await t.run((ctx) => ctx.db.get(order.orderId));
  const winner = claimed?.buyerId === buyer.userId ? buyer : other;
  expect(await winner.client.query(api.pey.queries.previewMerchantQr, { token })).toEqual({
    kind: "claimed",
    publicId: order.publicId,
  });
  const payments = await t.run((ctx) => ctx.db.query("payments").collect());
  expect(payments).toHaveLength(1);
  const payment = payments[0]!;
  expect(payment).toMatchObject({ method: "codi_push", amountCents: 12_345 });
  await t.mutation(internal.pey.mutations.applyProviderStatus, {
    paymentId: payment._id,
    status: "expired",
  });
  await expect(
    owner.client.action(api.pey.actions.createCodiCharge, { orderId: order.orderId, method: "qr" }),
  ).rejects.toThrow();
  await t.mutation(internal.pey.mutations.applyProviderStatus, {
    paymentId: payment._id,
    status: "succeeded",
    amountCents: 12_345,
  });
  expect((await t.run((ctx) => ctx.db.get(order.orderId)))?.status).toBe("paid");
});

test("sends only the verified national number and merchant amount to Pey, keeping ambiguous delivery locked", async () => {
  const { buyer, owner, order, args, verify } = await setup();
  await verify();

  const send = vi.fn(async (_url: string, _options?: RequestInit) =>
    Response.json({}, { status: 503 }),
  );

  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubGlobal("fetch", send);

  try {
    await expect(buyer.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
    await expect(buyer.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
    await expect(
      owner.client.action(api.pey.actions.createCodiCharge, {
        orderId: order.orderId,
        method: "qr",
      }),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toContain("/codi/pn");
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      phoneNumber: "5511111234",
      amount: 123.45,
      bankAccountId: expect.any(String),
    });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("a definitive Pey rejection allows only the same buyer to retry the scan", async () => {
  const { buyer, other, args, token, verify } = await setup();
  await verify();
  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubGlobal("fetch", async () => Response.json({}, { status: 400 }));

  try {
    await expect(buyer.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }

  expect(await other.client.query(api.pey.queries.previewMerchantQr, { token })).toBeNull();
  expect(await buyer.client.query(api.pey.queries.previewMerchantQr, { token })).toMatchObject({
    kind: "ready",
  });
  await buyer.client.action(api.pey.actions.payMerchantQr, args);
});

test("a seller issuing the bank QR invalidates a scanned preview", async () => {
  const { owner, buyer, order, token, args, verify } = await setup();
  await verify();
  await owner.client.action(api.pey.actions.createCodiCharge, {
    orderId: order.orderId,
    method: "qr",
  });
  expect(await buyer.client.query(api.pey.queries.previewMerchantQr, { token })).toBeNull();
  await expect(buyer.client.action(api.pey.actions.payMerchantQr, args)).rejects.toThrow();
});

test("tags live push charges with attemptId so bank-account refresh and codi.pn webhooks match exact attempts", async () => {
  const { t, buyer, order, args, verify } = await setup();
  await verify();

  const bankAccountId = await t.run(async (ctx) => {
    const account = (await ctx.db.query("bankAccounts").collect())[0]!;
    await ctx.db.patch(account._id, { peyBankAccountId: "01LIVEBANKACCOUNT" });

    return "01LIVEBANKACCOUNT";
  });

  let sentBody: unknown;
  let listItems: Array<Record<string, unknown>> = [];

  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      const path = new URL(url).pathname;

      if (path === "/codi/pn") {
        sentBody = JSON.parse(String(options?.body));

        // Pey's push response may omit `id`; Cozi still records the attempt cleanly.
        return Response.json({});
      }

      if (path === `/transaction/bank-account/${bankAccountId}`) {
        return Response.json({ items: listItems, nextToken: null });
      }

      return Response.json({}, { status: 404 });
    }),
  );

  try {
    await buyer.client.action(api.pey.actions.payMerchantQr, args);
    const payment = (await t.run((ctx) => ctx.db.query("payments").collect()))[0]!;
    expect(sentBody).toMatchObject({
      externalMetadata: { reference: payment.attemptId, orderId: order.publicId },
    });

    // An unrelated paid transaction for the same amount must not settle this attempt.
    listItems = [
      {
        transactionId: "01OTHER_TX",
        amount: 123.45,
        datePaid: 1_790_724_758,
        metadata: { externalMetadata: { reference: "other-attempt", orderId: "other-order" } },
      },
    ];
    await expect(
      buyer.client.action(api.pey.actions.refreshPayment, { paymentId: payment._id }),
    ).resolves.toEqual({ status: "pending" });

    // A matching transaction on the receiving bank account settles the push attempt.
    listItems = [
      ...listItems,
      {
        transactionId: "01MATCHING_TX",
        amount: 123.45,
        datePaid: 1_790_724_758,
        metadata: {
          externalMetadata: { reference: payment.attemptId, orderId: order.publicId },
        },
      },
    ];
    await expect(
      buyer.client.action(api.pey.actions.refreshPayment, { paymentId: payment._id }),
    ).resolves.toEqual({ status: "succeeded" });
    expect((await t.run((ctx) => ctx.db.get(order.orderId)))?.status).toBe("paid");

    // A codi.pn.payment_received webhook carrying only externalMetadata + new transactionId parses & deduplicates cleanly.
    const parsed = parsePeyWebhook(
      {
        type: "codi.pn.payment_received",
        amount: 123.45,
        datePaid: 1_790_724_758,
        transactionId: "01MATCHING_TX",
        metadata: {
          externalMetadata: { reference: payment.attemptId, orderId: order.publicId },
        },
      },
      "hash_pn_1",
      "wh_pn_1",
    );

    expect(parsed.references).toContain(payment.attemptId);

    const webhookResult = await t.mutation(internal.pey.mutations.ingestWebhookEvent, {
      eventId: parsed.eventId,
      type: parsed.type,
      payloadHash: "hash_pn_1",
      references: parsed.references,
      transactionId: parsed.transactionId ?? undefined,
      status: parsed.status ?? undefined,
      amountCents: parsed.amountCents ?? undefined,
      paidAt: parsed.paidAt ?? undefined,
      currency: parsed.currency ?? undefined,
    });

    expect(webhookResult.outcome).toBe("processed");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("prepareMerchantQr rejects paused businesses and accounts that cannot receive", async () => {
  const { t, owner, order } = await setup();

  await t.run(async (ctx) => {
    const stored = await ctx.db.get(order.orderId);
    await ctx.db.patch(stored!.businessId!, { status: "paused" });
  });

  await expect(
    owner.client.mutation(api.orders.prepareMerchantQr, { orderId: order.orderId }),
  ).rejects.toThrow("El negocio no está aceptando pedidos");

  await t.run(async (ctx) => {
    const stored = await ctx.db.get(order.orderId);
    await ctx.db.patch(stored!.businessId!, { status: "active" });
    const account = (await ctx.db.query("bankAccounts").collect())[0]!;
    await ctx.db.patch(account._id, { status: "pending" });
  });

  await expect(
    owner.client.mutation(api.orders.prepareMerchantQr, { orderId: order.orderId }),
  ).rejects.toThrow("Configura una cuenta bancaria verificada para recibir pagos");
});
