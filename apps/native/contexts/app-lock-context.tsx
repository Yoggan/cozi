import { requireOptionalNativeModule } from "expo";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";

import type { BiometricStatus } from "@/lib/biometric-status";
import { biometricStatusFor } from "@/lib/biometric-status";

const PIN_KEY = "cozi.lock.pin.v1";
const BIOMETRIC_KEY = "cozi.lock.biometric.v1";
const RELOCK_AFTER_MS = 15_000;
const PIN_PATTERN = /^\d{4}$/;

/**
 * Minimal shape of expo-local-authentication. It is loaded lazily so a dev
 * client built without the native module keeps working (PIN only).
 */
type BiometricModule = {
  hasHardwareAsync: () => Promise<boolean>;
  isEnrolledAsync: () => Promise<boolean>;
  supportedAuthenticationTypesAsync: () => Promise<Array<number>>;
  authenticateAsync: (options: {
    promptMessage: string;
    cancelLabel?: string;
    disableDeviceFallback?: boolean;
  }) => Promise<{ success: boolean }>;
};

function loadBiometrics(): BiometricModule | null {
  // Optional module: resolves to null until expo-local-authentication is installed and rebuilt.
  return requireOptionalNativeModule<BiometricModule>("ExpoLocalAuthentication");
}

function biometricLabelFor(types: Array<number>): string {
  // expo-local-authentication AuthenticationType: 1 = fingerprint, 2 = facial.
  if (Platform.OS === "ios" && types.includes(2)) {
    return "Face ID";
  }

  if (types.includes(1)) {
    return "Huella";
  }

  return "Biometría";
}

type AppLockContextType = {
  isEnabled: boolean;
  biometricEnabled: boolean;
  biometricAvailable: boolean;
  biometricStatus: BiometricStatus;
  biometricLabel: string;
  isLocked: boolean;
  hasLoaded: boolean;
  setPin: (pin: string) => Promise<void>;
  verifyPin: (pin: string) => boolean;
  disableLock: () => Promise<void>;
  setBiometricEnabled: (enabled: boolean) => Promise<void>;
  authenticateWithBiometrics: () => Promise<boolean>;
  unlock: () => void;
  lockNow: () => void;
};

// One state instead of pin/isEnabled/isLocked/hasLoaded flags, so "locked without a PIN" cannot exist.
type LockState =
  | { status: "loading" }
  | { status: "off" }
  | { status: "locked" | "unlocked"; pin: string };

function relock(state: LockState): LockState {
  return state.status === "unlocked" ? { ...state, status: "locked" } : state;
}

function release(state: LockState): LockState {
  return state.status === "locked" ? { ...state, status: "unlocked" } : state;
}

const AppLockContext = createContext<AppLockContextType | undefined>(undefined);

