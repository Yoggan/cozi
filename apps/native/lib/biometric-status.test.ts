/// <reference types="node" />
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { BiometricStatus } from "./biometric-status";
import { biometricNote, biometricStatusFor } from "./biometric-status";

const REBUILD_COPY = /recompilar|cliente nativo/i;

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
  const withPin = { pinEnabled: true, biometricEnabled: false };

  void it("gives each status its own note once a PIN is set", () => {
    const expected: Record<BiometricStatus, string> = {
      checking: "Comprobando...",
      "missing-module": "Instala la versión más reciente de cozi.",
      unavailable: "Biometría no disponible. Revisa los ajustes del teléfono.",
      "not-enrolled": "Registra tu huella o tu rostro en los ajustes del teléfono.",
      ready: "Entra sin escribir tu PIN.",
    };

    const statuses: Array<BiometricStatus> = [
      "checking",
      "missing-module",
      "unavailable",
      "not-enrolled",
      "ready",
    ];

    for (const status of statuses) {
      assert.equal(biometricNote(status, withPin), expected[status]);
    }
  });

  void it("tells a user with a PIN but no fingerprint to enroll, not to rebuild (reported bug)", () => {
    const note = biometricNote("not-enrolled", withPin);

    assert.match(note, /Registra tu huella/);
    assert.doesNotMatch(note, REBUILD_COPY);
  });

  void it("asks for a PIN first, whatever the biometric status", () => {
    for (const status of ["not-enrolled", "unavailable", "ready"] as const) {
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

void describe("native screens", () => {
  // Guards the screen itself: the reported bug was copy hard-coded in app/security.tsx.
  void it("never tell users to rebuild the native client", () => {
    const appDir = join(import.meta.dirname, "..", "app");

    for (const file of readdirSync(appDir, { recursive: true, encoding: "utf8" })) {
      if (/\.tsx?$/.test(file)) {
        assert.doesNotMatch(readFileSync(join(appDir, file), "utf8"), REBUILD_COPY, file);
      }
    }
  });
});
