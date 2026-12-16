import { afterEach, expect, test, vi } from "vitest";

import type { BackendTest } from "../../test-utils/harness";
import {
  createTestBackend,
  createUser,
  linkLiveReceivingClabe,
  sendSignedPeyWebhook,
} from "../../test-utils/harness";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { clabeFingerprint } from "../lib/clabeOwnership";

const CLABE = "012180015826225713";
const FINGERPRINT_SECRET = "test_fingerprint_secret";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type PeyCall = { path: string; body: Record<string, unknown> };

type RawPayment = Record<string, unknown>;

function stubLivePey(options: {
  clabe?: string;
  paidItems?: Array<RawPayment>;
  qrPayments?: Record<string, Array<RawPayment>>;
  bankAccountPayments?: Record<string, Array<RawPayment>>;
  failBankAccountIds?: Array<string>;
  omitClabeFor?: Array<string>;
  statusFor?: Record<string, string>;
  chargeError?: { path: "/codi/pn" | "/codi/qr"; status: number };
}) {
  const clabe = options.clabe ?? CLABE;
  let registrations = 0;
  let charges = 0;
  const calls: Array<PeyCall> = [];
  const qrPayments: Record<string, Array<RawPayment>> = options.qrPayments ?? {};
  const bankAccountPayments: Record<string, Array<RawPayment>> = options.bankAccountPayments ?? {};
  const statusFor: Record<string, string> = options.statusFor ?? {};
  const failBankAccountIds = options.failBankAccountIds ?? [];
  const omitClabeFor = options.omitClabeFor ?? [];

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

      if (failBankAccountIds.includes(id)) {
        return new Response(`Cuenta 012180015826225713 del titular no disponible`, { status: 500 });
      }

      const payload = { id, codiStatus: statusFor[id] ?? "ACTIVE" };

      if (omitClabeFor.includes(id)) {
        return Response.json(payload);
      }

      return Response.json({ ...payload, clabe });
    }

    if (path === "/codi/pn" && options.chargeError?.path === "/codi/pn") {
      return new Response("push no confirmado", { status: options.chargeError.status });
    }

    if (path === "/codi/qr" && options.chargeError?.path === "/codi/qr") {
      return new Response("qr no confirmado", { status: options.chargeError.status });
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
      const id = decodeURIComponent(path.slice("/transaction/codi/qr/".length));

      return Response.json({ items: qrPayments[id] ?? options.paidItems ?? [], nextToken: null });
    }

    if (path.startsWith("/transaction/bank-account/")) {
      const id = decodeURIComponent(path.slice("/transaction/bank-account/".length));

      return Response.json({ items: bankAccountPayments[id] ?? [], nextToken: null });
    }

    if (path.startsWith("/transaction/")) {
      const id = decodeURIComponent(path.slice("/transaction/".length));

      return Response.json(options.paidItems?.[0] ?? { id, status: "PENDING" });
    }

    throw new Error(`Ruta de Pey no esperada: ${path}`);
  });

  vi.stubEnv("PEY_MODE", "live");
  vi.stubEnv("PEY_API_KEY", "test_key");
  vi.stubEnv("CLABE_FINGERPRINT_SECRET", FINGERPRINT_SECRET);
  vi.stubEnv("COZI_BILLING_PEY_BANK_ACCOUNT_ID", "");
  vi.stubGlobal("fetch", fetchMock);

  return { fetchMock, calls, qrPayments, bankAccountPayments, statusFor };
}

async function checksFor(t: BackendTest, bankAccountId: Id<"bankAccounts">) {
  return await t.run(
    async (ctx) =>
      await ctx.db
        .query("bankOwnershipChecks")
        .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", bankAccountId))
        .order("desc")
        .collect(),
  );
}

function expectError(value: unknown): Error {
  expect(value).toBeInstanceOf(Error);

  if (!(value instanceof Error)) {
    throw new Error("Se esperaba un error");
  }

  return value;
}

