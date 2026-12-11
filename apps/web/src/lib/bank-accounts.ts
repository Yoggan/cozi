import type {
  BankAccountOwnership,
  BankAccountRemovedReason,
  BankAccountStatus,
} from "@cozi/backend/convex/schema";

export const bankStatusLabels: Record<BankAccountStatus, string> = {
  pending: "En validación",
  verified: "Verificada",
  rejected: "Rechazada",
  disabled: "Desactivada",
};

const removedCopy: Record<BankAccountRemovedReason, string> = {
  claimed_elsewhere:
    "Quitamos esta cuenta porque se comprobó desde otro perfil. Agrega otra para seguir recibiendo.",
  not_me: "La quitamos porque no fuiste tú y bloqueamos esa CLABE por seguridad.",
  frozen: "La bloqueamos por seguridad. Contacta a soporte.",
  support: "Soporte está revisando esta cuenta.",
};

export type BankAccountState = {
  label: string;
  detail: string | null;
  canCheck: boolean;
  canRecapture: boolean;
  canRefresh: boolean;
};

/**
 * Estado visible de una cuenta. Quitada y bloqueada mandan sobre todo lo demás: no
 * ofrecen cobrar ni comprobar. Una CLABE sin comprobar solo se puede comprobar cuando
 * Banxico ya la activó.
 */
export function bankAccountState(account: {
  isActive: boolean;
  status: BankAccountStatus;
  ownership: BankAccountOwnership | null;
  removedReason: BankAccountRemovedReason | null;
  frozen: boolean;
}): BankAccountState {
  const plain = {
    canCheck: false,
    canRecapture: false,
    canRefresh: false,
  };

  if (account.removedReason) {
    return { ...plain, label: "Quitada", detail: removedCopy[account.removedReason] };
  }

  if (account.frozen) {
    return {
      ...plain,
      label: "Bloqueada",
      detail: "Esta CLABE está bloqueada por seguridad. Contacta a soporte.",
    };
  }

  if (account.isActive) {
    return { ...plain, label: "Activa", detail: null };
  }

  if (account.ownership === "rejected") {
    return {
      ...plain,
      label: "Sin comprobar",
      detail: "No pudimos comprobar esta cuenta. Captúrala de nuevo.",
      canRecapture: true,
    };
  }

  if (account.ownership === "pending") {
    if (account.status === "verified") {
      return {
        ...plain,
        label: "Sin comprobar",
        detail: "No recibe pagos hasta que la compruebes.",
        canCheck: true,
      };
    }

    return {
      ...plain,
      label: bankStatusLabels[account.status],
      detail:
        account.status === "rejected"
          ? "Banxico no activó esta cuenta. Captúrala de nuevo."
          : account.status === "disabled"
            ? "Esta cuenta ya no está activa. Agrega otra CLABE."
            : "Falta comprobarla; podrás hacerlo cuando Banxico active tu cuenta.",
      canRefresh: account.status === "pending",
      canRecapture: account.status === "rejected",
    };
  }

  return {
    ...plain,
    label: bankStatusLabels[account.status],
    detail: null,
    canRefresh: account.status === "pending",
  };
}
