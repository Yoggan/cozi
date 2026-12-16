import { describe, expect, test, vi } from "vitest";

import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../test-utils/harness";
import { clabeFingerprint } from "./lib/clabeOwnership";
import { api, internal } from "./_generated/api";

describe("E2E: P2P transfers, requests, and bank account activation webhooks", () => {
  test("test sends stay private to both parties and never issue a payable order", async () => {
    const t = createTestBackend();

    const user = (handle: string) =>
      createUser(t, { subject: handle, name: handle, email: handle + "@example.com", handle });

    const sender = await user("test_sender");
    const receiver = await user("test_receiver");
    const stranger = await user("test_stranger");
    const send = { recipientHandle: receiver.handle, amountCents: 2300 };
    const old = await sender.client.mutation(api.p2p.createTransfer, send);

    if (old.simulated) {
      throw new Error("Expected a real order");
    }

    await linkReceivingClabe(receiver.client, {
      clabe: "012180015826225713",
      holderName: "Ramón Orraca Lascurain",
    });
    await expect(
      sender.client.action(api.pey.actions.createCodiCharge, {
        method: "qr",
        orderId: old.orderId,
      }),
    ).rejects.toThrow("destino es de prueba");
    const result = await sender.client.mutation(api.p2p.createTransfer, send);
    expect(result).toEqual({ simulated: true, amountCents: 2300 });
    const args = { paginationOpts: { cursor: null, numItems: 10 } };

    for (const [viewer, incoming, handle] of [
      [sender, false, receiver.handle],
      [receiver, true, sender.handle],
    ] as const) {
      const history = await viewer.client.query(api.p2p.listTestTransfers, args);
      expect(history.page).toMatchObject([{ incoming, handle, amountCents: 2300 }]);
    }

    expect((await stranger.client.query(api.p2p.listTestTransfers, args)).page).toEqual([]);
    await expect(t.query(api.p2p.listTestTransfers, args)).rejects.toThrow("Inicia sesión");
    await t.run(async (ctx) => {
      expect(await ctx.db.query("orders").collect()).toHaveLength(1);
      expect(await ctx.db.query("payments").collect()).toHaveLength(0);
      const account = await ctx.db.query("bankAccounts").unique();

      if (!account) {
        throw new Error("Missing account");
      }

      await ctx.db.patch(account._id, { clabeFingerprint: undefined });
    });
    await expect(sender.client.mutation(api.p2p.createTransfer, send)).rejects.toThrow(
      "verificar la cuenta",
    );
    await t.run(async (ctx) => {
      const account = await ctx.db.query("bankAccounts").unique();

      if (!account) {
        throw new Error("Missing account");
      }

      await ctx.db.patch(account._id, {
        clabeFingerprint: await clabeFingerprint("014180015826225713"),
      });
    });
    expect((await sender.client.mutation(api.p2p.createTransfer, send)).simulated).toBe(false);
  });

  test("one-cent sends require the test opt-in and settle for exactly one cent", async () => {
    const t = createTestBackend();

    const sender = await createUser(t, {
      subject: "cent_sender",
      name: "Test Sender",
      email: "sender@example.com",
      handle: "cent_sender",
    });

    const receiver = await createUser(t, {
      subject: "cent_receiver",
      name: "Test Recipient",
      email: "receiver@example.com",
      handle: "cent_receiver",
    });

    await linkReceivingClabe(receiver.client, {
      clabe: "014180015826225719",
      holderName: "Ramón Orraca Lascurain",
    });

    const send = { recipientHandle: receiver.handle, amountCents: 1 };

    try {
      vi.stubEnv("COZI_ONE_CENT_TEST_PAIR", undefined);
      await expect(sender.client.mutation(api.p2p.createTransfer, send)).rejects.toThrow("$10 MXN");
      vi.stubEnv("COZI_ONE_CENT_TEST_PAIR", `cent_sender:${receiver.userId}`);
      await expect(
        receiver.client.mutation(api.p2p.createTransfer, {
          recipientHandle: sender.handle,
          amountCents: 1,
        }),
      ).rejects.toThrow("$10 MXN");
      expect(
        await sender.client.query(api.users.findByHandle, { handle: receiver.handle }),
      ).toMatchObject({ sendMinimumCents: 1 });
      await expect(
        receiver.client.mutation(api.p2p.createRequest, { amountCents: 1 }),
      ).rejects.toThrow("$10 MXN");
      await expect(
        sender.client.mutation(api.p2p.createTransfer, { ...send, amountCents: 0 }),
      ).rejects.toThrow("$0.01 MXN");

      const transfer = await sender.client.mutation(api.p2p.createTransfer, send);

      if (transfer.simulated) {
        throw new Error("Expected a real order");
      }

      await sender.client.action(api.pey.actions.createCodiCharge, {
        method: "qr",
        orderId: transfer.orderId,
      });

      const order = await sender.client.query(api.orders.getByPublicId, {
        publicId: transfer.publicId,
      });

      expect(order).toMatchObject({
        totalCents: 1,
        payment: { peyReference: expect.any(String) },
      });

      const webhook = await sendSignedPeyWebhook(t, {
        type: "codi.qr.payment_received",
        data: {
          codiQrId: order?.payment?.peyReference,
          amount: 0.01,
          currency: "MXN",
        },
      });

      expect(webhook.body).toEqual({ ok: true, outcome: "processed" });
      expect(
        await receiver.client.query(api.p2p.getOrder, { publicId: transfer.publicId }),
      ).toMatchObject({ status: "paid", amountCents: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("handle lookup reports who can receive a transfer", async () => {
    const t = createTestBackend();

    const viewer = await createUser(t, {
      subject: "lookup_viewer",
      name: "Test Viewer",
      email: "viewer@example.com",
      handle: "lookup_viewer",
    });

    const eligible = await createUser(t, {
      subject: "lookup_eligible",
      name: "Test Eligible",
      email: "eligible@example.com",
      handle: "lookup_eligible",
    });

    await createUser(t, {
      subject: "lookup_unlinked",
      name: "Test Unlinked",
      email: "unlinked@example.com",
      handle: "lookup_unlinked",
    });

    // Each user needs their own CLABE: one account can't belong to two people.
    for (const [{ client }, clabe] of [
      [viewer, "012180015826225713"],
      [eligible, "014180015826225719"],
    ] as const) {
      await linkReceivingClabe(client, { clabe, holderName: "Ramón Orraca Lascurain" });
    }

    const lookup = (handle: string) => viewer.client.query(api.users.findByHandle, { handle });

    expect(await lookup("lookup_eligible")).toMatchObject({
      displayName: "Test Eligible",
      isSelf: false,
      canReceive: true,
    });
    expect(await lookup("lookup_unlinked")).toMatchObject({
      displayName: "Test Unlinked",
      isSelf: false,
      canReceive: false,
    });
    // The viewer's own account can receive, so only isSelf rules it out.
    expect(await lookup("lookup_viewer")).toMatchObject({ isSelf: true, canReceive: true });
    expect(await lookup("lookup_unknown")).toBeNull();
  });

  test("transfers and requests accept $10 to $20,000 and refuse a centavo beyond", async () => {
    const t = createTestBackend();

    const requester = await createUser(t, {
      subject: "limits_requester",
      name: "Test Requester",
      email: "requester@example.com",
      handle: "limits_requester",
    });

    const recipient = await createUser(t, {
      subject: "limits_recipient",
      name: "Test Recipient",
      email: "recipient@example.com",
      handle: "limits_recipient",
    });

    const actions = [
      (amountCents: number) =>
        requester.client.mutation(api.p2p.createTransfer, {
          recipientHandle: recipient.handle,
          amountCents,
        }),
      (amountCents: number) => requester.client.mutation(api.p2p.createRequest, { amountCents }),
    ];

    for (const create of actions) {
      await expect(create(999)).rejects.toThrow("El monto mínimo es de $10 MXN");
      expect(await create(1000)).toMatchObject({ amountCents: 1000 });
      expect(await create(2_000_000)).toMatchObject({ amountCents: 2_000_000 });
      await expect(create(2_000_001)).rejects.toThrow("El monto máximo es de $20,000 MXN");
    }
  });

  test("P2P transfer (Enviar) settles end-to-end via signed CoDi webhook after bank account activation webhook", async () => {
    const t = createTestBackend();

    const sender = await createUser(t, {
      subject: "auth_p2p_sender",
      name: "Sofía Morales",
      email: "sofia@gmail.com",
      handle: "sofia_m",
    });

    const receiver = await createUser(t, {
      subject: "auth_p2p_receiver",
      name: "Jorge Castro",
      email: "jorge@gmail.com",
      handle: "jorge_c",
    });

    // Guardamos una cuenta inicialmente en estado PENDING (como ocurre en producción con Banxico).
    await t.mutation(internal.pey.mutations.saveBankAccount, {
      userId: receiver.userId,
      peyBankAccountId: "ba_live_pending_123",
      accountType: "clabe",
      accountNumberMasked: "•••• 5719",
      holderName: "Jorge Castro",
      institution: "BBVA",
      status: "pending",
      providerStatus: "PENDING",
      setDefault: true,
    });

    const transfer = await sender.client.mutation(api.p2p.createTransfer, {
      recipientHandle: "@jorge_c",
      amountCents: 25_000,
      note: "Boleto de cine",
    });

    if (transfer.simulated) {
      throw new Error("Expected a real order");
    }

    // Mientras la cuenta está PENDING, no se puede iniciar el cobro.
    await expect(
      sender.client.action(api.pey.actions.createCodiCharge, {
        orderId: transfer.orderId,
        method: "qr",
      }),
    ).rejects.toThrow("Esa persona aún no puede recibir pagos");

    // Pey manda el webhook `bank.account.updated` con `codiStatus: "ACTIVE"`.
    const bankWebhook = await sendSignedPeyWebhook(t, {
      type: "bank.account.updated",
      data: {
        id: "ba_live_pending_123",
        codiStatus: "ACTIVE",
      },
    });

    expect(bankWebhook.status).toBe(200);
    expect(bankWebhook.body).toEqual({ ok: true, outcome: "bank_account_updated" });

    // Ahora sí se puede cobrar y liquidar la transferencia P2P.
    const charge = await sender.client.action(api.pey.actions.createCodiCharge, {
      orderId: transfer.orderId,
      method: "qr",
    });

    expect(charge.status).toBe("pending");

    // El primer cobro de un envío le fija 30 minutos de vigencia.
    const deadline = await t.run(async (ctx) => (await ctx.db.get(transfer.orderId))?.expiresAt);
    expect(deadline).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 30 * 60_000);

    const orderBefore = await sender.client.query(api.orders.getByPublicId, {
      publicId: transfer.publicId,
    });

    const paymentWebhook = await sendSignedPeyWebhook(t, {
      type: "codi.qr.payment_received",
      data: {
        codiQrId: orderBefore?.payment?.peyReference ?? "",
        amount: 250,
        currency: "MXN",
      },
    });

    expect(paymentWebhook.status).toBe(200);
    expect(paymentWebhook.body).toEqual({ ok: true, outcome: "processed" });

    const receiverView = await receiver.client.query(api.p2p.getOrder, {
      publicId: transfer.publicId,
    });

    expect(receiverView?.status).toBe("paid");
    expect(receiverView?.direction).toBe("in");
    expect(receiverView?.counterpartHandle).toBe("sofia_m");
  });

  test("a pending legacy payment link is closed so the order can be charged by CoDi", async () => {
    const t = createTestBackend();

    const sender = await createUser(t, {
      subject: "auth_legacy_sender",
      name: "Sofía Morales",
      email: "sofia@gmail.com",
      handle: "sofia_m",
    });

    const receiver = await createUser(t, {
      subject: "auth_legacy_receiver",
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
      note: "Boleto de cine",
    });

    if (transfer.simulated) {
      throw new Error("Expected a real order");
    }

    const legacyId = await t.run(async (ctx) => {
      const now = Date.now();

      const paymentId = await ctx.db.insert("payments", {
        orderId: transfer.orderId,
        attemptId: "legacy_link",
        method: "payment_link",
        status: "pending",
        amountCents: 25_000,
        currency: "MXN",
        peyReference: "link_legacy",
        peyPaymentLinkId: "link_legacy",
        createdAt: now,
        updatedAt: now,
      });

      await ctx.db.patch(transfer.orderId, { status: "awaiting_payment", paymentId });

      return paymentId;
    });

    const charge = await sender.client.action(api.pey.actions.createCodiCharge, {
      orderId: transfer.orderId,
      method: "qr",
    });

    expect(charge.reused).toBe(false);
    expect(charge.method).toBe("codi_qr");
    expect(await t.run(async (ctx) => (await ctx.db.get(legacyId))?.status)).toBe("expired");
  });

  test("an expired request can only be reopened by renewing it", async () => {
    const t = createTestBackend();

    const requester = await createUser(t, {
      subject: "auth_expired_request",
      name: "María Ponce",
      email: "maria@gmail.com",
      handle: "maria_p",
    });

    await linkReceivingClabe(requester.client, {
      clabe: "012180015826225713",
      holderName: "Maria Ponce",
    });

    const request = await requester.client.mutation(api.p2p.createRequest, { amountCents: 2500 });
    await t.run(async (ctx) => {
      await ctx.db.patch(request.orderId, { expiresAt: Date.now() - 1000 });
    });

    await expect(
      requester.client.action(api.pey.actions.createCodiCharge, {
        orderId: request.orderId,
        method: "qr",
      }),
    ).rejects.toThrow("Este cobro venció");

    await requester.client.action(api.pey.actions.createCodiCharge, {
      orderId: request.orderId,
      method: "qr",
      expiresInMinutes: 1440,
    });

    const renewed = await requester.client.query(api.orders.getByPublicId, {
      publicId: request.publicId,
    });

    expect(renewed?.status).toBe("awaiting_payment");
    expect(renewed?.expiresAt).toBeGreaterThan(Date.now());
  });

  test("P2P request (Cobrar) settles via CoDi push webhook", async () => {
    const t = createTestBackend();

    const requester = await createUser(t, {
      subject: "auth_p2p_req",
      name: "Lucía Vega",
      email: "lucia@gmail.com",
      handle: "lucia_v",
    });

    const payer = await createUser(t, {
      subject: "auth_p2p_payer",
      name: "Mateo Cruz",
      email: "mateo@gmail.com",
      handle: "mateo_c",
    });

    await linkReceivingClabe(requester.client, {
      clabe: "012180015826225713",
      holderName: "Lucia Vega",
    });

    const request = await requester.client.mutation(api.p2p.createRequest, {
      payerHandle: "mateo_c",
      amountCents: 15_000,
      note: "Uber al aeropuerto",
      expiresInMinutes: 120,
    });

    const initialOrder = await requester.client.query(api.orders.getByPublicId, {
      publicId: request.publicId,
    });

    await payer.client.action(api.pey.actions.createCodiCharge, {
      orderId: request.orderId,
      method: "push",
      payerPhone: "5512345678",
    });

    const pending = await payer.client.query(api.orders.getByPublicId, {
      publicId: request.publicId,
    });

    expect(pending?.expiresAt).toBe(initialOrder?.expiresAt);
    expect(pending?.counterpart.handle).toBe("lucia_v");

    const webhook = await sendSignedPeyWebhook(t, {
      type: "codi.pn.payment_received",
      data: {
        codiId: pending?.payment?.peyReference ?? "",
        amount: 150,
        currency: "MXN",
      },
    });

    expect(webhook.status).toBe(200);
    expect(webhook.body).toEqual({ ok: true, outcome: "processed" });

    const paid = await payer.client.query(api.p2p.getOrder, {
      publicId: request.publicId,
    });

    expect(paid?.status).toBe("paid");
    expect(paid?.direction).toBe("out");
  });
});