function ownershipWebhook(
  t: BackendTest,
  input: { checkId: Id<"bankOwnershipChecks">; payerClabe: string; amount?: number; type?: string },
  options: { webhookId?: string } = {},
) {
  return sendSignedPeyWebhook(
    t,
    {
      type: input.type ?? "codi.pn.payment_received",
      data: {
        transactionId: `tx_${crypto.randomUUID().slice(0, 8)}`,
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

async function anaWithPhone(t: BackendTest, handle: string) {
  return await createUser(t, {
    subject: `auth_${handle}`,
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle,
    phone: "+52 55 1234 5678",
  });
}

test("un webhook con monto distinto de 1 centavo no comprueba y queda para soporte", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_amount_webhook",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_amount_webhook",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento");
  }

  const [summary] = await ana.client.query(api.users.listBankAccounts, {});
  expect(summary?.ownershipCheck).toMatchObject({
    checkId: check._id,
    method: "codi_push",
    status: "pending",
    expiresAt: expect.any(Number),
  });

  const response = await ownershipWebhook(t, {
    checkId: check._id,
    payerClabe: CLABE,
    amount: 0.02,
  });

  expect(response).toMatchObject({ status: 200, body: { ok: true, outcome: "unresolved" } });

  const stored = await t.run(async (ctx) => await ctx.db.get(check._id));
  expect(stored).toMatchObject({
    status: "pending",
    unresolvedPaymentReason: "amount_mismatch",
    unresolvedPaymentAmountCents: 2,
  });

  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "pending",
    ownershipAttempts: 0,
  });

  const unresolved = await t.query(internal.pey.ownership.listUnresolvedOwnershipPayments, {
    paginationOpts: { numItems: 10, cursor: null },
  });

  expect(unresolved.page).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ checkId: check._id, reason: "amount_mismatch", amountCents: 2 }),
    ]),
  );
});

test("«ya pagué» con monto distinto o sin monto no comprueba y lo registra para soporte", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_amount_already_paid",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_amount_paid",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento");
  }

  const lookupId = check.numRef ?? check.peyReference ?? "";

  // El intento push ya trae transactionId; aquí probamos el camino por numRef.
  await t.run(async (ctx) => await ctx.db.patch(check._id, { peyTransactionId: undefined }));

  stub.bankAccountPayments[lookupId] = [
    { id: "tx_wrong_amount", status: "PAID", amount: 0.02, metadata: { clabe: CLABE } },
  ];

  const mismatched = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(mismatched).toMatchObject({
    ownership: "pending",
    paymentSeen: true,
    unresolvedPayment: true,
    attempts: 0,
  });

  expect(await t.run(async (ctx) => await ctx.db.get(check._id))).toMatchObject({
    unresolvedPaymentReason: "amount_mismatch",
  });

  // Un pago sin monto tampoco comprueba.
  stub.bankAccountPayments[lookupId] = [
    { id: "tx_without_amount", status: "PAID", metadata: { clabe: CLABE } },
  ];

  const missingAmount = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(missingAmount).toMatchObject({ ownership: "pending", unresolvedPayment: true });
  expect(await t.run(async (ctx) => await ctx.db.get(check._id))).toMatchObject({
    unresolvedPaymentReason: "amount_missing",
  });
});

test("dos webhooks con ids distintos del mismo pago comprueban una sola vez", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_double_webhook");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento");
  }

  const [first, second] = await Promise.all([
    ownershipWebhook(t, { checkId: check._id, payerClabe: CLABE }),
    ownershipWebhook(t, { checkId: check._id, payerClabe: CLABE }),
  ]);

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect([first.body, second.body]).toEqual(
    expect.arrayContaining([expect.objectContaining({ outcome: "matched" })]),
  );

  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "confirmed",
    ownershipAttempts: 0,
  });
});

