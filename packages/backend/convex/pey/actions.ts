"use node";

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";

import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalAction } from "../_generated/server";
import type { ActionCtx } from "../_generated/server";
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
import type { BankAccountStatus, PaymentStatus, SettlementExceptionKind } from "../schema";
import { getPaymentStatus, isMockMode, pey } from "./client";
import { getPaymentLookup } from "./paymentLookup";
import { legacyQrImageUrl } from "./qrCompatibility";
import type { PaymentHandle } from "./types";

const RECONCILIATION_CONCURRENCY = 4;

const rateLimiter = new RateLimiter(components.rateLimiter, {
  guestCharge: { kind: "fixed window", rate: 6, period: MINUTE },
  guestRefresh: { kind: "fixed window", rate: 12, period: MINUTE },
  // A bank notification interrupts a person's phone: few per number, whoever holds the link.
  guestPush: { kind: "fixed window", rate: 3, period: 10 * MINUTE },
});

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
    console.error("Error creando cobro CoDi", error);

    // Si se perdió la respuesta de un push (timeout/429/5xx), Pey pudo haberlo enviado
    // al banco; la reserva se libera al vencer su ventana en expireUnpublished. Ante un
    // rechazo 4xx de un cobro de negocio la liberamos de inmediato. Un cobro público nunca
    // se libera por el código HTTP (no hay prueba de que no se entregó): sigue sin resolver
    // y bloquea cualquier reemplazo. Un QR perdido jamás se mostró (su código solo llega en la
    // respuesta que no recibimos), así que no puede pagarse y es seguro reintentarlo.
    const publicObligation = started.publicObligation;

    const mayBeAtBank =
      args.method === "push" &&
      (publicObligation || Boolean(started.payment.reservedItems?.length));

    if (!mayBeAtBank || (!publicObligation && isDefinitiveProvisioningFailure(error))) {
      await ctx.runMutation(internal.pey.mutations.failPayment, {
        paymentId: started.payment._id,
        reason: "No se pudo generar el cobro CoDi",
      });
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

type RefreshResult = { status: PaymentStatus; settlementException?: SettlementExceptionKind };

/**
 * Pregunta a Pey por el estado real de un intento y lo aplica. El historial de un QR solo
 * dice pagado o pendiente: en un cobro público no se infiere vencimiento con el reloj
 * (`inferExpiry: false`), solo Pey puede cerrar el intento.
 */
async function refreshPaymentRecord(
  ctx: ActionCtx,
  payment: Doc<"payments">,
  { inferExpiry = true }: { inferExpiry?: boolean } = {},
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

  const remote = await getPaymentStatus(getPaymentLookup(payment), {
    expectedAmountCents: payment.amountCents,
    expiresAt: inferExpiry && payment.method === "codi_qr" ? payment.expiresAt : undefined,
  }).catch((error: unknown) => {
    console.error("Error consultando pago en Pey", error);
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
    const { payment, order } = await ctx.runQuery(internal.pey.queries.getPaymentForRefresh, {
      paymentId: args.paymentId,
      authUserId: await getAuthUserId(ctx),
    });

    return await refreshPaymentRecord(ctx, payment, {
      inferExpiry: !order || !isPublicObligation(order),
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

/**
 * Vincula una cuenta CLABE/tarjeta receptora. El número completo solo pasa
 * por esta acción; la base guarda la referencia de Pey y la máscara.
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
  }> => {
    const digits = args.accountNumber.replaceAll(/[\s-]/g, "");

    if (!/^\d+$/.test(digits)) {
      throw new ConvexError("El número de cuenta solo debe contener dígitos");
    }

    if (args.accountType === "clabe" && digits.length !== 18) {
      throw new ConvexError("La CLABE debe tener 18 dígitos");
    }

    if (args.accountType === "card" && (digits.length < 15 || digits.length > 19)) {
      throw new ConvexError("El número de tarjeta no es válido");
    }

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

    await ctx.runMutation(internal.securityPhone.consumeBankAccountCheck, {
      userId: viewer._id,
    });

    const account = await pey
      .createBankAccount({
        holderName,
        accountType: args.accountType,
        accountNumber: digits,
        businessId: args.businessId,
      })
      .catch((error: unknown) => {
        console.error("Error vinculando cuenta con Pey", error);
        throw new ConvexError("No se pudo vincular la cuenta con Pey");
      });

    const saved = await ctx.runMutation(internal.pey.mutations.saveBankAccount, {
      userId: viewer._id,
      businessId: args.businessId,
      peyBankAccountId: account.id,
      accountType: args.accountType,
      accountNumberMasked: `•••• ${digits.slice(-4)}`,
      holderName,
      institution: account.institution,
      status: account.status,
      providerStatus: account.providerStatus,
      errorMessage: account.errorMessage,
      setDefault: args.setDefault,
    });

    return {
      bankAccountId: saved.bankAccountId,
      status: account.status,
      providerStatus: account.providerStatus ?? null,
    };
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
      console.error("Error consultando cuenta en Pey", error);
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
      errorMessage: remote.errorMessage ?? null,
      lastCheckedAt: Date.now(),
    };
  },
});
