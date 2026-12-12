import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import {
  claimClabeFingerprint,
  CLABE_CHECK_UNAVAILABLE_MESSAGE,
  createSecurityAlert,
  disableAccountForProfile,
  findFrozenFingerprint,
  findOpenClabeCase,
  freezeClabeFingerprint,
  releaseClabeFreeze,
} from "../lib/bankOwnership";
import { listScopeAccounts, pickActiveAccount, setScopeDefault } from "../lib/bankAccounts";
import { clabeFingerprint, OWNERSHIP_CHECK_AMOUNT_CENTS } from "../lib/clabeOwnership";
import {
  BANK_ACCOUNT_TRANSITIONS,
  canTransition,
  isTerminal,
  WEBHOOK_EVENT_TRANSITIONS,
} from "../lib/stateMachines";
import { paymentStatusValidator } from "../schema";
import { CODI_PUSH_WINDOW_MS, isMockMode, pey } from "./client";

const QR_REUSE_MS = 10 * 60 * 1000;
const PUSH_REUSE_MS = CODI_PUSH_WINDOW_MS;

// Ventana mínima para no abandonar un intento recién creado mientras la acción habla con Pey.
const IN_FLIGHT_MS = 60_000;
const BACKFILL_BATCH = 20;

function reuseWindowMs(method: "push" | "qr"): number {
  return method === "push" ? PUSH_REUSE_MS : QR_REUSE_MS;
}

function checkExpiresAt(check: Doc<"bankOwnershipChecks">): number {
  return check.expiresAt ?? check.createdAt + reuseWindowMs(check.method);
}

async function findViewer(ctx: QueryCtx, authUserId: string) {
  return await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", authUserId))
    .unique();
}

/**
 * Una cuenta pertenece al usuario si es personal suya o si es de un negocio que él posee.
 * La usan las acciones para no dejar comprobar ni consultar cuentas ajenas.
 */
export const getOwnershipTarget = internalQuery({
  args: { bankAccountId: v.id("bankAccounts"), authUserId: v.string() },
  handler: async (ctx, args) => {
    const viewer = await findViewer(ctx, args.authUserId);

    if (!viewer) {
      throw new ConvexError("Completa tu perfil");
    }

    const account = await ctx.db.get(args.bankAccountId);

    if (!account) {
      throw new ConvexError("Cuenta bancaria no encontrada");
    }

    const business = account.businessId ? await ctx.db.get(account.businessId) : null;

    if (account.businessId ? business?.ownerId !== viewer._id : account.userId !== viewer._id) {
      throw new ConvexError("No tienes acceso a esta cuenta");
    }

    const latestCheck = await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
      .order("desc")
      .first();

    return { viewer, account, latestCheck };
  },
});

/**
 * Estado de vinculación por huella: bloqueada (congelada o con un caso de soporte abierto)
 * o ya vinculada en el mismo alcance. Las filas quitadas o congeladas no cuentan como
 * "ya vinculada": así el dueño real puede volver a vincular y comprobar.
 */
export const getClabeLinkState = internalQuery({
  args: {
    fingerprint: v.string(),
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")),
  },
  handler: async (ctx, args) => {
    const frozen = Boolean(await findFrozenFingerprint(ctx.db, args.fingerprint));
    const caseOpen = Boolean(await findOpenClabeCase(ctx.db, args.fingerprint));

    const accounts = await ctx.db
      .query("bankAccounts")
      .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
      .collect();

    const existing =
      accounts.find(
        (account) =>
          account.userId === args.userId &&
          account.businessId === args.businessId &&
          account.status !== "disabled" &&
          account.status !== "rejected" &&
          account.removedReason === undefined &&
          account.frozenAt === undefined,
      ) ?? null;

    return {
      blocked: frozen || caseOpen,
      frozen,
      caseOpen,
      existing: existing
        ? {
            bankAccountId: existing._id,
            status: existing.status,
            ownership: existing.ownership ?? null,
          }
        : null,
    };
  },
});

