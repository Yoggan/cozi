/** Why biometrics can or cannot be used, so the UI can say what to fix. */
export type BiometricStatus =
  | "checking"
  | "missing-module"
  | "unavailable"
  | "check-settings"
  | "ready";

// "unavailable" stays vague on purpose: iOS reports no sensor and a denied Face ID permission the same way.
export function biometricStatusFor(hasHardware: boolean, enrolled: boolean): BiometricStatus {
  if (!hasHardware) {
    return "unavailable";
  }

  // Android also reports false for a temporarily unavailable sensor.
  return enrolled ? "ready" : "check-settings";
}

const UNAVAILABLE_NOTES: Record<Exclude<BiometricStatus, "ready">, string> = {
  checking: "Comprobando...",
  "missing-module": "Instala la versión más reciente de cozi.",
  unavailable: "Biometría no disponible. Revisa los ajustes del teléfono.",
  "check-settings": "Revisa tu huella o rostro en los ajustes del teléfono e inténtalo de nuevo.",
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

export type BiometricProbe = {
  hasHardwareAsync: () => Promise<boolean>;
  isEnrolledAsync: () => Promise<boolean>;
  supportedAuthenticationTypesAsync: () => Promise<Array<number>>;
};

export function createBiometricCheck(
  probe: BiometricProbe,
  onStatus: (status: BiometricStatus) => void,
  onTypes: (types: Array<number>) => void,
) {
  let latest = 0;
  let hasResult = false;

  async function refreshLabel(run: number) {
    try {
      const types = await probe.supportedAuthenticationTypesAsync();

      if (run === latest) {
        onTypes(types);
      }
    } catch {
      // Keep the existing label. The device can still authenticate.
    }
  }

  return {
    async refresh() {
      const run = ++latest;
      void refreshLabel(run);

      try {
        const [hardware, enrolled] = await Promise.all([
          probe.hasHardwareAsync(),
          probe.isEnrolledAsync(),
        ]);

        if (run === latest) {
          hasResult = true;
          onStatus(biometricStatusFor(hardware, enrolled));
        }
      } catch {
        if (run === latest && !hasResult) {
          onStatus("unavailable");
        }
      }
    },
    cancel() {
      latest++;
    },
  };
}
