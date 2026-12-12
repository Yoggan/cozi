/** Why biometrics can or cannot be used, so the UI can say what to fix. */
export type BiometricStatus =
  | "checking"
  | "missing-module"
  | "no-hardware"
  | "not-enrolled"
  | "ready";

export function biometricStatusFor(hasHardware: boolean, enrolled: boolean): BiometricStatus {
  if (!hasHardware) {
    return "no-hardware";
  }

  return enrolled ? "ready" : "not-enrolled";
}

export const BIOMETRIC_UNAVAILABLE_NOTES: Record<Exclude<BiometricStatus, "ready">, string> = {
  checking: "Revisando tu teléfono…",
  "missing-module": "Actualiza cozi para usar biometría",
  "no-hardware": "Tu teléfono no tiene biometría disponible",
  "not-enrolled": "Registra una huella o tu rostro en los ajustes del teléfono",
};
