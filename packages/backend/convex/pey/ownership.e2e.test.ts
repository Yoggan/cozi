import { afterEach, expect, test, vi } from "vitest";

import type { AuthedClient, BackendTest } from "../../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkLiveReceivingClabe,
  sendSignedPeyWebhook,
} from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { clabeFingerprint } from "../lib/clabeOwnership";

const CLABE = "014180015826225719";
const OTHER_CLABE = "002180000000000001";
const FINGERPRINT_SECRET = "test_fingerprint_secret";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type PeyCall = { path: string; body: Record<string, unknown> };

function stubLivePey(options: {
  clabe?: string;
  paidItems?: Array<Record<string, unknown>>;
  paidTransaction?: Record<string, unknown>;
}) {
  const clabe = options.clabe ?? CLABE;
  let registrations = 0;
  let charges = 0;
  const calls: Array<PeyCall> = [];

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;

    const body: Record<string, unknown> =
      typeof init?.body === "string" ? JSON.parse(init.body) : {};

    calls.push({ path, body });

    if (path === "/bank-account" && init?.method === "POST") {
      registrations += 1;

      return Response.json({ id: `ba_live_${registrations}`, codiStatus: "ACTIVE" });
    }

    if (path.startsWith("/bank-account/")) {
      const id = decodeURIComponent(path.slice("/bank-account/".length));

      return Response.json({ id, clabe, codiStatus: "ACTIVE" });
    }

    if (path === "/codi/pn") {
      charges += 1;

      return Response.json({
        id: `codi_push_${charges}`,
        transactionId: `tx_push_${charges}`,
      });
    }

    if (path === "/codi/qr") {
      charges += 1;

      return Response.json(
        { id: `codi_qr_${charges}`, qrString: '{"IDC":"codi_qr_test"}' },
        { status: 201 },
      );
    }

    if (path.startsWith("/transaction/bank-account/")) {
      return Response.json({ items: options.paidItems ?? [], nextToken: null });
    }

    if (path.startsWith("/transaction/codi/qr/")) {
      return Response.json({ items: options.paidItems ?? [], nextToken: null });
    }

    if (path.startsWith("/transaction/")) {
      const id = decodeURIComponent(path.slice("/transaction/".length));

      return Response.json(
        options.paidTransaction ?? options.paidItems?.[0] ?? { id, status: "PENDING" },
      );
    }

    throw new Error(`Ruta de Pey no esperada: ${path}`);
  });

  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubEnv("CLABE_FINGERPRINT_SECRET", FINGERPRINT_SECRET);
  vi.stubEnv("COZI_BILLING_PEY_BANK_ACCOUNT_ID", "");
  vi.stubGlobal("fetch", fetchMock);

  return {
    fetchMock,
    calls,
    bankAccountGets: () =>
      calls.filter(
        (call) => call.path.startsWith("/bank-account/") && !call.path.endsWith("/bank-account"),
      ),
  };
}

async function latestCheck(t: BackendTest, bankAccountId: Id<"bankAccounts">) {
  return await t.run(
    async (ctx) =>
      await ctx.db
        .query("bankOwnershipChecks")
        .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", bankAccountId))
        .order("desc")
        .first(),
  );
}

function ownershipWebhook(
  t: BackendTest,
  input: {
    checkId: Id<"bankOwnershipChecks">;
    payerClabe: string;
    amount?: number;
    transactionId?: string;
  },
  options: { webhookId?: string } = {},
) {
  return sendSignedPeyWebhook(
    t,
    {
      type: "codi.pn.payment_received",
      data: {
        transactionId: input.transactionId ?? "tx_push_1",
        amount: input.amount ?? 0.01,
        metadata: {
          clabe: input.payerClabe,
          externalMetadata: { purpose: "clabe_ownership", checkId: input.checkId },
        },
      },
    },
    options,
  );
}

async function openOrder(client: AuthedClient) {
  return await client.mutation(api.p2p.createRequest, { amountCents: 20_000 });
}

