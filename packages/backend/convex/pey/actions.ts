"use node";

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import qrcode from "qrcode-generator";

import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalAction } from "../_generated/server";
import type { ActionCtx } from "../_generated/server";
import {
  clabeFingerprint,
  clabeMatches,
  nationalPhone,
  OWNERSHIP_CHECK_AMOUNT_CENTS,
  redactClabeSequences,
} from "../lib/clabeOwnership";
import { codiQrImage } from "../lib/codiQr";
import { CLABE_LINK_UNAVAILABLE_MESSAGE } from "../lib/bankOwnership";
import { expiryFromMinutes } from "../lib/expiry";
import {
  chargeDescription,
  guestCheckoutEnabled,
  guestPushEnabled,
  isPublicObligation,
  PUSH_UNAVAILABLE_MESSAGE,
  QR_ALREADY_ISSUED_MESSAGE,
  UNRESOLVED_ATTEMPT_MESSAGE,
} from "../lib/guestCheckout";
import { isDefinitiveProvisioningFailure } from "../lib/peyFailure";
import { normalizeMxPhone, phoneProofHash } from "../lib/requestSplit";
import type {
  BankAccountOwnership,
  BankAccountStatus,
  BankOwnershipCheckStatus,
  PaymentStatus,
  SettlementExceptionKind,
} from "../schema";
import { getPaymentStatus, isMockMode, numericRef, PeyHttpError, pey } from "./client";
import { getPaymentLookup } from "./paymentLookup";
import { legacyQrImageUrl } from "./qrCompatibility";
import type { PaymentHandle } from "./types";

const RECONCILIATION_CONCURRENCY = 4;

const rateLimiter = new RateLimiter(components.rateLimiter, {
  guestCharge: { kind: "fixed window", rate: 6, period: MINUTE },
  guestRefresh: { kind: "fixed window", rate: 12, period: MINUTE },
  // A bank notification interrupts a person's phone: few per number, whoever holds the link.
  guestPush: { kind: "fixed window", rate: 3, period: 10 * MINUTE },
  bankOwnership: { kind: "fixed window", rate: 6, period: MINUTE },
  bankOwnershipRefresh: { kind: "fixed window", rate: 12, period: MINUTE },
});

/** Nunca se loguea el error completo: puede traer datos del titular de la cuenta. */
function safeError(error: unknown) {
  return {
    status: error instanceof PeyHttpError ? error.status : undefined,
    reason: error instanceof Error ? error.name : "unknown",
  };
}

async function getAuthUserId(ctx: ActionCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();

  if (!identity) {
    throw new ConvexError("Inicia sesión para continuar");
  }

  return identity.subject;
}

async function loadChargeContext(ctx: ActionCtx, orderId: Id<"orders">) {
  return await ctx.runQuery(internal.pey.queries.getOrderForCharge, {
    orderId,
    authUserId: await getAuthUserId(ctx),
  });
}

function toHandle(
  payment: Doc<"payments">,
  reused: boolean,
  supportsQrString: boolean | undefined,
): PaymentHandle {
  return {
    paymentId: payment._id,
    method: payment.method,
    status: payment.status,
    amountCents: payment.amountCents,
    qrString: payment.qrString,
    qrImageUrl: legacyQrImageUrl(payment, supportsQrString),
    deepLink: payment.deepLink,
    expiresAt: payment.expiresAt,
    guestNotification: payment.guestNotification,
    reused,
  };
}

type ChargeContext = {
  order: Doc<"orders">;
  business: Doc<"businesses"> | null;
  bankAccount: Doc<"bankAccounts">;
};