test("webhook y «ya pagué» en paralelo no duplican la confirmación ni los fallos", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await anaWithPhone(t, "ana_parallel_confirm");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check?.numRef) {
    throw new Error("El intento no guardó numRef");
  }

  stub.bankAccountPayments[check.numRef] = [
    { id: "tx_parallel", status: "PAID", amount: 0.01, metadata: { clabe: CLABE } },
  ];

  // Un push ya publicado dentro de su ventana se reutiliza, no se manda otro aviso.
  const reused = await ana.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: linked.bankAccountId,
    method: "push",
  });

  expect(reused).toMatchObject({ reused: true, checkId: check._id });

  const [webhook, paid] = await Promise.all([
    ownershipWebhook(t, { checkId: check._id, payerClabe: CLABE }),
    ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
      bankAccountId: linked.bankAccountId,
    }),
  ]);

  expect(webhook.status).toBe(200);
  // La acción pudo leer el estado antes de que el webhook terminara de confirmar.
  expect(paid).toMatchObject({ attempts: 0 });

  const [account] = await ana.client.query(api.users.listBankAccounts, {});
  expect(account).toMatchObject({
    ownership: "confirmed",
    ownershipAttempts: 0,
    ownershipLastMismatch: false,
  });
});

test("un pago a un intento anterior tras cambiar de método comprueba la cuenta", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_switch_method");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [pushCheck] = await checksFor(t, linked.bankAccountId);

  if (!pushCheck) {
    throw new Error("No se creó el push");
  }

  const qrCheck = await ana.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: linked.bankAccountId,
    method: "qr",
  });

  expect(qrCheck).toMatchObject({ method: "codi_qr", reused: false });
  // Cambiar de método no abandona el intento publicado.
  expect(await t.run(async (ctx) => await ctx.db.get(pushCheck._id))).toMatchObject({
    status: "pending",
  });

  const response = await sendSignedPeyWebhook(t, {
    type: "codi.pn.payment_received",
    data: {
      numRef: pushCheck.numRef,
      transactionId: "tx_old_push",
      amount: 0.01,
      metadata: { clabe: CLABE },
    },
  });

  expect(response).toMatchObject({ status: 200, body: { ok: true, outcome: "matched" } });

  expect(await t.run(async (ctx) => await ctx.db.get(pushCheck._id))).toMatchObject({
    status: "matched",
  });
  expect(await t.run(async (ctx) => await ctx.db.get(qrCheck.checkId))).toMatchObject({
    status: "abandoned",
  });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "confirmed",
  });
});

test("un push ambiguo no crea un segundo cobro; cambiar a QR no lo abandona", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({ chargeError: { path: "/codi/pn", status: 500 } });

  const ana = await anaWithPhone(t, "ana_ambiguous_push");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  expect(linked.ownershipCheckError).toContain("No pudimos confirmar el envío");

  const [ambiguous] = await checksFor(t, linked.bankAccountId);
  expect(ambiguous).toMatchObject({ status: "pending", method: "push" });
  expect(ambiguous?.peyReference).toBeUndefined();

  const pushCalls = stub.calls.filter((call) => call.path === "/codi/pn").length;

  await expect(
    ana.client.action(api.pey.actions.startBankOwnershipCheck, {
      bankAccountId: linked.bankAccountId,
      method: "push",
    }),
  ).rejects.toThrow("Ya te enviamos un aviso. Espera");

  expect(stub.calls.filter((call) => call.path === "/codi/pn")).toHaveLength(pushCalls);

  const qr = await ana.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: linked.bankAccountId,
    method: "qr",
  });

  expect(qr).toMatchObject({ method: "codi_qr", status: "pending" });

  if (!ambiguous) {
    throw new Error("No se creó el push ambiguo");
  }

  expect(await t.run(async (ctx) => await ctx.db.get(ambiguous._id))).toMatchObject({
    status: "pending",
  });
  expect(await checksFor(t, linked.bankAccountId)).toHaveLength(2);
});

