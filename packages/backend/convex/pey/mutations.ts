import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";
import type { DatabaseReader, MutationCtx } from "../_generated/server";
import { enqueueMobileNotification } from "../mobileNotifications";
import { applyAccountChange, getReceivingBankAccount } from "../lib/bankAccounts";
import { normalizeMxPhone } from "../lib/requestSplit";
import {
  CLABE_LINK_UNAVAILABLE_MESSAGE,
  createSecurityAlert,
  isClabeBlocked,
} from "../lib/bankOwnership";
import { redactClabeSequences } from "../lib/clabeOwnership";
import { orderDeadline } from "../lib/expiry";
import {
  holdsPublicAttemptOpen,
  isPublicObligation,
  UNRESOLVED_ATTEMPT_MESSAGE,
} from "../lib/guestCheckout";
import { closeInventoryReservation, holdsInventory, reserveInventory } from "../lib/inventory";
import {
  finalizeClosureIfResolved,
  isReleasedShare,
  settleRequestShare,
} from "../lib/requestClosure";
import { neverIssued } from "../lib/shareRelease";
import {
  BANK_ACCOUNT_TRANSITIONS,
  BILL_SPLIT_TRANSITIONS,
  canTransition,
  INVOICE_TRANSITIONS,
  isOrderOpen,
  isOrderPaid,
  isTakingOrders,
  isTerminal,
  ORDER_TRANSITIONS,
  PAYMENT_TRANSITIONS,
  WEBHOOK_EVENT_TRANSITIONS,
} from "../lib/stateMachines";
import {
  bankAccountOwnershipValidator,
  bankAccountStatusValidator,
  bankAccountTypeValidator,
  paymentMethodValidator,
  paymentStatusValidator,
} from "../schema";
import type { PaymentStatus, SettlementExceptionKind } from "../schema";
import {
  findActivePayment,
  findBlockingPayment,
  UNPUBLISHED_PAYMENT_MS,
  UNPUBLISHED_PUSH_PAYMENT_MS,
} from "./queries";

const clearReconciliation = {
  reconciliationAttempts: undefined,
  nextReconciliationAt: undefined,
  reconciliationIssue: undefined,
};

/**
 * Efecto único de un pago confirmado para una factura de Cozi negocios. Igual que
 * con las órdenes, un webhook repetido (o un segundo pago) no vuelve a cobrar ni
 * deshace la factura: `paid` es terminal y solo deja registro del duplicado.
 */
async function settleInvoice(
  ctx: MutationCtx,
  invoice: Doc<"businessInvoices">,
  status: PaymentStatus,
  options: { paidAt?: number; failureReason?: string },
  isDuplicate: boolean,
  now: number,
) {
  if (status !== "succeeded") {
    if (status === "refunded" && invoice.status === "paid") {
      console.error("Se devolvió un cobro duplicado de una factura ya pagada", {
        invoiceId: invoice._id,
        amountCents: invoice.amountCents,
      });
    }

    return;
  }

  if (isDuplicate) {
    console.error("Pey confirmó un segundo pago para una factura ya pagada", {
      invoiceId: invoice._id,
      amountCents: invoice.amountCents,
    });

    return;
  }

  if (!canTransition(INVOICE_TRANSITIONS, invoice.status, "paid")) {
    console.error("La factura no puede marcarse como pagada", {
      invoiceId: invoice._id,
      from: invoice.status,
    });

    return;
  }

  await ctx.db.patch(invoice._id, {
    status: "paid",
    paidAt: options.paidAt ?? now,
    lastChargeError: undefined,
    updatedAt: now,
  });
}

/**
 * Efecto único de un pago conciliado. Es idempotente:
 * - un pago `succeeded` no se vuelve a descontar;
 * - un `refunded` es terminal;
 * - una orden ya pagada no se degrada ni descuenta inventario otra vez;
 * - un `succeeded` tardío tras liberar la reserva se registra como excepción
 *   explícita (`succeeded_after_release`) en pago y orden;
 * - un segundo pago confirmado para una orden ya pagada se marca en el pago
 *   (`duplicate_payment`) para que soporte lo devuelva o lo acredite.
 */
