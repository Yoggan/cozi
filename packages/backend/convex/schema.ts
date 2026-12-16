import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import type { Infer } from "convex/values";

import { businessTimeZones } from "./lib/businessDay";

/** Canales desde los que nace una orden. */
export const orderChannelValidator = v.union(
  v.literal("pos"),
  v.literal("whatsapp"),
  v.literal("instagram"),
  v.literal("p2p"),
);

export const orderStatusValidator = v.union(
  v.literal("draft"),
  v.literal("awaiting_payment"),
  v.literal("paid"),
  v.literal("fulfilled"),
  v.literal("cancelled"),
  v.literal("expired"),
);

export const paymentMethodValidator = v.union(
  v.literal("codi_qr"),
  v.literal("codi_push"),
  v.literal("payment_link"),
);

export const paymentStatusValidator = v.union(
  v.literal("pending"),
  v.literal("processing"),
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("expired"),
  v.literal("refunded"),
);

export const refundAlternativeValidator = v.union(
  v.literal("deliver_missing_items"),
  v.literal("replace_items"),
  v.literal("correct_order"),
);

export const refundRequestReasonValidator = v.union(
  v.literal("incomplete_order"),
  v.literal("order_not_received"),
  v.literal("incorrect_order"),
  v.literal("quality_issue"),
  v.literal("other"),
);

export const refundDeclineReasonValidator = v.union(
  v.literal("order_delivered_as_agreed"),
  v.literal("issue_already_resolved"),
  v.literal("other"),
);

export const refundEvidenceSourceValidator = v.union(
  v.object({ kind: v.literal("buyer_intake") }),
  v.object({ kind: v.literal("seller_note") }),
  v.object({ kind: v.literal("seller_link_note") }),
  v.object({ kind: v.literal("submission"), evidenceId: v.id("refundEvidence") }),
);

export const refundSupportDecisionValidator = v.union(
  v.object({
    kind: v.literal("approve"),
    reason: v.union(v.literal("order_issue_confirmed"), v.literal("seller_refund_confirmed")),
  }),
  v.object({
    kind: v.literal("deny"),
    reason: v.union(
      v.literal("claim_not_supported"),
      v.literal("issue_already_resolved"),
      v.literal("refund_ineligible"),
    ),
  }),
);

export const settlementExceptionKindValidator = v.union(
  v.literal("succeeded_after_release"),
  v.literal("duplicate_payment"),
);

export const bankAccountTypeValidator = v.union(v.literal("clabe"), v.literal("card"));

export const bankAccountStatusValidator = v.union(
  v.literal("pending"),
  v.literal("verified"),
  v.literal("rejected"),
  v.literal("disabled"),
);

/** `undefined` = cuenta heredada al microcobro: se trata como comprobada. */
export const bankAccountOwnershipValidator = v.union(
  v.literal("pending"),
  v.literal("confirmed"),
  v.literal("rejected"),
);

export const bankAccountRemovedReasonValidator = v.union(
  v.literal("claimed_elsewhere"),
  v.literal("not_me"),
  v.literal("frozen"),
  v.literal("support"),
);

export const bankOwnershipCheckStatusValidator = v.union(
  v.literal("pending"),
  v.literal("matched"),
  v.literal("mismatched"),
  v.literal("abandoned"),
);

export const clabeFreezeStatusValidator = v.union(v.literal("frozen"), v.literal("released"));

export const clabeSupportCaseStatusValidator = v.union(v.literal("open"), v.literal("resolved"));

export const clabeSupportCaseDecisionValidator = v.union(
  v.literal("claimant"),
  v.literal("disputed"),
  v.literal("none"),
);

export const securityAlertKindValidator = v.union(
  v.literal("account_linked"),
  v.literal("account_removed"),
);

export const businessStatusValidator = v.union(v.literal("active"), v.literal("paused"));

export const businessTimeZoneValidator = v.union(
  ...businessTimeZones.map(({ value }) => v.literal(value)),
);

export const businessPromptStateValidator = v.union(
  v.literal("pending"),
  v.literal("dismissed"),
  v.literal("completed"),
);

export const handleOwnerTypeValidator = v.union(v.literal("user"), v.literal("business"));

export const chatChannelValidator = v.union(v.literal("whatsapp"), v.literal("instagram"));

export const chatSessionStatusValidator = v.union(
  v.literal("bot"),
  v.literal("human"),
  v.literal("closed"),
);

export const invoiceStatusValidator = v.union(
  v.literal("pending"),
  v.literal("paid"),
  v.literal("overdue"),
  v.literal("void"),
);

/** La factura fiscal (CFDI) llega en una fase posterior; hoy toda factura está en `none`. */
export const invoiceFacturaStateValidator = v.union(
  v.literal("none"),
  v.literal("requested"),
  v.literal("issued"),
  v.literal("cancelled"),
);

export const billSplitModeValidator = v.union(v.literal("equal"), v.literal("custom"));

export const billSplitStatusValidator = v.union(
  v.literal("open"),
  v.literal("partially_paid"),
  v.literal("settled"),
  v.literal("cancelled"),
);

export type OrderChannel = Infer<typeof orderChannelValidator>;

export type OrderStatus = Infer<typeof orderStatusValidator>;

export type PaymentMethod = Infer<typeof paymentMethodValidator>;