/** Resuelve el intento de comprobación de un webhook por id, referencia o `numRef`. */
export const getOwnershipCheckForWebhook = internalQuery({
  args: {
    references: v.array(v.string()),
    checkId: v.union(v.string(), v.null()),
    numRef: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    let check: Doc<"bankOwnershipChecks"> | null = null;

    const explicitId = args.checkId
      ? ctx.db.normalizeId("bankOwnershipChecks", args.checkId)
      : null;

    if (explicitId) {
      check = await ctx.db.get(explicitId);
    }

    for (const reference of args.references) {
      if (check) {
        break;
      }

      check =
        (await ctx.db
          .query("bankOwnershipChecks")
          .withIndex("by_pey_reference", (q) => q.eq("peyReference", reference))
          .first()) ??
        (await ctx.db
          .query("bankOwnershipChecks")
          .withIndex("by_pey_transaction_id", (q) => q.eq("peyTransactionId", reference))
          .first());
    }

    if (!check && args.numRef) {
      check = await ctx.db
        .query("bankOwnershipChecks")
        .withIndex("by_num_ref", (q) => q.eq("numRef", args.numRef ?? undefined))
        .first();
    }

    if (!check) {
      return null;
    }

    const account = await ctx.db.get(check.bankAccountId);

    return {
      check,
      peyBankAccountId: account?.peyBankAccountId ?? null,
      ownership: account?.ownership ?? null,
    };
  },
});

/**
 * Crea o reutiliza el intento de microcobro. Nunca hay dos intentos vivos del mismo método:
 * - un push con envío ambiguo sigue vivo hasta cerrar su ventana (no se puede descartar);
 * - cambiar de push a QR no abandona el intento publicado: todavía puede pagarse.
 * La marca queda dentro de la mutación, antes de llamar a Pey, así que dos toques
 * simultáneos se serializan y no crean dos cobros.
 */
export const beginOwnershipCheck = internalMutation({
  args: {
    bankAccountId: v.id("bankAccounts"),
    userId: v.id("users"),
    method: v.union(v.literal("push"), v.literal("qr")),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.bankAccountId);

    if (!account || account.userId !== args.userId) {
      throw new ConvexError("No tienes acceso a esta cuenta");
    }

    if (account.accountType !== "clabe") {
      throw new ConvexError("Esta cuenta no se comprueba con CoDi");
    }

    if (account.status === "disabled" || account.removedReason !== undefined) {
      throw new ConvexError("Esta cuenta ya no está activa en tu perfil");
    }

    if (account.ownership === "confirmed" || account.ownership === undefined) {
      throw new ConvexError("Esta cuenta ya está comprobada");
    }

    if (account.ownership === "rejected") {
      throw new ConvexError("No pudimos comprobar esta cuenta. Captúrala de nuevo.");
    }

    if (account.frozenAt !== undefined) {
      throw new ConvexError("Esta CLABE está bloqueada por seguridad. Contacta a soporte.");
    }

    if (
      account.clabeFingerprint &&
      (await findFrozenFingerprint(ctx.db, account.clabeFingerprint))
    ) {
      throw new ConvexError("Esta CLABE está bloqueada por seguridad. Contacta a soporte.");
    }

    if (account.clabeFingerprint && (await findOpenClabeCase(ctx.db, account.clabeFingerprint))) {
      throw new ConvexError(CLABE_CHECK_UNAVAILABLE_MESSAGE);
    }

    const now = Date.now();

    const checks = await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
      .order("desc")
      .take(50);

    let ambiguousPush: Doc<"bankOwnershipChecks"> | null = null;

    for (const check of checks) {
      if (check.status !== "pending") {
        continue;
      }

      const live = checkExpiresAt(check) > now;
      // Sin referencia de Pey el QR nunca se mostró y es seguro descartarlo. Un push sin
      // referencia pudo salir al banco: no se abandona dentro de su ventana.
      const reachable = Boolean(check.peyReference || check.peyTransactionId);
      // Un intento recién creado puede estar esperando la respuesta de Pey: no se abandona.
      const inFlight = !reachable && now - check.createdAt < IN_FLIGHT_MS;

      if (check.method === args.method) {
        if (live && reachable) {
          return { existing: true as const, check };
        }

        if (inFlight) {
          if (check.method === "push") {
            ambiguousPush = ambiguousPush ?? check;
            continue;
          }

          throw new ConvexError(
            "Estamos generando tu cobro. Espera unos segundos e intenta de nuevo.",
          );
        }

        if (live && !reachable && check.method === "push") {
          ambiguousPush = ambiguousPush ?? check;
          continue;
        }
      } else if (reachable || inFlight) {
        // Cambiar de método no abandona un intento ya publicado ni uno en vuelo: puede pagarse.
        continue;
      } else if (check.method === "push" && live) {
        // Un push ambiguo del otro método tampoco se descarta mientras su ventana siga abierta.
        continue;
      }

      await ctx.db.patch(check._id, {
        status: "abandoned",
        failureReason: "Reemplazado por un intento nuevo",
        settledAt: now,
        updatedAt: now,
      });
    }

    if (ambiguousPush) {
      const minutes = Math.max(1, Math.ceil((checkExpiresAt(ambiguousPush) - now) / 60_000));

      throw new ConvexError(`Ya te enviamos un aviso. Espera ${minutes} minutos o usa el QR.`);
    }

    const checkId = await ctx.db.insert("bankOwnershipChecks", {
      bankAccountId: account._id,
      userId: account.userId,
      businessId: account.businessId,
      method: args.method,
      status: "pending",
      amountCents: OWNERSHIP_CHECK_AMOUNT_CENTS,
      createdAt: now,
      updatedAt: now,
    });

    const check = await ctx.db.get(checkId);

    if (!check) {
      throw new Error("No se pudo crear el intento de comprobación");
    }

    return { existing: false as const, check };
  },
});