async function settlePayment(
  ctx: MutationCtx,
  payment: Doc<"payments">,
  status: PaymentStatus,
  options: { paidAt?: number; failureReason?: string; peyTransactionId?: string } = {},
): Promise<{ settlementException?: SettlementExceptionKind }> {
  if (status === "pending") {
    return {};
  }

  if (status === "processing") {
    if (canTransition(PAYMENT_TRANSITIONS, payment.status, status)) {
      // New activity restarts the checks, so a Payment once handed to support blocks again.
      await ctx.db.patch("payments", payment._id, {
        ...clearReconciliation,
        status,
        updatedAt: Date.now(),
      });
    }

    return {};
  }

  // Repeats, stale reports and anything after a refund change nothing. Never throw here:
  // a rollback would make Pey retry the webhook forever.
  if (!canTransition(PAYMENT_TRANSITIONS, payment.status, status)) {
    return payment.settlementException ? { settlementException: payment.settlementException } : {};
  }

  const now = Date.now();
  const order = payment.orderId ? await ctx.db.get(payment.orderId) : null;
  // Un cobro de factura no tiene orden: la liquidación mueve la factura de Cozi negocios.
  const invoice = !order && payment.invoiceId ? await ctx.db.get(payment.invoiceId) : null;
  const heldInventory = holdsInventory(payment);
  const alreadyPaid = order ? isOrderPaid(order.status) : invoice?.status === "paid";

  // A released share no longer counts toward its Request: money arriving for it is for support.
  const releasedShare =
    status === "succeeded" && !alreadyPaid && (await isReleasedShare(ctx, order));

  const isLateSuccessAfterRelease =
    status === "succeeded" &&
    !alreadyPaid &&
    (releasedShare || (Boolean(payment.reservedItems?.length) && !heldInventory));

  // Another payment already paid this order: the money arrived twice.
  const isDuplicate = status === "succeeded" && alreadyPaid;

  const consumedByProduct = new Map<Id<"products">, number>();

  if (heldInventory) {
    const consumed = await closeInventoryReservation(
      ctx,
      payment,
      status === "succeeded" && !alreadyPaid,
      now,
    );

    for (const [productId, quantity] of consumed) {
      consumedByProduct.set(productId, (consumedByProduct.get(productId) ?? 0) + quantity);
    }
  }

  await ctx.db.patch(payment._id, {
    ...clearReconciliation,
    status,
    peyTransactionId:
      status === "succeeded"
        ? (options.peyTransactionId ?? payment.peyTransactionId)
        : payment.peyTransactionId,
    paidAt:
      status === "succeeded"
        ? (options.paidAt ?? now)
        : status === "refunded"
          ? payment.paidAt
          : undefined,
    refundedAt: status === "refunded" ? now : undefined,
    failureReason: status === "failed" ? options.failureReason : undefined,
    settlementException: isLateSuccessAfterRelease
      ? "succeeded_after_release"
      : isDuplicate
        ? "duplicate_payment"
        : status === "refunded"
          ? undefined
          : payment.settlementException,
    updatedAt: now,
  });

  if (!order) {
    if (invoice) {
      await settleInvoice(ctx, invoice, status, options, isDuplicate, now);
    }

    return isDuplicate ? { settlementException: "duplicate_payment" as const } : {};
  }

  if (status === "succeeded") {
    if (isLateSuccessAfterRelease) {
      console.error("Pey confirmó un pago después de liberar su reserva", {
        paymentId: payment._id,
        orderId: order._id,
      });

      if (!order.settlementException) {
        await ctx.db.patch(order._id, {
          settlementException: {
            kind: "succeeded_after_release",
            paymentId: payment._id,
            detectedAt: now,
          },
          updatedAt: now,
        });
      }

      return { settlementException: "succeeded_after_release" };
    }

    if (isDuplicate) {
      console.error("Pey confirmó un segundo pago para una orden ya pagada", {
        paymentId: payment._id,
        orderId: order._id,
      });

      return { settlementException: "duplicate_payment" };
    }

    await ctx.db.patch(order._id, {
      status: "paid",
      paymentId: payment._id,
      paidAt: options.paidAt ?? now,
      updatedAt: now,
    });

    await reconcileOrderInventoryOnSettlement(ctx, order, payment._id, consumedByProduct, now);

    if (order.businessId) {
      await enqueueMobileNotification(ctx, order.sellerId, { kind: "paidOrder", id: order._id });
    }

    if (order.billSplitId) {
      await reconcileBillSplit(ctx, order.billSplitId, options.paidAt ?? now);
    }

    if (order.splitParentId) {
      await settleRequestShare(ctx, order.splitParentId, options.paidAt ?? now, now);
    }

    return {};
  }

  if (status === "refunded" && order.settlementException?.paymentId === payment._id) {
    await ctx.db.patch(order._id, {
      settlementException: undefined,
      updatedAt: now,
    });
  }

  if (status === "failed" || status === "expired" || (status === "refunded" && heldInventory)) {
    if (order.paymentId === payment._id && isOrderOpen(order.status)) {
      await ctx.db.patch(order._id, {
        status: "draft",
        paymentId: undefined,
        // A definitive rejection releases the attempt. Keep the buyer and QR
        // so only that buyer can try again. Local timers never release scans.
        scanPayment: undefined,
        updatedAt: now,
      });
    }
  }

  // A stopped Request may have been waiting on this attempt.
  if (order.splitParentId) {
    await finalizeClosureIfResolved(ctx, order.splitParentId, now);
  }

  return {};
}

/**
 * CoDi deposita directo en la cuenta del vendedor y Pey no tiene reembolsos:
 * el vendedor devuelve el pago duplicado por su cuenta y lo confirma aquí.
 */
export async function returnDuplicatePayment(ctx: MutationCtx, payment: Doc<"payments">) {
  if (payment.status === "refunded") {
    return;
  }

  if (payment.status !== "succeeded" || payment.settlementException !== "duplicate_payment") {
    throw new ConvexError("Este pago no está marcado como duplicado");
  }

  // Un enlace de pago cobró a la cuenta de Cozi: lo devuelve soporte, no el vendedor.
  if (payment.method === "payment_link") {
    throw new ConvexError("Soporte de Cozi devolverá este pago");
  }

  await settlePayment(ctx, payment, "refunded");
}

