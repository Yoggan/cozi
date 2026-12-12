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
  "missing-module": "Instala la versión más reciente de cozi para usar biometría.",
  unavailable: "Biometría no disponible. Revisa los ajustes del teléfono.",
  "not-enrolled": "Registra tu huella o Face ID en los ajustes del teléfono.",
};

/** The subtitle under "Desbloqueo biométrico" on the Security screen. */
export function biometricNote(
  status: BiometricStatus,
  {
    pinEnabled,
    biometricEnabled,
    label,
  }: { pinEnabled: boolean; biometricEnabled: boolean; label: string },
): string {
  if (status !== "ready") {
    return UNAVAILABLE_NOTES[status];
  }

  if (!pinEnabled) {
    return "Configura un PIN primero";
  }

  return biometricEnabled
    ? `Desbloqueo con ${label} activado`
    : `Entra sin escribir tu PIN usando ${label}`;
}
