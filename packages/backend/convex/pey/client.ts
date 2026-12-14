import type { BankAccountStatus } from "../schema";
import type { PaymentLookup } from "./paymentLookup";
import type {
  CreateCodiChargeInput,
  PaymentLookupOptions,
  PeyBankAccountRaw,
  PeyBankAccountResult,
  PeyClient,
  PeyCodiChargeRaw,
  PeyCodiChargeResult,
  PeyPaymentLinkRaw,
  PeyPaymentLinkResult,
  PeyPaymentDetails,
  PeyPaymentUpdate,
  PeyTransactionRaw,
  PeyTransactionResult,
  RegisterBankAccountInput,
} from "./types";
import { normalizePaymentStatus } from "./types";

/**
 * Cliente HTTP de Pey (`https://api.pey.mx`, docs en `https://docs.pey.mx`).
 *
 * Modo mock de desarrollo:
 * Se activa si `PEY_MODE=mock`, o automáticamente cuando `PEY_API_KEY` no está
 * configurada y `PEY_MODE !== "live"`. Para forzar producción, configura
 * `PEY_API_KEY` (y opcionalmente `PEY_MODE=live`).
 */
const DEFAULT_BASE_URL = "https://api.pey.mx";
const CODI_EXPIRATION_SECONDS = 600;
export const CODI_QR_EXPIRY_GRACE_MS = 60_000;

// Banxico's window for the payer to answer a CoDi push.
export const CODI_PUSH_WINDOW_MS = 15 * 60 * 1000;

const ROUTES = {
  bankAccount: "/bank-account",
  codiQr: "/codi/qr",
  codiPush: "/codi/pn",
  paymentLink: "/payment-link",
  transactionsByCodiQr: "/transaction/codi/qr",
  transactionsByBankAccount: "/transaction/bank-account",
} as const;

const CLABE_BANKS = new Map([
  ["002", "Citibanamex"],
  ["012", "BBVA"],
  ["014", "Santander"],
  ["021", "HSBC"],
  ["030", "Bajío"],
  ["036", "Inbursa"],
  ["044", "Scotiabank"],
  ["058", "Banregio"],
  ["062", "Afirme"],
  ["072", "Banorte"],
  ["127", "Banco Azteca"],
  ["137", "BanCoppel"],
  ["638", "Nu México"],
  ["646", "STP"],
  ["722", "Mercado Pago"],
]);

function peyMode() {
  return process.env.PEY_MODE?.trim().toLowerCase();
}

export function isExplicitMockMode(): boolean {
  return peyMode() === "mock";
}

export function isMockMode(): boolean {
  const mode = peyMode();

  if (mode === "mock") {
    return true;
  }

  if (mode === "live") {
    return false;
  }

  return !process.env.PEY_API_KEY;
}

function getBaseUrl(): string {
  return (process.env.PEY_API_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/$/, "");
}

const DEFAULT_SITE_URL = "https://cozi.app";

function getMockSiteOrigin(): string {
  try {
    const { origin, protocol } = new URL(process.env.SITE_URL?.trim() ?? "");

    return protocol === "http:" || protocol === "https:" ? origin : DEFAULT_SITE_URL;
  } catch {
    return DEFAULT_SITE_URL;
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}`);
  }

  return value;
}

function bankFromClabe(digits: string): string | undefined {
  return digits.length === 18 ? CLABE_BANKS.get(digits.slice(0, 3)) : undefined;
}

export function numericRef(reference: string): string {
  const digits = reference.replaceAll(/\D/g, "").slice(0, 7);

  return digits.length > 0 ? digits : String(Date.now()).slice(-7);
}

export class PeyHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function peyFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const baseUrl = getBaseUrl();

  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  headers.set("Authorization", `Bearer ${requireEnv("PEY_API_KEY")}`);

  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
  });

  if (!response.ok) {
    // La respuesta puede contener datos del titular: no la persistimos.
    const detail = await response.text();
    throw new PeyHttpError(
      response.status,
      `Pey ${response.status} ${path}: ${detail.slice(0, 300)}`,
    );
  }

  const text = await response.text();

  if (!text.trim()) {
    // SAFETY: algunos endpoints (p. ej. POST /codi/pn) pueden responder 200 sin cuerpo.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return {} as T;
  }

  // SAFETY: el cliente confía en el contrato de Pey; los campos se validan al mapear.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(text) as T;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Respuesta de Pey sin ${field}`);
  }

  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toEpochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }

  if (typeof value === "string") {
    const parsed = Date.parse(value);

    return Number.isNaN(parsed) ? undefined : parsed;
  }

  return undefined;
}

