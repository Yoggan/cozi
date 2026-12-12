/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BiometricStatus } from "./biometric-status";
import { biometricNote, biometricStatusFor, createBiometricCheck } from "./biometric-status";

const REBUILD_COPY = /recompilar|cliente nativo/i;

void describe("biometricStatusFor", () => {
  void it("is ready only with hardware and an enrolled biometric", () => {
    assert.equal(biometricStatusFor(true, true), "ready");
  });

  void it("suggests checking settings when enrollment is uncertain", () => {
    assert.equal(biometricStatusFor(true, false), "check-settings");
  });

  void it("is unavailable without hardware, even if the OS claims enrollment", () => {
    assert.equal(biometricStatusFor(false, true), "unavailable");
    assert.equal(biometricStatusFor(false, false), "unavailable");
  });
});

void describe("biometricNote", () => {
  const withPin = { pinEnabled: true, biometricEnabled: false };

  void it("gives each status its own note once a PIN is set", () => {
    const expected: Record<BiometricStatus, string> = {
      checking: "Comprobando...",
      "missing-module": "Instala la versión más reciente de cozi.",
      unavailable: "Biometría no disponible. Revisa los ajustes del teléfono.",
      "check-settings":
        "Revisa tu huella o rostro en los ajustes del teléfono e inténtalo de nuevo.",
      ready: "Entra sin escribir tu PIN.",
    };

    const statuses: Array<BiometricStatus> = [
      "checking",
      "missing-module",
      "unavailable",
      "check-settings",
      "ready",
    ];

    for (const status of statuses) {
      assert.equal(biometricNote(status, withPin), expected[status]);
    }
  });

  void it("covers existing fingerprints as well as missing enrollment", () => {
    const note = biometricNote("check-settings", withPin);

    assert.match(note, /inténtalo de nuevo/);
    assert.doesNotMatch(note, REBUILD_COPY);
  });

  void it("asks for a PIN first, whatever the biometric status", () => {
    for (const status of ["check-settings", "unavailable", "ready"] as const) {
      assert.equal(
        biometricNote(status, { pinEnabled: false, biometricEnabled: false }),
        "Configura un PIN primero.",
      );
    }
  });

  void it("says when biometric unlock is on", () => {
    assert.equal(
      biometricNote("ready", { pinEnabled: true, biometricEnabled: true }),
      "Activado. Entra sin escribir tu PIN.",
    );
  });
});

void describe("createBiometricCheck", () => {
  const probe = {
    hasHardwareAsync: async () => true,
    isEnrolledAsync: async () => true,
    supportedAuthenticationTypesAsync: async () => [1],
  };

  void it("publishes readiness even when the label lookup fails", async () => {
    const statuses: Array<BiometricStatus> = [];
    const labels: Array<Array<number>> = [];

    const check = createBiometricCheck(
      {
        ...probe,
        supportedAuthenticationTypesAsync: async () => {
          throw new Error("label");
        },
      },
      (status) => statuses.push(status),
      (types) => labels.push(types),
    );

    await check.refresh();
    assert.deepEqual(statuses, ["ready"]);
    assert.deepEqual(labels, []);
  });

  void it("ignores a stale foreground check and results after cancellation", async () => {
    const first = Promise.withResolvers<boolean>();
    const statuses: Array<BiometricStatus> = [];
    const labels: Array<Array<number>> = [];
    let calls = 0;

    const check = createBiometricCheck(
      {
        ...probe,
        isEnrolledAsync: () => (++calls === 1 ? first.promise : Promise.resolve(true)),
      },
      (status) => statuses.push(status),
      (types) => labels.push(types),
    );

    const pending = check.refresh();
    await check.refresh();
    first.resolve(false);
    await pending;
    const cancelled = check.refresh();
    check.cancel();
    await cancelled;
    assert.deepEqual(statuses, ["ready"]);
    assert.deepEqual(labels, [[1]]);
  });

  void it("recovers from initial failure and retains the last success on later errors", async () => {
    const statuses: Array<BiometricStatus> = [];
    let failed = true;

    const check = createBiometricCheck(
      {
        ...probe,
        hasHardwareAsync: async () => {
          if (failed) {
            throw new Error("hardware");
          }

          return true;
        },
      },
      (status) => statuses.push(status),
      () => {},
    );

    await check.refresh();
    failed = false;
    await check.refresh();
    failed = true;
    await check.refresh();
    assert.deepEqual(statuses, ["unavailable", "ready"]);
  });
});