test("un evento que no es un pago exitoso no comprueba ni suma fallos", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_not_successful");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento");
  }

  const expired = await ownershipWebhook(t, {
    checkId: check._id,
    payerClabe: CLABE,
    type: "codi.pn.payment_expired",
  });

  expect(expired).toMatchObject({ status: 200, body: { ok: true, outcome: "ignored" } });

  const failed = await sendSignedPeyWebhook(t, {
    type: "codi.pn.payment_received",
    data: {
      transactionId: "tx_failed",
      status: "FAILED",
      amount: 0.01,
      metadata: {
        clabe: CLABE,
        externalMetadata: { purpose: "clabe_ownership", checkId: check._id },
      },
    },
  });

  expect(failed).toMatchObject({ status: 200, body: { ok: true, outcome: "ignored" } });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "pending",
    ownershipAttempts: 0,
  });
});

test("una cuenta quitada no se vuelve a comprobar con un pago tardío", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_removed_late");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  const alert = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_linked",
  );

  if (!alert || !check) {
    throw new Error("Falta el aviso o el intento");
  }

  await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, { alertId: alert._id });

  const response = await ownershipWebhook(t, { checkId: check._id, payerClabe: CLABE });

  expect(response).toMatchObject({ status: 200, body: { ok: true, outcome: "frozen" } });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    status: "disabled",
    ownership: "pending",
    frozen: false,
  });
});

test("gana quien comprueba en modo live y cierra los demás intentos de la cuenta", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_claim_live");

  const beto = await createUser(t, {
    subject: "auth_claim_live_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_claim_live",
    phone: "+52 55 9999 9999",
  });

  const anaLinked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const betoLinked = await linkLiveReceivingClabe(t, beto.userId, beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  const [anaCheck] = await checksFor(t, anaLinked.bankAccountId);
  const [betoPush] = await checksFor(t, betoLinked.bankAccountId);

  if (!anaCheck || !betoPush) {
    throw new Error("Falta un intento");
  }

  const betoQr = await beto.client.action(api.pey.actions.startBankOwnershipCheck, {
    bankAccountId: betoLinked.bankAccountId,
    method: "qr",
  });

  const response = await ownershipWebhook(t, { checkId: betoPush._id, payerClabe: CLABE });

  expect(response).toMatchObject({ status: 200, body: { outcome: "matched" } });
  expect(await t.run(async (ctx) => await ctx.db.get(betoQr.checkId))).toMatchObject({
    status: "abandoned",
  });

  const anaAccounts = await ana.client.query(api.users.listBankAccounts, {});
  expect(anaAccounts.find((account) => account._id === anaLinked.bankAccountId)).toMatchObject({
    status: "disabled",
    removedReason: "claimed_elsewhere",
  });

  const anaAlerts = await ana.client.query(api.securityAlerts.list, {});
  expect(anaAlerts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "account_removed", removedReason: "claimed_elsewhere" }),
    ]),
  );

  const betoAccounts = await beto.client.query(api.users.listBankAccounts, {});
  expect(betoAccounts.find((account) => account._id === betoLinked.bankAccountId)).toMatchObject({
    ownership: "confirmed",
    status: "verified",
  });
});

test("el backfill devuelve las cuentas que fallaron y no reporta done limpio", async () => {
  const t = createTestBackend();
  stubLivePey({ failBankAccountIds: ["ba_legacy_fail"] });

  const ana = await createUser(t, {
    subject: "auth_backfill_fail",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_backfill_fail",
  });

  const ok = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_legacy_ok",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const failed = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_legacy_fail",
    accountType: "clabe",
    accountNumberMasked: "•••• 0001",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const result = await t.action(internal.pey.ownership.backfillClabeFingerprints, {});

  expect(result).toMatchObject({ done: false, pageDone: true, updated: 1, failed: 1 });
  expect(result.failedBankAccountIds).toEqual([failed.bankAccountId]);

  expect((await t.run(async (ctx) => await ctx.db.get(ok.bankAccountId)))?.clabeFingerprint).toBe(
    await clabeFingerprint(CLABE, FINGERPRINT_SECRET),
  );
});