/** The split Request is paid when every share is confirmed; idempotent, so a replay is a no-op. */
async function reconcileBillSplit(ctx: MutationCtx, billSplitId: Id<"billSplits">, now: number) {
  const split = await ctx.db.get(billSplitId);

  if (!split || isTerminal(BILL_SPLIT_TRANSITIONS, split.status)) {
    return;
  }

  const shareOrders = await ctx.db
    .query("orders")
    .withIndex("by_bill_split", (q) => q.eq("billSplitId", billSplitId))
    .collect();

  const paidOrders = shareOrders.filter((item) => isOrderPaid(item.status));

  const paidParticipantCount = paidOrders.length;
  const collectedCents = paidOrders.reduce((sum, item) => sum + item.totalCents, 0);

  const computedStatus =
    paidParticipantCount >= split.participantCount
      ? ("settled" as const)
      : paidParticipantCount > 0
        ? ("partially_paid" as const)
        : ("open" as const);

  // Logged, not thrown: this runs while recording a confirmed payment.
  const allowed = canTransition(BILL_SPLIT_TRANSITIONS, split.status, computedStatus);

  if (!allowed) {
    console.error("La división de cuenta retrocedería de estado", {
      billSplitId,
      from: split.status,
      to: computedStatus,
    });
  }

  const nextStatus = allowed ? computedStatus : split.status;

  await ctx.db.patch(split._id, {
    collectedCents,
    paidParticipantCount,
    status: nextStatus,
    settledAt: nextStatus === "settled" ? (split.settledAt ?? now) : undefined,
    updatedAt: now,
  });
}

async function reconcileOrderInventoryOnSettlement(
  ctx: MutationCtx,
  order: Doc<"orders">,
  settledPaymentId: Id<"payments">,
  consumedByProduct: Map<Id<"products">, number>,
  now: number,
) {
  if (!order.businessId) {
    return;
  }

  // Si un intento legacy (sin reservedItems) o previo liquida la orden mientras otro
  // intento de la misma orden sostiene reservas, las consumimos aquí para no devolverlas.
  const orderPayments = await ctx.db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", order._id))
    .collect();

  for (const other of orderPayments) {
    if (other._id === settledPaymentId || !holdsInventory(other)) {
      continue;
    }

    const consumed = await closeInventoryReservation(ctx, other, true, now);

    for (const [productId, quantity] of consumed) {
      consumedByProduct.set(productId, (consumedByProduct.get(productId) ?? 0) + quantity);
    }
  }

  const orderedByProduct = new Map<Id<"products">, number>();

  for (const item of order.items) {
    if (item.productId) {
      orderedByProduct.set(
        item.productId,
        (orderedByProduct.get(item.productId) ?? 0) + item.quantity,
      );
    }
  }

  // Descuenta únicamente lo que no estaba reservado (intentos legacy o productos que
  // activaron control de inventario después de iniciar el cobro), respetando otras reservas.
  for (const [productId, orderedQty] of orderedByProduct) {
    const remainingQty = orderedQty - (consumedByProduct.get(productId) ?? 0);

    if (remainingQty <= 0) {
      continue;
    }

    const product = await ctx.db.get(productId);

    if (!product || product.stock === undefined || product.businessId !== order.businessId) {
      continue;
    }

    await ctx.db.patch(product._id, {
      stock: Math.max(product.reservedStock ?? 0, product.stock - remainingQty),
      updatedAt: now,
    });
  }
}

/**
 * A QR that never got a Pey reference was never shown to anyone; close it so a late publish
 * cannot make a second code payable. A push can reach the bank before its Pey reference arrives.
 */
export async function closeUnpublishedAttempts(ctx: MutationCtx, orderId: Id<"orders">) {
  const attempts = await ctx.db
    .query("payments")
    .withIndex("by_order", (q) => q.eq("orderId", orderId))
    .collect();

  for (const payment of attempts) {
    if (payment.status === "pending" && neverIssued(payment)) {
      await settlePayment(ctx, payment, "failed", {
        failureReason: "Intento sin publicar cerrado antes de reemplazarlo",
      });
    }
  }
}