function mapBankAccountStatus(raw: string | undefined): BankAccountStatus {
  switch (raw?.trim().toLowerCase()) {
    case "verified":
    case "active":
      return "verified";
    case "rejected":
    case "failed":
    case "error":
      return "rejected";
    case "disabled":
      return "disabled";
    default:
      return "pending";
  }
}

function findPaidTransaction(transactions: Array<PeyTransactionRaw>, expectedAmountCents?: number) {
  let fallback: (PeyPaymentUpdate & { transactionId?: string }) | undefined;

  for (const transaction of transactions) {
    const update = mapPaymentUpdate(transaction);

    if (update.status !== "succeeded") {
      continue;
    }

    const paid = {
      ...update,
      transactionId: optionalString(transaction.transactionId ?? transaction.id),
    };

    if (expectedAmountCents !== undefined && paid.amountCents === expectedAmountCents) {
      return paid;
    }

    if (!fallback || (fallback.amountCents === undefined && paid.amountCents !== undefined)) {
      fallback = paid;
    }
  }

  return fallback;
}

function mapCodiCharge(raw: PeyCodiChargeRaw, fallbackId?: string): PeyCodiChargeResult {
  const id =
    optionalString(raw.codiQrId ?? raw.id ?? raw.transactionId) ?? requireString(fallbackId, "id");

  const expiresAt =
    toEpochMs(raw.expiresAt ?? raw.expires_at) ??
    (typeof raw.expiration === "number" ? Date.now() + raw.expiration * 1000 : undefined);

  return {
    ...mapPaymentUpdate(raw),
    id,
    deepLink: optionalString(raw.deepLink ?? raw.deep_link),
    expiresAt,
    transactionId: optionalString(raw.transactionId ?? raw.transaction_id),
  };
}

function mapPaymentLink(
  raw: PeyPaymentLinkRaw,
  expectedAmountCents?: number,
): PeyPaymentLinkResult {
  const status = normalizePaymentStatus(raw.status) ?? "pending";
  const details = status === "succeeded" ? mapPaymentUpdate(raw) : undefined;

  const paid = details
    ? findPaidTransaction(raw.transactions ?? [], expectedAmountCents)
    : undefined;

  return {
    id: requireString(raw.id, "id"),
    status,
    amountCents: paid?.amountCents ?? details?.amountCents,
    paidAt: paid?.paidAt ?? details?.paidAt,
    url: requireString(raw.url ?? raw.short_url, "url"),
    expiresAt: toEpochMs(raw.expiresAt ?? raw.expires_at),
    transactionId: optionalString(raw.transactionId ?? raw.transaction_id),
  };
}

function mapPaymentUpdate(raw: PeyPaymentDetails): PeyPaymentUpdate {
  const amountCents =
    typeof raw.amount_cents === "number"
      ? raw.amount_cents
      : typeof raw.amount === "number"
        ? Math.round(raw.amount * 100)
        : undefined;

  const paidAt = toEpochMs(raw.datePaid ?? raw.paidAt ?? raw.paid_at);

  return {
    status: normalizePaymentStatus(raw.status) ?? (paidAt ? "succeeded" : "pending"),
    amountCents,
    paidAt,
    failureReason: optionalString(raw.failureReason ?? raw.failure_reason),
    payerClabe: optionalString(raw.metadata?.clabe),
  };
}

