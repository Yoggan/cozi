import { describe, expect, test, vi } from "vitest";

import { confirmSecurityCode, createTestBackend, createUser } from "../test-utils/harness";
import type { AuthedClient, BackendTest } from "../test-utils/harness";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { TEST_VERIFICATION_CODE } from "./lib/requestSplit";

const CLABE = "012180015826225713";
const OTHER_CLABE = "002180015826225714";

function linkAccount(client: AuthedClient, accountNumber = CLABE) {
  return client.action(api.pey.actions.linkBankAccount, {
    accountType: "clabe",
    accountNumber,
    holderName: "Ana Prueba",
    setDefault: true,
  });
}

async function saveVerifiedAccount(t: BackendTest, userId: Id<"users">, peyBankAccountId: string) {
  const { bankAccountId } = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId,
    peyBankAccountId,
    accountType: "clabe",
    accountNumberMasked: `•••• ${peyBankAccountId.slice(-4)}`,
    holderName: "Ana Prueba",
    status: "verified",
    setDefault: true,
  });

  return bankAccountId;
}

function readUser(t: BackendTest, userId: Id<"users">) {
  return t.run(async (ctx) => await ctx.db.get(userId));
}

function readChecks(t: BackendTest, userId: Id<"users">) {
  return t.run(
    async (ctx) =>
      await ctx.db
        .query("securityPhoneChecks")
        .withIndex("by_user_kind", (q) => q.eq("userId", userId))
        .collect(),
  );
}

function countBankAccounts(t: BackendTest) {
  return t.run(async (ctx) => (await ctx.db.query("bankAccounts").collect()).length);
}

