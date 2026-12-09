import { expect, test } from "vitest";

import { createTestBackend, linkReceivingClabe } from "../test-utils/harness";
import { api } from "./_generated/api";

test("chooses a unique personal handle once, before completing onboarding", async () => {
  const t = createTestBackend();
  const ana = t.withIdentity({ subject: "ana", name: "Ana Pérez" });
  const beto = t.withIdentity({ subject: "beto", name: "Beto" });

  await expect(ana.mutation(api.users.ensureProfile, { accountType: "personal" })).rejects.toThrow(
    "actualiza Cozi",
  );
  expect(await ana.query(api.users.getMe, {})).toBeNull();
  expect(await ana.mutation(api.users.ensureProfile, { supportsHandlePicker: true })).toMatchObject(
    { handle: null },
  );
  await expect(ana.mutation(api.users.completeOnboarding, {})).rejects.toThrow("actualiza Cozi");
  await expect(ana.mutation(api.users.ensureProfile, { handle: "Ana Pérez" })).rejects.toThrow(
    "3-20",
  );

  const contenders = await Promise.allSettled([
    ana.mutation(api.users.ensureProfile, { handle: "@Mi_Handle" }),
    beto.mutation(api.users.ensureProfile, { handle: "mi_handle" }),
  ]);

  expect(contenders.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(contenders.find((result) => result.status === "rejected")).toMatchObject({
    reason: expect.objectContaining({ message: expect.stringContaining("ocupado") }),
  });

  const owner = contenders[0].status === "fulfilled" ? ana : beto;
  expect(await owner.mutation(api.users.ensureProfile, { handle: "mi_handle" })).toMatchObject({
    handle: "mi_handle",
  });
  expect(await owner.mutation(api.users.ensureProfile, { accountType: "personal" })).toMatchObject({
    handle: "mi_handle",
    created: false,
  });
  await linkReceivingClabe(owner, {
    clabe: "012180015826225713",
    holderName: "Ramón Orraca Lascurain",
  });
  await owner.mutation(api.users.completeOnboarding, {});
  await expect(owner.mutation(api.users.ensureProfile, { handle: "otro_handle" })).rejects.toThrow(
    "permanente",
  );
  await expect(owner.mutation(api.users.updateProfile, { handle: "otro_handle" })).rejects.toThrow(
    "permanente",
  );
  await owner.mutation(api.users.updateProfile, { displayName: "Nuevo nombre" });
  expect(await owner.query(api.users.getMe, {})).toMatchObject({
    displayName: "Nuevo nombre",
    handle: "mi_handle",
    onboardingCompleted: true,
  });
});

test("a legacy native signup can finish on the web and reopen the same account", async () => {
  const client = createTestBackend().withIdentity({ subject: "legacy_native", name: "Ana" });

  await expect(
    client.mutation(api.users.ensureProfile, { accountType: "business" }),
  ).rejects.toThrow("inicia sesión en la web");
  await client.mutation(api.users.finishOnboarding, {
    accountType: "business",
    displayName: "Ana",
    handle: "ana_cozi",
    business: { name: "Tienda de Ana", handle: "tienda_ana" },
  });
  expect(await client.query(api.users.getMe, {})).toMatchObject({
    accountType: "business",
    handle: "ana_cozi",
    business: { handle: "tienda_ana" },
    onboardingCompleted: true,
  });
});

test("la cuenta personal termina el onboarding hasta vincular su CLABE o tarjeta", async () => {
  const t = createTestBackend();
  const client = t.withIdentity({ subject: "new_person", name: "Luis", email: "luis@cozi.test" });

  await client.mutation(api.users.finishOnboarding, {
    accountType: "personal",
    displayName: "Luis Gómez",
    handle: "luis_gomez",
  });
  expect(await client.query(api.users.getMe, {})).toMatchObject({ onboardingCompleted: false });
  await expect(client.mutation(api.users.completeOnboarding, {})).rejects.toThrow(
    "Agrega tu CLABE o tarjeta para continuar",
  );

  await linkReceivingClabe(client, {
    clabe: "012180015826225713",
    holderName: "Ramón Orraca Lascurain",
  });
  await client.mutation(api.users.completeOnboarding, {});
  expect(await client.query(api.users.getMe, {})).toMatchObject({ onboardingCompleted: true });
});

test("el onboarding de negocio guarda el perfil solo si puede crear el negocio", async () => {
  const t = createTestBackend();
  const client = t.withIdentity({ subject: "new_merchant", name: "Ana", email: "ana@cozi.test" });

  const profile = {
    accountType: "business" as const,
    displayName: "Ana Pérez",
    handle: "ana_perez",
  };

  await expect(
    client.mutation(api.users.finishOnboarding, {
      ...profile,
      business: { name: "Pan de Ana", handle: profile.handle },
    }),
  ).rejects.toThrow("Ese @handle ya está ocupado");
  expect(await client.query(api.users.getMe, {})).toBeNull();

  await client.mutation(api.users.finishOnboarding, {
    ...profile,
    business: { name: "Pan de Ana", handle: "pan_de_ana" },
  });
  expect(await client.query(api.users.getMe, {})).toMatchObject({
    handle: profile.handle,
    accountType: "business",
    onboardingCompleted: true,
    business: { handle: "pan_de_ana" },
  });
});
