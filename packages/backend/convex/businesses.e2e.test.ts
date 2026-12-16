import { describe, expect, test, vi } from "vitest";

import {
  confirmSecurityCode,
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
  setupMealBusiness,
} from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

describe("E2E: Business receiving accounts and catalog", () => {
  test("owner lists business accounts with masked fields, gets selling switches, and strangers are rejected", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_owner_cafe_origen",
      name: "Renata Ibarra",
      email: "renata@cafeorigen.mx",
      handle: "renata_origen",
    });

    const stranger = await createUser(t, {
      subject: "auth_stranger_cafe_origen",
      name: "Pablo Núñez",
      email: "pablo@gmail.com",
      handle: "pablo_nunez",
    });

    const cafe = await setupMealBusiness(owner.client, {
      name: "Café Origen",
      handle: "cafe_origen",
      clabe: "012180015826225713",
      holderName: "Café Origen SA",
    });

    const me = await owner.client.query(api.users.getMe, {});
    expect(me?.business?.acceptingOrders).toBe(true);
    expect(me?.business?.tipsEnabled).toBe(true);

    const accounts = await owner.client.query(api.businesses.listBankAccounts, {
      businessId: cafe.businessId,
    });

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      accountType: "clabe",
      accountNumberMasked: "•••• 5713",
      holderName: "Café Origen SA",
      status: "verified",
      isActive: true,
    });
    expect(Object.keys(accounts[0] ?? {})).not.toContain("accountNumber");
    expect(Object.keys(accounts[0] ?? {})).not.toContain("peyBankAccountId");

    await expect(
      stranger.client.query(api.businesses.listBankAccounts, {
        businessId: cafe.businessId,
      }),
    ).rejects.toThrow("Negocio no encontrado");

    await expect(
      stranger.client.query(api.businesses.firstPaymentReadiness, { businessId: cafe.businessId }),
    ).rejects.toThrow("Negocio no encontrado");
  });

  test("the active account is where payments land, and only its owner can switch it to a verified one", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_active_account",
      name: "Lucía Prado",
      email: "lucia@gmail.com",
      handle: "lucia_prado",
    });

    const stranger = await createUser(t, {
      subject: "auth_active_account_stranger",
      name: "Pablo Núñez",
      email: "pablo@gmail.com",
      handle: "pablo_nunez",
    });

    async function save(peyBankAccountId: string, status: "verified" | "pending") {
      const { bankAccountId } = await t.mutation(internal.pey.mutations.saveBankAccount, {
        userId,
        peyBankAccountId,
        accountType: "clabe",
        accountNumberMasked: `•••• ${peyBankAccountId.slice(-4)}`,
        holderName: "Lucía Prado",
        status,
        setDefault: true,
      });

      return bankAccountId;
    }

    async function activeId() {
      const accounts = await client.query(api.users.listBankAccounts, {});
      const active = accounts.filter((account) => account.isActive);

      expect(active.length).toBeLessThanOrEqual(1);
      expect(accounts[0]?.isActive ?? false).toBe(active.length === 1);

      return active[0]?._id;
    }

    async function chargedAccountId() {
      const transfer = await stranger.client.mutation(api.p2p.createTransfer, {
        recipientHandle: "@lucia_prado",
        amountCents: 25_000,
      });

      if (transfer.simulated) {
        throw new Error("Expected a real order");
      }

      await stranger.client.action(api.pey.actions.createCodiCharge, {
        orderId: transfer.orderId,
        method: "qr",
      });

      return await t.run(async (ctx) => {
        const payment = await ctx.db
          .query("payments")
          .withIndex("by_order", (q) => q.eq("orderId", transfer.orderId))
          .first();

        return payment?.bankAccountId;
      });
    }

    const first = await save("mock_ba_1111", "verified");
    const second = await save("mock_ba_2222", "verified");
    expect(await activeId()).toBe(second);
    expect(await chargedAccountId()).toBe(second);

    await confirmSecurityCode(client);
    await client.mutation(api.users.setActiveBankAccount, { bankAccountId: first });
    expect(await activeId()).toBe(first);
    expect(await chargedAccountId()).toBe(first);

    // Linking an account that is still in validation keeps the owner's choice, before and after
    // Banxico verifies it.
    const newer = await save("mock_ba_3333", "pending");
    expect(await activeId()).toBe(first);
    await t.mutation(internal.pey.mutations.updateBankAccountStatus, {
      bankAccountId: newer,
      status: "verified",
    });
    expect(await activeId()).toBe(first);
    expect(await chargedAccountId()).toBe(first);

    await confirmSecurityCode(client);
    await client.mutation(api.users.setActiveBankAccount, { bankAccountId: second });
    expect(await activeId()).toBe(second);
    expect(await chargedAccountId()).toBe(second);

    const pending = await save("mock_ba_5555", "pending");
    await expect(
      client.mutation(api.users.setActiveBankAccount, { bankAccountId: pending }),
    ).rejects.toThrow("Solo puedes activar una cuenta verificada");

    await expect(
      stranger.client.mutation(api.users.setActiveBankAccount, { bankAccountId: first }),
    ).rejects.toThrow("Cuenta no encontrada");
    expect(await activeId()).toBe(second);

    const cafe = await setupMealBusiness(client, {
      name: "Café Origen",
      handle: "cafe_origen",
      clabe: "012180015826225713",
      holderName: "Café Origen SA",
      menu: [{ name: "Cafe", priceCents: 4500 }],
    });

    async function expectBusinessRoute(expected: Id<"bankAccounts">) {
      const accounts = await client.query(api.businesses.listBankAccounts, {
        businessId: cafe.businessId,
      });

      expect(accounts.map((account) => account._id)).not.toContain(second);
      expect(accounts.filter((account) => account.isActive).map((account) => account._id)).toEqual([
        expected,
      ]);

      const order = await client.mutation(api.orders.createBusinessOrder, {
        businessId: cafe.businessId,
        channel: "pos",
        items: [{ productId: cafe.products[0].productId, quantity: 1 }],
      });

      const charge = await client.action(api.pey.actions.createCodiCharge, {
        orderId: order.orderId,
        method: "qr",
      });

      expect(await t.run(async (ctx) => (await ctx.db.get(charge.paymentId))?.bankAccountId)).toBe(
        expected,
      );
    }

    const original = (
      await client.query(api.businesses.listBankAccounts, { businessId: cafe.businessId })
    )[0]._id;

    const link = {
      businessId: cafe.businessId,
      userId,
      accountType: "clabe" as const,
      holderName: "Cafe Origen SA",
      setDefault: true,
    };

    const { bankAccountId: backup } = await t.mutation(internal.pey.mutations.saveBankAccount, {
      ...link,
      peyBankAccountId: "mock_ba_4444",
      accountNumberMasked: "**** 4444",
      status: "verified",
    });

    await expectBusinessRoute(backup);

    const { bankAccountId: delayed } = await t.mutation(internal.pey.mutations.saveBankAccount, {
      ...link,
      peyBankAccountId: "mock_ba_5555",
      accountNumberMasked: "**** 5555",
      status: "pending",
    });

    await t.mutation(internal.pey.mutations.updateBankAccountStatus, {
      bankAccountId: delayed,
      status: "verified",
    });
    await expectBusinessRoute(backup);

    await confirmSecurityCode(client);
    await client.mutation(api.users.setActiveBankAccount, { bankAccountId: original });
    await expectBusinessRoute(original);

    // Legacy records can disagree about which account is active.
    await t.run(async (ctx) => {
      await ctx.db.patch(original, { isDefault: false });
      await ctx.db.patch(backup, { isDefault: true });
    });
    await expectBusinessRoute(original);
    await t.run(async (ctx) => ctx.db.patch(cafe.businessId, { defaultBankAccountId: undefined }));
    await expectBusinessRoute(backup);
    await t.run(async (ctx) => ctx.db.patch(backup, { isDefault: false }));
    await expectBusinessRoute(original);

    expect(
      (await client.query(api.users.listBankAccounts, {})).map((account) => account._id),
    ).not.toContain(backup);
    // Switching the business account leaves the personal one alone.
    expect(await activeId()).toBe(second);
    expect(await chargedAccountId()).toBe(second);
  });

  test("a Business keeps the fallback after a refresh disables its chosen account and Pey reactivates it", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_refresh_route",
      name: "Elena Soto",
      email: "elena@example.com",
      handle: "elena_soto",
    });

    const {
      businessId,
      bankAccountId: fallback,
      products,
    } = await setupMealBusiness(client, {
      name: "Cafe Norte",
      handle: "cafe_norte",
      clabe: "012180015826225713",
      holderName: "Cafe Norte SA",
      menu: [{ name: "Cafe", priceCents: 4500 }],
    });

    const peyBankAccountId = "ba_refresh_route";

    const { bankAccountId } = await t.mutation(internal.pey.mutations.saveBankAccount, {
      userId,
      businessId,
      peyBankAccountId,
      accountType: "clabe",
      accountNumberMasked: "**** 1234",
      holderName: "Cafe Norte SA",
      status: "verified",
      setDefault: true,
    });

    async function activeAccount() {
      const accounts = await client.query(api.businesses.listBankAccounts, { businessId });

      return accounts.find((account) => account.isActive)?._id;
    }

    expect(await activeAccount()).toBe(bankAccountId);
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe(`https://pey.invalid/bank-account/${peyBankAccountId}`);

      return Response.json({ id: peyBankAccountId, codiStatus: "DISABLED" });
    });
    vi.stubEnv("PEY_API_BASE_URL", "https://pey.invalid");
    vi.stubEnv("PEY_API_KEY", "test_key");
    vi.stubEnv("PEY_MODE", "live");

    try {
      const refreshed = await client.action(api.pey.actions.refreshBankAccount, { bankAccountId });

      expect(refreshed.status).toBe("disabled");
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }

    expect(await activeAccount()).toBe(fallback);

    const activation = await sendSignedPeyWebhook(t, {
      type: "bank.account.updated",
      bankAccountId: peyBankAccountId,
      codiStatus: "ACTIVE",
    });

    expect(activation.status).toBe(200);
    expect(await t.run(async (ctx) => (await ctx.db.get(bankAccountId))?.status)).toBe("verified");
    expect(await activeAccount()).toBe(fallback);

    const order = await client.mutation(api.orders.createBusinessOrder, {
      businessId,
      channel: "pos",
      items: [{ productId: products[0].productId, quantity: 1 }],
    });

    const charge = await client.action(api.pey.actions.createCodiCharge, {
      orderId: order.orderId,
      method: "qr",
    });

    expect(await t.run(async (ctx) => (await ctx.db.get(charge.paymentId))?.bankAccountId)).toBe(
      fallback,
    );
  });

  test("becoming verified never pulls deposits away from the account already receiving them", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_verification_order",
      name: "Lucía Prado",
      email: "lucia@gmail.com",
      handle: "lucia_prado",
    });

    async function save(peyBankAccountId: string, businessId?: Id<"businesses">) {
      const { bankAccountId } = await t.mutation(internal.pey.mutations.saveBankAccount, {
        userId,
        businessId,
        peyBankAccountId,
        accountType: "clabe",
        accountNumberMasked: `•••• ${peyBankAccountId.slice(-4)}`,
        holderName: "Lucía Prado",
        institution: "BBVA",
        status: "pending",
        setDefault: true,
      });

      return bankAccountId;
    }

    function setStatus(bankAccountId: Id<"bankAccounts">, status: "verified" | "disabled") {
      return t.mutation(internal.pey.mutations.updateBankAccountStatus, { bankAccountId, status });
    }

    async function activeId(businessId?: Id<"businesses">) {
      const accounts = businessId
        ? await client.query(api.businesses.listBankAccounts, { businessId })
        : await client.query(api.users.listBankAccounts, {});

      return accounts.find((account) => account.isActive)?._id;
    }

    // Two pending links; the newer one holds the default flag until either is verified.
    const older = await save("mock_ba_1111");
    const newer = await save("mock_ba_2222");
    await setStatus(older, "verified");
    expect(await activeId()).toBe(older);
    // Webhooks omit institution; status updates must keep the bank name already stored.
    expect(await t.run(async (ctx) => (await ctx.db.get(older))?.institution)).toBe("BBVA");
    await setStatus(newer, "verified");
    expect(await activeId()).toBe(older);

    // The active account drops out, the other takes over, and stays when the first returns.
    await setStatus(older, "disabled");
    expect(await activeId()).toBe(newer);
    await setStatus(older, "verified");
    expect(await activeId()).toBe(newer);

    const cafe = await setupMealBusiness(client, {
      name: "Café Origen",
      handle: "cafe_origen",
      clabe: "012180015826225713",
      holderName: "Café Origen SA",
    });

    const chosen = await activeId(cafe.businessId);
    const pendingBusiness = await save("mock_ba_3333", cafe.businessId);
    await setStatus(pendingBusiness, "verified");
    expect(await activeId(cafe.businessId)).toBe(chosen);
    expect(
      await t.run(async (ctx) => (await ctx.db.get(cafe.businessId))?.defaultBankAccountId),
    ).toBe(chosen);

    // An account stays tied to its business: once someone else owns it, the old owner can't
    // redirect or refresh it, and the new owner can manage it.
    const other = await createUser(t, {
      subject: "auth_new_cafe_owner",
      name: "Pablo Núñez",
      email: "pablo@gmail.com",
      handle: "pablo_nunez",
    });

    await t.run(async (ctx) => {
      await ctx.db.patch(cafe.businessId, { ownerId: other.userId });
    });

    await expect(
      client.mutation(api.users.setActiveBankAccount, { bankAccountId: pendingBusiness }),
    ).rejects.toThrow("Cuenta no encontrada");
    await expect(
      t.query(internal.pey.queries.getBankAccountForRefresh, {
        bankAccountId: pendingBusiness,
        authUserId: "auth_verification_order",
      }),
    ).rejects.toThrow("No tienes acceso a esta cuenta");

    // Switching a business's receiving account needs the SMS code too, not only personal ones.
    await expect(
      other.client.mutation(api.users.setActiveBankAccount, { bankAccountId: pendingBusiness }),
    ).rejects.toThrow("Confirma con el código que te mandamos por SMS");

    await confirmSecurityCode(other.client);
    await other.client.mutation(api.users.setActiveBankAccount, { bankAccountId: pendingBusiness });

    const transferred = await other.client.query(api.businesses.listBankAccounts, {
      businessId: cafe.businessId,
    });

    expect(transferred.find((account) => account.isActive)?._id).toBe(pendingBusiness);

    const refreshable = await t.query(internal.pey.queries.getBankAccountForRefresh, {
      bankAccountId: pendingBusiness,
      authUserId: "auth_new_cafe_owner",
    });

    expect(refreshable.account._id).toBe(pendingBusiness);
  });

  test("owner can clear product stock through products.update", async () => {
    const t = createTestBackend();

    const owner = await createUser(t, {
      subject: "auth_owner_stock",
      name: "Lucía Prado",
      email: "lucia@tallermx.com",
      handle: "lucia_taller",
    });

    const shop = await setupMealBusiness(owner.client, {
      name: "Taller de Café",
      handle: "taller_cafe",
      menu: [{ name: "Café de olla", priceCents: 4500, stock: 7 }],
    });

    await owner.client.mutation(api.products.update, {
      productId: shop.products[0].productId,
      stock: null,
    });

    const menu = await owner.client.query(api.products.listByBusiness, {
      businessId: shop.businessId,
      includeInactive: true,
    });

    expect(menu[0]?.stock).toBeNull();
  });

  test("first-payment checklist follows publication, verification, and order readiness", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_first_payment",
      name: "Lucía Prado",
      email: "lucia@tallermx.com",
      handle: "lucia_taller",
    });

    const { businessId } = await client.mutation(api.businesses.create, {
      name: "Taller de Café",
      handle: "taller_cafe",
    });

    const { productId } = await client.mutation(api.products.create, {
      businessId,
      name: "Café de olla",
      priceCents: 4500,
      active: false,
    });

    await linkReceivingClabe(client, { clabe: "012180015826225713", holderName: "Lucía Prado" });

    function readReadiness() {
      return client.query(api.businesses.firstPaymentReadiness, { businessId });
    }

    expect(await readReadiness()).toEqual({
      hasPublishedProduct: false,
      receivingAccount: { status: "missing" },
      ordersEnabled: false,
    });

    const { bankAccountId } = await t.mutation(internal.pey.mutations.saveBankAccount, {
      businessId,
      userId,
      peyBankAccountId: "mock_ba_pending",
      accountType: "clabe",
      accountNumberMasked: "•••• 1234",
      holderName: "Taller de Café",
      status: "pending",
    });

    expect((await readReadiness()).receivingAccount).toEqual({
      status: "pending",
      accountId: bankAccountId,
    });

    await t.mutation(internal.pey.mutations.updateBankAccountStatus, {
      bankAccountId,
      status: "rejected",
    });
    expect((await readReadiness()).receivingAccount).toEqual({ status: "rejected" });

    await linkReceivingClabe(client, {
      businessId,
      clabe: "012180015826225713",
      holderName: "Taller de Café",
    });
    await client.mutation(api.products.update, { productId, active: true });
    await client.mutation(api.businesses.update, { businessId, acceptingOrders: true });
    expect(await readReadiness()).toEqual({
      hasPublishedProduct: true,
      receivingAccount: { status: "verified" },
      ordersEnabled: true,
    });

    await client.mutation(api.businesses.update, { businessId, status: "paused" });
    expect((await readReadiness()).ordersEnabled).toBe(false);
  });
});