/** Adjunta la referencia de Pey del microcobro y el `numRef` que se le mandó. */
export const attachOwnershipProvider = internalMutation({
  args: {
    checkId: v.id("bankOwnershipChecks"),
    peyReference: v.string(),
    peyTransactionId: v.optional(v.string()),
    qrString: v.optional(v.string()),
    deepLink: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    numRef: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);

    if (!check || check.status !== "pending") {
      return null;
    }

    await ctx.db.patch(check._id, {
      peyReference: args.peyReference,
      peyTransactionId: args.peyTransactionId,
      qrString: args.qrString,
      deepLink: args.deepLink,
      expiresAt: args.expiresAt,
      numRef: args.numRef,
      failureReason: undefined,
      updatedAt: Date.now(),
    });

    return await ctx.db.get(check._id);
  },
});

/**
 * Un push con respuesta ambigua pudo salir al banco: se deja vivo hasta que cierre la
 * ventana de CoDi. Un QR sin respuesta nunca se mostró y se abandona para poder reintentar.
 */
export const failOwnershipCheck = internalMutation({
  args: {
    checkId: v.id("bankOwnershipChecks"),
    reason: v.string(),
    keepPending: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);

    if (!check || check.status !== "pending") {
      return null;
    }

    const now = Date.now();

    if (args.keepPending) {
      await ctx.db.patch(check._id, {
        expiresAt: now + CODI_PUSH_WINDOW_MS,
        failureReason: args.reason,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(check._id, {
        status: "abandoned",
        failureReason: args.reason,
        settledAt: now,
        updatedAt: now,
      });
    }

    return await ctx.db.get(check._id);
  },
});

function settlementOutcome(checkStatus: Doc<"bankOwnershipChecks">["status"]) {
  return checkStatus === "matched" ? ("matched" as const) : ("mismatched" as const);
}

/**
 * Efecto único de un pago del microcobro. Idempotente:
 * - un evento terminal de `peyWebhookEvents` ya no se vuelve a aplicar;
 * - solo un pago exitoso de exactamente 1 centavo puede comprobar;
 * - el intento se liquida en esta misma transacción y un pago que coincide comprueba la
 *   cuenta aunque el intento ya estuviera abandonado (cambió el método o venció su ventana);
 * - un pago que coincide cierra los demás intentos vivos de la cuenta;
 * - un mismatch suma un fallo una sola vez por intento.
 */
export const settleOwnershipCheck = internalMutation({
  args: {
    eventId: v.optional(v.string()),
    type: v.optional(v.string()),
    payloadHash: v.optional(v.string()),
    references: v.optional(v.array(v.string())),
    checkId: v.optional(v.id("bankOwnershipChecks")),
    matched: v.boolean(),
    compareResolved: v.boolean(),
    eventStatus: v.optional(paymentStatusValidator),
    amountCents: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    transactionId: v.optional(v.string()),
    unresolved: v.optional(
      v.object({
        reason: v.string(),
        amountCents: v.optional(v.number()),
        paidAt: v.optional(v.number()),
        transactionId: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let eventDocumentId: Id<"peyWebhookEvents"> | null = null;

    if (args.eventId) {
      const existing = await ctx.db
        .query("peyWebhookEvents")
        .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId ?? ""))
        .unique();

      if (existing && isTerminal(WEBHOOK_EVENT_TRANSITIONS, existing.status)) {
        return { outcome: "duplicate" as const };
      }

      if (existing) {
        await ctx.db.patch(existing._id, {
          type: args.type ?? existing.type,
          payloadHash: args.payloadHash ?? existing.payloadHash,
          reference: args.references?.[0],
          status: "received",
          error: undefined,
          attempts: existing.attempts + 1,
          processedAt: undefined,
        });
        eventDocumentId = existing._id;
      } else {
        eventDocumentId = await ctx.db.insert("peyWebhookEvents", {
          eventId: args.eventId,
          type: args.type ?? "codi.payment_received",
          payloadHash: args.payloadHash ?? "",
          reference: args.references?.[0],
          status: "received",
          attempts: 1,
          receivedAt: now,
        });
      }
    }

    const finish = async (
      status: "processed" | "ignored" | "failed",
      outcome: "matched" | "mismatched" | "ignored" | "mismatch" | "frozen" | "unresolved",
      error?: string,
      extra: Record<string, unknown> = {},
    ) => {
      if (eventDocumentId) {
        await ctx.db.patch(eventDocumentId, { status, error, processedAt: now });
      }

      return { outcome, ...extra };
    };

    const check = args.checkId ? await ctx.db.get(args.checkId) : null;

    const recordUnresolved = async (
      reason: string,
      payment: { amountCents?: number; paidAt?: number; transactionId?: string },
    ) => {
      if (check && (check.status === "pending" || check.status === "abandoned")) {
        await ctx.db.patch(check._id, {
          unresolvedPaymentAt: now,
          unresolvedPaymentReason: reason,
          unresolvedPaymentAmountCents: payment.amountCents,
          unresolvedPaymentTransactionId: payment.transactionId,
          updatedAt: now,
        });
      }
    };

    // Solo un pago exitoso comprueba. Un evento de otro tipo nunca suma un fallo.
    if (args.eventStatus !== undefined && args.eventStatus !== "succeeded") {
      return await finish("ignored", "ignored", "event_not_successful");
    }

    // Pago visto pero sin resolver: queda para soporte, no se cuenta como mismatch.
    if (args.unresolved) {
      await recordUnresolved(args.unresolved.reason, args.unresolved);

      return await finish("ignored", "unresolved", args.unresolved.reason);
    }

    // Sin monto verificado no se comprueba: exactamente 1 centavo.
    if (args.amountCents !== undefined && args.amountCents !== OWNERSHIP_CHECK_AMOUNT_CENTS) {
      await recordUnresolved("amount_mismatch", {
        amountCents: args.amountCents,
        paidAt: args.paidAt,
        transactionId: args.transactionId,
      });

      return await finish("ignored", "unresolved", "amount_mismatch");
    }

    // Sin CLABE del pagador o sin la CLABE de Pey no se puede comparar; el llamador ya lo
    // registra como no resuelto. Aquí solo queda esperar una entrega posterior.
    if (!args.compareResolved) {
      return { outcome: "retry_later" as const };
    }

    if (!check) {
      return await finish("ignored", "ignored", "ownership_check_not_found");
    }

    const account = await ctx.db.get(check.bankAccountId);

    if (!account) {
      return await finish("ignored", "ignored", "bank_account_not_found");
    }

    const accountUnavailable =
      account.status === "disabled" ||
      account.removedReason !== undefined ||
      account.frozenAt !== undefined ||
      account.ownership === "rejected";

    const pending = check.status === "pending";
    // Un pago que coincide puede rescatar un intento abandonado si la cuenta sigue pendiente.
    const lateMatch = args.matched && check.status === "abandoned" && !accountUnavailable;

    if (!pending && !lateMatch) {
      return await finish(
        "ignored",
        settlementOutcome(check.status),
        "ownership_check_not_pending",
      );
    }

    const checkPatch = {
      status: args.matched ? ("matched" as const) : ("mismatched" as const),
      settledAt: now,
      eventId: args.eventId,
      unresolvedPaymentAt: undefined,
      unresolvedPaymentReason: undefined,
      unresolvedPaymentAmountCents: undefined,
      unresolvedPaymentTransactionId: undefined,
      updatedAt: now,
    };

    if (args.matched) {
      const fingerprint = account.clabeFingerprint;
      const frozen = fingerprint ? await findFrozenFingerprint(ctx.db, fingerprint) : null;
      const caseOpen = fingerprint ? await findOpenClabeCase(ctx.db, fingerprint) : null;

      await ctx.db.patch(check._id, checkPatch);

      // La cuenta se quitó, se congeló o está en disputa: el pago no la rescata.
      if (accountUnavailable || frozen || caseOpen) {
        return await finish("ignored", "frozen", "ownership_check_account_unavailable", {
          ownership: account.ownership ?? null,
        });
      }

      if (account.ownership !== "confirmed") {
        await ctx.db.patch(account._id, {
          ownership: "confirmed",
          ownershipFailedAttempts: 0,
          ownershipLastMismatchAt: undefined,
          verifiedAt: account.verifiedAt ?? now,
          updatedAt: now,
        });

        const confirmed = await ctx.db.get(account._id);

        if (confirmed) {
          const business = confirmed.businessId ? await ctx.db.get(confirmed.businessId) : null;
          const accounts = await listScopeAccounts(ctx.db, confirmed.userId, confirmed.businessId);
          const receiving = pickActiveAccount(accounts, business?.defaultBankAccountId);

          // Si nadie más recibe, esta cuenta toma el relevo como default del alcance.
          if (!receiving) {
            await setScopeDefault(ctx.db, accounts, confirmed._id, business, now);
          }

          await claimClabeFingerprint(ctx, confirmed, now);
        }
      }

      // Un solo pago comprueba la cuenta: los demás intentos vivos se cierran.
      const others = await ctx.db
        .query("bankOwnershipChecks")
        .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", account._id))
        .order("desc")
        .take(50);

      for (const other of others) {
        if (other._id !== check._id && other.status === "pending") {
          await ctx.db.patch(other._id, {
            status: "abandoned",
            failureReason: "Comprobación resuelta por otro pago",
            settledAt: now,
            updatedAt: now,
          });
        }
      }

      return await finish("processed", "matched", undefined, {
        ownership: "confirmed" as const,
        attempts: 0,
      });
    }

    await ctx.db.patch(check._id, checkPatch);

    // Una cuenta ya comprobada no pierde su comprobación por un pago de otra CLABE.
    if (account.ownership === "confirmed") {
      return await finish("processed", "mismatched", "ownership_mismatch", {
        ownership: "confirmed" as const,
        attempts: account.ownershipFailedAttempts ?? 0,
      });
    }

    if (accountUnavailable) {
      return await finish("ignored", "frozen", "ownership_check_account_unavailable", {
        ownership: account.ownership ?? null,
      });
    }

    const attempts = (account.ownershipFailedAttempts ?? 0) + 1;
    const rejected = attempts >= 3;

    await ctx.db.patch(account._id, {
      ownership: rejected ? "rejected" : "pending",
      ownershipFailedAttempts: attempts,
      ownershipLastMismatchAt: now,
      status:
        rejected && canTransition(BANK_ACCOUNT_TRANSITIONS, account.status, "rejected")
          ? "rejected"
          : account.status,
      updatedAt: now,
    });

    return await finish("processed", "mismatched", "ownership_mismatch", {
      ownership: rejected ? ("rejected" as const) : ("pending" as const),
      attempts,
    });
  },
});

/** Todos los intentos de una cuenta, del más nuevo al más viejo, para "ya pagué". */
export const listOwnershipChecks = internalQuery({
  args: { bankAccountId: v.id("bankAccounts") },
  handler: async (ctx, args) =>
    await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_bank_account_created", (q) => q.eq("bankAccountId", args.bankAccountId))
      .order("desc")
      .take(50),
});

/** Pagos de Pey vistos pero sin resolver (para revisión de soporte). */
export const listUnresolvedOwnershipPayments = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query("bankOwnershipChecks")
      .withIndex("by_unresolved_payment_at", (q) => q.gt("unresolvedPaymentAt", undefined))
      .paginate(paginationOpts);

    return {
      ...result,
      page: result.page.map((check) => ({
        checkId: check._id,
        bankAccountId: check.bankAccountId,
        userId: check.userId,
        method: check.method,
        status: check.status,
        reason: check.unresolvedPaymentReason,
        amountCents: check.unresolvedPaymentAmountCents ?? null,
        transactionId: check.unresolvedPaymentTransactionId ?? null,
        detectedAt: check.unresolvedPaymentAt,
        createdAt: check.createdAt,
      })),
    };
  },
});