describe("E2E: Security phone step-up", () => {
  test.each(["bankAccount", "currentPhone", "newPhone"] as const)(
    "a pending %s verification cannot follow a changed security phone",
    async (purpose) => {
      const t = createTestBackend();

      const { client, userId } = await createUser(t, {
        subject: "auth_sec_changed",
        name: "Ana Prueba",
        email: "ana@example.com",
        handle: "ana_sec",
      });

      await confirmSecurityCode(client);

      if (purpose === "newPhone") {
        await client.action(api.securityPhone.verifyCode, {
          purpose: "currentPhone",
          code: TEST_VERIFICATION_CODE,
        });
      }

      const verifier = vi.spyOn(await import("./lib/sms"), "smsVerifier").mockReturnValueOnce({
        send: vi.fn(),
        check: async () => {
          await t.mutation(internal.securityPhone.supportSetPhone, { userId, phone: "5587654321" });

          return true;
        },
      });

      try {
        await expect(
          client.action(api.securityPhone.verifyCode, {
            purpose,
            phone: purpose === "newPhone" ? "5599988877" : undefined,
            code: TEST_VERIFICATION_CODE,
          }),
        ).rejects.toThrow(
          purpose === "newPhone"
            ? "Primero confirma tu número actual"
            : "El código no es correcto o ya venció",
        );
      } finally {
        verifier.mockRestore();
      }

      expect((await readUser(t, userId))?.phone).toBe("+525587654321");
      expect(await readChecks(t, userId)).toEqual([]);
    },
  );

  test("a replacement confirmation cannot complete a phone change already in flight", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_reconfirm",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    const original = await readUser(t, userId);

    const confirmCurrent = () =>
      client.action(api.securityPhone.verifyCode, {
        purpose: "currentPhone",
        code: TEST_VERIFICATION_CODE,
      });

    await confirmCurrent();

    const verifier = vi.spyOn(await import("./lib/sms"), "smsVerifier").mockReturnValueOnce({
      send: vi.fn(),
      check: async () => {
        await confirmCurrent();

        return true;
      },
    });

    try {
      await expect(
        client.action(api.securityPhone.verifyCode, {
          purpose: "newPhone",
          phone: "5587654321",
          code: TEST_VERIFICATION_CODE,
        }),
      ).rejects.toThrow("Primero confirma tu número actual");
    } finally {
      verifier.mockRestore();
    }

    expect((await readUser(t, userId))?.phone).toBe(original?.phone);
    expect((await readChecks(t, userId)).map((check) => check.kind)).toContain("currentPhone");
  });

  test("linking a receiving account without a code is rejected before Pey", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_no_code",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await expect(linkAccount(client)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );
    expect(await countBankAccounts(t)).toBe(0);
  });

  test("enrolling the security phone with its code lets the account link through", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_enroll",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);
    await linkAccount(client);

    const user = await readUser(t, userId);
    expect(user?.phoneVerified).toBe(true);
    expect(user?.phone).toBe("+525512345678");

    await expect(client.query(api.securityPhone.status, {})).resolves.toEqual({
      maskedPhone: "•••• 5678",
    });
    expect(await countBankAccounts(t)).toBe(1);
  });

  test("a spent check cannot authorize a second link", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_reuse",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);
    await linkAccount(client);

    await expect(linkAccount(client, OTHER_CLABE)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );
    expect(await countBankAccounts(t)).toBe(1);
  });

  test("two links racing on one check: only one goes through", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_race",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    const results = await Promise.allSettled([
      linkAccount(client),
      linkAccount(client, OTHER_CLABE),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await countBankAccounts(t)).toBe(1);
  });

  test("enrolling a phone emails the account owner", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_enroll_notice",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    const scheduled = await t.run(
      async (ctx) => await ctx.db.system.query("_scheduled_functions").collect(),
    );

    const notice = scheduled.find((job) => job.name === "securityEmail:phoneChanged");

    expect(notice?.args[0]).toEqual({ email: "ana@example.com", maskedPhone: "•••• 5678" });
  });

  test("an expired check is rejected and removed", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_expired",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);
    await t.run(async (ctx) => {
      const check = await ctx.db
        .query("securityPhoneChecks")
        .withIndex("by_user_kind", (q) => q.eq("userId", userId).eq("kind", "bankAccount"))
        .first();

      await ctx.db.patch(check!._id, { expiresAt: Date.now() - 1 });
    });

    await expect(linkAccount(client)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );
    expect(await countBankAccounts(t)).toBe(0);
  });

  test("a business account needs the owner's code too", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_business",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    const { businessId } = await client.mutation(api.businesses.create, {
      name: "Café Ana",
      handle: "cafe_ana_sec",
      category: "Restaurante",
    });

    await expect(
      client.action(api.pey.actions.linkBankAccount, {
        accountType: "clabe",
        accountNumber: CLABE,
        holderName: "Café Ana",
        businessId,
        setDefault: true,
      }),
    ).rejects.toThrow("Confirma con el código que te mandamos por SMS");
    expect(await countBankAccounts(t)).toBe(0);
  });

  test("a check only counts for its purpose and its number", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_binding",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);
    await client.action(api.securityPhone.verifyCode, {
      purpose: "currentPhone",
      code: TEST_VERIFICATION_CODE,
    });
    // Drop the bankAccount check: a currentPhone confirmation alone must not link.
    await t.run(async (ctx) => {
      for (const check of await ctx.db.query("securityPhoneChecks").collect()) {
        if (check.kind === "bankAccount") {
          await ctx.db.delete(check._id);
        }
      }
    });
    await expect(linkAccount(client)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );

    // A check approved for the old number dies with it.
    await confirmSecurityCode(client);
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { phone: "+525587654321" });
    });
    await expect(linkAccount(client)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );
    expect(await countBankAccounts(t)).toBe(0);
  });

  test("an expired current-phone confirmation cannot start a phone change", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_current_expired",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);
    await client.action(api.securityPhone.verifyCode, {
      purpose: "currentPhone",
      code: TEST_VERIFICATION_CODE,
    });
    await t.run(async (ctx) => {
      for (const check of await ctx.db.query("securityPhoneChecks").collect()) {
        await ctx.db.patch(check._id, { expiresAt: Date.now() - 1 });
      }
    });

    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "newPhone", phone: "5587654321" }),
    ).rejects.toThrow("Primero confirma tu número actual");
  });

  test("a wrong code fails and creates no check", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_wrong",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { phone: "+525512345678", phoneVerified: true });
    });

    await client.action(api.securityPhone.sendCode, { purpose: "bankAccount" });
    await expect(
      client.action(api.securityPhone.verifyCode, { purpose: "bankAccount", code: "999999" }),
    ).rejects.toThrow("El código no es correcto o ya venció");

    expect(await readChecks(t, userId)).toEqual([]);
  });

  test("switching the active account needs a fresh code each time", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_active",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    const first = await saveVerifiedAccount(t, userId, "mock_ba_sec_1111");
    const second = await saveVerifiedAccount(t, userId, "mock_ba_sec_2222");

    await expect(
      client.mutation(api.users.setActiveBankAccount, { bankAccountId: first }),
    ).rejects.toThrow("Confirma con el código que te mandamos por SMS");

    await confirmSecurityCode(client);
    await client.mutation(api.users.setActiveBankAccount, { bankAccountId: first });

    await expect(
      client.mutation(api.users.setActiveBankAccount, { bankAccountId: second }),
    ).rejects.toThrow("Confirma con el código que te mandamos por SMS");

    await confirmSecurityCode(client);
    await client.mutation(api.users.setActiveBankAccount, { bankAccountId: second });

    const active = await t.run(async (ctx) => (await ctx.db.get(second))?.isDefault);
    expect(active).toBe(true);
  });

  test("purposes respect whether the profile already has a verified phone", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_purpose",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "bankAccount" }),
    ).rejects.toThrow("Agrega un teléfono de seguridad primero");

    await confirmSecurityCode(client);
    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "enroll", phone: "5512345678" }),
    ).rejects.toThrow("Ya tienes un teléfono de seguridad");
  });

  test("changing the phone needs the current phone's code and clears every check", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_change",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "newPhone", phone: "5587654321" }),
    ).rejects.toThrow("Primero confirma tu número actual");
    await expect(
      client.action(api.securityPhone.verifyCode, {
        purpose: "newPhone",
        phone: "5587654321",
        code: TEST_VERIFICATION_CODE,
      }),
    ).rejects.toThrow("Primero confirma tu número actual");

    await client.action(api.securityPhone.sendCode, { purpose: "currentPhone" });
    await client.action(api.securityPhone.verifyCode, {
      purpose: "currentPhone",
      code: TEST_VERIFICATION_CODE,
    });
    expect((await readChecks(t, userId)).map((check) => check.kind)).toContain("currentPhone");

    await client.action(api.securityPhone.sendCode, { purpose: "newPhone", phone: "5587654321" });
    await expect(
      client.action(api.securityPhone.verifyCode, {
        purpose: "newPhone",
        phone: "5587654321",
        code: TEST_VERIFICATION_CODE,
      }),
    ).resolves.toEqual({ ok: true });

    const user = await readUser(t, userId);
    expect(user?.phone).toBe("+525587654321");
    expect(user?.phoneVerified).toBe(true);
    expect(await readChecks(t, userId)).toEqual([]);

    await expect(
      client.action(api.securityPhone.verifyCode, {
        purpose: "newPhone",
        phone: "5512345678",
        code: TEST_VERIFICATION_CODE,
      }),
    ).rejects.toThrow("Primero confirma tu número actual");

    const scheduled = await t.run(
      async (ctx) => await ctx.db.system.query("_scheduled_functions").collect(),
    );

    const notice = scheduled.find((job) => job.args[0]?.maskedPhone === "•••• 4321");

    expect(notice?.args[0]).toMatchObject({
      email: "ana@example.com",
      maskedPhone: "•••• 4321",
    });
  });

  test("editing the profile cannot change a verified phone", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_profile",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    await expect(client.mutation(api.users.updateProfile, { phone: "5587654321" })).rejects.toThrow(
      "Cambia tu teléfono de seguridad con el código SMS",
    );
    expect((await readUser(t, userId))?.phone).toBe("+525512345678");
  });

  test("sending and checking codes are rate limited per user", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_limits",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { phone: "+525512345678", phoneVerified: true });
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        client.action(api.securityPhone.sendCode, { purpose: "bankAccount" }),
      ).resolves.toEqual({ maskedPhone: "•••• 5678" });
    }

    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "bankAccount" }),
    ).rejects.toThrow("Demasiados intentos. Espera un momento y vuelve a intentar.");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        client.action(api.securityPhone.verifyCode, { purpose: "bankAccount", code: "999999" }),
      ).rejects.toThrow("El código no es correcto o ya venció");
    }

    await expect(
      client.action(api.securityPhone.verifyCode, {
        purpose: "bankAccount",
        code: TEST_VERIFICATION_CODE,
      }),
    ).rejects.toThrow("Demasiados intentos. Espera un momento y vuelve a intentar.");
  });

  test("a malformed code is refused without spending an attempt", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_shape",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      await expect(
        client.action(api.securityPhone.verifyCode, { purpose: "bankAccount", code: "12ab" }),
      ).rejects.toThrow("Escribe los 6 dígitos del código");
    }

    await expect(
      client.action(api.securityPhone.verifyCode, {
        purpose: "bankAccount",
        code: TEST_VERIFICATION_CODE,
      }),
    ).resolves.toEqual({ ok: true });
  });

  test("one number gets at most five codes an hour across profiles", async () => {
    const t = createTestBackend();

    for (let profile = 0; profile < 2; profile += 1) {
      const { client } = await createUser(t, {
        subject: `auth_sec_pump_${profile}`,
        name: "Ana Prueba",
        email: `ana${profile}@example.com`,
        handle: `ana_pump_${profile}`,
      });

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const send = client.action(api.securityPhone.sendCode, {
          purpose: "enroll",
          phone: "5512345678",
        });

        if (profile * 3 + attempt < 5) {
          await expect(send).resolves.toEqual({ maskedPhone: "•••• 5678" });
        } else {
          await expect(send).rejects.toThrow("Demasiados intentos");
        }
      }
    }
  });

  test("a check for one purpose cannot stand in for another", async () => {
    const t = createTestBackend();

    const { client } = await createUser(t, {
      subject: "auth_sec_kind",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    // Leaves a bankAccount check, never a currentPhone one.
    await confirmSecurityCode(client);

    await expect(
      client.action(api.securityPhone.sendCode, { purpose: "newPhone", phone: "5587654321" }),
    ).rejects.toThrow("Primero confirma tu número actual");
  });

  test("support can replace the security phone and clears pending checks", async () => {
    const t = createTestBackend();

    const { client, userId } = await createUser(t, {
      subject: "auth_sec_support",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    await confirmSecurityCode(client);

    await t.mutation(internal.securityPhone.supportSetPhone, {
      userId,
      phone: "5587654321",
    });

    const user = await readUser(t, userId);
    expect(user?.phone).toBe("+525587654321");
    expect(user?.phoneVerified).toBe(true);
    expect(await readChecks(t, userId)).toEqual([]);

    await expect(
      t.mutation(internal.securityPhone.supportSetPhone, { userId, phone: "123" }),
    ).rejects.toThrow("Escribe un celular de 10 dígitos");
  });

  test("another user's check cannot authorize the link", async () => {
    const t = createTestBackend();

    const ana = await createUser(t, {
      subject: "auth_sec_ana",
      name: "Ana Prueba",
      email: "ana@example.com",
      handle: "ana_sec",
    });

    const beto = await createUser(t, {
      subject: "auth_sec_beto",
      name: "Beto Prueba",
      email: "beto@example.com",
      handle: "beto_sec",
    });

    await confirmSecurityCode(ana.client);
    await t.run(async (ctx) => {
      await ctx.db.patch(beto.userId, { phone: "+525500000000", phoneVerified: true });
    });

    await expect(linkAccount(beto.client, OTHER_CLABE)).rejects.toThrow(
      "Confirma con el código que te mandamos por SMS",
    );
    await linkAccount(ana.client);

    const accounts = await t.run(async (ctx) => await ctx.db.query("bankAccounts").collect());
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.userId).toBe(ana.userId);
  });
});
