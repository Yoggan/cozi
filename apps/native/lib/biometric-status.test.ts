/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BIOMETRIC_UNAVAILABLE_NOTES, biometricStatusFor } from "./biometric-status";

void describe("biometricStatusFor", () => {
  void it("is ready only with hardware and an enrolled biometric", () => {
    assert.equal(biometricStatusFor(true, true), "ready");
  });

  void it("asks to enroll when the sensor exists but nothing is enrolled", () => {
    assert.equal(biometricStatusFor(true, false), "not-enrolled");
  });

  void it("reports missing hardware even if the OS claims enrollment", () => {
    assert.equal(biometricStatusFor(false, true), "no-hardware");
    assert.equal(biometricStatusFor(false, false), "no-hardware");
  });
});

void describe("BIOMETRIC_UNAVAILABLE_NOTES", () => {
  void it("never tells users to rebuild the native client", () => {
    for (const note of Object.values(BIOMETRIC_UNAVAILABLE_NOTES)) {
      assert.doesNotMatch(note, /recompilar|cliente nativo/i);
    }
  });

  void it("uses tú copy", () => {
    for (const note of Object.values(BIOMETRIC_UNAVAILABLE_NOTES)) {
      assert.doesNotMatch(note, /\busted\b|\bsu (teléfono|cuenta)\b/i);
    }
  });
});