export type PaymentStatus = Infer<typeof paymentStatusValidator>;

export type SettlementExceptionKind = Infer<typeof settlementExceptionKindValidator>;

export type BankAccountType = Infer<typeof bankAccountTypeValidator>;

export type BankAccountStatus = Infer<typeof bankAccountStatusValidator>;

export type BankAccountOwnership = Infer<typeof bankAccountOwnershipValidator>;

export type BankAccountRemovedReason = Infer<typeof bankAccountRemovedReasonValidator>;

export type BankOwnershipCheckStatus = Infer<typeof bankOwnershipCheckStatusValidator>;

export type SecurityAlertKind = Infer<typeof securityAlertKindValidator>;

export type BillSplitMode = Infer<typeof billSplitModeValidator>;

export type BillSplitStatus = Infer<typeof billSplitStatusValidator>;

export type InvoiceStatus = Infer<typeof invoiceStatusValidator>;

export type InvoiceFacturaState = Infer<typeof invoiceFacturaStateValidator>;

/** Snapshot de precio: la orden no cambia si el producto cambia después. */
export const orderItemValidator = v.object({
  productId: v.optional(v.id("products")),
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
  totalCents: v.number(),
  note: v.optional(v.string()),
});

export const orderCustomerValidator = v.object({
  name: v.optional(v.string()),
  phone: v.optional(v.string()),
  handle: v.optional(v.string()),
});

const chatMessageValidator = v.object({
  role: v.union(v.literal("customer"), v.literal("assistant"), v.literal("system")),
  text: v.string(),
  at: v.number(),
  orderId: v.optional(v.id("orders")),
});