test("confirming a second CLABE preserves the current receiving account", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_owner_routing",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_routing",
    phone: "+52 55 1234 5678",
  });

  const original = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_original",
    accountType: "clabe",
    accountNumberMasked: "•••• 1234",
    holderName: "Ana Pérez",
    status: "verified",
    setDefault: true,
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const check = await latestCheck(t, linked.bankAccountId);

  if (!check) {
    throw new Error("Missing ownership check");
  }

  expect(await t.run((ctx) => ctx.db.get(original.bankAccountId))).toMatchObject({
    isDefault: true,
  });
  expect(await ana.client.query(api.users.getMe, {})).toMatchObject({
    hasReceivingAccount: true,
    hasPendingBankAccount: true,
  });
  await ownershipWebhook(t, {
    checkId: check._id,
    payerClabe: CLABE,
    transactionId: "tx_second_clabe",
  });
  expect(await ana.client.query(api.users.listBankAccounts, {})).toMatchObject([
    { _id: original.bankAccountId, isActive: true },
    { _id: linked.bankAccountId, ownership: "confirmed", isActive: false, canActivate: true },
  ]);
});

test("una CLABE nueva queda pendiente, no recibe, y el webhook desde la CLABE correcta la confirma", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_owner_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_owner",
    phone: "+52 55 1234 5678",
  });

  const beto = await createUser(t, {
    subject: "auth_owner_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_owner",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  expect(linked).toMatchObject({
    ownership: "pending",
    ownershipCheck: { method: "codi_push", status: "pending", amountCents: 1 },
  });
  expect(linked.ownershipCheck?.expiresAt).toEqual(expect.any(Number));

  const check = await latestCheck(t, linked.bankAccountId);
  expect(check).toMatchObject({ status: "pending", amountCents: 1 });

  const accounts = await ana.client.query(api.users.listBankAccounts, {});
  expect(accounts).toMatchObject([
    {
      _id: linked.bankAccountId,
      status: "verified",
      ownership: "pending",
      ownershipAttempts: 0,
      ownershipLastMismatch: false,
      isActive: false,
      canActivate: false,
      frozen: false,
      removedReason: null,
    },
  ]);

  const transfer = await beto.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@ana_owner",
    amountCents: 10_000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  await expect(
    beto.client.action(api.pey.actions.createCodiCharge, {
      orderId: transfer.orderId,
      method: "qr",
    }),
  ).rejects.toThrow("aún no puede recibir");

  if (!check) {
    throw new Error("No se creó el intento de comprobación");
  }

  const webhook = await ownershipWebhook(t, {
    checkId: check._id,
    payerClabe: CLABE,
    transactionId: "tx_push_1",
  });

  expect(webhook).toMatchObject({ status: 200, body: { ok: true, outcome: "matched" } });

  const [confirmed] = await ana.client.query(api.users.listBankAccounts, {});
  expect(confirmed).toMatchObject({
    ownership: "confirmed",
    ownershipAttempts: 0,
    isActive: true,
    canActivate: false,
  });

  const charged = await beto.client.action(api.pey.actions.createCodiCharge, {
    orderId: transfer.orderId,
    method: "qr",
  });

  expect(charged).toMatchObject({ status: "pending", amountCents: 10_000 });
  expect(stub.calls.some((call) => call.path === "/codi/qr")).toBe(true);
});