export const pey: PeyClient = {
  async createBankAccount(input: RegisterBankAccountInput): Promise<PeyBankAccountResult> {
    if (isMockMode()) {
      console.info("[pey:mock] createBankAccount", {
        accountType: input.accountType,
        last4: input.accountNumber.slice(-4),
      });

      return {
        id: `mock_ba_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
        status: "verified",
        providerStatus: "ACTIVE",
        institution: bankFromClabe(input.accountNumber) ?? "Banco (modo pruebas)",
      };
    }

    const raw = await peyFetch<PeyBankAccountRaw>(ROUTES.bankAccount, {
      method: "POST",
      body: JSON.stringify({
        clabe: input.accountNumber,
        alias: `${input.holderName.slice(0, 24)} · ${input.accountNumber.slice(-4)}`,
        name: input.holderName,
        entity: input.businessId ? "BUSINESS" : "PERSON",
      }),
    });

    return {
      id: requireString(raw.id, "id"),
      status: mapBankAccountStatus(raw.codiStatus ?? raw.status),
      providerStatus: optionalString(raw.codiStatus ?? raw.status),
      errorMessage: optionalString(raw.errorMessage),
      institution: optionalString(raw.institution) ?? bankFromClabe(input.accountNumber),
    };
  },

  async getBankAccount(id: string): Promise<PeyBankAccountResult> {
    if (isMockMode() || id.startsWith("mock_")) {
      return { id, status: "verified", providerStatus: "ACTIVE" };
    }

    const raw = await peyFetch<PeyBankAccountRaw>(
      `${ROUTES.bankAccount}/${encodeURIComponent(id)}`,
    );

    return {
      id: requireString(raw.id, "id"),
      status: mapBankAccountStatus(raw.codiStatus ?? raw.status),
      providerStatus: optionalString(raw.codiStatus ?? raw.status),
      errorMessage: optionalString(raw.errorMessage),
      institution:
        optionalString(raw.institution) ??
        (typeof raw.clabe === "string" ? bankFromClabe(raw.clabe) : undefined),
      clabe: optionalString(raw.clabe),
    };
  },

  async createCodiCharge(input: CreateCodiChargeInput): Promise<PeyCodiChargeResult> {
    if (isMockMode()) {
      const id = `mock_codi_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      console.info("[pey:mock] createCodiCharge", { id, method: input.method });

      return {
        id,
        status: "pending",
        // Stub payload so the guest checkout renders a QR; no bank app can settle it.
        qrString: input.method === "qr" ? JSON.stringify({ IDC: id, stub: true }) : undefined,
        deepLink: `codi://pay?ref=${encodeURIComponent(input.reference)}`,
        expiresAt: Date.now() + CODI_EXPIRATION_SECONDS * 1000,
      };
    }

    if (input.method === "push") {
      const raw = await peyFetch<PeyCodiChargeRaw>(ROUTES.codiPush, {
        method: "POST",
        body: JSON.stringify({
          phoneNumber: input.payerPhone,
          amount: input.amountCents / 100,
          concept: input.description,
          numRef: numericRef(input.reference),
          bankAccountId: input.bankAccountId,
          externalMetadata: input.externalMetadata,
        }),
      });

      const charge = mapCodiCharge(raw, input.externalMetadata?.reference ?? input.reference);

      // Without an expiry the push would stay the order's active charge forever.
      return { ...charge, expiresAt: charge.expiresAt ?? Date.now() + CODI_PUSH_WINDOW_MS };
    }

    const raw = await peyFetch<PeyCodiChargeRaw>(ROUTES.codiQr, {
      method: "POST",
      body: JSON.stringify({
        amount: input.amountCents / 100,
        concept: input.description,
        expiration: CODI_EXPIRATION_SECONDS,
        generateImage: false,
        numRef: numericRef(input.reference),
        bankAccountId: input.bankAccountId,
        externalMetadata: input.externalMetadata,
      }),
    });

    const charge = mapCodiCharge(raw);

    return {
      ...charge,
      qrString: requireString(raw.qrString, "qrString"),
      expiresAt: charge.expiresAt ?? Date.now() + CODI_EXPIRATION_SECONDS * 1000,
    };
  },

  async getCodiCharge(id: string, options?: PaymentLookupOptions): Promise<PeyCodiChargeResult> {
    if (isMockMode() || id.startsWith("mock_")) {
      return { id, status: "succeeded" };
    }

    // Pey pagina las transacciones del QR: `{ items, nextToken }`, la más reciente primero.
    const raw = await peyFetch<{ items?: Array<PeyTransactionRaw> }>(
      `${ROUTES.transactionsByCodiQr}/${encodeURIComponent(id)}`,
      { signal: options?.signal },
    );

    const paid = findPaidTransaction(raw.items ?? [], options?.expectedAmountCents);

    return paid ? { id, ...paid } : { id, status: "pending" };
  },

  async listBankAccountTransactions(
    id: string,
    options?: PaymentLookupOptions,
  ): Promise<
    Array<PeyPaymentUpdate & { transactionId?: string; externalMetadata?: Record<string, string> }>
  > {
    if (isMockMode() || id.startsWith("mock_")) {
      return [];
    }

    const raw = await peyFetch<{ items?: Array<PeyTransactionRaw> }>(
      `${ROUTES.transactionsByBankAccount}/${encodeURIComponent(id)}`,
      { signal: options?.signal },
    );

    return (raw.items ?? []).map((transaction) => ({
      ...mapPaymentUpdate(transaction),
      transactionId: optionalString(transaction.transactionId ?? transaction.id),
      externalMetadata: transaction.metadata?.externalMetadata,
    }));
  },

  async getPaymentLink(id: string, options?: PaymentLookupOptions): Promise<PeyPaymentLinkResult> {
    if (isMockMode() || id.startsWith("mock_")) {
      return {
        id,
        status: "succeeded",
        url: new URL(`/pay/${encodeURIComponent(id)}`, getMockSiteOrigin()).toString(),
      };
    }

    const raw = await peyFetch<PeyPaymentLinkRaw>(
      `${ROUTES.paymentLink}/${encodeURIComponent(id)}`,
      { signal: options?.signal },
    );

    return mapPaymentLink(raw, options?.expectedAmountCents);
  },

  async getTransaction(id: string, signal?: AbortSignal): Promise<PeyTransactionResult> {
    if (isMockMode() || id.startsWith("mock_")) {
      return { id, status: "succeeded", paidAt: Date.now() };
    }

    const raw = await peyFetch<PeyTransactionRaw>(`/transaction/${encodeURIComponent(id)}`, {
      signal,
    });

    return { id: requireString(raw.transactionId ?? raw.id, "id"), ...mapPaymentUpdate(raw) };
  },
};

export async function getPaymentStatus(
  lookup: PaymentLookup | null,
  options: PaymentLookupOptions,
): Promise<PeyPaymentUpdate> {
  if (
    lookup &&
    options.expiresAt !== undefined &&
    options.expiresAt <= Date.now() &&
    lookup.id.startsWith("mock_")
  ) {
    return { status: "expired" };
  }

  switch (lookup?.kind) {
    case "transaction":
      return toUpdate(await pey.getTransaction(lookup.id, options.signal));
    case "link":
      return toUpdate(await pey.getPaymentLink(lookup.id, options));
    case "bank_account_push": {
      if (isMockMode() || lookup.id.startsWith("mock_")) {
        return { status: "succeeded" };
      }

      const transactions = await pey.listBankAccountTransactions(lookup.id, options);

      const paid = transactions.find(
        (transaction) =>
          transaction.status === "succeeded" &&
          transaction.externalMetadata?.reference === lookup.attemptId,
      );

      return paid ? toUpdate(paid) : { status: "pending" };
    }

    case "codi": {
      const charge = await pey.getCodiCharge(lookup.id, options);

      const expiredWithoutPayment =
        charge.status === "pending" &&
        options.expiresAt !== undefined &&
        options.expiresAt + CODI_QR_EXPIRY_GRACE_MS <= Date.now();

      return toUpdate(expiredWithoutPayment ? { ...charge, status: "expired" } : charge);
    }

    default:
      throw new Error("El pago no tiene referencia de Pey para consultar su estado");
  }
}

function toUpdate(transaction: PeyPaymentUpdate): PeyPaymentUpdate {
  return {
    status: transaction.status,
    amountCents: transaction.amountCents,
    paidAt: transaction.paidAt,
    failureReason: transaction.failureReason,
    transactionId: transaction.transactionId,
  };
}
