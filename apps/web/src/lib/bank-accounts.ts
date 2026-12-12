import type { api } from "@cozi/backend/convex/_generated/api";
import type {
  BankAccountOwnership,
  BankAccountRemovedReason,
  BankAccountStatus,
} from "@cozi/backend/convex/schema";
import type { FunctionReturnType } from "convex/server";

/** Una cuenta tal como la devuelven users/businesses.listBankAccounts. */
export type BankAccountView = FunctionReturnType<typeof api.users.listBankAccounts>[number];

export const bankStatusLabels: Record<BankAccountStatus, string> = {
  pending: "En revisión",
  verified: "Verificada",
  rejected: "Rechazada",
  disabled: "Deshabilitada",
};

const removedCopy: Record<BankAccountRemovedReason, string> = {
  claimed_elsewhere:
    "Quitamos esta cuenta porque se comprobó desde otro perfil. Agrega otra para seguir recibiendo.",
  not_me: "La quitamos porque no fuiste tú. Abrimos un caso con soporte.",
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

  if (account.ownership === "rejected" || account.status === "rejected") {
    return {
      ...plain,
      label: "Rechazada",
      detail:
        account.ownership === "rejected"
          ? "No pudimos comprobar esta cuenta en 3 intentos. Captúrala de nuevo."
          : "Banxico no activó esta cuenta. Captúrala de nuevo.",
      canRecapture: true,
    };
  }

  if (account.status === "disabled") {
    return {
      ...plain,
      label: "Deshabilitada",
      detail: "Esta cuenta ya no está activa. Agrega otra CLABE.",
    };
  }

  if (account.ownership === "pending") {
    if (account.status === "verified") {
      return {
        ...plain,
        label: "Sin comprobar",
        detail: "No recibe pagos hasta que la compruebes con el pago de $0.01.",
        canCheck: true,
      };
    }

    return {
      ...plain,
      label: bankStatusLabels[account.status],
      detail:
        "Banxico la activa en 1 a 5 días hábiles. Después podrás comprobarla con el pago de $0.01.",
      canRefresh: account.status === "pending",
    };
  }

  return {
    ...plain,
    label: bankStatusLabels[account.status],
    detail: null,
    canRefresh: account.status === "pending",
  };
}