test("«ya pagué» consulta a Pey, aplica el mismo resultado y no repite efectos", async () => {
  const t = createTestBackend();
  stubLivePey({
    paidItems: [
      {
        id: "tx_ownership_paid",
        status: "PAID",
        amount: 0.01,
        metadata: { clabe: CLABE },
      },
    ],
  });

  const ana = await createUser(t, {
    subject: "auth_already_paid_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_already_paid",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  expect(linked.ownershipCheck).toMatchObject({ method: "codi_push", status: "pending" });

  const first = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(first).toMatchObject({
    checkStatus: "matched",
    ownership: "confirmed",
    attempts: 0,
    paymentSeen: true,
    unresolvedPayment: false,
  });

  const second = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(second).toMatchObject({ ownership: "confirmed", attempts: 0, paymentSeen: true });
});

test("«ya pagué» con otra CLABE suma un fallo y no lo repite al reintentar", async () => {
  const t = createTestBackend();
  stubLivePey({
    paidItems: [
      {
        id: "tx_ownership_wrong",
        status: "PAID",
        amount: 0.01,
        metadata: { clabe: OTHER_CLABE },
      },
    ],
  });

  const ana = await createUser(t, {
    subject: "auth_already_wrong_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_already_wrong",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const first = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(first).toMatchObject({
    checkStatus: "mismatched",
    ownership: "pending",
    attempts: 1,
    lastAttemptMismatched: true,
    paymentSeen: true,
  });

  const second = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(second).toMatchObject({ checkStatus: "mismatched", ownership: "pending", attempts: 1 });
});

test("tres pagos desde otra CLABE rechazan la cuenta; un webhook repetido no suma otro fallo", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_mismatch_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_mismatch",
    phone: "+525512345678",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const check = await latestCheck(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento de comprobación");
  }

  const first = await ownershipWebhook(t, { checkId: check._id, payerClabe: OTHER_CLABE });
  expect(first).toMatchObject({ status: 200, body: { outcome: "mismatched" } });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "pending",
    ownershipAttempts: 1,
    ownershipLastMismatch: true,
  });

  const retry = await ana.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: linked.bankAccountId,
    method: "qr",
  });

  expect(retry).toMatchObject({ status: "pending", method: "codi_qr", reused: false });

  const second = await ownershipWebhook(t, {
    checkId: retry.checkId,
    payerClabe: OTHER_CLABE,
  });

  expect(second).toMatchObject({ body: { outcome: "mismatched" } });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownershipAttempts: 2,
  });

  const duplicate = await ownershipWebhook(
    t,
    { checkId: retry.checkId, payerClabe: OTHER_CLABE },
    { webhookId: second.webhookId },
  );

  expect(duplicate).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownershipAttempts: 2,
    ownership: "pending",
  });

  const thirdCheck = await ana.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: linked.bankAccountId,
    method: "qr",
  });

  const third = await ownershipWebhook(t, {
    checkId: thirdCheck.checkId,
    payerClabe: OTHER_CLABE,
  });

  expect(third).toMatchObject({ body: { outcome: "mismatched" } });

  const [rejected] = await ana.client.query(api.users.listBankAccounts, {});
  expect(rejected).toMatchObject({
    status: "rejected",
    ownership: "rejected",
    ownershipAttempts: 3,
    ownershipLastMismatch: true,
  });

  await expect(
    ana.client.action(api.pey.actions.startBankOwnershipCheck, {
      bankAccountId: linked.bankAccountId,
      method: "qr",
    }),
  ).rejects.toThrow("Captúrala de nuevo");

  // Capturarla de nuevo crea una fila nueva, no reutiliza la rechazada.

  const relinked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  expect(relinked.bankAccountId).not.toBe(linked.bankAccountId);
  expect(relinked.ownership).toBe("pending");
});

test("gana quien comprueba: el otro perfil pierde la cuenta y sus cobros sin publicar", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_claim_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_claim",
  });

  const beto = await createUser(t, {
    subject: "auth_claim_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_claim",
  });

  const anaAccount = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const unpublished = await openOrder(ana.client);

  const started: { payment: { _id: Id<"payments"> } } = await t.mutation(
    internal.pey.mutations.beginPayment,
    {
      orderId: unpublished.orderId,
      method: "codi_qr",
      attemptId: "attempt_unpublished",
      amountCents: 20_000,
      bankAccountId: anaAccount.bankAccountId,
    },
  );

  const published = await openOrder(ana.client);

  const charge = await ana.client.action(api.pey.actions.createCodiCharge, {
    orderId: published.orderId,
    method: "qr",
  });

  const betoAccount = await linkLiveReceivingClabe(t, beto.userId, beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  expect(betoAccount).toMatchObject({ ownership: "confirmed" });
  expect(betoAccount.bankAccountId).not.toBe(anaAccount.bankAccountId);

  // Un webhook de Pey que la reporte ACTIVE no la resucita: sigue quitada y sin recibir.
  await t.mutation(internal.pey.mutations.updateBankAccountStatus, {
    bankAccountId: anaAccount.bankAccountId,
    status: "verified",
    providerStatus: "ACTIVE",
  });

  const anaAccounts = await ana.client.query(api.users.listBankAccounts, {});
  expect(anaAccounts.find((account) => account._id === anaAccount.bankAccountId)).toMatchObject({
    status: "verified",
    removedReason: "claimed_elsewhere",
    isActive: false,
    canActivate: false,
  });

  const closed = await t.run(async (ctx) => await ctx.db.get(started.payment._id));
  expect(closed?.status).toBe("expired");

  const order = await t.run(async (ctx) => await ctx.db.get(unpublished.orderId));
  expect(order?.status).toBe("draft");

  // Un cobro ya publicado no se puede anular: sigue conciliándose.
  const stillOpen = await t.run(async (ctx) => await ctx.db.get(charge.paymentId));
  expect(stillOpen?.status).toBe("pending");

  const anaAlerts = await ana.client.query(api.securityAlerts.list, {});
  expect(anaAlerts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "account_removed",
        masked: "•••• 5719",
        handled: false,
        actionLabel: "No lo reconozco",
        removedReason: "claimed_elsewhere",
      }),
    ]),
  );

  const betoAlerts = await beto.client.query(api.securityAlerts.list, {});
  expect(betoAlerts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "account_linked", actionLabel: "No fui yo" }),
    ]),
  );
});