export default defineSchema({
  /**
   * Perfil de dominio. La identidad y las sesiones viven en el componente
   * Better Auth; aquí solo se enlaza con `authUserId` (identity.subject).
   */
  users: defineTable({
    authUserId: v.string(),
    displayName: v.string(),
    phone: v.optional(v.string()), // E.164
    phoneVerified: v.boolean(),
    avatarStorageId: v.optional(v.id("_storage")),
    bio: v.optional(v.string()),
    // Solo existe en cuentas creadas después del onboarding de negocios.
    businessPromptState: v.optional(businessPromptStateValidator),
    accountType: v.optional(v.union(v.literal("personal"), v.literal("business"))),
    onboardingCompletedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_auth_user", ["authUserId"])
    .index("by_phone", ["phone"])
    .index("by_avatar_storage", ["avatarStorageId"]),

  /**
   * Registro único de handles para que `@usuario` y `@negocio` compartan
   * namespace. Es la fuente de verdad del routing de cozi.mx/@handle.
   */
  handles: defineTable({
    handle: v.string(), // minúsculas, sin @
    ownerType: handleOwnerTypeValidator,
    userId: v.optional(v.id("users")),
    businessId: v.optional(v.id("businesses")),
    createdAt: v.number(),
  })
    .index("by_handle", ["handle"])
    .index("by_user", ["userId"])
    .index("by_business", ["businessId"]),

  waitlist: defineTable({
    email: v.string(),
    handle: v.string(),
    tokenHash: v.string(),
    confirmationExpiresAt: v.number(),
    confirmedAt: v.optional(v.number()),
    reservationExpiresAt: v.optional(v.number()),
    claimant: v.optional(v.string()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_handle_and_reservationExpiresAt", ["handle", "reservationExpiresAt"])
    .index("by_email_and_reservationExpiresAt", ["email", "reservationExpiresAt"])
    .index("by_confirmedAt_and_confirmationExpiresAt", ["confirmedAt", "confirmationExpiresAt"]),

  /**
   * Agenda personal de @handles. `nickname` es solo para el dueño; el perfil
   * real sigue viviendo en `users` y puede cambiar sin romper el contacto.
   */
  contacts: defineTable({
    ownerId: v.id("users"),
    handleId: v.id("handles"),
    nickname: v.optional(v.string()),
    lastUsedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_handle", ["ownerId", "handleId"]),

  /**
   * Cuenta receptora en Pey. Nunca guardamos CLABE/tarjeta completa:
   * Pey es la fuente de verdad y aquí solo queda la referencia y la máscara.
   */
  testTransfers: defineTable({
    senderId: v.id("users"),
    recipientId: v.id("users"),
    senderHandle: v.string(),
    recipientHandle: v.string(),
    amountCents: v.number(),
    note: v.optional(v.string()),
  })
    .index("by_sender", ["senderId"])
    .index("by_recipient", ["recipientId"]),

  bankAccounts: defineTable({
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
    peyBankAccountId: v.optional(v.string()),
    accountType: bankAccountTypeValidator,
    accountNumberMasked: v.string(), // "•••• 1234"
    holderName: v.string(),
    institution: v.optional(v.string()),
    status: bankAccountStatusValidator,
    providerStatus: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    isDefault: v.boolean(),
    // Microcobro "Comprueba tu cuenta". `undefined` = cuenta heredada, ya comprobada.
    ownership: v.optional(bankAccountOwnershipValidator),
    ownershipFailedAttempts: v.optional(v.number()),
    ownershipLastMismatchAt: v.optional(v.number()),
    // HMAC-SHA256 de la CLABE. La CLABE completa nunca se guarda. `undefined` hasta el backfill.
    clabeFingerprint: v.optional(v.string()),
    // Por qué se quitó la cuenta del perfil (si aplica). Se desactiva al mismo tiempo.
    removedReason: v.optional(bankAccountRemovedReasonValidator),
    // Se congeló su huella por una disputa ("No lo reconozco"/"No fui yo").
    frozenAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    lastCheckedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_business", ["businessId"])
    .index("by_pey_account", ["peyBankAccountId"])
    .index("by_clabe_fingerprint", ["clabeFingerprint"])
    .index("by_status", ["status"]),

  /**
   * Intento del microcobro de $0.01 que comprueba que la CLABE capturada es de quien la
   * vincula. La referencia de Pey (IDC) se resuelve en el webhook y en "ya pagué".
   */
  bankOwnershipChecks: defineTable({
    bankAccountId: v.id("bankAccounts"),
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
    method: v.union(v.literal("push"), v.literal("qr")),
    status: bankOwnershipCheckStatusValidator,
    amountCents: v.number(),
    peyReference: v.optional(v.string()),
    peyTransactionId: v.optional(v.string()),
    qrString: v.optional(v.string()),
    deepLink: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    // `numRef` que Cozi manda a Pey. El webhook y "ya pagué" lo usan cuando falta `externalMetadata`.
    numRef: v.optional(v.string()),
    failureReason: v.optional(v.string()),
    eventId: v.optional(v.string()),
    // Pago de Pey que llegó pero no se pudo resolver: para revisión de soporte.
    unresolvedPaymentAt: v.optional(v.number()),
    unresolvedPaymentReason: v.optional(v.string()),
    unresolvedPaymentAmountCents: v.optional(v.number()),
    unresolvedPaymentTransactionId: v.optional(v.string()),
    settledAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_bank_account_created", ["bankAccountId", "createdAt"])
    .index("by_pey_reference", ["peyReference"])
    .index("by_pey_transaction_id", ["peyTransactionId"])
    .index("by_num_ref", ["numRef"])
    .index("by_unresolved_payment_at", ["unresolvedPaymentAt"])
    .index("by_status", ["status"]),

  /**
   * Huella de CLABE congelada por una disputa. Mientras esté `frozen`, ninguna cuenta con
   * esa huella puede recibir ni volver a vincularse. Soporte la libera al resolver el caso.
   */
  clabeFreezes: defineTable({
    fingerprint: v.string(),
    status: clabeFreezeStatusValidator,
    // Quién pidió el congelamiento ("No fui yo" / "No lo reconozco").
    userId: v.id("users"),
    reason: v.union(v.literal("not_me"), v.literal("not_recognized")),
    supportCaseId: v.optional(v.id("clabeSupportCases")),
    createdAt: v.number(),
    frozenAt: v.number(),
    releasedAt: v.optional(v.number()),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_status", ["status"]),

  /**
   * Caso de soporte de una CLABE disputada: la cuenta que la comprobó (claimant) y, si
   * existe, la que la tenía antes y la reportó (disputed). Se resuelve desde el dashboard.
   */
  clabeSupportCases: defineTable({
    fingerprint: v.string(),
    status: clabeSupportCaseStatusValidator,
    decision: v.optional(clabeSupportCaseDecisionValidator),
    openedByAction: v.union(v.literal("not_me"), v.literal("not_recognized")),
    claimantUserId: v.id("users"),
    claimantBankAccountId: v.id("bankAccounts"),
    disputedUserId: v.optional(v.id("users")),
    disputedBankAccountId: v.optional(v.id("bankAccounts")),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
    resolvedBy: v.optional(v.string()),
  })
    .index("by_fingerprint_status", ["fingerprint", "status"])
    .index("by_status_createdAt", ["status", "createdAt"]),

  /**
   * Aviso de seguridad dentro de la app. `account_linked` se crea al vincular una CLABE;
   * `account_removed` cuando otro perfil la comprobó y se la quitamos. Ambos llevan acción.
   */
  securityAlerts: defineTable({
    userId: v.id("users"),
    kind: securityAlertKindValidator,
    bankAccountId: v.id("bankAccounts"),
    masked: v.string(),
    handledAt: v.optional(v.number()),
    handledAction: v.optional(v.union(v.literal("not_me"), v.literal("not_recognized"))),
    supportCaseId: v.optional(v.id("clabeSupportCases")),
    dismissedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_user_created", ["userId", "createdAt"]),

  businesses: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    logoStorageId: v.optional(v.id("_storage")),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    status: businessStatusValidator,
    acceptingOrders: v.boolean(),
    tipsEnabled: v.boolean(),
    timeZone: v.optional(businessTimeZoneValidator),
    defaultBankAccountId: v.optional(v.id("bankAccounts")),
    channels: v.object({
      whatsapp: v.optional(
        v.object({
          phoneNumberId: v.string(),
          displayName: v.optional(v.string()),
          enabled: v.boolean(),
        }),
      ),
      instagram: v.optional(
        v.object({
          accountId: v.string(),
          username: v.optional(v.string()),
          enabled: v.boolean(),
        }),
      ),
    }),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_logo_storage", ["logoStorageId"])
    .index("by_status", ["status"])
    .index("by_whatsapp_phone_number_id", ["channels.whatsapp.phoneNumberId"])
    .index("by_instagram_account_id", ["channels.instagram.accountId"]),

  products: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    description: v.optional(v.string()),
    priceCents: v.number(), // MXN en centavos, nunca floats
    sku: v.optional(v.string()),
    category: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    stock: v.optional(v.number()), // undefined = sin control de inventario
    reservedStock: v.optional(v.number()), // unidades incluidas en stock con un cobro abierto
    active: v.boolean(),
    source: v.union(v.literal("manual"), v.literal("vision")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_business", ["businessId"])
    .index("by_image_storage", ["imageStorageId"])
    .index("by_business_active", ["businessId", "active"])
    .index("by_business_sku", ["businessId", "sku"]),

  /**
   * Subidas de fotos de producto en curso antes de adjuntarlas a un producto.
   * Permite reutilizar una sola subida en reintentos y limpiar archivos
   * abandonados de forma acotada y segura por dueño.
   */
  pendingProductPhotos: defineTable({
    businessId: v.id("businesses"),
    ownerId: v.id("users"),
    storageId: v.id("_storage"),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_business", ["businessId"])
    .index("by_owner", ["ownerId"])
    .index("by_expires_at", ["expiresAt"]),

  /**
   * Una orden es el contrato con el comprador. `publicId` es el token
   * improbable que se usa en cozi.mx/pagar/:publicId; no se expone el _id.
   */
  orders: defineTable({
    scanToken: v.optional(v.string()),
    scanPayment: v.optional(v.boolean()),
    publicId: v.string(),
    businessId: v.optional(v.id("businesses")), // ausente en P2P
    sellerId: v.id("users"), // receptor; en negocio es el dueño
    buyerId: v.optional(v.id("users")), // si el comprador ya es usuario Cozi
    channel: orderChannelValidator,
    // "send" = lo inicia el pagador; "request" = lo inicia el receptor.
    p2pKind: v.optional(v.union(v.literal("send"), v.literal("request"))),
    // Owner opt-in: anyone with the link may pay this unassigned Request. One-way, never
    // implied by being unassigned, and says nothing about who the payer is.
    publicCheckout: v.optional(v.boolean()),
    // Once the total changes, guests must send the amount or split version they saw.
    requestTotalEdited: v.optional(v.boolean()),
    // "parent" is a Request collected in shares (never payable as a whole); "share" is the
    // fixed portion a guest claimed. Neither can use the full checkout or an owner whole-total QR.
    splitRole: v.optional(v.union(v.literal("parent"), v.literal("share"))),
    splitParentId: v.optional(v.id("orders")),
    // Bumped on every setup save; absent on Requests split before custom amounts (= 0).
    splitVersion: v.optional(v.number()),
    // The requester stopped collecting a split Request. New claims and attempts stop at once;
    // `finalizedAt` is set only when no attempt can still settle, which freezes the totals and
    // allows one replacement. Absent on a Request that is still collecting.
    closure: v.optional(
      v.object({
        requestedAt: v.number(),
        finalizedAt: v.optional(v.number()),
        confirmedCents: v.optional(v.number()),
        confirmedCount: v.optional(v.number()),
        shareCount: v.optional(v.number()),
        remainingCents: v.optional(v.number()),
        replacementOrderId: v.optional(v.id("orders")),
      }),
    ),
    // Set on a Request the requester created explicitly to collect what a closed one left unpaid.
    replacesOrderId: v.optional(v.id("orders")),
    status: orderStatusValidator,
    items: v.array(orderItemValidator),
    subtotalCents: v.number(),
    discountCents: v.number(),
    tipCents: v.number(),
    totalCents: v.number(),
    currency: v.literal("MXN"),
    customer: orderCustomerValidator,
    note: v.optional(v.string()),
    chatSessionId: v.optional(v.id("chatSessions")),
    billSplitId: v.optional(v.id("billSplits")),
    billSplitRequestId: v.optional(v.id("orders")),
    billSplitSourceOrderId: v.optional(v.id("orders")),
    paymentId: v.optional(v.id("payments")), // intento vigente o el pagado
    settlementException: v.optional(
      v.object({
        kind: settlementExceptionKindValidator,
        paymentId: v.id("payments"),
        detectedAt: v.number(),
      }),
    ),
    paidAt: v.optional(v.number()),
    fulfilledAt: v.optional(v.number()),
    refundActionNeeded: v.optional(v.boolean()),
    cancelledAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_public_id", ["publicId"])
    .index("by_scan_token", ["scanToken"])
    .index("by_business_created", ["businessId", "createdAt"])
    .index("by_business_paid_at", ["businessId", "paidAt"])
    .index("by_business_status_paid_at", ["businessId", "status", "paidAt"])
    .index("by_business_status_created", ["businessId", "status", "createdAt"])
    .index("by_refundActionNeeded_and_businessId_and_status_and_createdAt", [
      "refundActionNeeded",
      "businessId",
      "status",
      "createdAt",
    ])
    .index("by_business_channel_created", ["businessId", "channel", "createdAt"])
    .index("by_personal_pair", ["businessId", "sellerId", "buyerId", "createdAt"])
    .index("by_seller_created", ["sellerId", "createdAt"])
    .index("by_buyer_created", ["buyerId", "createdAt"])
    .index("by_chat_session", ["chatSessionId"])
    .index("by_bill_split", ["billSplitId"])
    .index("by_status_created", ["status", "createdAt"]),

  refundRequests: defineTable({
    orderId: v.id("orders"),
    paymentId: v.id("payments"),
    supportCaseId: v.optional(v.id("refundSupportCases")),
    status: v.union(
      v.literal("awaiting_seller"),
      v.literal("awaiting_buyer"),
      v.literal("refund_due"),
      v.literal("support_review"),
      v.literal("closed_alternative_accepted"),
      v.literal("closed_without_confirmation"),
      v.literal("closed_support_denied"),
      v.literal("resolved_refunded"),
    ),
    escalationReason: v.optional(
      v.union(
        v.literal("seller_declined"),
        v.literal("seller_deadline_elapsed"),
        v.literal("buyer_rejected_alternative"),
        v.literal("reopened_after_silence"),
        v.literal("seller_linked_refund"),
        v.literal("settlement_changed"),
      ),
    ),
    sellerNote: v.optional(v.string()),
    sellerLinkNote: v.optional(v.string()),
    supportDecision: v.optional(
      v.object({
        decision: refundSupportDecisionValidator,
        at: v.number(),
      }),
    ),
    sellerDeclineReason: v.optional(refundDeclineReasonValidator),
    alternativeResolution: v.optional(refundAlternativeValidator),
    buyerResponseDueAt: v.optional(v.number()),
    alternativeReminderDueAt: v.optional(v.number()),
    alternativeReminderIssuedAt: v.optional(v.number()),
    timeline: v.optional(
      v.array(
        v.object({
          kind: v.union(
            v.literal("submitted"),
            v.literal("seller_declined"),
            v.literal("seller_approved"),
            v.literal("seller_deadline_elapsed"),
            v.literal("alternative_proposed"),
            v.literal("alternative_accepted"),
            v.literal("buyer_rejected_alternative"),
            v.literal("alternative_reminder_issued"),
            v.literal("alternative_closed_without_confirmation"),
            v.literal("reopened_after_silence"),
            v.literal("seller_linked_refund"),
            v.literal("support_approved"),
            v.literal("support_denied"),
            v.literal("refund_received"),
            v.literal("settlement_changed"),
          ),
          at: v.number(),
        }),
      ),
    ),
    amountCents: v.number(),
    reason: v.string(),
    reasonCode: v.optional(refundRequestReasonValidator),
    notes: v.string(),
    evidence: v.array(v.id("_storage")),
    createdAt: v.number(),
  })
    .index("by_order", ["orderId"])
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_status_and_supportCaseId", ["status", "supportCaseId"])
    .index("by_status_buyerResponseDueAt", ["status", "buyerResponseDueAt"])
    .index("by_status_alternativeReminderDueAt", ["status", "alternativeReminderDueAt"]),

  refunds: defineTable({
    orderId: v.id("orders"),
    paymentId: v.id("payments"),
    requestId: v.optional(v.id("refundRequests")),
    amountCents: v.number(),
    currency: v.string(),
    status: v.union(
      v.literal("approved"),
      v.literal("awaiting_seller_action"),
      v.literal("processing"),
      v.literal("sent"),
      v.literal("refunded"),
    ),
    createdAt: v.number(),
    providerReference: v.optional(v.string()),
    instructionAt: v.optional(v.number()),
    sellerActionDueAt: v.optional(v.number()),
    sellerActionCompletedAt: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    receiptDueAt: v.optional(v.number()),
    receiptReminderAt: v.optional(v.number()),
    receivedAt: v.optional(v.number()),
    confirmedBy: v.optional(v.union(v.literal("buyer"), v.literal("support"))),
    receiptEvidenceId: v.optional(v.id("refundEvidence")),
    nextDeadlineAt: v.optional(v.number()),
    followUp: v.optional(
      v.union(
        v.literal("seller_action_overdue"),
        v.literal("provider_delayed"),
        v.literal("buyer_reported_nonreceipt"),
        v.literal("receipt_deadline_elapsed"),
      ),
    ),
    timeline: v.array(
      v.object({
        kind: v.union(
          v.literal("approved"),
          v.literal("instruction_available"),
          v.literal("seller_action_overdue"),
          v.literal("seller_action_completed"),
          v.literal("provider_delayed"),
          v.literal("transfer_sent"),
          v.literal("receipt_reminder_issued"),
          v.literal("receipt_deadline_elapsed"),
          v.literal("buyer_reported_nonreceipt"),
          v.literal("receipt_confirmed"),
        ),
        at: v.number(),
      }),
    ),
  })
    .index("by_orderId", ["orderId"])
    .index("by_nextDeadlineAt", ["nextDeadlineAt"]),

  refundSupportReviewers: defineTable({
    tokenIdentifier: v.string(),
  }).index("by_tokenIdentifier", ["tokenIdentifier"]),

  refundSupportCases: defineTable({
    orderId: v.id("orders"),
    open: v.boolean(),
    assignedReviewerId: v.optional(v.id("refundSupportReviewers")),
    buyerEvidenceRequestedAt: v.optional(v.number()),
    sellerEvidenceRequestedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_orderId", ["orderId"])
    .index("by_open", ["open"]),

  refundEvidence: defineTable({
    orderId: v.id("orders"),
    role: v.union(v.literal("buyer"), v.literal("seller"), v.literal("support")),
    visibility: v.union(v.literal("shareable"), v.literal("private")),
    uploadKey: v.string(),
    files: v.array(v.id("_storage")),
    createdAt: v.number(),
  })
    .index("by_orderId", ["orderId"])
    .index("by_orderId_and_role_and_uploadKey", ["orderId", "role", "uploadKey"]),

  refundEvidenceReviews: defineTable({
    orderId: v.id("orders"),
    source: refundEvidenceSourceValidator,
    sourceKey: v.string(),
    disposition: v.union(v.literal("released"), v.literal("withheld")),
    summary: v.optional(v.string()),
    redactedImage: v.optional(v.id("_storage")),
    reviewerId: v.id("refundSupportReviewers"),
    reviewedAt: v.number(),
  }).index("by_orderId_and_sourceKey", ["orderId", "sourceKey"]),

  /** Fixed portions of a split Request. No payer data: a claim links it to a verified phone. */
  requestShares: defineTable({
    parentId: v.id("orders"),
    ordinal: v.number(),
    amountCents: v.number(),
    claimId: v.optional(v.id("requestClaims")),
  }).index("by_parent", ["parentId", "ordinal"]),

  /** A verified phone's claim on one share. Only a one-way hash of the phone is kept. */
  requestClaims: defineTable({
    parentId: v.id("orders"),
    shareId: v.id("requestShares"),
    shareOrderId: v.id("orders"),
    phoneHash: v.string(),
    // Client key of a "Pagar otra parte" confirmation: a retry or reload resumes this claim.
    operationKey: v.optional(v.string()),
    // Payments of this claim's share the provider is known to have closed (mock-mode proof only).
    providerClosedPaymentIds: v.optional(v.array(v.id("payments"))),
    // A released claim keeps its history but no longer holds the share or opens its payment.
    releasedAt: v.optional(v.number()),
    releaseReason: v.optional(v.union(v.literal("never_issued"), v.literal("provider_closed"))),
    createdAt: v.number(),
  })
    .index("by_parent_phone", ["parentId", "phoneHash"])
    .index("by_share_order", ["shareOrderId"]),

  /** Opaque bearer token of a guest device that verified the claim's phone. */
  requestSessions: defineTable({
    claimId: v.id("requestClaims"),
    token: v.string(),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_claim", ["claimId"]),

  /**
   * División de una cuenta ya pagada entre varios usuarios mediante cobros P2P.
   * Los participantes se representan como órdenes P2P hijas indexadas por `billSplitId`.
   */
  billSplits: defineTable({
    sourceOrderId: v.id("orders"),
    creatorId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
    mode: billSplitModeValidator,
    status: billSplitStatusValidator,
    totalCents: v.number(),
    creatorShareCents: v.number(),
    requestedTotalCents: v.number(),
    collectedCents: v.number(),
    participantCount: v.number(),
    paidParticipantCount: v.number(),
    currency: v.literal("MXN"),
    note: v.optional(v.string()),
    settledAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_source_order", ["sourceOrderId"])
    .index("by_creator_created", ["creatorId", "createdAt"]),

  /**
   * Intento de cobro. `attemptId` idempotencia el inicio; `peyReference` es
   * el id principal que devuelve Pey y la llave de conciliación del webhook.
   */
  payments: defineTable({
    orderId: v.optional(v.id("orders")), // ausente en el cobro de una factura
    invoiceId: v.optional(v.id("businessInvoices")),
    businessId: v.optional(v.id("businesses")),
    attemptId: v.string(),
    // Receiving account this attempt routes to. Private: never returned to a guest.
    bankAccountId: v.optional(v.id("bankAccounts")),
    method: paymentMethodValidator,
    // A bank notification the guest explicitly asked for (never the requester's own push).
    guestNotification: v.optional(v.boolean()),
    status: paymentStatusValidator,
    amountCents: v.number(),
    currency: v.literal("MXN"),
    peyReference: v.optional(v.string()),
    peyPaymentId: v.optional(v.string()),
    peyPaymentLinkId: v.optional(v.string()),
    peyCodiId: v.optional(v.string()),
    peyTransactionId: v.optional(v.string()),
    checkoutUrl: v.optional(v.string()),
    qrString: v.optional(v.string()),
    qrImageUrl: v.optional(v.string()),
    deepLink: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    failureReason: v.optional(v.string()),
    // Ausente en intentos previos a las reservas. Vacío si no hay productos con stock.
    reservedItems: v.optional(
      v.array(
        v.object({
          productId: v.id("products"),
          quantity: v.number(),
        }),
      ),
    ),
    reservationClosedAt: v.optional(v.number()),
    settlementException: v.optional(settlementExceptionKindValidator),
    paidAt: v.optional(v.number()),
    refundedAt: v.optional(v.number()),
    reconciliationAttempts: v.optional(v.number()),
    nextReconciliationAt: v.optional(v.number()),
    reconciliationIssue: v.optional(
      v.union(
        v.literal("missing_reference"),
        v.literal("mock_reference"),
        v.literal("retry_limit"),
      ),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_order", ["orderId"])
    .index("by_invoice", ["invoiceId"])
    .index("by_order_settlementException", ["orderId", "settlementException"])
    .index("by_attempt_id", ["attemptId"])
    .index("by_pey_reference", ["peyReference"])
    .index("by_pey_payment_id", ["peyPaymentId"])
    .index("by_pey_link_id", ["peyPaymentLinkId"])
    .index("by_pey_codi_id", ["peyCodiId"])
    .index("by_pey_transaction_id", ["peyTransactionId"])
    .index("by_status", ["status"])
    .index("by_status_reconciliationIssue_nextReconciliationAt_createdAt", [
      "status",
      "reconciliationIssue",
      "nextReconciliationAt",
      "createdAt",
    ])
    .index("by_reconciliationIssue", ["reconciliationIssue"])
    .index("by_settlementException", ["settlementException"])
    .index("by_bankAccountId", ["bankAccountId"])
    .index("by_bank_account_status", ["bankAccountId", "status"])
    .index("by_business_created", ["businessId", "createdAt"]),

  /**
   * Factura mensual de "Cozi negocios": $1 por pedido pagado después de los
   * primeros 30, con tope de $199, IVA incluido. Se emite en atraso por el mes
   * ya cerrado (fecha de Hermosillo) y se cobra con CoDi a la cuenta de Cozi.
   * Una sola factura por negocio y mes: el cron puede repetirse sin duplicar.
   */
  businessInvoices: defineTable({
    businessId: v.id("businesses"),
    ownerId: v.id("users"), // a quién se le cobra
    number: v.string(), // referencia legible que viaja a Pey
    periodKey: v.string(), // "2026-11" en America/Hermosillo
    periodStart: v.number(),
    periodEnd: v.number(),
    paidOrderCount: v.number(),
    freeOrderCount: v.number(),
    billableOrderCount: v.number(),
    unitAmountCents: v.number(),
    capCents: v.number(),
    amountCents: v.number(), // IVA incluido
    subtotalCents: v.number(),
    ivaCents: v.number(),
    currency: v.literal("MXN"),
    status: invoiceStatusValidator,
    issuedAt: v.number(),
    dueAt: v.number(),
    paidAt: v.optional(v.number()),
    overdueAt: v.optional(v.number()),
    voidedAt: v.optional(v.number()),
    // Espacio para CFDI: se llena cuando exista la integración de facturación fiscal.
    facturaState: invoiceFacturaStateValidator,
    rfc: v.optional(v.string()),
    legalName: v.optional(v.string()),
    facturaUuid: v.optional(v.string()),
    facturaIssuedAt: v.optional(v.number()),
    lastChargeAttemptAt: v.optional(v.number()),
    lastChargeError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_business_period", ["businessId", "periodKey"])
    .index("by_business_issued", ["businessId", "issuedAt"])
    .index("by_business_status_due", ["businessId", "status", "dueAt"])
    .index("by_period", ["periodKey"])
    .index("by_status_due", ["status", "dueAt"])
    .index("by_owner_issued", ["ownerId", "issuedAt"]),

  /**
   * Conversación del agente de ventas. El historial se guarda embebido
   * (se recorta a los últimos N mensajes al escribir) para que una sola
   * lectura reconstruya el contexto del LLM.
   */
  chatSessions: defineTable({
    businessId: v.id("businesses"),
    channel: chatChannelValidator,
    externalThreadId: v.string(), // wa_id de WhatsApp o IGSID de Instagram
    participant: v.object({
      name: v.optional(v.string()),
      handle: v.optional(v.string()),
      phone: v.optional(v.string()),
    }),
    status: chatSessionStatusValidator,
    messages: v.array(chatMessageValidator),
    lastOrderId: v.optional(v.id("orders")),
    lastMessageAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_business_last_message", ["businessId", "lastMessageAt"])
    .index("by_channel_thread", ["channel", "externalThreadId"])
    .index("by_status", ["status"]),

  /**
   * Hilo de mensajería entre dos personas. Nace de una orden o de un negocio,
   * nunca de un @handle suelto. `chatSessions` sigue siendo el chat de ventas
   * con IA por WhatsApp/Instagram; estas tablas son la base del inbox en app.
   */
  messageThreads: defineTable({
    redirectTo: v.optional(v.id("messageThreads")),
    personalPairKey: v.optional(v.string()),
    consolidationJobId: v.optional(v.id("_scheduled_functions")),
    consolidation: v.optional(
      v.union(
        v.literal("running"),
        v.literal("deferred"),
        v.literal("failed"),
        v.literal("complete"),
      ),
    ),
    orderId: v.optional(v.id("orders")),
    businessId: v.optional(v.id("businesses")),
    customerId: v.id("users"),
    ownerId: v.id("users"),
    channel: v.literal("app"),
    // A post-upgrade choice overrides all legacy mutes, even during a partial merge.
    ownerMuteOverride: v.optional(v.boolean()),
    customerMuteOverride: v.optional(v.boolean()),
    ownerMuted: v.optional(v.boolean()),
    customerMuted: v.optional(v.boolean()),
    externalThreadId: v.optional(v.string()), // futuro WhatsApp/Instagram
    customerLastReadAt: v.optional(v.number()),
    ownerLastReadAt: v.optional(v.number()),
    // Last time the participant read the whole conversation, set on its canonical thread only.
    customerConversationReadAt: v.optional(v.number()),
    ownerConversationReadAt: v.optional(v.number()),
    customerUnread: v.optional(v.number()),
    ownerUnread: v.optional(v.number()),
    // Progress of an unread count too large for one transaction; cleared once the counter exists.
    customerUnreadScan: v.optional(v.object({ count: v.number(), cursor: v.string() })),
    ownerUnreadScan: v.optional(v.object({ count: v.number(), cursor: v.string() })),
    lastMessageAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_order", ["orderId"])
    .index("by_personal_pair_key", ["personalPairKey"])
    .index("by_participants", ["businessId", "ownerId", "customerId", "redirectTo"])
    .index("by_participants_last_message", [
      "businessId",
      "ownerId",
      "customerId",
      "redirectTo",
      "lastMessageAt",
    ])
    .index("by_business_customer", ["businessId", "customerId"])
    .index("by_customer_last_message", ["customerId", "redirectTo", "lastMessageAt"])
    .index("by_owner_last_message", ["ownerId", "redirectTo", "lastMessageAt"]),

  /** Mensajes de texto de un hilo. Sin adjuntos ni notas de voz por ahora. */
  mobileNotificationPreferences: defineTable({
    userId: v.id("users"),
    businessMessages: v.boolean(),
    paidOrders: v.boolean(),
    refundUpdates: v.optional(v.boolean()),
  }).index("by_userId", ["userId"]),

  mobileNotificationDevices: defineTable({
    installationKey: v.string(),
    revision: v.number(),
    userId: v.optional(v.id("users")),
    token: v.optional(v.string()),
    boundAt: v.optional(v.number()),
    clearedAt: v.optional(v.number()),
  })
    .index("by_installationKey", ["installationKey"])
    .index("by_token", ["token"])
    .index("by_userId", ["userId"])
    .index("by_clearedAt", ["clearedAt"]),

  mobileNotificationEvents: defineTable({
    recipientId: v.id("users"),
    source: v.union(
      v.object({ kind: v.literal("businessMessage"), id: v.id("messages") }),
      v.object({ kind: v.literal("paidOrder"), id: v.id("orders") }),
      v.object({ kind: v.literal("securityAlert"), id: v.id("securityAlerts") }),
      v.object({ kind: v.literal("refundProposalReminder"), id: v.id("refundRequests") }),
      v.object({
        kind: v.literal("refundUpdate"),
        id: v.id("orders"),
        key: v.string(),
        update: v.union(
          v.literal("request_submitted"),
          v.literal("alternative_proposed"),
          v.literal("request_outcome"),
          v.literal("refund_started"),
          v.literal("seller_action"),
          v.literal("refund_sent"),
          v.literal("receipt_requested"),
          v.literal("receipt_reminder"),
          v.literal("receipt_deadline_elapsed"),
          v.literal("buyer_reported_nonreceipt"),
          v.literal("receipt_confirmed"),
          v.literal("evidence_requested"),
        ),
      }),
    ),
    claimed: v.boolean(),
    expiresAt: v.number(),
  })
    .index("by_source_id_kind_recipientId_key", [
      "source.id",
      "source.kind",
      "recipientId",
      "source.key",
    ])
    .index("by_expiresAt", ["expiresAt"]),

  messages: defineTable({
    threadId: v.id("messageThreads"),
    senderId: v.id("users"),
    text: v.string(),
    createdAt: v.number(),
  })
    .index("by_thread_created", ["threadId", "createdAt"])
    .index("by_threadId_and_senderId", ["threadId", "senderId", "createdAt"]),

  messageBlocks: defineTable({
    blockerId: v.id("users"),
    blockedId: v.id("users"),
  }).index("by_blockerId_and_blockedId", ["blockerId", "blockedId"]),

  messageReports: defineTable({
    conversationKey: v.optional(v.string()),
    threadId: v.id("messageThreads"),
    reporterId: v.id("users"),
    reportedId: v.id("users"),
    sourceMessageId: v.optional(v.id("messages")),
    evidenceIds: v.array(v.id("messages")),
    status: v.union(v.literal("pending"), v.literal("reviewed")),
    reviewedBy: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
  })
    .index("by_threadId_and_reporterId", ["threadId", "reporterId"])
    .index("by_conversation_reporter_status", [
      "conversationKey",
      "reporterId",
      "reportedId",
      "status",
    ])
    .index("by_status", ["status"]),

  messageSupportReviewers: defineTable({
    tokenIdentifier: v.string(),
  }).index("by_tokenIdentifier", ["tokenIdentifier"]),

  /** A verified SMS code not yet spent: one per user and purpose, ten minutes. */
  securityPhoneChecks: defineTable({
    userId: v.id("users"),
    kind: v.union(v.literal("bankAccount"), v.literal("currentPhone")),
    phone: v.string(), // E.164 the code went to
    expiresAt: v.number(),
  }).index("by_user_kind", ["userId", "kind"]),

  /**
   * Bitácora e idempotencia de webhooks de Pey. Evita doble descuento de
   * inventario cuando Pey reintenta la misma entrega.
   */
  peyWebhookEvents: defineTable({
    eventId: v.string(),
    type: v.string(),
    payloadHash: v.string(),
    reference: v.optional(v.string()),
    status: v.union(
      v.literal("received"),
      v.literal("processed"),
      v.literal("ignored"),
      v.literal("failed"),
    ),
    error: v.optional(v.string()),
    attempts: v.number(),
    receivedAt: v.number(),
    processedAt: v.optional(v.number()),
  })
    .index("by_event_id", ["eventId"])
    .index("by_status", ["status"]),
});