test("el backfill desactiva una cuenta cuya huella está congelada", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_backfill_frozen",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_backfill_frozen",
  });

  const saved = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_legacy_frozen",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const now = Date.now();

  await t.run(
    async (ctx) =>
      await ctx.db.insert("clabeFreezes", {
        fingerprint: await clabeFingerprint(CLABE, FINGERPRINT_SECRET),
        status: "frozen",
        userId: ana.userId,
        reason: "not_recognized",
        createdAt: now,
        frozenAt: now,
      }),
  );

  await t.action(internal.pey.ownership.backfillClabeFingerprints, {});

  expect(await t.run(async (ctx) => await ctx.db.get(saved.bankAccountId))).toMatchObject({
    status: "disabled",
    removedReason: "frozen",
  });
  expect(
    (await ana.client.query(api.securityAlerts.list, {})).filter(
      (item) => item.kind === "account_removed",
    ),
  ).toHaveLength(1);
});

test("el backfill aplica «gana quien comprueba» ante una cuenta ya confirmada", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_backfill_loser",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_backfill_loser",
  });

  const beto = await createUser(t, {
    subject: "auth_backfill_winner",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_backfill_winner",
  });

  const fingerprint = await clabeFingerprint(CLABE, FINGERPRINT_SECRET);

  await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: beto.userId,
    peyBankAccountId: "ba_beto_winner",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Beto Ruiz",
    status: "verified",
    clabeFingerprint: fingerprint,
    ownership: "confirmed",
  });

  const loser = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_legacy_loser",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  await t.action(internal.pey.ownership.backfillClabeFingerprints, {});

  expect(await t.run(async (ctx) => await ctx.db.get(loser.bankAccountId))).toMatchObject({
    status: "disabled",
    removedReason: "claimed_elsewhere",
  });
  expect(
    (await ana.client.query(api.securityAlerts.list, {})).filter(
      (item) => item.kind === "account_removed",
    ),
  ).toHaveLength(1);
});

test("el error del proveedor se guarda sin la CLABE en claro", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_error_redaction",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_error_redaction",
  });

  const saved = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_redaction",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "rejected",
    errorMessage: "La CLABE 012180015826225713 no pertenece al titular",
  });

  const stored = await t.run(async (ctx) => await ctx.db.get(saved.bankAccountId));

  expect(stored?.errorMessage).toContain("••••");
  expect(stored?.errorMessage).not.toContain(CLABE);
});

test("un error de Pey no filtra la CLABE al refrescar ni al confirmar", async () => {
  const t = createTestBackend();
  stubLivePey({ failBankAccountIds: ["ba_live_1"] });

  const ana = await anaWithPhone(t, "ana_pey_error");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const refreshError = expectError(
    await ana.client
      .action(api.pey.actions.refreshBankAccount, { bankAccountId: linked.bankAccountId })
      .then(
        () => null,
        (error: unknown) => error,
      ),
  );

  expect(refreshError.message).not.toContain(CLABE);
  expect(refreshError.message).toContain("No se pudo consultar la cuenta con Pey");

  const confirmError = expectError(
    await ana.client
      .action(api.pey.actions.confirmBankOwnershipPayment, { bankAccountId: linked.bankAccountId })
      .then(
        () => null,
        (error: unknown) => error,
      ),
  );

  expect(confirmError.message).not.toContain(CLABE);
  expect(confirmError.message).toContain("No pudimos consultar tu cuenta con Pey");
});

test("una cuenta quitada no cuenta como pendiente y una sin comprobar no recibe", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await anaWithPhone(t, "ana_pending_state");

  const beto = await createUser(t, {
    subject: "auth_pending_state_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_pending_state",
    phone: "+52 55 7777 7777",
  });

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const betoLinked = await linkLiveReceivingClabe(t, beto.userId, beto.client, {
    clabe: CLABE,
    holderName: "Beto Ruiz",
  });

  expect((await ana.client.query(api.users.getMe, {})).hasPendingBankAccount).toBe(true);

  // Contacto sin comprobar: no puede recibir aunque la cuenta esté activa en Pey.
  await ana.client.mutation(api.contacts.save, { handle: "@beto_pending_state" });

  const contact = (await ana.client.query(api.contacts.list, {})).find((item) =>
    item.handle.includes("beto_pending_state"),
  );

  expect(contact).toMatchObject({ canReceive: false, canSend: false });

  const alert = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_linked",
  );

  if (!alert) {
    throw new Error("No se creó el aviso");
  }

  await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, { alertId: alert._id });

  expect((await ana.client.query(api.users.getMe, {})).hasPendingBankAccount).toBe(false);
  expect(linked.bankAccountId).not.toBe(betoLinked.bankAccountId);
});