test("«No fui yo» solo quita la cuenta de quien lo reporta y soporte congela para todos", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_freeze_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_freeze",
    phone: "+52 55 1234 5678",
  });

  const beto = await createUser(t, {
    subject: "auth_freeze_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_freeze",
  });

  const carla = await createUser(t, {
    subject: "auth_freeze_carla",
    name: "Carla Núñez",
    email: "carla@cozi.test",
    handle: "carla_freeze",
  });

  const fingerprint = await clabeFingerprint(CLABE, FINGERPRINT_SECRET);

  // Otro perfil ya comprobó esta CLABE; sus cuentas no se congelan por un botón ajeno.
  const betoAccount = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: beto.userId,
    peyBankAccountId: "ba_beto_confirmed",
    accountType: "clabe",
    accountNumberMasked: "•••• 5719",
    holderName: "Beto Ruiz",
    status: "verified",
    clabeFingerprint: fingerprint,
    ownership: "confirmed",
    setDefault: true,
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  expect(linked).toMatchObject({ ownership: "pending" });

  // Beto sigue recibiendo antes y después del reporte de Ana.
  const transfer = await ana.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@beto_freeze",
    amountCents: 10_000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  const charge = await ana.client.action(api.pey.actions.createCodiCharge, {
    orderId: transfer.orderId,
    method: "qr",
  });

  expect(charge).toMatchObject({ status: "pending", amountCents: 10_000 });

  const alert = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_linked",
  );

  if (!alert) {
    throw new Error("No se creó el aviso de vinculación");
  }

  const reaction = await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, {
    alertId: alert._id,
  });

  expect(reaction).toMatchObject({ ok: true, frozen: false, sessionsRevoked: false });
  expect(reaction.supportCaseId).toEqual(expect.any(String));

  const [removed] = await ana.client.query(api.users.listBankAccounts, {});
  expect(removed).toMatchObject({
    _id: linked.bankAccountId,
    status: "disabled",
    removedReason: "not_me",
    frozen: false,
  });

  // La cuenta del otro perfil sigue recibiendo: no se congeló la huella.
  const betoAccounts = await beto.client.query(api.users.listBankAccounts, {});
  expect(betoAccounts.find((account) => account._id === betoAccount.bankAccountId)).toMatchObject({
    status: "verified",
    ownership: "confirmed",
    removedReason: null,
    isActive: true,
  });

  const caseId = reaction.supportCaseId;

  if (!caseId) {
    throw new Error("No se abrió el caso de soporte");
  }

  const supportCase = await t.run(async (ctx) => await ctx.db.get(caseId));
  expect(supportCase).toMatchObject({
    claimantUserId: beto.userId,
    claimantBankAccountId: betoAccount.bankAccountId,
    disputedUserId: ana.userId,
    disputedBankAccountId: linked.bankAccountId,
  });

  // Mientras el caso está abierto, nadie nuevo puede vincular esa CLABE.
  await expect(
    linkLiveReceivingClabe(t, carla.userId, carla.client, {
      clabe: CLABE,
      holderName: "Carla Núñez",
    }),
  ).rejects.toThrow("No pudimos vincular esta cuenta");

  // Quien ya tiene esa cuenta en su perfil sí puede reabrirla sin ver el error genérico.

  const betoRelink = await linkLiveReceivingClabe(t, beto.userId, beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  expect(betoRelink.bankAccountId).toBe(betoAccount.bankAccountId);

  // Soporte decide congelar para todos: ahí sí se desactivan todas las cuentas.
  const frozen = await t.mutation(internal.pey.ownership.freezeClabeForEveryone, { caseId });
  expect(frozen).toMatchObject({ frozen: true });
  // La cuenta de Ana ya estaba quitada; solo la de Beto se quita y se avisa aquí.
  expect(frozen.removedAccounts).toBe(1);

  const betoAfterFreeze = await beto.client.query(api.users.listBankAccounts, {});
  expect(
    betoAfterFreeze.find((account) => account._id === betoAccount.bankAccountId),
  ).toMatchObject({
    status: "disabled",
    removedReason: "frozen",
    frozen: true,
  });

  // Aviso "Quitamos la cuenta" para el perfil afectado, una sola vez.
  const betoAlerts = await beto.client.query(api.securityAlerts.list, {});
  expect(betoAlerts.filter((item) => item.kind === "account_removed")).toHaveLength(1);

  await expect(
    linkLiveReceivingClabe(t, carla.userId, carla.client, {
      clabe: CLABE,
      holderName: "Carla Núñez",
    }),
  ).rejects.toThrow("No pudimos vincular esta cuenta");

  // "A ninguno" libera la CLABE: las cuentas quedan quitadas pero se puede volver a vincular.
  const resolved = await t.action(internal.pey.ownership.resolveClabeSupportCase, {
    caseId,
    decision: "none",
  });

  expect(resolved).toMatchObject({ resolved: true });

  const relinked = await linkLiveReceivingClabe(t, carla.userId, carla.client, {
    clabe: CLABE,
    holderName: "Carla Núñez",
  });

  expect(relinked).toMatchObject({ ownership: "pending" });
  expect(relinked.bankAccountId).not.toBe(linked.bankAccountId);
});

