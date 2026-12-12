/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BiometricStatus } from "./biometric-status";
import { biometricNote, biometricStatusFor } from "./biometric-status";

const ALL_STATUSES: Array<BiometricStatus> = [
  "checking",
  "missing-module",
  "unavailable",
  "not-enrolled",
  "ready",
];

void describe("biometricStatusFor", () => {
  void it("is ready only with hardware and an enrolled biometric", () => {
    assert.equal(biometricStatusFor(true, true), "ready");
  });

  void it("asks to enroll when the sensor exists but nothing is enrolled", () => {
    assert.equal(biometricStatusFor(true, false), "not-enrolled");
  });

  void it("is unavailable without hardware, even if the OS claims enrollment", () => {
    assert.equal(biometricStatusFor(false, true), "unavailable");
    assert.equal(biometricStatusFor(false, false), "unavailable");
  });
});

void describe("biometricNote", () => {
  const base = { pinEnabled: true, biometricEnabled: false, label: "Huella" };

  void it("tells a user with a PIN but no fingerprint to enroll, not to rebuild (reported bug)", () => {
    const note = biometricNote("not-enrolled", base);

    assert.match(note, /Registra tu huella/);
    assert.doesNotMatch(note, /recompilar|cliente nativo/i);
  });

  void it("never mentions rebuilding the native client, in any state", () => {
    for (const status of ALL_STATUSES) {
      for (const pinEnabled of [true, false]) {
        for (const biometricEnabled of [true, false]) {
          const note = biometricNote(status, { pinEnabled, biometricEnabled, label: "Huella" });

          assert.doesNotMatch(note, /recompilar|cliente nativo/i);
          assert.doesNotMatch(note, /\busted\b|\bsu (teléfono|cuenta)\b/i);
        }
      }
    }
  });

  void it("asks old builds to install the latest version", () => {
    assert.match(biometricNote("missing-module", base), /versión más reciente/);
  });

  void it("asks for a PIN before offering biometrics", () => {
    assert.equal(
      biometricNote("ready", { ...base, pinEnabled: false }),
      "Configura un PIN primero",
    );
  });

  void it("names the biometric once ready", () => {
    assert.equal(
      biometricNote("ready", { ...base, biometricEnabled: true, label: "Face ID" }),
      "Desbloqueo con Face ID activado",
    );
    assert.equal(biometricNote("ready", base), "Entra sin escribir tu PIN usando Huella");
  });
});