test("el negocio no reporta como pendiente una cuenta quitada", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_business_pending",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_business_pending",
    phone: "+52 55 3333 4444",
  });

  const created = await ana.client.mutation(api.businesses.create, {
    name: "Taquería Ana",
    handle: "taqueria_ana",
    category: "Restaurante",
  });

  await ana.client.mutation(api.businesses.update, {
    businessId: created.businessId,
    acceptingOrders: true,
    tipsEnabled: false,
  });

  await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Taquería Ana",
    businessId: created.businessId,
  });

  expect(
    await ana.client.query(api.businesses.firstPaymentReadiness, {
      businessId: created.businessId,
    }),
  ).toMatchObject({ receivingAccount: { status: "pending" } });

  const alert = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_linked",
  );

  if (!alert) {
    throw new Error("No se creó el aviso");
  }

  await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, { alertId: alert._id });

  expect(
    await ana.client.query(api.businesses.firstPaymentReadiness, {
      businessId: created.businessId,
    }),
  ).toMatchObject({ receivingAccount: { status: "missing" } });
});

test("los avisos descartados no esconden los pendientes", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_alerts_pagination",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_alerts_pag",
  });

  const saved = await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_alerts",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const now = Date.now();

  await t.run(async (ctx) => {
    for (let index = 0; index < 60; index += 1) {
      await ctx.db.insert("securityAlerts", {
        userId: ana.userId,
        kind: "account_linked",
        bankAccountId: saved.bankAccountId,
        masked: "•••• 0000",
        dismissedAt: now - index,
        createdAt: now - index,
      });
    }

    await ctx.db.insert("securityAlerts", {
      userId: ana.userId,
      kind: "account_linked",
      bankAccountId: saved.bankAccountId,
      masked: "•••• 9999",
      createdAt: now + 1,
    });
  });

  const alerts = await ana.client.query(api.securityAlerts.list, {});

  expect(alerts.find((alert) => alert.masked === "•••• 9999")).toMatchObject({
    masked: "•••• 9999",
    handled: false,
  });
  expect(alerts.every((alert) => alert.masked !== "•••• 0000")).toBe(true);
});

test("descartar un aviso no lo marca como atendido", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_dismiss",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_dismiss",
  });

  await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_dismiss",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const [alert] = await ana.client.query(api.securityAlerts.list, {});

  if (!alert) {
    throw new Error("No se creó el aviso");
  }

  await ana.client.mutation(api.securityAlerts.dismiss, { alertId: alert._id });

  const stored = await t.run(async (ctx) => await ctx.db.get(alert._id));
  expect(stored?.dismissedAt).toEqual(expect.any(Number));
  expect(stored?.handledAt).toBeUndefined();
  expect(await ana.client.query(api.securityAlerts.list, {})).toEqual([]);
});

test("nadie más puede tocar los avisos ni las cuentas de otro", async () => {
  const t = createTestBackend();

  const ana = await createUser(t, {
    subject: "auth_review_private_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_review_private",
  });

  const beto = await createUser(t, {
    subject: "auth_review_private_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_review_private",
  });

  await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_private_review",
    accountType: "clabe",
    accountNumberMasked: "•••• 5713",
    holderName: "Ana Pérez",
    status: "verified",
  });

  const [alert] = await ana.client.query(api.securityAlerts.list, {});

  if (!alert) {
    throw new Error("No se creó el aviso");
  }

  await expect(
    beto.client.mutation(api.securityAlerts.markAccountRemovedNotRecognized, {
      alertId: alert._id,
    }),
  ).rejects.toThrow("Aviso no encontrado");

  await expect(
    beto.client.mutation(api.securityAlerts.markAccountLinkedNotMe, { alertId: alert._id }),
  ).rejects.toThrow("Aviso no encontrado");

  await expect(t.query(api.securityAlerts.list, {})).rejects.toThrow("Inicia sesión");
});