/** Crea (o reutiliza) el intento de cobro antes de llamar a Pey. */
export const beginPayment = internalMutation({
  args: {
    orderId: v.id("orders"),
    method: paymentMethodValidator,
    attemptId: v.string(),
    amountCents: v.number(),
    requireOpenDeadline: v.optional(v.boolean()),
    orderExpiresAt: v.optional(v.number()),
    // Private record of where the funds are routed for this attempt.
    bankAccountId: v.optional(v.id("bankAccounts")),
    // Set only by the verified guest-share path. A split parent, or a share reached any other
    // way (owner, full guest checkout), can never be charged: there is no whole-total QR.
    shareCharge: v.optional(v.boolean()),
    // The guest explicitly chose a bank notification (`codi_push` only).
    guestNotification: v.optional(v.boolean()),
    scan: v.optional(
      v.object({
        token: v.string(),
        buyerId: v.id("users"),
        phone: v.string(),
        merchant: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);

    if (!order) {
      throw new ConvexError("Orden no encontrada");
    }

    if (args.guestNotification && args.method !== "codi_push") {
      throw new ConvexError("Método inválido");
    }

    // Claim the walk-in and reserve its only push in the same transaction. A concurrent
    // seller charge clears the token, so a stale preview can never switch methods.
    if (args.scan) {
      const scan = args.scan;
      const buyer = await ctx.db.get(scan.buyerId);
      const business = order.businessId && (await ctx.db.get(order.businessId));

      if (
        args.method !== "codi_push" ||
        order.paymentId ||
        order.scanToken !== scan.token ||
        !buyer?.phoneVerified ||
        !buyer.phone ||
        normalizeMxPhone(buyer.phone) !== "+52" + scan.phone ||
        order.sellerId === buyer._id ||
        (order.buyerId && order.buyerId !== buyer._id) ||
        !business ||
        !isTakingOrders(business) ||
        business.name !== scan.merchant ||
        (await getReceivingBankAccount(ctx.db, business))?._id !== args.bankAccountId
      ) {
        throw new ConvexError("Este QR Cozi ya no está disponible.");
      }

      await ctx.db.patch(order._id, {
        buyerId: buyer._id,
        scanPayment: true,
        customer: order.buyerId ? order.customer : { name: buyer.displayName },
      });
    } else if (order.scanPayment) {
      throw new ConvexError(UNRESOLVED_ATTEMPT_MESSAGE);
    } else if (order.scanToken) {
      await ctx.db.patch(order._id, { scanToken: undefined });
    }

    if (order.splitRole === "parent" || (order.splitRole === "share" && !args.shareCharge)) {
      throw new ConvexError("Este cobro se paga por partes desde su enlace");
    }

    // Stopping collection ends new attempts for every share, whoever asks and whatever the
    // payer's own state. An attempt already out stays reconciling; nothing new is issued.
    if (order.splitParentId) {
      const parent = await ctx.db.get(order.splitParentId);

      if (parent?.closure) {
        throw new ConvexError("Quien te cobra dejó de cobrar. Ya no se generan nuevos pagos.");
      }
    }

    if (order.totalCents !== args.amountCents) {
      throw new ConvexError("El monto no coincide con la orden");
    }

    if (!Number.isInteger(args.amountCents) || args.amountCents <= 0) {
      throw new ConvexError("Monto inválido");
    }

    if (!canTransition(ORDER_TRANSITIONS, order.status, "awaiting_payment")) {
      throw new ConvexError("La orden no está abierta para cobro");
    }

    if (order.settlementException) {
      throw new ConvexError(
        "Este pedido tiene un pago confirmado pendiente de revisión. No generes otro cobro.",
      );
    }

    const now = Date.now();
    const deadline = orderDeadline(order);

    if (args.requireOpenDeadline && deadline > 0 && deadline <= now) {
      // Never send anyone to ask for a new link while an earlier attempt may still settle.
      throw new ConvexError(
        (await findBlockingPayment(ctx.db, order, now))
          ? UNRESOLVED_ATTEMPT_MESSAGE
          : "Este cobro venció. Pide un enlace nuevo.",
      );
    }

    const byAttempt = await ctx.db
      .query("payments")
      .withIndex("by_attempt_id", (q) => q.eq("attemptId", args.attemptId))
      .unique();

    if (byAttempt) {
      return { existing: true, payment: byAttempt };
    }

    const active = await findActivePayment(ctx.db, args.orderId, now);

    if (active && active.method !== "payment_link") {
      if (args.orderExpiresAt !== undefined) {
        await writeOrderExpiry(ctx, args.orderId, args.orderExpiresAt);
      }

      return { existing: true, payment: active };
    }

    // Whoever asks (guest or owner), an older attempt that may still settle blocks a
    // replacement; a lapsed timer cannot release it.
    if (await findBlockingPayment(ctx.db, order, now)) {
      throw new ConvexError(UNRESOLVED_ATTEMPT_MESSAGE);
    }

    // Ya no hay enlaces de pago (ADR 0003): uno pendiente se cierra para cobrar por CoDi.
    // Si aun así lo pagan, settlePayment lo concilia como pago tardío.
    if (active) {
      await settlePayment(ctx, active, "expired");
    }

    if (isPublicObligation(order)) {
      await closeUnpublishedAttempts(ctx, args.orderId);
    }

    const previous = order.paymentId ? await ctx.db.get(order.paymentId) : null;

    if (previous && holdsInventory(previous)) {
      throw new ConvexError("El cobro anterior aún se está verificando. Intenta de nuevo.");
    }

    const reservedItems = order.businessId ? await reserveInventory(ctx, order) : undefined;

    const paymentId = await ctx.db.insert("payments", {
      orderId: args.orderId,
      businessId: order.businessId,
      attemptId: args.attemptId,
      bankAccountId: args.bankAccountId,
      method: args.method,
      guestNotification: args.guestNotification,
      status: "pending",
      amountCents: args.amountCents,
      currency: "MXN",
      reservedItems,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.patch(order._id, {
      paymentId,
      status: "awaiting_payment",
      updatedAt: now,
    });

    if (reservedItems?.length && !args.scan) {
      const isPush = args.method === "codi_push";

      await ctx.scheduler.runAfter(
        isPush ? UNPUBLISHED_PUSH_PAYMENT_MS : UNPUBLISHED_PAYMENT_MS,
        internal.pey.mutations.expireUnpublished,
        {
          paymentId,
          allowPush: isPush || undefined,
        },
      );
    }

    const payment = await ctx.db.get(paymentId);

    if (!payment) {
      throw new Error("No se pudo crear el intento de pago");
    }

    // Fresh, in this transaction: the caller's earlier read may predate the owner's opt-in.
    return {
      existing: false,
      payment,
      publicObligation: isPublicObligation(order),
    };
  },
});

/** Adjunta las referencias y artefactos que devolvió Pey. */
export const attachProvider = internalMutation({
  args: {
    paymentId: v.id("payments"),
    status: paymentStatusValidator,
    peyReference: v.string(),
    peyPaymentId: v.optional(v.string()),
    peyCodiId: v.optional(v.string()),
    peyTransactionId: v.optional(v.string()),
    qrString: v.optional(v.string()),
    deepLink: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    orderExpiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const payment = await ctx.db.get(args.paymentId);

    if (!payment) {
      throw new ConvexError("Pago no encontrado");
    }

    if (
      payment.status === "failed" ||
      payment.status === "expired" ||
      payment.status === "refunded"
    ) {
      return payment;
    }

    const order = payment.orderId ? await ctx.db.get(payment.orderId) : null;

    // A failed/expired creation response never closes a QR or push of a public obligation.
    const status = holdsPublicAttemptOpen(order, args.status) ? "pending" : args.status;

    await ctx.db.patch(payment._id, {
      ...clearReconciliation,
      status: payment.status === "pending" && status === "processing" ? status : payment.status,
      peyReference: args.peyReference,
      peyPaymentId: args.peyPaymentId,
      peyCodiId: args.peyCodiId,
      peyTransactionId: args.peyTransactionId,
      qrString: args.qrString,
      deepLink: args.deepLink,
      expiresAt: args.expiresAt,
      failureReason: undefined,
      updatedAt: Date.now(),
    });

    const updated = await ctx.db.get(payment._id);

    if (!updated) {
      throw new Error("No se pudo actualizar el pago");
    }

    if (args.orderExpiresAt !== undefined) {
      await writeOrderExpiry(ctx, payment.orderId, args.orderExpiresAt);
    }

    if (status !== "pending" && status !== "processing") {
      await settlePayment(ctx, updated, status);
      const settled = await ctx.db.get(payment._id);

      if (!settled) {
        throw new Error("No se pudo conciliar el pago");
      }

      return settled;
    }

    return updated;
  },
});

async function writeOrderExpiry(
  ctx: MutationCtx,
  orderId: Id<"orders"> | undefined,
  expiresAt: number,
) {
  if (!orderId) {
    return;
  }

  const order = await ctx.db.get(orderId);

  if (!order || isOrderPaid(order.status) || order.status === "cancelled") {
    return;
  }

  await ctx.db.patch(orderId, { expiresAt, updatedAt: Date.now() });
}

// Un QR o enlace sin publicar todavía no salió de Cozi. Un push sin referencia
// solo se libera al vencer su ventana en Banxico (allowPush=true) para no dejar
// inventario retenido indefinidamente tras un timeout o 5xx de Pey.
export async function closeUnpublishedPayment(
  ctx: MutationCtx,
  paymentId: Id<"payments">,
  allowPush = false,
) {
  const payment = await ctx.db.get(paymentId);

  if (
    payment &&
    payment.status === "pending" &&
    holdsInventory(payment) &&
    !payment.peyReference &&
    (allowPush || payment.method !== "codi_push")
  ) {
    await settlePayment(ctx, payment, "expired");
  }
}

export const expireUnpublished = internalMutation({
  args: {
    paymentId: v.id("payments"),
    allowPush: v.optional(v.boolean()),
  },
  handler: async (ctx, { paymentId, allowPush }) =>
    await closeUnpublishedPayment(ctx, paymentId, allowPush ?? false),
});

/**
 * La cuenta receptora se desactivó: cierra los intentos que todavía no salieron a Pey.
 * Un QR sin referencia nunca se mostró (su código solo llega en la respuesta que no
 * hubo) y es seguro cerrarlo. Un push o un QR ya publicados no se pueden anular y
 * siguen conciliándose: Pey no ofrece cancelación.
 */
export async function expireUnpublishedAttemptsForAccount(
  ctx: MutationCtx,
  bankAccountId: Id<"bankAccounts">,
) {
  // Solo los intentos abiertos: índice compuesto y tope por estado, nunca todo el historial.
  for (const status of ["pending", "processing"] as const) {
    const payments = await ctx.db
      .query("payments")
      .withIndex("by_bank_account_status", (q) =>
        q.eq("bankAccountId", bankAccountId).eq("status", status),
      )
      .take(100);

    for (const payment of payments) {
      if (payment.peyReference || payment.method === "codi_push") {
        continue;
      }

      await settlePayment(ctx, payment, "expired");
    }
  }
}

/** Si Pey falla antes de crear el cobro, la orden queda reutilizable. */
export const failPayment = internalMutation({
  args: {
    paymentId: v.id("payments"),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const payment = await ctx.db.get(args.paymentId);

    if (!payment) {
      throw new ConvexError("Pago no encontrado");
    }

    if (!payment.peyReference && payment.status === "pending") {
      await settlePayment(ctx, payment, "failed", { failureReason: args.reason });
    }

    return { paymentId: payment._id };
  },
});

/** Aplica el estatus consultado a Pey de forma manual o programada. */
export const applyProviderStatus = internalMutation({
  args: {
    paymentId: v.id("payments"),
    status: paymentStatusValidator,
    amountCents: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    failureReason: v.optional(v.string()),
    transactionId: v.optional(v.string()),
    reconciliationAttempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const payment = await ctx.db.get(args.paymentId);

    if (!payment) {
      throw new ConvexError("Pago no encontrado");
    }

    if (
      args.reconciliationAttempt !== undefined &&
      (payment.reconciliationAttempts !== args.reconciliationAttempt || payment.reconciliationIssue)
    ) {
      return { paymentId: payment._id, status: payment.status };
    }

    if (args.amountCents !== undefined && args.amountCents !== payment.amountCents) {
      throw new ConvexError("El monto del pago no coincide con la orden");
    }

    const order = payment.orderId ? await ctx.db.get(payment.orderId) : null;

    // Only a confirmed payment moves a public obligation: a provider failed/expired report
    // or a lookup that found nothing is not proof the QR or push can no longer be paid.
    if (!holdsPublicAttemptOpen(order, args.status)) {
      await settlePayment(ctx, payment, args.status, {
        paidAt: args.paidAt,
        failureReason: args.failureReason,
        peyTransactionId: args.transactionId,
      });
    }

    const updated = await ctx.db.get(payment._id);
    const status = updated?.status ?? args.status;

    if (updated?.settlementException) {
      return {
        paymentId: payment._id,
        status,
        settlementException: updated.settlementException,
      };
    }

    return { paymentId: payment._id, status };
  },
});

/** Guarda solo la máscara y la huella; el número completo nunca toca la base. */
export const saveBankAccount = internalMutation({
  args: {
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
    peyBankAccountId: v.string(),
    accountType: bankAccountTypeValidator,
    accountNumberMasked: v.string(),
    holderName: v.string(),
    institution: v.optional(v.string()),
    status: bankAccountStatusValidator,
    providerStatus: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    clabeFingerprint: v.optional(v.string()),
    ownership: v.optional(bankAccountOwnershipValidator),
    setDefault: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const business = args.businessId ? await ctx.db.get(args.businessId) : null;

    if (args.businessId && (!business || business.ownerId !== args.userId)) {
      throw new ConvexError("No tienes acceso a este negocio");
    }

    if (args.clabeFingerprint && (await isClabeBlocked(ctx.db, args.clabeFingerprint))) {
      throw new ConvexError(CLABE_LINK_UNAVAILABLE_MESSAGE);
    }

    // Pey devuelve un id nuevo por cada alta de la misma CLABE, así que este chequeo solo
    // cubre un reintento con el mismo id. Ya no bloquea por pertenecer a otro perfil:
    // gana quien comprueba el microcobro, no quien llegó primero.
    const byPeyId = await ctx.db
      .query("bankAccounts")
      .withIndex("by_pey_account", (q) => q.eq("peyBankAccountId", args.peyBankAccountId))
      .first();

    if (
      byPeyId &&
      byPeyId.userId === args.userId &&
      byPeyId.status !== "disabled" &&
      byPeyId.removedReason === undefined &&
      byPeyId.frozenAt === undefined
    ) {
      return {
        bankAccountId: byPeyId._id,
        status: byPeyId.status,
        ownership: byPeyId.ownership ?? null,
        created: false as const,
      };
    }

    // Misma CLABE y mismo alcance: se reutiliza la fila en lugar de duplicarla. Una fila
    // quitada o congelada no se reutiliza: el dueño real vuelve a vincular y comprobar.
    if (args.clabeFingerprint) {
      const sameClabe = (
        await ctx.db
          .query("bankAccounts")
          .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.clabeFingerprint))
          .collect()
      ).find(
        (account) =>
          account.userId === args.userId &&
          account.businessId === args.businessId &&
          account.status !== "disabled" &&
          account.status !== "rejected" &&
          account.removedReason === undefined &&
          account.frozenAt === undefined,
      );

      if (sameClabe) {
        return {
          bankAccountId: sameClabe._id,
          status: sameClabe.status,
          ownership: sameClabe.ownership ?? null,
          created: false as const,
        };
      }
    }

    const now = Date.now();

    const bankAccountId = await ctx.db.insert("bankAccounts", {
      userId: args.userId,
      businessId: args.businessId,
      peyBankAccountId: args.peyBankAccountId,
      accountType: args.accountType,
      accountNumberMasked: args.accountNumberMasked,
      holderName: args.holderName,
      institution: args.institution,
      status: args.status,
      providerStatus: args.providerStatus,
      errorMessage: args.errorMessage ? redactClabeSequences(args.errorMessage) : undefined,
      clabeFingerprint: args.clabeFingerprint,
      ownership: args.ownership,
      isDefault: false,
      createdAt: now,
      updatedAt: now,
      verifiedAt: args.status === "verified" ? now : undefined,
      lastCheckedAt: now,
    });

    await applyAccountChange(
      ctx.db,
      bankAccountId,
      { kind: "linked", setDefault: args.setDefault },
      now,
    );

    await createSecurityAlert(ctx, {
      userId: args.userId,
      kind: "account_linked",
      bankAccountId,
      masked: args.accountNumberMasked,
      now,
    });

    return {
      bankAccountId,
      status: args.status,
      ownership: args.ownership ?? null,
      created: true as const,
    };
  },
});

/** Aplica el estatus que Pey reporta a una cuenta ya guardada. */
export const updateBankAccountStatus = internalMutation({
  args: {
    bankAccountId: v.optional(v.id("bankAccounts")),
    peyBankAccountId: v.optional(v.string()),
    status: bankAccountStatusValidator,
    providerStatus: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    institution: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const account = args.bankAccountId
      ? await ctx.db.get(args.bankAccountId)
      : args.peyBankAccountId
        ? await ctx.db
            .query("bankAccounts")
            .withIndex("by_pey_account", (q) => q.eq("peyBankAccountId", args.peyBankAccountId))
            .first()
        : null;

    if (!account) {
      return { found: false, status: args.status };
    }

    const now = Date.now();

    if (!canTransition(BANK_ACCOUNT_TRANSITIONS, account.status, args.status)) {
      await ctx.db.patch(account._id, { lastCheckedAt: now });

      return { found: true, status: account.status };
    }

    await ctx.db.patch(account._id, {
      status: args.status,
      providerStatus: args.providerStatus,
      errorMessage: args.errorMessage ? redactClabeSequences(args.errorMessage) : undefined,
      lastCheckedAt: now,
      updatedAt: now,
      verifiedAt: args.status === "verified" ? (account.verifiedAt ?? now) : account.verifiedAt,
      institution: args.institution ?? account.institution,
    });

    if (args.status === "verified" && account.status !== "verified") {
      await applyAccountChange(ctx.db, account._id, { kind: "verified" }, now);
    }

    return { found: true, status: args.status };
  },
});

async function findPaymentByReferences(db: DatabaseReader, references: Array<string>) {
  for (const reference of references) {
    const byReference = await db
      .query("payments")
      .withIndex("by_pey_reference", (q) => q.eq("peyReference", reference))
      .first();

    if (byReference) {
      return byReference;
    }

    const byPaymentId = await db
      .query("payments")
      .withIndex("by_pey_payment_id", (q) => q.eq("peyPaymentId", reference))
      .first();

    if (byPaymentId) {
      return byPaymentId;
    }

    const byLinkId = await db
      .query("payments")
      .withIndex("by_pey_link_id", (q) => q.eq("peyPaymentLinkId", reference))
      .first();

    if (byLinkId) {
      return byLinkId;
    }

    const byCodiId = await db
      .query("payments")
      .withIndex("by_pey_codi_id", (q) => q.eq("peyCodiId", reference))
      .first();

    if (byCodiId) {
      return byCodiId;
    }

    const byTransactionId = await db
      .query("payments")
      .withIndex("by_pey_transaction_id", (q) => q.eq("peyTransactionId", reference))
      .first();

    if (byTransactionId) {
      return byTransactionId;
    }

    const byAttempt = await db
      .query("payments")
      .withIndex("by_attempt_id", (q) => q.eq("attemptId", reference))
      .unique();

    if (byAttempt) {
      return byAttempt;
    }
  }

  // Los links anteriores usaban publicId. Una orden puede tener varios intentos.
  for (const reference of references) {
    const order = await db
      .query("orders")
      .withIndex("by_public_id", (q) => q.eq("publicId", reference))
      .unique();

    if (order) {
      if (order.paymentId) {
        const payment = await db.get(order.paymentId);

        return payment?.reservedItems?.length ? null : payment;
      }

      const latest = await db
        .query("payments")
        .withIndex("by_order", (q) => q.eq("orderId", order._id))
        .order("desc")
        .first();

      if (latest && !latest.reservedItems?.length) {
        return latest;
      }
    }
  }

  return null;
}

/**
 * Consume un webhook de Pey en una sola transacción:
 * deduplica, concilia el pago y aplica los efectos de la orden.
 */
export const ingestWebhookEvent = internalMutation({
  args: {
    eventId: v.string(),
    type: v.string(),
    payloadHash: v.string(),
    references: v.array(v.string()),
    transactionId: v.optional(v.string()),
    status: v.optional(paymentStatusValidator),
    amountCents: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    currency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();

    const existing = await ctx.db
      .query("peyWebhookEvents")
      .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId))
      .unique();

    if (existing && isTerminal(WEBHOOK_EVENT_TRANSITIONS, existing.status)) {
      return { outcome: "duplicate" as const };
    }

    let eventDocumentId: Id<"peyWebhookEvents">;

    if (existing) {
      await ctx.db.patch(existing._id, {
        type: args.type,
        payloadHash: args.payloadHash,
        reference: args.references[0],
        status: "received",
        error: undefined,
        attempts: existing.attempts + 1,
        processedAt: undefined,
      });
      eventDocumentId = existing._id;
    } else {
      eventDocumentId = await ctx.db.insert("peyWebhookEvents", {
        eventId: args.eventId,
        type: args.type,
        payloadHash: args.payloadHash,
        reference: args.references[0],
        status: "received",
        attempts: 1,
        receivedAt: now,
      });
    }

    if (!args.status) {
      await ctx.db.patch(eventDocumentId, {
        status: "ignored",
        error: "event_without_payment_status",
        processedAt: now,
      });

      return { outcome: "ignored" as const };
    }

    if (args.references.length === 0) {
      await ctx.db.patch(eventDocumentId, {
        status: "ignored",
        error: "missing_reference",
        processedAt: now,
      });

      return { outcome: "ignored" as const };
    }

    const byTransaction = args.transactionId
      ? await ctx.db
          .query("payments")
          .withIndex("by_pey_transaction_id", (q) => q.eq("peyTransactionId", args.transactionId))
          .first()
      : null;

    const payment = byTransaction ?? (await findPaymentByReferences(ctx.db, args.references));

    if (!payment) {
      // La acción pudo no haber guardado aún las referencias. Pey reintenta.
      await ctx.db.patch(eventDocumentId, {
        error: "payment_not_found",
      });

      return { outcome: "retry" as const };
    }

    if (args.amountCents !== undefined && args.amountCents !== payment.amountCents) {
      console.error("Webhook de Pey con monto distinto", {
        eventId: args.eventId,
        paymentId: payment._id,
      });
      await ctx.db.patch(eventDocumentId, {
        status: "failed",
        error: "amount_mismatch",
        processedAt: now,
      });

      return { outcome: "mismatch" as const };
    }

    if (args.currency && args.currency.toUpperCase() !== payment.currency) {
      console.error("Webhook de Pey con moneda distinta", {
        eventId: args.eventId,
        paymentId: payment._id,
      });
      await ctx.db.patch(eventDocumentId, {
        status: "failed",
        error: "currency_mismatch",
        processedAt: now,
      });

      return { outcome: "mismatch" as const };
    }

    // Same rule for signed events, whichever identifier matched (a Request reference alone
    // included): a failed/expired report never closes a public attempt or lets one replace it.
    const paymentOrder = payment.orderId ? await ctx.db.get(payment.orderId) : null;

    if (holdsPublicAttemptOpen(paymentOrder, args.status)) {
      await ctx.db.patch(eventDocumentId, {
        status: "ignored",
        error: "public_attempt_not_closed_by_provider",
        processedAt: now,
      });

      return { outcome: "ignored" as const };
    }

    // El fallo de una transacción individual no cierra su link de pago.
    const isLinkTransactionFailure =
      holdsInventory(payment) &&
      payment.method === "payment_link" &&
      !args.type.startsWith("payment_link.") &&
      (args.status === "failed" || args.status === "expired" || args.status === "refunded");

    let settlementException: SettlementExceptionKind | undefined;

    if (!isLinkTransactionFailure) {
      let target = payment;

      if (
        args.status === "succeeded" &&
        args.transactionId &&
        payment.method === "codi_qr" &&
        (payment.status === "succeeded" || payment.status === "refunded") &&
        payment.peyTransactionId !== args.transactionId
      ) {
        // Pey allows multiple bank transfers on the same CoDi QR before expiry, each with
        // a distinct transactionId. Retain every additional receipt for Support while
        // keeping the Order/Share counted once, without guessing a legacy settlement's id.
        const attemptId = `pey_qr_tx:${payment.peyCodiId ?? payment._id}:${args.transactionId}`;

        const existingDuplicate = await ctx.db
          .query("payments")
          .withIndex("by_attempt_id", (q) => q.eq("attemptId", attemptId))
          .unique();

        if (existingDuplicate) {
          target = existingDuplicate;
        } else {
          const closedReservation =
            payment.reservedItems?.length && payment.reservationClosedAt !== undefined
              ? {
                  reservedItems: payment.reservedItems,
                  reservationClosedAt: payment.reservationClosedAt,
                }
              : undefined;

          const duplicateId = await ctx.db.insert("payments", {
            orderId: payment.orderId,
            invoiceId: payment.invoiceId,
            businessId: payment.businessId,
            attemptId,
            bankAccountId: payment.bankAccountId,
            method: payment.method,
            guestNotification: payment.guestNotification,
            status: "pending",
            amountCents: args.amountCents ?? payment.amountCents,
            currency: payment.currency,
            peyCodiId: payment.peyCodiId,
            peyTransactionId: args.transactionId,
            reservedItems: closedReservation?.reservedItems,
            reservationClosedAt: closedReservation?.reservationClosedAt,
            createdAt: now,
            updatedAt: now,
          });

          const inserted = await ctx.db.get(duplicateId);

          if (!inserted) {
            throw new Error("No se pudo registrar el pago duplicado");
          }

          target = inserted;
        }
      }

      const settled = await settlePayment(ctx, target, args.status, {
        paidAt: args.paidAt,
        peyTransactionId: args.transactionId,
      });

      settlementException = settled.settlementException;
    }

    await ctx.db.patch(eventDocumentId, {
      status: "processed",
      error: settlementException,
      processedAt: now,
    });

    return {
      outcome: settlementException ? ("settlement_exception" as const) : ("processed" as const),
    };
  },
});