test("«No lo reconozco» solo bloquea la cuenta de quien lo reporta; soporte congela y libera", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_dispute_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_dispute",
    phone: "+52 55 1111 1111",
  });

  const beto = await createUser(t, {
    subject: "auth_dispute_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_dispute",
    phone: "+52 55 2222 2222",
  });

  const carla = await createUser(t, {
    subject: "auth_dispute_carla",
    name: "Carla Núñez",
    email: "carla@cozi.test",
    handle: "carla_dispute",
    phone: "+52 55 3333 3333",
  });

  const anaAccount = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const anaCheck = await latestCheck(t, anaAccount.bankAccountId);

  if (!anaCheck) {
    throw new Error("No se creó el intento de Ana");
  }

  await ownershipWebhook(t, { checkId: anaCheck._id, payerClabe: CLABE });

  const betoAccount = await linkLiveReceivingClabe(t, beto.userId, beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  const betoCheck = await latestCheck(t, betoAccount.bankAccountId);

  if (!betoCheck) {
    throw new Error("No se creó el intento de Beto");
  }

  const claimed = await ownershipWebhook(t, { checkId: betoCheck._id, payerClabe: CLABE });
  expect(claimed).toMatchObject({ status: 200, body: { outcome: "matched" } });

  const removed = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_removed",
  );

  if (!removed) {
    throw new Error("No se creó el aviso de cuenta quitada");
  }

  const reaction = await ana.client.mutation(api.securityAlerts.markAccountRemovedNotRecognized, {
    alertId: removed._id,
  });

  expect(reaction).toMatchObject({ ok: true, frozen: false });
  expect(reaction.supportCaseId).toEqual(expect.any(String));

  // El otro perfil conserva la cuenta y sigue recibiendo.
  const betoAccounts = await beto.client.query(api.users.listBankAccounts, {});
  expect(betoAccounts.find((account) => account._id === betoAccount.bankAccountId)).toMatchObject({
    status: "verified",
    ownership: "confirmed",
    isActive: true,
  });

  const transfer = await ana.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@beto_dispute",
    amountCents: 9000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  const charge = await ana.client.action(api.pey.actions.createCodiCharge, {
    orderId: transfer.orderId,
    method: "qr",
  });

  expect(charge).toMatchObject({ status: "pending", amountCents: 9000 });

  await expect(
    linkLiveReceivingClabe(t, carla.userId, carla.client, {
      clabe: CLABE,
      holderName: "Carla Núñez",
    }),
  ).rejects.toThrow("No pudimos vincular esta cuenta");

  const caseId = reaction.supportCaseId;

  if (!caseId) {
    throw new Error("No se abrió el caso de soporte");
  }

  const supportCase = await t.run(async (ctx) => await ctx.db.get(caseId));
  expect(supportCase).toMatchObject({
    claimantUserId: beto.userId,
    disputedUserId: ana.userId,
  });

  await t.mutation(internal.pey.ownership.freezeClabeForEveryone, { caseId });

  const betoAfterFreeze = await beto.client.query(api.users.listBankAccounts, {});
  expect(
    betoAfterFreeze.find((account) => account._id === betoAccount.bankAccountId),
  ).toMatchObject({ status: "disabled", removedReason: "frozen", frozen: true });

  // Soporte le da la CLABE al otro perfil: Pey la reporta activa, así que vuelve a recibir.
  const resolved = await t.action(internal.pey.ownership.resolveClabeSupportCase, {
    caseId,
    decision: "claimant",
  });

  expect(resolved).toMatchObject({ resolved: true });

  const betoRestored = await beto.client.query(api.users.listBankAccounts, {});
  expect(betoRestored.find((account) => account._id === betoAccount.bankAccountId)).toMatchObject({
    status: "verified",
    ownership: "confirmed",
    removedReason: null,
    frozen: false,
    isActive: true,
  });

  const relinked = await linkLiveReceivingClabe(t, carla.userId, carla.client, {
    clabe: CLABE,
    holderName: "Carla Núñez",
  });

  expect(relinked).toMatchObject({ ownership: "pending" });
});

