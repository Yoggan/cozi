import { afterEach, expect, test, vi } from "vitest";

import type { AuthedClient, BackendTest } from "../../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkReceivingClabe,
  sendSignedPeyWebhook,
} from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { clabeFingerprint } from "../lib/clabeOwnership";

const CLABE = "012180015826225713";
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

    if (path.startsWith("/transaction/codi/qr/")) {
      return Response.json({ items: options.paidItems ?? [], nextToken: null });
    }

    if (path.startsWith("/transaction/")) {
      return Response.json(options.paidTransaction ?? { status: "PENDING" });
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

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });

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

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });

  expect(linked.ownershipCheck).toMatchObject({ method: "codi_qr", status: "pending" });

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

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });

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

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });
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
  const relinked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });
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

  const anaAccount = await linkReceivingClabe(ana.client, {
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

  const betoAccount = await linkReceivingClabe(beto.client, {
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
        masked: "•••• 5713",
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

test("«No fui yo» congela la huella y soporte la libera al resolver el caso", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_freeze_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_freeze",
  });

  const carla = await createUser(t, {
    subject: "auth_freeze_carla",
    name: "Carla Núñez",
    email: "carla@cozi.test",
    handle: "carla_freeze",
  });

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });

  const [alert] = (await ana.client.query(api.securityAlerts.list, {})).filter(
    (item) => item.kind === "account_linked",
  );

  if (!alert) {
    throw new Error("No se creó el aviso de vinculación");
  }

  const reaction = await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, {
    alertId: alert._id,
  });

  expect(reaction).toMatchObject({ ok: true, frozen: true, sessionsRevoked: false });
  expect(reaction.supportCaseId).toEqual(expect.any(String));

  const [frozen] = await ana.client.query(api.users.listBankAccounts, {});
  expect(frozen).toMatchObject({
    _id: linked.bankAccountId,
    status: "disabled",
    removedReason: "frozen",
    frozen: true,
  });

  await expect(
    linkReceivingClabe(carla.client, { clabe: CLABE, holderName: "Carla Núñez" }),
  ).rejects.toThrow("bloqueada por seguridad");

  // Tampoco puede recibir: ya no hay cuenta activa hacia dónde mandar el dinero.
  const transfer = await carla.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@ana_freeze",
    amountCents: 10_000,
  });

  await expect(
    carla.client.action(api.pey.actions.createCodiCharge, {
      orderId: transfer.orderId,
      method: "qr",
    }),
  ).rejects.toThrow("aún no puede recibir");

  const caseId = reaction.supportCaseId;

  if (!caseId) {
    throw new Error("No se abrió el caso de soporte");
  }

  const resolved = await t.mutation(internal.pey.ownership.resolveClabeSupportCase, {
    caseId,
    decision: "claimant",
  });

  expect(resolved).toMatchObject({ resolved: true, bankAccountId: linked.bankAccountId });

  const [restored] = await ana.client.query(api.users.listBankAccounts, {});
  expect(restored).toMatchObject({ status: "verified", ownership: "confirmed", frozen: false });

  // La huella liberada se puede volver a vincular.
  const relinked = await linkReceivingClabe(carla.client, {
    clabe: CLABE,
    holderName: "Carla Núñez",
  });

  expect(relinked.ownership).toBe("confirmed");
});

test("«No lo reconozco» congela la CLABE para todos y sin decisión sigue bloqueada", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_dispute_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_dispute",
  });

  const beto = await createUser(t, {
    subject: "auth_dispute_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_dispute",
  });

  const carla = await createUser(t, {
    subject: "auth_dispute_carla",
    name: "Carla Núñez",
    email: "carla@cozi.test",
    handle: "carla_dispute",
  });

  await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });

  const betoAccount = await linkReceivingClabe(beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  const removed = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_removed",
  );

  if (!removed) {
    throw new Error("No se creó el aviso de cuenta quitada");
  }

  const reaction = await ana.client.mutation(api.securityAlerts.markAccountRemovedNotRecognized, {
    alertId: removed._id,
  });

  expect(reaction).toMatchObject({ ok: true, frozen: true });
  expect(reaction.supportCaseId).toEqual(expect.any(String));

  const betoAccounts = await beto.client.query(api.users.listBankAccounts, {});
  expect(betoAccounts.find((account) => account._id === betoAccount.bankAccountId)).toMatchObject({
    status: "disabled",
    frozen: true,
  });

  await expect(
    linkReceivingClabe(carla.client, { clabe: CLABE, holderName: "Carla Núñez" }),
  ).rejects.toThrow("bloqueada por seguridad");

  await t.mutation(internal.pey.ownership.resolveClabeSupportCase, {
    caseId: reaction.supportCaseId,
    decision: "none",
  });

  await expect(
    linkReceivingClabe(carla.client, { clabe: CLABE, holderName: "Carla Núñez" }),
  ).rejects.toThrow("bloqueada por seguridad");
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
    accountNumberMasked: "•••• 5713",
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

  const linked = await linkReceivingClabe(ana.client, { clabe: CLABE, holderName: "Ana Pérez" });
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
    accountNumberMasked: "•••• 5713",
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