async function issueCodiCharge(
  ctx: ActionCtx,
  data: ChargeContext,
  args: {
    orderId: Id<"orders">;
    method: "qr" | "push";
    supportsQrString?: boolean;
    payerPhone?: string;
    expiresInMinutes?: number;
    shareCharge?: boolean;
    guestNotification?: boolean;
    scan?: { token: string; buyerId: Id<"users">; phone: string; merchant: string };
  },
): Promise<PaymentHandle> {
  // Envíos y pedidos se crean sin plazo: el primer cobro lo fija (envío 30 min, pedido 24 h).
  const hasDeadline = data.order.expiresAt !== undefined || data.order.p2pKind === "request";

  const orderExpiresAt =
    args.expiresInMinutes !== undefined
      ? expiryFromMinutes(args.expiresInMinutes, Date.now())
      : hasDeadline
        ? undefined
        : expiryFromMinutes(data.order.p2pKind === "send" ? 30 : undefined, Date.now());

  const bankAccountId = data.bankAccount.peyBankAccountId;

  if (!bankAccountId) {
    throw new ConvexError("La cuenta receptora aún no está registrada en Pey");
  }

  const started = await ctx.runMutation(internal.pey.mutations.beginPayment, {
    orderId: args.orderId,
    method: args.method === "qr" ? "codi_qr" : "codi_push",
    attemptId: crypto.randomUUID(),
    amountCents: data.order.totalCents,
    requireOpenDeadline: args.expiresInMinutes === undefined,
    orderExpiresAt,
    bankAccountId: data.bankAccount._id,
    shareCharge: args.shareCharge,
    guestNotification: args.guestNotification,
    scan: args.scan,
  });

  if (started.existing) {
    return toHandle(started.payment, true, args.supportsQrString);
  }

  try {
    const charge = await pey.createCodiCharge({
      amountCents: data.order.totalCents,
      currency: "MXN",
      description: chargeDescription(data.order, data.business),
      reference: data.order.publicId,
      bankAccountId,
      method: args.method,
      payerPhone: args.payerPhone,
      externalMetadata: {
        reference: started.payment.attemptId,
        orderId: data.order.publicId,
      },
    });

    const payment = await ctx.runMutation(internal.pey.mutations.attachProvider, {
      paymentId: started.payment._id,
      status: charge.status,
      peyReference: charge.id,
      peyCodiId: charge.id,
      peyTransactionId: charge.transactionId,
      qrString: charge.qrString,
      deepLink: charge.deepLink,
      expiresAt: charge.expiresAt,
      orderExpiresAt,
    });

    return toHandle(payment, false, args.supportsQrString);
  } catch (error) {
    console.error("Error creando cobro CoDi", safeError(error));

    // Si se perdió la respuesta de un push (timeout/429/5xx), Pey pudo haberlo enviado
    // al banco; la reserva se libera al vencer su ventana en expireUnpublished. Ante un
    // rechazo 4xx de un cobro de negocio la liberamos de inmediato. Un cobro público nunca
    // se libera por el código HTTP (no hay prueba de que no se entregó): sigue sin resolver
    // y bloquea cualquier reemplazo. Un QR perdido jamás se mostró (su código solo llega en la
    // respuesta que no recibimos), así que no puede pagarse y es seguro reintentarlo.
    const publicObligation = started.publicObligation;

    const mayBeAtBank =
      args.method === "push" &&
      (publicObligation || Boolean(args.scan) || Boolean(started.payment.reservedItems?.length));

    if (!mayBeAtBank || (!publicObligation && isDefinitiveProvisioningFailure(error))) {
      await ctx.runMutation(internal.pey.mutations.failPayment, {
        paymentId: started.payment._id,
        reason: "No se pudo generar el cobro CoDi",
      });
    }

    if (args.scan && !isDefinitiveProvisioningFailure(error)) {
      throw new ConvexError("Estamos verificando la solicitud con tu banco. No vuelvas a pagar.");
    }

    throw new ConvexError("No se pudo generar el cobro CoDi. Intenta de nuevo.");
  }
}

/**
 * Genera el QR dinámico de CoDi o la notificación push al celular del pagador.
 * Nunca cobra dos veces la misma orden abierta: reutiliza el intento vigente.
 */