test("«ya pagué» consulta un push por /transaction/bank-account y no por el endpoint de QR", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await anaWithPhone(t, "ana_push_lookup");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check?.numRef) {
    throw new Error("El intento no guardó numRef");
  }

  // Simula un push sin transactionId conocido: debe consultarse por cuenta/numRef.
  await t.run(async (ctx) => await ctx.db.patch(check._id, { peyTransactionId: undefined }));

  stub.bankAccountPayments[check.numRef] = [
    { id: "tx_push_paid", status: "PAID", amount: 0.01, metadata: { clabe: CLABE } },
  ];

  const result = await ana.client.action(api.pey.actions.confirmBankOwnershipPayment, {
    bankAccountId: linked.bankAccountId,
  });

  expect(result).toMatchObject({ ownership: "confirmed", attempts: 0 });
  expect(
    stub.calls.filter((call) => call.path.startsWith("/transaction/bank-account/")),
  ).toHaveLength(1);
  expect(stub.calls.filter((call) => call.path.startsWith("/transaction/codi/qr/"))).toHaveLength(
    0,
  );
});

test("un webhook responde 500 cuando Pey no deja consultar la cuenta", async () => {
  const t = createTestBackend();
  stubLivePey({ failBankAccountIds: ["ba_live_1"] });

  const ana = await anaWithPhone(t, "ana_webhook_500");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!check) {
    throw new Error("No se creó el intento");
  }

  const response = await ownershipWebhook(t, { checkId: check._id, payerClabe: CLABE });

  expect(response).toMatchObject({
    status: 500,
    body: { ok: false, outcome: "pey_unavailable" },
  });
  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    ownership: "pending",
  });
});

test("un caso sin contraparte rechaza la parte ausente y solo reactiva si Pey la reporta activa", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await anaWithPhone(t, "ana_no_counterpart");

  const linked = await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const alert = (await ana.client.query(api.securityAlerts.list, {})).find(
    (item) => item.kind === "account_linked",
  );

  if (!alert) {
    throw new Error("No se creó el aviso");
  }

  const reaction = await ana.client.mutation(api.securityAlerts.markAccountLinkedNotMe, {
    alertId: alert._id,
  });

  const caseId = reaction.supportCaseId;

  if (!caseId) {
    throw new Error("No se abrió el caso");
  }

  const supportCase = await t.run(async (ctx) => await ctx.db.get(caseId));
  expect(supportCase?.claimantUserId).toBe(ana.userId);
  expect(supportCase?.disputedUserId).toBeUndefined();

  await expect(
    t.action(internal.pey.ownership.resolveClabeSupportCase, {
      caseId,
      decision: "disputed",
    }),
  ).rejects.toThrow("requiere una parte");

  stub.statusFor["ba_live_1"] = "PENDING";

  const resolved = await t.action(internal.pey.ownership.resolveClabeSupportCase, {
    caseId,
    decision: "claimant",
  });

  expect(resolved).toMatchObject({ resolved: true, bankAccountIds: [linked.bankAccountId] });

  expect((await ana.client.query(api.users.listBankAccounts, {}))[0]).toMatchObject({
    status: "pending",
    ownership: "confirmed",
    frozen: false,
  });
});