export function AppLockProvider({ children }: { children: React.ReactNode }) {
  const [lock, setLock] = useState<LockState>({ status: "loading" });
  const [biometricEnabled, setBiometricEnabledState] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState("Biometría");

  const [biometricStatus, setBiometricStatus] = useState<BiometricStatus>(() =>
    loadBiometrics() ? "checking" : "missing-module",
  );

  const biometricAvailable = biometricStatus === "ready";
  const pin = lock.status === "locked" || lock.status === "unlocked" ? lock.pin : null;
  const isEnabled = pin !== null;
  const isLocked = lock.status === "locked";
  const hasLoaded = lock.status !== "loading";

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const [storedPin, storedBiometric] = await Promise.all([
          getItemAsync(PIN_KEY),
          getItemAsync(BIOMETRIC_KEY),
        ]);

        if (!active) {
          return;
        }

        const validPin = storedPin && PIN_PATTERN.test(storedPin) ? storedPin : null;
        setLock(validPin ? { status: "locked", pin: validPin } : { status: "off" });
        setBiometricEnabledState(Boolean(validPin) && storedBiometric === "1");
      } catch {
        // SecureStore is unavailable (for example on web): keep the lock off.
        if (active) {
          setLock({ status: "off" });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const module = loadBiometrics();

    if (!module) {
      return;
    }

    let active = true;
    let latest = 0;

    const check = async () => {
      const run = ++latest;

      try {
        const [hasHardware, enrolled, types] = await Promise.all([
          module.hasHardwareAsync(),
          module.isEnrolledAsync(),
          module.supportedAuthenticationTypesAsync(),
        ]);

        // Drop results from an older check that resolved after a newer one.
        if (!active || run !== latest) {
          return;
        }

        const status = biometricStatusFor(hasHardware, enrolled);
        setBiometricStatus(status);
        setBiometricLabel(biometricLabelFor(types));

        if (status !== "ready") {
          // Fingerprints were removed or biometrics turned off: re-enabling must go through the PIN,
          // so a fingerprint added later by someone else can't unlock cozi on its own.
          setBiometricEnabledState(false);
          void setItemAsync(BIOMETRIC_KEY, "0").catch(() => undefined);
        }
      } catch {
        // An unknown error says nothing about the device: keep the last real answer.
        if (active && run === latest) {
          setBiometricStatus((current) => (current === "checking" ? "unavailable" : current));
        }
      }
    };

    void check();

    // Re-check on return to the app: the user may have just added a fingerprint in Settings.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void check();
      }
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!isEnabled) {
      return;
    }

    let backgroundedAt: number | null = null;

    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        backgroundedAt = Date.now();

        return;
      }

      if (state !== "active" || backgroundedAt === null) {
        return;
      }

      const elapsed = Date.now() - backgroundedAt;
      backgroundedAt = null;

      if (elapsed > RELOCK_AFTER_MS) {
        setLock(relock);
      }
    });

    return () => {
      subscription.remove();
    };
  }, [isEnabled]);

  const unlock = useCallback(() => {
    setLock(release);
  }, []);

  const lockNow = useCallback(() => {
    setLock(relock);
  }, []);

  const setPin = useCallback(async (nextPin: string) => {
    if (!PIN_PATTERN.test(nextPin)) {
      throw new Error("El PIN debe tener 4 dígitos.");
    }

    await setItemAsync(PIN_KEY, nextPin);
    setLock({ status: "unlocked", pin: nextPin });
  }, []);

  const verifyPin = useCallback((candidate: string) => pin !== null && candidate === pin, [pin]);

  const disableLock = useCallback(async () => {
    setLock({ status: "off" });
    setBiometricEnabledState(false);

    try {
      await Promise.all([deleteItemAsync(PIN_KEY), deleteItemAsync(BIOMETRIC_KEY)]);
    } catch {
      // The in-memory lock is already off, which is what the user asked for.
    }
  }, []);

  const setBiometricEnabled = useCallback(
    async (enabled: boolean) => {
      const next = enabled && biometricAvailable;
      setBiometricEnabledState(next);

      try {
        await setItemAsync(BIOMETRIC_KEY, next ? "1" : "0");
      } catch {
        // Persisting is best effort; the toggle still applies this session.
      }
    },
    [biometricAvailable],
  );

  const authenticateWithBiometrics = useCallback(async () => {
    if (!biometricEnabled || !biometricAvailable) {
      return false;
    }

    const module = loadBiometrics();

    if (!module) {
      return false;
    }

    try {
      const result = await module.authenticateAsync({
        promptMessage: "Desbloquea cozi",
        cancelLabel: "Usar PIN",
        disableDeviceFallback: true,
      });

      if (!result.success) {
        return false;
      }

      setLock(release);

      return true;
    } catch {
      return false;
    }
  }, [biometricAvailable, biometricEnabled]);

  const value = useMemo(
    () => ({
      isEnabled,
      biometricEnabled,
      biometricAvailable,
      biometricStatus,
      biometricLabel,
      isLocked,
      hasLoaded,
      setPin,
      verifyPin,
      disableLock,
      setBiometricEnabled,
      authenticateWithBiometrics,
      unlock,
      lockNow,
    }),
    [
      isEnabled,
      biometricEnabled,
      biometricAvailable,
      biometricStatus,
      biometricLabel,
      isLocked,
      hasLoaded,
      setPin,
      verifyPin,
      disableLock,
      setBiometricEnabled,
      authenticateWithBiometrics,
      unlock,
      lockNow,
    ],
  );

  return <AppLockContext.Provider value={value}>{children}</AppLockContext.Provider>;
}

export function useAppLock() {
  const context = useContext(AppLockContext);

  if (!context) {
    throw new Error("useAppLock must be used within AppLockProvider");
  }

  return context;
}
