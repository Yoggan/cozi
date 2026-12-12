/** Why biometrics can or cannot be used, so the UI can say what to fix. */
export type BiometricStatus =
  | "checking"
  | "missing-module"
  | "unavailable"
  | "not-enrolled"
  | "ready";

// "unavailable" stays vague on purpose: iOS reports no sensor and a denied Face ID permission the same way.
export function biometricStatusFor(hasHardware: boolean, enrolled: boolean): BiometricStatus {
  if (!hasHardware) {
    return "unavailable";
  }

  return enrolled ? "ready" : "not-enrolled";
}

const UNAVAILABLE_NOTES: Record<Exclude<BiometricStatus, "ready">, string> = {
  checking: "Comprobando...",
  "missing-module": "Instala la versión más reciente de cozi.",
  unavailable: "Biometría no disponible. Revisa los ajustes del teléfono.",
  "not-enrolled": "Registra tu huella o tu rostro en los ajustes del teléfono.",
};

/** The subtitle under "Desbloqueo biométrico" on the Security screen. */
export function biometricNote(
  status: BiometricStatus,
  { pinEnabled, biometricEnabled }: { pinEnabled: boolean; biometricEnabled: boolean },
): string {
  // The switch needs a PIN before anything else, so ask for it first.
  if (!pinEnabled) {
    return "Configura un PIN primero.";
  }

  if (status !== "ready") {
    return UNAVAILABLE_NOTES[status];
  }

  return biometricEnabled ? "Activado. Entra sin escribir tu PIN." : "Entra sin escribir tu PIN.";
}
