import type { api } from "@cozi/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

/** Una cuenta tal como la devuelven users/businesses.listBankAccounts. */
export type BankAccountView = FunctionReturnType<typeof api.users.listBankAccounts>[number];

export type BankAccountTone = "success" | "warning" | "danger" | "default";

/**
 * Estado que importa para la persona, en orden de prioridad: una cuenta quitada o
 * congelada manda aunque Pey la reporte verificada.
 */
export type BankAccountCheckState =
  | "removed"
  | "frozen"
  | "rejected"
  | "disabled"
  | "checking"
  | "activation"
  | "active"
  | "idle";

export function bankAccountState(account: BankAccountView): BankAccountCheckState {
  // `removedReason: "frozen"` es un bloqueo por seguridad, no una cuenta que la persona quitó.
  if (account.frozen || account.removedReason === "frozen") {
    return "frozen";
  }

  if (account.removedReason) {
    return "removed";
  }

  if (account.ownership === "rejected" || account.status === "rejected") {
    return "rejected";
  }

  if (account.status === "disabled") {
    return "disabled";
  }

  if (account.ownership === "pending") {
    return account.status === "verified" ? "checking" : "activation";
  }

  if (account.status === "pending") {
    return "activation";
  }

  return account.isActive ? "active" : "idle";
}

/** Solo una CLABE ya activa en Banxico se puede comprobar con el microcobro. */
export function canCheckOwnership(account: BankAccountView): boolean {
  return (
    account.ownership === "pending" &&
    account.status === "verified" &&
    !account.frozen &&
    !account.removedReason
  );
}

export type BankAccountBadge = {
  label: string;
  tone: BankAccountTone;
};

export function bankAccountBadge(account: BankAccountView): BankAccountBadge {
  switch (bankAccountState(account)) {
    case "removed":
      return { label: "Quitada", tone: "default" };
    case "frozen":
      return { label: "Bloqueada", tone: "danger" };
    case "rejected":
      return { label: "Rechazada", tone: "danger" };
    case "disabled":
      return { label: "Deshabilitada", tone: "default" };
    case "checking":
      return { label: "Sin comprobar", tone: "warning" };
    case "activation":
      return { label: "En revisión", tone: "warning" };
    case "active":
      return { label: "Activa", tone: "success" };
    case "idle":
      return { label: "Verificada", tone: "default" };
  }
}

export function bankAccountStatusLine(account: BankAccountView): string {
  switch (bankAccountState(account)) {
    case "removed":
      return "La quitamos de tu perfil · no recibe pagos";
    case "frozen":
      return "Bloqueada por seguridad · no recibe pagos";
    case "rejected":
      return account.ownership === "rejected"
        ? "No pudimos comprobar esta cuenta"
        : (account.errorMessage ?? "Banxico no activó esta cuenta");
    case "disabled":
      return "Deshabilitada · no recibe pagos";
    case "checking":
      return "Sin comprobar · no recibe pagos";
    case "activation":
      return "En activación con Banxico (1–5 días hábiles)";
    case "active":
      return "Aquí recibes tus pagos";
    case "idle":
      return "Verificada · falta usarla como activa";
  }
}

/** Acción que ofrece la lista; null cuando la cuenta no debe hacer nada. */
export function bankAccountActionLabel(account: BankAccountView): string | null {
  switch (bankAccountState(account)) {
    case "checking":
      return "Comprobar";
    case "activation":
      return "Ver progreso";
    case "rejected":
      return "Capturar de nuevo";
    case "removed":
    case "frozen":
    case "disabled":
    case "active":
    case "idle":
      return null;
  }
}

/** Pantalla que abre la fila: comprobación, estado de activación o ninguna. */
export function bankAccountDestination(account: BankAccountView): "ownership" | "status" | null {
  switch (bankAccountState(account)) {
    case "checking":
    case "rejected":
      return "ownership";
    case "activation":
    case "active":
    case "idle":
    case "removed":
    case "frozen":
      return "status";
    case "disabled":
      return null;
  }
}

export function formatMexicanPhone(digits: string): string {
  const value = digits.replaceAll(/\D/g, "").slice(-10);

  if (value.length !== 10) {
    return digits ? `+52 ${digits}` : "";
  }

  return `+52 ${value.slice(0, 2)} ${value.slice(2, 6)} ${value.slice(6)}`;
}