/**
 * Decisión de soporte: congela la CLABE para todos. Desactiva cada cuenta con esa huella,
 * avisa a sus dueños y deja el caso abierto para la decisión final. No lo dispara un botón
 * de un perfil: lo corre soporte desde el dashboard.
 */
export const freezeClabeForEveryone = internalMutation({
  args: {
    caseId: v.id("clabeSupportCases"),
    resolvedBy: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const supportCase = await ctx.db.get(args.caseId);

    if (!supportCase) {
      throw new ConvexError("Caso de soporte no encontrado");
    }

    if (supportCase.status === "resolved") {
      return { frozen: false as const, reason: "already_resolved" as const };
    }

    const { freezeId, removedAccounts } = await freezeClabeFingerprint(ctx, {
      fingerprint: supportCase.fingerprint,
      userId: supportCase.claimantUserId,
      reason: supportCase.openedByAction,
      now: Date.now(),
      supportCaseId: supportCase._id,
    });

    return { frozen: true as const, freezeId, removedAccounts, resolvedBy: args.resolvedBy };
  },
});

/** Una cuenta con una huella que soporte puede reactivar. */
export const listClabeAccountsForUser = internalQuery({
  args: { userId: v.id("users"), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const accounts = await ctx.db
      .query("bankAccounts")
      .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
      .collect();

    return accounts.filter((account) => account.userId === args.userId);
  },
});