export const createCodiCharge = action({
  args: {
    orderId: v.id("orders"),
    method: v.union(v.literal("qr"), v.literal("push")),
    supportsQrString: v.optional(v.boolean()),
    payerPhone: v.optional(v.string()),
    // Solo al renovar un cobro vencido: fija un plazo nuevo para la orden.
    expiresInMinutes: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<PaymentHandle> => {
    if (args.method === "push" && !args.payerPhone) {
      throw new ConvexError("El cobro por notificación requiere el teléfono del pagador");
    }

    return await issueCodiCharge(ctx, await loadChargeContext(ctx, args.orderId), args);
  },
});

export const payMerchantQr = action({
  args: { token: v.string(), totalCents: v.number(), lastFour: v.string(), merchant: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const data = await ctx.runQuery(internal.pey.queries.getMerchantCharge, { token: args.token });

    if (
      data.order.totalCents !== args.totalCents ||
      data.phone.slice(-4) !== args.lastFour ||
      data.business.name !== args.merchant
    ) {
      throw new ConvexError("Los datos cambiaron. Revisa el pedido de nuevo.");
    }

    await issueCodiCharge(ctx, data, {
      orderId: data.order._id,
      method: "push",
      payerPhone: data.phone,
      scan: {
        token: args.token,
        buyerId: data.buyerId,
        phone: data.phone,
        merchant: args.merchant,
      },
    });
  },
});

type RefreshResult = { status: PaymentStatus; settlementException?: SettlementExceptionKind };

/**
 * Pregunta a Pey por el estado real de un intento y lo aplica. El historial de un QR solo
 * dice pagado o pendiente: en un cobro público no se infiere vencimiento con el reloj
 * (`inferExpiry: false`), solo Pey puede cerrar el intento.
 */
async function refreshPaymentRecord(
  ctx: ActionCtx,
  payment: Doc<"payments">,
  {
    inferExpiry = true,
    peyBankAccountId,
  }: { inferExpiry?: boolean; peyBankAccountId?: string } = {},
): Promise<RefreshResult> {
  if (payment.status === "succeeded" || payment.status === "refunded") {
    if (payment.settlementException) {
      return {
        status: payment.status,
        settlementException: payment.settlementException,
      };
    }

    return { status: payment.status };
  }

  const remote = await getPaymentStatus(getPaymentLookup({ ...payment, peyBankAccountId }), {
    expectedAmountCents: payment.amountCents,
    expiresAt: inferExpiry && payment.method === "codi_qr" ? payment.expiresAt : undefined,
  }).catch((error: unknown) => {
    console.error("Error consultando pago en Pey", safeError(error));
    throw new ConvexError("No se pudo consultar el pago con Pey");
  });

  const result = await ctx.runMutation(internal.pey.mutations.applyProviderStatus, {
    paymentId: payment._id,
    status: remote.status,
    amountCents: remote.amountCents,
    paidAt: remote.paidAt,
    failureReason: remote.failureReason,
    transactionId: remote.transactionId,
  });

  if (result.settlementException) {
    return {
      status: result.status,
      settlementException: result.settlementException,
    };
  }

  return { status: result.status };
}

/**
 * Fallback del webhook: consulta a Pey y aplica el estado real.
 * La web y la app normalmente solo observan la query reactiva.
 */
export const refreshPayment = action({
  args: { paymentId: v.id("payments") },
  handler: async (ctx, args): Promise<RefreshResult> => {
    const { payment, order, peyBankAccountId } = await ctx.runQuery(
      internal.pey.queries.getPaymentForRefresh,
      {
        paymentId: args.paymentId,
        authUserId: await getAuthUserId(ctx),
      },
    );

    return await refreshPaymentRecord(ctx, payment, {
      inferExpiry: !order || !isPublicObligation(order),
      peyBankAccountId,
    });
  },
});

/**
 * Issues (or reuses) the one payable attempt of a public obligation in the method the guest
 * chose. If another method is already out, nothing new is charged: it is explained instead.
 */
async function issueGuestCharge(
  ctx: ActionCtx,
  data: ChargeContext,
  method: "qr" | "push",
  options: { supportsQrString?: boolean; payerPhone?: string; shareCharge?: boolean },
): Promise<{ reused: boolean }> {
  const handle = await issueCodiCharge(ctx, data, {
    orderId: data.order._id,
    method,
    guestNotification: method === "push" || undefined,
    ...options,
  });

  // A notification the guest did not ask for (the requester's own push) is never theirs to reuse.
  if (
    handle.method !== (method === "qr" ? "codi_qr" : "codi_push") ||
    (method === "push" && !handle.guestNotification)
  ) {
    throw new ConvexError(
      method === "push" && handle.method === "codi_qr"
        ? QR_ALREADY_ISSUED_MESSAGE
        : UNRESOLVED_ATTEMPT_MESSAGE,
    );
  }

  return { reused: handle.reused };
}

/**
 * Opt-in checks for a guest bank notification. The number is used for this one request to the
 * provider and never stored; the Request-scoped hash only rate limits per number.
 */
async function guestPushNumber(
  ctx: ActionCtx,
  args: { publicId: string; phone: string; optIn: true },
): Promise<string> {
  if (!guestPushEnabled()) {
    throw new ConvexError(PUSH_UNAVAILABLE_MESSAGE);
  }

  const phone = normalizeMxPhone(args.phone);

  if (!phone) {
    throw new ConvexError("Escribe el celular de 10 dígitos que tienes activo en CoDi");
  }

  const { ok } = await rateLimiter.limit(ctx, "guestPush", {
    key: await phoneProofHash(args.publicId, phone),
  });

  if (!ok) {
    throw new ConvexError("Ya enviamos varias notificaciones a este número. Espera unos minutos.");
  }

  return phone.slice(3);
}

/**
 * Cobro CoDi QR para un invitado sin cuenta, desde el enlace de un cobro sin asignar.
 * No pide teléfono. Reutiliza el QR vigente; si hay un intento anterior que aún podría
 * liquidarse (QR vencido, push del dueño, resultado ambiguo) no emite otro: solo Pey puede
 * cerrarlo, no el reloj local.
 */
export const createGuestCodiCharge = action({
  args: {
    publicId: v.string(),
    expectedAmountCents: v.optional(v.number()),
    supportsQrString: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ reused: boolean }> => {
    if (!guestCheckoutEnabled()) {
      throw new ConvexError("Los pagos desde este enlace aún no están disponibles.");
    }

    const { ok } = await rateLimiter.limit(ctx, "guestCharge", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const data = await ctx.runQuery(internal.guestCheckout.getChargeContext, {
      publicId: args.publicId,
      expectedAmountCents: args.expectedAmountCents,
    });

    // The vigente attempt may be a push: never hand it to a guest as a QR.
    return await issueGuestCharge(ctx, data, "qr", { supportsQrString: args.supportsQrString });
  },
});

/**
 * CoDi bank notification for a full payment, only when the guest explicitly opts in and gives
 * the number enrolled in CoDi. Fail-closed outside the mock stub. Reuses the active attempt
 * and never switches method, so a QR already out can never be paid alongside a push.
 */
export const createGuestPushCharge = action({
  args: {
    publicId: v.string(),
    expectedAmountCents: v.optional(v.number()),
    phone: v.string(),
    optIn: v.literal(true),
  },
  handler: async (ctx, args): Promise<{ reused: boolean }> => {
    const payerPhone = await guestPushNumber(ctx, args);

    const { ok } = await rateLimiter.limit(ctx, "guestCharge", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const data = await ctx.runQuery(internal.guestCheckout.getChargeContext, {
      publicId: args.publicId,
      expectedAmountCents: args.expectedAmountCents,
    });

    return await issueGuestCharge(ctx, data, "push", { payerPhone });
  },
});

/**
 * CoDi QR for the share a guest claimed. The session token (issued only after the phone was
 * verified for this Request) is the proof; the amount is the share's, never the whole total.
 */
export const createGuestShareCharge = action({
  args: {
    publicId: v.string(),
    sessionToken: v.string(),
    supportsQrString: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ reused: boolean }> => {
    if (!guestCheckoutEnabled()) {
      throw new ConvexError("Los pagos desde este enlace aún no están disponibles.");
    }

    const { ok } = await rateLimiter.limit(ctx, "guestCharge", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const data = await ctx.runQuery(internal.requestSplit.getChargeContext, {
      publicId: args.publicId,
      sessionToken: args.sessionToken,
    });

    return await issueGuestCharge(ctx, data, "qr", {
      supportsQrString: args.supportsQrString,
      shareCharge: true,
    });
  },
});

/**
 * Bank notification for the share a guest claimed. The claim only keeps a Request-scoped hash
 * of the verified phone, so the number is typed again (it may differ: it is the one enrolled
 * in CoDi) and discarded after the call.
 */
export const createGuestSharePushCharge = action({
  args: {
    publicId: v.string(),
    sessionToken: v.string(),
    phone: v.string(),
    optIn: v.literal(true),
  },
  handler: async (ctx, args): Promise<{ reused: boolean }> => {
    const payerPhone = await guestPushNumber(ctx, args);

    const { ok } = await rateLimiter.limit(ctx, "guestCharge", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const data = await ctx.runQuery(internal.requestSplit.getChargeContext, {
      publicId: args.publicId,
      sessionToken: args.sessionToken,
    });

    return await issueGuestCharge(ctx, data, "push", { payerPhone, shareCharge: true });
  },
});

/** Asks Pey about the guest's own share. Returns only its status. */
export const refreshGuestSharePayment = action({
  args: { publicId: v.string(), sessionToken: v.string() },
  handler: async (ctx, args): Promise<{ status: PaymentStatus | null }> => {
    const { ok } = await rateLimiter.limit(ctx, "guestRefresh", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const payment = await ctx.runQuery(internal.requestSplit.getRefreshTarget, args);

    if (!payment) {
      return { status: null };
    }

    if (isMockMode()) {
      return { status: payment.status };
    }

    return { status: (await refreshPaymentRecord(ctx, payment, { inferExpiry: false })).status };
  },
});

/** Consulta a Pey el intento más reciente del cobro y devuelve solo su estado. */
export const refreshGuestPayment = action({
  args: { publicId: v.string() },
  handler: async (ctx, args): Promise<{ status: PaymentStatus | null }> => {
    const { ok } = await rateLimiter.limit(ctx, "guestRefresh", { key: args.publicId });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const payment = await ctx.runQuery(internal.guestCheckout.getRefreshTarget, {
      publicId: args.publicId,
    });

    if (!payment) {
      return { status: null };
    }

    // The development stub has no bank behind it: only a signed event may settle it.
    if (isMockMode()) {
      return { status: payment.status };
    }

    return { status: (await refreshPaymentRecord(ctx, payment, { inferExpiry: false })).status };
  },
});

export const reconcilePayments = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    // The development mock returns a successful payment for every lookup.
    if (isMockMode()) {
      return;
    }

    const batch = await ctx.runMutation(internal.pey.reconciliation.claimReconciliationBatch, {});

    for (let offset = 0; offset < batch.length; offset += RECONCILIATION_CONCURRENCY) {
      const group = batch.slice(offset, offset + RECONCILIATION_CONCURRENCY);

      await Promise.all(
        group.map(async ({ paymentId, lookup, attempt, amountCents, expiresAt }) => {
          try {
            const remote = await getPaymentStatus(lookup, {
              expectedAmountCents: amountCents,
              expiresAt,
              signal: AbortSignal.timeout(10_000),
            });

            await ctx.runMutation(internal.pey.mutations.applyProviderStatus, {
              paymentId,
              ...remote,
              reconciliationAttempt: attempt,
            });
          } catch {
            console.warn("Pey payment reconciliation failed", { paymentId, attempt });
          }
        }),
      );
    }
  },
});

type SavedBankAccount = {
  bankAccountId: Id<"bankAccounts">;
  status: BankAccountStatus;
  ownership: BankAccountOwnership | null;
};

type OwnershipCheckHandle = {
  checkId: Id<"bankOwnershipChecks">;
  method: "codi_qr" | "codi_push";
  status: BankOwnershipCheckStatus;
  amountCents: number;
  qrString: string | null;
  qrImageUrl: string | null;
  deepLink: string | null;
  expiresAt: number | null;
  reused: boolean;
  ownership: BankAccountOwnership;
};

function toOwnershipHandle(
  check: Doc<"bankOwnershipChecks">,
  reused: boolean,
  ownership: BankAccountOwnership,
): OwnershipCheckHandle {
  return {
    checkId: check._id,
    method: check.method === "push" ? "codi_push" : "codi_qr",
    status: check.status,
    amountCents: check.amountCents,
    qrString: check.qrString ?? null,
    qrImageUrl:
      check.qrString && check.status === "pending" ? codiQrImage(check.qrString, qrcode) : null,
    deepLink: check.deepLink ?? null,
    expiresAt: check.expiresAt ?? null,
    reused,
    ownership,
  };
}

/** Solo CLABE por ahora: la tarjeta se queda para cuentas heredadas. */
function readClabeDigits(accountNumber: string): string {
  const digits = accountNumber.replaceAll(/[\s-]/g, "");

  if (!/^\d+$/.test(digits)) {
    throw new ConvexError("El número de cuenta solo debe contener dígitos");
  }

  if (digits.length !== 18) {
    throw new ConvexError("La CLABE debe tener 18 dígitos");
  }

  return digits;
}

/**
 * Punto único de arranque del microcobro. En mock se aprueba solo; en vivo crea un CoDi
 * de $0.01 a la cuenta de Cozi (la de la API key si no hay `COZI_BILLING_PEY_BANK_ACCOUNT_ID`).
 */
async function startOwnershipCheckForAccount(
  ctx: ActionCtx,
  args: {
    viewer: Doc<"users">;
    account: Doc<"bankAccounts">;
    method: "push" | "qr";
    payerPhone?: string;
  },
): Promise<OwnershipCheckHandle> {
  const { account, viewer } = args;
  const ownership = account.ownership;

  if (ownership === "confirmed" || ownership === undefined) {
    throw new ConvexError("Esta cuenta ya está comprobada");
  }

  if (ownership === "rejected") {
    throw new ConvexError("No pudimos comprobar esta cuenta. Captúrala de nuevo.");
  }

  if (account.frozenAt !== undefined) {
    throw new ConvexError("Esta CLABE está bloqueada por seguridad. Contacta a soporte.");
  }

  if (account.accountType !== "clabe") {
    throw new ConvexError("Por ahora solo puedes comprobar una CLABE");
  }

  if (!isMockMode() && account.status !== "verified") {
    throw new ConvexError(
      "Tu cuenta aún está en proceso con Banxico. Podrás comprobarla cuando esté activa.",
    );
  }

  const payerPhone =
    args.method === "push" ? nationalPhone(args.payerPhone ?? viewer.phone) : undefined;

  if (args.method === "push" && !payerPhone) {
    throw new ConvexError("Escribe el celular de 10 dígitos que tienes activo en CoDi");
  }

  const begun = await ctx.runMutation(internal.pey.ownership.beginOwnershipCheck, {
    bankAccountId: account._id,
    userId: viewer._id,
    method: args.method,
  });

  if (isMockMode()) {
    await ctx.runMutation(internal.pey.ownership.settleOwnershipCheck, {
      checkId: begun.check._id,
      matched: true,
      compareResolved: true,
      amountCents: OWNERSHIP_CHECK_AMOUNT_CENTS,
      paidAt: Date.now(),
    });

    return {
      ...toOwnershipHandle({ ...begun.check, status: "matched" }, begun.existing, "confirmed"),
    };
  }

  if (begun.existing) {
    return toOwnershipHandle(begun.check, true, "pending");
  }

  try {
    const charge = await pey.createCodiCharge({
      amountCents: OWNERSHIP_CHECK_AMOUNT_CENTS,
      currency: "MXN",
      description: `Cozi · Comprueba tu cuenta ${account.accountNumberMasked}`,
      reference: begun.check._id,
      // Si no está configurada, Pey usa la cuenta CoDi por defecto de la API key (Cozi).
      bankAccountId: process.env.COZI_BILLING_PEY_BANK_ACCOUNT_ID?.trim() || undefined,
      method: args.method,
      payerPhone,
      externalMetadata: { purpose: "clabe_ownership", checkId: begun.check._id },
    });

    const attached = await ctx.runMutation(internal.pey.ownership.attachOwnershipProvider, {
      checkId: begun.check._id,
      peyReference: charge.id,
      peyTransactionId: charge.transactionId,
      qrString: charge.qrString,
      deepLink: charge.deepLink,
      expiresAt: charge.expiresAt,
      // El webhook de Pey lo devuelve y sirve para encontrar el intento sin metadata.
      numRef: numericRef(begun.check._id),
    });

    return toOwnershipHandle(attached ?? begun.check, false, "pending");
  } catch (error) {
    console.error("Error creando el microcobro de comprobación", safeError(error));

    const keepPending = args.method === "push" && !isDefinitiveProvisioningFailure(error);

    await ctx.runMutation(internal.pey.ownership.failOwnershipCheck, {
      checkId: begun.check._id,
      reason: keepPending
        ? "No pudimos confirmar el envío del microcobro"
        : "No se pudo generar el microcobro",
      keepPending,
    });

    throw new ConvexError(
      keepPending
        ? "No pudimos confirmar el envío. Revisa en unos minutos antes de reintentar."
        : "No pudimos iniciar la comprobación. Intenta de nuevo.",
    );
  }
}

/**
 * Vincula una cuenta CLABE receptora. El número completo solo pasa por esta acción; la
 * base guarda la huella HMAC, la referencia de Pey y la máscara. Una CLABE nueva queda
 * pendiente hasta que el microcobro de $0.01 confirme que es de quien la vincula.
 *
 * TODO(pey): si Pey ofrece hosted linking u OTP, migrar para no transportar
 * el número completo por una acción de Convex.
 */
export const linkBankAccount = action({
  args: {
    accountType: v.union(v.literal("clabe"), v.literal("card")),
    accountNumber: v.string(),
    holderName: v.string(),
    businessId: v.optional(v.id("businesses")),
    setDefault: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    bankAccountId: Id<"bankAccounts">;
    status: BankAccountStatus;
    providerStatus: string | null;
    ownership: BankAccountOwnership | null;
    ownershipCheck: OwnershipCheckHandle | null;
    ownershipCheckError: string | null;
    reused: boolean;
  }> => {
    if (args.accountType === "card") {
      throw new ConvexError(
        "Por ahora solo puedes vincular una CLABE. Las tarjetas ya vinculadas siguen funcionando.",
      );
    }

    const digits = readClabeDigits(args.accountNumber);
    const holderName = args.holderName.trim();

    if (holderName.length < 3) {
      throw new ConvexError("Escribe el nombre del titular");
    }

    const viewer = await ctx.runQuery(internal.pey.queries.getViewer, {
      authUserId: await getAuthUserId(ctx),
    });

    if (!viewer) {
      throw new ConvexError("Completa tu perfil antes de vincular una cuenta");
    }

    if (args.businessId) {
      const business = await ctx.runQuery(internal.pey.queries.getBusinessForOwner, {
        businessId: args.businessId,
        ownerId: viewer._id,
      });

      if (!business) {
        throw new ConvexError("No tienes acceso a este negocio");
      }
    }

    // Código SMS (PR #114): se exige antes de registrar la CLABE en Pey y de lanzar el microcobro.
    await ctx.runMutation(internal.securityPhone.consumeBankAccountCheck, {
      userId: viewer._id,
    });

    const fingerprint = await clabeFingerprint(digits);

    const linkState = await ctx.runQuery(internal.pey.ownership.getClabeLinkState, {
      fingerprint,
      userId: viewer._id,
      businessId: args.businessId,
    });

    if (linkState.blocked && !linkState.existing) {
      // Mismo error que una CLABE no válida: no se revela que está en disputa.
      throw new ConvexError(CLABE_LINK_UNAVAILABLE_MESSAGE);
    }

    let saved: SavedBankAccount;
    let providerStatus: string | null = null;

    if (linkState.existing) {
      saved = {
        bankAccountId: linkState.existing.bankAccountId,
        status: linkState.existing.status,
        ownership: linkState.existing.ownership,
      };
    } else {
      const account = await pey
        .createBankAccount({
          holderName,
          accountType: "clabe",
          accountNumber: digits,
          businessId: args.businessId,
        })
        .catch((error: unknown) => {
          console.error("Error vinculando cuenta con Pey", safeError(error));
          throw new ConvexError("No se pudo vincular la cuenta con Pey");
        });

      saved = await ctx.runMutation(internal.pey.mutations.saveBankAccount, {
        userId: viewer._id,
        businessId: args.businessId,
        peyBankAccountId: account.id,
        accountType: "clabe",
        accountNumberMasked: `•••• ${digits.slice(-4)}`,
        holderName,
        institution: account.institution,
        status: account.status,
        providerStatus: account.providerStatus,
        errorMessage: account.errorMessage,
        clabeFingerprint: fingerprint,
        // En mock el microcobro se aprueba solo abajo, por el mismo camino que en vivo.
        ownership: "pending",
        setDefault: args.setDefault,
      });
      providerStatus = account.providerStatus ?? null;
    }

    let ownershipCheck: OwnershipCheckHandle | null = null;
    let ownershipCheckError: string | null = null;

    if (saved.ownership === "pending" && saved.status === "verified") {
      try {
        const target = await ctx.runQuery(internal.pey.ownership.getOwnershipTarget, {
          bankAccountId: saved.bankAccountId,
          authUserId: await getAuthUserId(ctx),
        });

        ownershipCheck = await startOwnershipCheckForAccount(ctx, {
          viewer,
          account: target.account,
          method: nationalPhone(viewer.phone) ? "push" : "qr",
        });
      } catch (error) {
        ownershipCheckError = error instanceof ConvexError ? error.message : null;
        console.error("No se pudo iniciar la comprobación de la CLABE al vincular", {
          bankAccountId: saved.bankAccountId,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    }

    return {
      bankAccountId: saved.bankAccountId,
      status: saved.status,
      providerStatus,
      ownership: ownershipCheck?.ownership ?? saved.ownership,
      ownershipCheck,
      ownershipCheckError,
      reused: Boolean(linkState.existing),
    };
  },
});

/** Inicia o reintenta la comprobación de una cuenta propia, en el método que elija. */
export const startBankOwnershipCheck = action({
  args: {
    bankAccountId: v.id("bankAccounts"),
    method: v.union(v.literal("qr"), v.literal("push")),
    payerPhone: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<OwnershipCheckHandle> => {
    const { ok } = await rateLimiter.limit(ctx, "bankOwnership", {
      key: args.bankAccountId,
    });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const target = await ctx.runQuery(internal.pey.ownership.getOwnershipTarget, {
      bankAccountId: args.bankAccountId,
      authUserId: await getAuthUserId(ctx),
    });

    return await startOwnershipCheckForAccount(ctx, {
      viewer: target.viewer,
      account: target.account,
      method: args.method,
      payerPhone: args.payerPhone,
    });
  },
});

type OwnershipStatusReport = {
  bankAccountId: Id<"bankAccounts">;
  checkId: Id<"bankOwnershipChecks"> | null;
  checkStatus: BankOwnershipCheckStatus | null;
  ownership: BankAccountOwnership | null;
  attempts: number;
  lastAttemptMismatched: boolean;
  paymentSeen: boolean;
  unresolvedPayment: boolean;
};

function ownershipStatusReport(
  current: { account: Doc<"bankAccounts">; latestCheck: Doc<"bankOwnershipChecks"> | null },
  paymentSeen: boolean,
  unresolvedPayment: boolean,
): OwnershipStatusReport {
  return {
    bankAccountId: current.account._id,
    checkId: current.latestCheck?._id ?? null,
    checkStatus: current.latestCheck?.status ?? null,
    ownership: current.account.ownership ?? null,
    attempts: current.account.ownershipFailedAttempts ?? 0,
    lastAttemptMismatched: current.account.ownershipLastMismatchAt !== undefined,
    paymentSeen,
    unresolvedPayment,
  };
}

type OwnershipPaymentLookup = {
  status: PaymentStatus;
  amountCents?: number;
  paidAt?: number;
  transactionId?: string;
  payerClabe?: string;
};

/**
 * Consulta un intento con el endpoint correcto: transacción, QR o `/transaction/bank-account`
 * para push. Nunca usa el endpoint de QR con un id de push.
 */
async function lookupOwnershipPayment(
  check: Doc<"bankOwnershipChecks">,
): Promise<OwnershipPaymentLookup | null> {
  if (check.peyTransactionId) {
    return await pey.getTransaction(check.peyTransactionId);
  }

  if (check.method === "qr") {
    return check.peyReference ? await pey.getCodiCharge(check.peyReference) : null;
  }

  const id = check.numRef ?? check.peyReference;

  if (!id) {
    return null;
  }

  const transactions = await pey.listBankAccountTransactions(id);
  const paid = transactions.find((transaction) => transaction.status === "succeeded");

  return paid ?? transactions[0] ?? null;
}

/**
 * "Ya pagué": consulta todos los intentos vivos de la cuenta en Pey y aplica el mismo
 * resultado que el webhook. Solo el dueño de la cuenta puede consultarlo. Idempotente:
 * un intento ya liquidado solo se reporta, no se vuelve a comprobar ni suma intentos.
 */
export const confirmBankOwnershipPayment = action({
  args: { bankAccountId: v.id("bankAccounts") },
  handler: async (ctx, args): Promise<OwnershipStatusReport> => {
    const { ok } = await rateLimiter.limit(ctx, "bankOwnershipRefresh", {
      key: args.bankAccountId,
    });

    if (!ok) {
      throw new ConvexError("Demasiados intentos. Espera un momento y vuelve a intentar.");
    }

    const authUserId = await getAuthUserId(ctx);

    const target = await ctx.runQuery(internal.pey.ownership.getOwnershipTarget, {
      bankAccountId: args.bankAccountId,
      authUserId,
    });

    const { account } = target;

    if (account.ownership === "confirmed" || account.ownership === undefined) {
      return ownershipStatusReport(target, true, false);
    }

    const checks: Array<Doc<"bankOwnershipChecks">> = await ctx.runQuery(
      internal.pey.ownership.listOwnershipChecks,
      { bankAccountId: account._id },
    );

    // Todos los intentos vivos, no solo el último: cambiar de método deja el anterior pagable.
    const live = checks.filter(
      (check) => check.status === "pending" || check.status === "abandoned",
    );

    if (live.length === 0) {
      return ownershipStatusReport(target, false, false);
    }

    if (isMockMode()) {
      const pending = live.find((check) => check.status === "pending") ?? live[0];

      await ctx.runMutation(internal.pey.ownership.settleOwnershipCheck, {
        checkId: pending._id,
        matched: true,
        compareResolved: true,
        amountCents: OWNERSHIP_CHECK_AMOUNT_CENTS,
        paidAt: Date.now(),
      });

      const updated = await ctx.runQuery(internal.pey.ownership.getOwnershipTarget, {
        bankAccountId: args.bankAccountId,
        authUserId,
      });

      return ownershipStatusReport(updated, true, false);
    }

    let accountClabe: string | undefined;

    if (account.peyBankAccountId) {
      try {
        accountClabe = (await pey.getBankAccount(account.peyBankAccountId)).clabe;
      } catch (error) {
        // Nunca se propaga el cuerpo del error de Pey: puede traer CLABE o titular.
        console.error("Error consultando la cuenta en Pey", safeError(error));
        throw new ConvexError("No pudimos consultar tu cuenta con Pey. Intenta de nuevo.");
      }
    }

    let paymentSeen = false;
    let unresolved = false;

    for (const check of live) {
      let remote: OwnershipPaymentLookup | null;

      try {
        remote = await lookupOwnershipPayment(check);
      } catch (error) {
        console.error("Error consultando el microcobro en Pey", safeError(error));
        throw new ConvexError("No pudimos consultar tu pago con Pey. Intenta de nuevo.");
      }

      // Solo un pago exitoso comprueba.
      if (!remote || remote.status !== "succeeded") {
        continue;
      }

      paymentSeen = true;

      // Sin monto verificado o distinto de 1 centavo no se comprueba: queda para soporte.
      if (remote.amountCents !== OWNERSHIP_CHECK_AMOUNT_CENTS) {
        await ctx.runMutation(internal.pey.ownership.settleOwnershipCheck, {
          checkId: check._id,
          matched: false,
          compareResolved: true,
          amountCents: remote.amountCents,
          paidAt: remote.paidAt,
          transactionId: remote.transactionId,
          unresolved: {
            reason: remote.amountCents === undefined ? "amount_missing" : "amount_mismatch",
            amountCents: remote.amountCents,
            paidAt: remote.paidAt,
            transactionId: remote.transactionId,
          },
        });
        unresolved = true;
        continue;
      }

      if (!accountClabe || !remote.payerClabe) {
        await ctx.runMutation(internal.pey.ownership.settleOwnershipCheck, {
          checkId: check._id,
          matched: false,
          compareResolved: true,
          amountCents: remote.amountCents,
          paidAt: remote.paidAt,
          transactionId: remote.transactionId,
          unresolved: {
            reason: accountClabe ? "payer_clabe_missing" : "account_clabe_missing",
            amountCents: remote.amountCents,
            paidAt: remote.paidAt,
            transactionId: remote.transactionId,
          },
        });
        unresolved = true;
        continue;
      }

      const matched = clabeMatches(accountClabe, remote.payerClabe);

      await ctx.runMutation(internal.pey.ownership.settleOwnershipCheck, {
        checkId: check._id,
        matched,
        compareResolved: true,
        amountCents: remote.amountCents,
        paidAt: remote.paidAt,
        transactionId: remote.transactionId,
      });

      if (matched) {
        break;
      }
    }

    const updated = await ctx.runQuery(internal.pey.ownership.getOwnershipTarget, {
      bankAccountId: args.bankAccountId,
      authUserId,
    });

    return ownershipStatusReport(
      updated,
      paymentSeen,
      unresolved && updated.account.ownership !== "confirmed",
    );
  },
});

/**
 * Consulta a Pey el estatus real de una cuenta y lo aplica. El webhook es la
 * fuente primaria; esto es el fallback para cuando una entrega se pierde.
 */
export const refreshBankAccount = action({
  args: { bankAccountId: v.id("bankAccounts") },
  handler: async (
    ctx,
    args,
  ): Promise<{
    status: BankAccountStatus;
    providerStatus: string | null;
    errorMessage: string | null;
    lastCheckedAt: number;
  }> => {
    const { account } = await ctx.runQuery(internal.pey.queries.getBankAccountForRefresh, {
      bankAccountId: args.bankAccountId,
      authUserId: await getAuthUserId(ctx),
    });

    if (!account.peyBankAccountId) {
      throw new ConvexError("La cuenta aún no está registrada en Pey");
    }

    const remote = await pey.getBankAccount(account.peyBankAccountId).catch((error: unknown) => {
      console.error("Error consultando cuenta en Pey", safeError(error));
      throw new ConvexError("No se pudo consultar la cuenta con Pey");
    });

    const result = await ctx.runMutation(internal.pey.mutations.updateBankAccountStatus, {
      bankAccountId: account._id,
      status: remote.status,
      providerStatus: remote.providerStatus,
      errorMessage: remote.errorMessage,
      institution: remote.institution,
    });

    return {
      status: result.status,
      providerStatus: remote.providerStatus ?? null,
      errorMessage: remote.errorMessage ? redactClabeSequences(remote.errorMessage) : null,
      lastCheckedAt: Date.now(),
    };
  },
});