test("un numRef de un cobro normal no se confunde con el de una comprobación", async () => {
  const t = createTestBackend();
  stubLivePey({});

  const ana = await createUser(t, {
    subject: "auth_numref_normal_ana",
    name: "Ana Pérez",
    email: "ana@cozi.test",
    handle: "ana_numref_normal",
  });

  const beto = await createUser(t, {
    subject: "auth_numref_normal_beto",
    name: "Beto Ruiz",
    email: "beto@cozi.test",
    handle: "beto_numref_normal",
  });

  const carla = await createUser(t, {
    subject: "auth_numref_normal_carla",
    name: "Carla Núñez",
    email: "carla@cozi.test",
    handle: "carla_numref_normal",
  });

  await t.mutation(internal.pey.mutations.saveBankAccount, {
    userId: ana.userId,
    peyBankAccountId: "ba_ana_normal",
    accountType: "clabe",
    accountNumberMasked: "•••• 9999",
    holderName: "Ana Pérez",
    status: "verified",
    ownership: "confirmed",
    setDefault: true,
  });

  const transfer = await beto.client.mutation(api.p2p.createTransfer, {
    recipientHandle: "@ana_numref_normal",
    amountCents: 5000,
  });

  if (transfer.simulated) {
    throw new Error("Expected a real order");
  }

  const charge = await beto.client.action(api.pey.actions.createCodiCharge, {
    orderId: transfer.orderId,
    method: "qr",
  });

  const payment = await t.run(async (ctx) => await ctx.db.get(charge.paymentId));

  const linked = await linkLiveReceivingClabe(t, carla.userId, carla.client, {
    clabe: CLABE,
    holderName: "Carla Núñez",
  });

  const [check] = await checksFor(t, linked.bankAccountId);

  if (!payment?.peyReference || !check?.numRef) {
    throw new Error("Falta la referencia del cobro o el numRef del intento");
  }

  const response = await sendSignedPeyWebhook(t, {
    type: "codi.qr.payment_received",
    data: {
      codiQrId: payment.peyReference,
      numRef: check.numRef,
      transactionId: "tx_normal_payment",
      amount: 50,
      metadata: { clabe: CLABE },
    },
  });

  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ outcome: "processed" });

  // El cobro normal se pagó; la comprobación de Carla sigue pendiente.
  expect(await t.run(async (ctx) => await ctx.db.get(transfer.orderId))).toMatchObject({
    status: "paid",
  });
  expect(await t.run(async (ctx) => await ctx.db.get(check._id))).toMatchObject({
    status: "pending",
  });
});

test("dos toques simultáneos no crean dos microcobros", async () => {
  const t = createTestBackend();
  const stub = stubLivePey({});

  const ana = await anaWithPhone(t, "ana_concurrent");

  await linkLiveReceivingClabe(t, ana.userId, ana.client, {
    clabe: CLABE,
    holderName: "Ana Pérez",
  });

  const [account] = await ana.client.query(api.users.listBankAccounts, {});

  if (!account) {
    throw new Error("No se creó la cuenta");
  }

  const results = await Promise.allSettled([
    ana.client.action(api.pey.actions.startBankOwnershipCheck, {
      bankAccountId: account._id,
      method: "qr",
    }),
    ana.client.action(api.pey.actions.startBankOwnershipCheck, {
      bankAccountId: account._id,
      method: "qr",
    }),
  ]);

  expect(results.some((result) => result.status === "fulfilled")).toBe(true);
  expect(stub.calls.filter((call) => call.path === "/codi/qr")).toHaveLength(1);
  expect(await checksFor(t, account._id)).toHaveLength(2);
});

test("el correo de seguridad usa WAITLIST_EMAIL_FROM si falta el de contraseñas", async () => {
  const t = createTestBackend();

  vi.stubEnv("RESEND_API_KEY", "test_resend_key");
  vi.stubEnv("PASSWORD_RESET_EMAIL_FROM", "");
  vi.stubEnv("WAITLIST_EMAIL_FROM", "Cozi <hola@cozi.app>");

  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ id: "email_1" }),
  );

  vi.stubGlobal("fetch", fetchMock);

  const result = await t.action(internal.securityAlertEmail.deliver, {
    email: "ana@cozi.test",
    kind: "account_linked",
    masked: "•••• 5713",
  });

  expect(result).toMatchObject({ delivered: true });

  const init = fetchMock.mock.calls[0]?.[1];
  const parsed: unknown = JSON.parse(String(init?.body));

  if (typeof parsed !== "object" || parsed === null || !("from" in parsed)) {
    throw new Error("El correo no incluyó remitente");
  }

  expect(parsed.from).toBe("Cozi <hola@cozi.app>");
});