export const getClabeSupportCase = internalQuery({
  args: { caseId: v.id("clabeSupportCases") },
  handler: async (ctx, args) => {
    const supportCase = await ctx.db.get(args.caseId);

    if (!supportCase) {
      return null;
    }

    return {
      supportCase,
      hasCounterpart:
        supportCase.disputedUserId !== undefined &&
        supportCase.disputedUserId !== supportCase.claimantUserId,
    };
  },
});

/** Aplica la decisión de soporte a las cuentas y libera la huella. */
export const applyClabeSupportResolution = internalMutation({
  args: {
    caseId: v.id("clabeSupportCases"),
    decision: v.union(v.literal("claimant"), v.literal("disputed"), v.literal("none")),
    resolvedBy: v.optional(v.string()),
    reactivate: v.array(
      v.object({
        bankAccountId: v.id("bankAccounts"),
        status: v.union(
          v.literal("pending"),
          v.literal("verified"),
          v.literal("rejected"),
          v.literal("disabled"),
        ),
        providerStatus: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const supportCase = await ctx.db.get(args.caseId);

    if (!supportCase) {
      throw new ConvexError("Caso de soporte no encontrado");
    }

    if (supportCase.status === "resolved") {
      return { resolved: false as const, reason: "already_resolved" as const };
    }

    const now = Date.now();
    const touchedScopes = new Set<string>();

    for (const target of args.reactivate) {
      const account = await ctx.db.get(target.bankAccountId);

      if (
        !account ||
        (account.userId !== supportCase.claimantUserId &&
          account.userId !== supportCase.disputedUserId)
      ) {
        continue;
      }

      await ctx.db.patch(account._id, {
        status: target.status,
        ownership: "confirmed",
        providerStatus: target.providerStatus ?? account.providerStatus,
        removedReason: undefined,
        frozenAt: undefined,
        verifiedAt: target.status === "verified" ? (account.verifiedAt ?? now) : account.verifiedAt,
        updatedAt: now,
      });

      const business = account.businessId ? await ctx.db.get(account.businessId) : null;
      const accounts = await listScopeAccounts(ctx.db, account.userId, account.businessId);
      const receiving = pickActiveAccount(accounts, business?.defaultBankAccountId);

      if (receiving) {
        await setScopeDefault(ctx.db, accounts, receiving._id, business, now);
      }

      touchedScopes.add(`${account.userId}:${account.businessId ?? ""}`);
    }

    await releaseClabeFreeze(ctx, supportCase.fingerprint, now);

    const openCases = await ctx.db
      .query("clabeSupportCases")
      .withIndex("by_fingerprint_status", (q) =>
        q.eq("fingerprint", supportCase.fingerprint).eq("status", "open"),
      )
      .collect();

    for (const openCase of openCases) {
      await ctx.db.patch(openCase._id, {
        status: "resolved",
        decision: args.decision,
        resolvedAt: now,
        resolvedBy: args.resolvedBy,
      });
    }

    return {
      resolved: true as const,
      userId: args.reactivate[0]
        ? ((await ctx.db.get(args.reactivate[0].bankAccountId))?.userId ?? null)
        : null,
      bankAccountIds: args.reactivate.map((target) => target.bankAccountId),
      scopes: touchedScopes.size,
    };
  },
});

type ClabeSupportResolution =
  | { resolved: false; reason: "already_resolved" }
  | {
      resolved: true;
      userId: Id<"users"> | null;
      bankAccountIds: Array<Id<"bankAccounts">>;
      scopes: number;
    };

/**
 * Soporte resuelve una CLABE disputada desde el dashboard de Convex. Reactiva todas las
 * cuentas del ganador con esa huella y consulta a Pey: solo queda `verified` si Pey la
 * reporta activa. `none` deja las cuentas quitadas pero libera la CLABE para que el dueño
 * real la vuelva a vincular y comprobar.
 */
export const resolveClabeSupportCase = internalAction({
  args: {
    caseId: v.id("clabeSupportCases"),
    decision: v.union(v.literal("claimant"), v.literal("disputed"), v.literal("none")),
    resolvedBy: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ClabeSupportResolution> => {
    const data = await ctx.runQuery(internal.pey.ownership.getClabeSupportCase, {
      caseId: args.caseId,
    });

    if (!data) {
      throw new ConvexError("Caso de soporte no encontrado");
    }

    if (data.supportCase.status === "resolved") {
      return { resolved: false as const, reason: "already_resolved" as const };
    }

    const targetUserId =
      args.decision === "claimant"
        ? data.supportCase.claimantUserId
        : args.decision === "disputed"
          ? (data.supportCase.disputedUserId ?? null)
          : null;

    if (args.decision !== "none" && !targetUserId) {
      throw new ConvexError("La decisión requiere una parte con cuenta en el caso");
    }

    if (args.decision === "disputed" && !data.hasCounterpart) {
      throw new ConvexError("La decisión requiere una parte ausente en el caso");
    }

    const reactivate: Array<{
      bankAccountId: Id<"bankAccounts">;
      status: "pending" | "verified" | "rejected" | "disabled";
      providerStatus?: string;
    }> = [];

    if (targetUserId) {
      const accounts = await ctx.runQuery(internal.pey.ownership.listClabeAccountsForUser, {
        userId: targetUserId,
        fingerprint: data.supportCase.fingerprint,
      });

      for (const account of accounts) {
        let status = account.status;
        let providerStatus = account.providerStatus;

        if (account.peyBankAccountId && !isMockMode()) {
          try {
            const remote = await pey.getBankAccount(account.peyBankAccountId);

            status = remote.status;
            providerStatus = remote.providerStatus ?? providerStatus;
          } catch (error) {
            console.error("No se pudo consultar la cuenta en Pey al resolver el caso", {
              bankAccountId: account._id,
              reason: error instanceof Error ? error.name : "unknown",
            });

            throw new ConvexError(
              "No se pudo consultar la cuenta con Pey. Reintenta la resolución del caso.",
            );
          }
        } else if (isMockMode()) {
          status = "verified";
        }

        reactivate.push({ bankAccountId: account._id, status, providerStatus });
      }
    }

    return await ctx.runMutation(internal.pey.ownership.applyClabeSupportResolution, {
      caseId: args.caseId,
      decision: args.decision,
      resolvedBy: args.resolvedBy,
      reactivate,
    });
  },
});

/**
 * Guarda la huella calculada por el backfill; idempotente. Después aplica la misma
 * seguridad que una vinculación nueva: huella congelada o "gana quien comprueba".
 */
export const storeClabeFingerprint = internalMutation({
  args: { bankAccountId: v.id("bankAccounts"), fingerprint: v.string() },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.bankAccountId);

    if (!account || account.clabeFingerprint !== undefined) {
      return { stored: false as const };
    }

    const now = Date.now();

    await ctx.db.patch(account._id, {
      clabeFingerprint: args.fingerprint,
      updatedAt: now,
    });

    const updated = await ctx.db.get(account._id);

    if (!updated) {
      return { stored: false as const };
    }

    if (
      updated.status === "disabled" ||
      updated.removedReason !== undefined ||
      updated.frozenAt !== undefined
    ) {
      return { stored: true as const };
    }

    if (await findFrozenFingerprint(ctx.db, args.fingerprint)) {
      const disabled = await disableAccountForProfile(ctx, updated, "frozen", now);

      if (disabled) {
        await createSecurityAlert(ctx, {
          userId: updated.userId,
          kind: "account_removed",
          bankAccountId: updated._id,
          masked: updated.accountNumberMasked,
          now,
        });
      }

      return { stored: true as const, frozen: true as const };
    }

    const others = await ctx.db
      .query("bankAccounts")
      .withIndex("by_clabe_fingerprint", (q) => q.eq("clabeFingerprint", args.fingerprint))
      .collect();

    // Gana quien comprueba: esta cuenta heredada pierde ante una cuenta comprobada de otro perfil.
    const winner =
      updated.ownership === "confirmed"
        ? undefined
        : others.find(
            (other) =>
              other._id !== updated._id &&
              other.userId !== updated.userId &&
              other.status !== "disabled" &&
              other.removedReason === undefined &&
              other.frozenAt === undefined &&
              other.ownership === "confirmed",
          );

    if (winner) {
      const disabled = await disableAccountForProfile(ctx, updated, "claimed_elsewhere", now);

      if (disabled) {
        await createSecurityAlert(ctx, {
          userId: updated.userId,
          kind: "account_removed",
          bankAccountId: updated._id,
          masked: updated.accountNumberMasked,
          now,
        });
      }

      return { stored: true as const, claimedElsewhere: true as const };
    }

    return { stored: true as const };
  },
});

/**
 * Backfill resumible de huellas para cuentas CLABE anteriores al microcobro. Pagina,
 * lee la CLABE de Pey (nunca se guarda), calcula la huella y se reagenda hasta terminar.
 * Devuelve los ids que fallaron; con fallos no reporta `done` limpio.
 *
 * `npx convex run pey/ownership:backfillClabeFingerprints`
 */
export const backfillClabeFingerprints = internalAction({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    // Sin Pey real no hay CLABE que leer; el modo mock no tiene cuentas heredadas reales.
    if (isMockMode()) {
      return { done: true, updated: 0, failed: 0, failedBankAccountIds: [], skippedMock: true };
    }

    const batch: {
      page: Array<Doc<"bankAccounts">>;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.pey.ownership.listBankAccountsPage, {
      cursor: args.cursor,
      numItems: BACKFILL_BATCH,
    });

    let updated = 0;
    let failed = 0;
    const failedBankAccountIds: Array<Id<"bankAccounts">> = [];

    for (const account of batch.page) {
      if (
        account.accountType !== "clabe" ||
        !account.peyBankAccountId ||
        account.clabeFingerprint
      ) {
        continue;
      }

      try {
        const remote = await pey.getBankAccount(account.peyBankAccountId);

        if (!remote.clabe) {
          failed += 1;
          failedBankAccountIds.push(account._id);
          continue;
        }

        const fingerprint = await clabeFingerprint(remote.clabe);

        await ctx.runMutation(internal.pey.ownership.storeClabeFingerprint, {
          bankAccountId: account._id,
          fingerprint,
        });
        updated += 1;
      } catch (error) {
        failed += 1;
        failedBankAccountIds.push(account._id);
        console.warn("No se pudo calcular la huella de una cuenta", {
          bankAccountId: account._id,
          reason: error instanceof Error ? error.name : "unknown",
        });
      }
    }

    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.pey.ownership.backfillClabeFingerprints, {
        cursor: batch.continueCursor,
      });
    }

    return {
      done: batch.isDone && failed === 0,
      pageDone: batch.isDone,
      updated,
      failed,
      failedBankAccountIds,
    };
  },
});

/** Página interna del backfill (las acciones no tienen `ctx.db`). */
export const listBankAccountsPage = internalQuery({
  args: { cursor: v.optional(v.string()), numItems: v.number() },
  handler: async (ctx, args) => {
    return await ctx.db.query("bankAccounts").paginate({
      cursor: args.cursor ?? null,
      numItems: args.numItems,
    });
  },
});
