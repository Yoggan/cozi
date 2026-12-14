type AmountEntry = {
  kind: "send" | "request";
  input: string;
  cents: number | null;
  minimumCents: number;
};

export function receivingAccountGuidance(pending: boolean | undefined, ownershipPending = false) {
  if (ownershipPending) {
    return {
      title: "Falta comprobar tu cuenta",
      detail: "Paga $0.01 desde tu CLABE para comprobarla y recibir pagos.",
    };
  }

  return pending
    ? {
        title: "Tu cuenta está en validación",
        detail:
          "Banxico está validando tu CLABE en CoDi (1 a 5 días hábiles). Revisa el estado de tu cuenta.",
      }
    : {
        title: "Vincula tu cuenta bancaria",
        detail: "Necesitas una cuenta activa para recibir pagos por CoDi.",
      };
}

export function profileCodeHint(canReceive: boolean, pending: boolean | undefined) {
  if (canReceive) {
    return "Muéstralo para que te paguen desde Cozi.";
  }

  return pending
    ? "Podrás recibir pagos con este código cuando se active tu cuenta."
    : "Vincula una cuenta para recibir pagos con este código.";
}

// Each platform supplies its own parsed value. This text never controls submission.
export function amountGuidance(
  { kind, input, cents, minimumCents }: AmountEntry,
  format: (cents: number) => string,
) {
  if (input.trim() && (cents === null || !Number.isFinite(cents))) {
    return { text: "Escribe un monto válido, por ejemplo 10.50.", invalid: true };
  }

  const minimum = `${format(minimumCents)} MXN`;

  if (cents !== null && cents < minimumCents) {
    return { text: `Escribe al menos ${minimum}.`, invalid: true };
  }

  if (input.includes(",") && cents !== null) {
    return {
      text: `El monto es ${format(cents)} MXN. Usa un punto para los decimales.`,
      invalid: false,
    };
  }

  const noun = kind === "request" ? "Cobro" : "Envío";

  return { text: `${noun} mínimo de ${minimum}.`, invalid: false };
}

export const bankStatus = {
  pending: "En validación",
  verified: "Verificada",
  rejected: "Rechazada",
  disabled: "Desactivada",
};

export function receivingAccountLabel(account: {
  status: keyof typeof bankStatus;
  isActive: boolean;
}) {
  return account.isActive ? "Activa" : bankStatus[account.status];
}

export function splitGuidance(people: number, amountsValid: boolean, minimum: string) {
  if (!people) {
    return "Agrega al menos una persona con su @handle.";
  }

  return amountsValid
    ? "Cada persona recibirá un cobro para pagar directo a tu cuenta."
    : splitConstraints(minimum);
}

export function splitConstraints(minimum: string) {
  return `Cada parte debe ser de al menos ${minimum} MXN. La suma no puede superar el total.`;
}