test("una cuenta heredada sin microcobro sigue recibiendo", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_legacy_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_legacy",
  });

  const beto = await createUser(t, {
    subject: "auth_legacy_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_legacy",
  });

  const saved = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "mock_legacy_clabe",
    accountType: "clabe",
    accountNumberMasked: "•••• 5719",
    holderName: "Ana Pérez",
    status: "verified",
    setDefault: true,
  });

  expect(saved).toMatchObject({ ownership: null, created: true });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    _id: saved.bankAccountId,
    ownership: null,
    ownershipAttempts: 0,
    isActive: true,
  });

  const transfer = await beto.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@ana_legacy",
    amountCents: 10_000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  const charge = await beto.client.action(api.pey.actions.createCodiCharge, {
    orderId: transfer.orderId,
    method: "qr",
  });

  expect(charge).toMatchObject({ status: "pending", amountCents: 10_000 });
});

test("otro usuario no puede comprobar ni tocar avisos ajenos", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_private_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_private",
  });

  const beto = await createUser(t, {
    subject: "auth_private_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_private",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [alert] = await ana.client.query(api.securityAlerts.list, {});

  if (!alert) {
    throw new Error("No se creó el aviso de vinculación");
  }

  await expect(
    beto.client.action(api.pey.actions.startBankOwnershipCheck, {
      bankAccountId: linked.bankAccountId,
      method: "qr",
    }),
  ).rejects.toThrow("No tienes acceso a esta cuenta");

  await expect(
    beto.client.action(api.pey.actions.confirmBankOwnershipPayment, {
      bankAccountId: linked.bankAccountId,
    }),
  ).rejects.toThrow("No tienes acceso a esta cuenta");

  await expect(
    beto.client.mutation(api.securityAlerts.markAccountLinkedNotMe, { alertId: alert._id }),
  ).rejects.toThrow("Aviso no encontrado");

  await expect(
    beto.client.mutation(api.securityAlerts.dismiss, { alertId: alert._id }),
  ).rejects.toThrow("Aviso no encontrado");

  expect(await beto.client.query(api.securityAlerts.list, {})).toEqual([]);
  await expect(t.query(api.securityAlerts.list, {})).rejects.toThrow("Inicia sesión");
});

test("el webhook ignora un microcobro desconocido y responde 200", async () => {
  const t = createTestBackend();

  const response = await sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: {
      codiQrId: "qr_que_no_existe",
      amount: 0.01,
      metadata: {
        clabe: CLABE,
        externalMetadata: { purpose: "clabe_ownership", checkId: "no_existe" },
      },
    },
  });

  expect(response).toMatchObject({ status: 200, body: { ok: true, outcome: "ignored" } });
});

test("el backfill guarda la huella de una cuenta heredada y es idempotente", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_backfill_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_backfill",
  });

  const saved = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_legacy_backfill",
    accountType: "clabe",
    accountNumberMasked: "•••• 5719",
    holderName: "Ana Pérez",
    status: "verified",
    setDefault: true,
  });

  const first = await t.action(internal.pey.ownership.backfillClabeFingerprints, {});

  expect(first).toMatchObject({ done: true, updated: 1 });
  expect(stub.bankAccountGets()).toHaveLength(1);

  const stored = await t.run(async (ctx) => await ctx.db.get(saved.bankAccountId));
  expect(stored?.clabeFingerprint).toBe(await clabeFingerprint(CLABE, FINGERPRINT_SECRET));

  const second = await t.action(internal.pey.ownership.backfillClabeFingerprints, {});
  expect(second).toMatchObject({ done: true, updated: 0 });
  expect(stub.bankAccountGets()).toHaveLength(1);
});
