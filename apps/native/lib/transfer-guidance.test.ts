/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import {
  amountGuidance,
  profileCodeHint,
  receivingAccountGuidance,
  receivingAccountLabel,
  splitGuidance,
} from "../../shared/transfer-guidance";
import { centsFromInput } from "../../shared/amount";
import { formatMxn } from "./money";

function guidance(kind: "send" | "request", input: string) {
  return amountGuidance(
    { kind, input, cents: centsFromInput(input), minimumCents: 1000 },
    formatMxn,
  );
}

void it("explains the existing request minimum before and during entry", () => {
  assert.deepEqual(guidance("request", ""), {
    text: "Cobro mínimo de $10.00 MXN.",
    invalid: false,
  });
  assert.deepEqual(guidance("request", "5"), {
    text: "Escribe al menos $10.00 MXN.",
    invalid: true,
  });
  assert.equal(guidance("request", "10").invalid, false);
});

void it("shows how a comma was read and helps correct an invalid amount", () => {
  assert.equal(
    guidance("send", "100,50").text,
    "El monto es $100.50 MXN. Usa un punto para los decimales.",
  );
  // A comma marks the centavos, so a thousands separator is refused instead of guessed.
  assert.equal(guidance("send", "1,000").invalid, true);
  assert.equal(guidance("send", ".").invalid, true);
  assert.match(guidance("send", ".").text, /10\.50/);
});

void it("does not flag a quick-pick amount as comma-separated", () => {
  // Quick picks write String(amount), so app-written text never triggers the comma hint.
  assert.equal(guidance("send", String(1000)).text, "Envío mínimo de $10.00 MXN.");
});

void it("calls a pending receiving account 'en validación' in guidance", () => {
  assert.match(receivingAccountGuidance(true).title, /validación/);
  assert.match(receivingAccountGuidance(true).detail, /validando/);
  assert.doesNotMatch(receivingAccountGuidance(true).detail, /activando/);
});

void it("shows the ownership check when a CLABE is ready to verify", () => {
  const guidance = receivingAccountGuidance(true, true);
  assert.match(guidance.title, /comprobar/);
  assert.match(guidance.detail, /\$0\.01 desde tu CLABE/);
});

void it("makes no fee claim in receiving-account guidance", () => {
  for (const pending of [true, false]) {
    const { title, detail } = receivingAccountGuidance(pending);
    assert.doesNotMatch(`${title} ${detail}`, /comisi/i);
  }
});

void it("keeps a verified alternative distinct from the account receiving payments", () => {
  assert.equal(receivingAccountLabel({ status: "pending", isActive: false }), "En validación");
  assert.equal(receivingAccountLabel({ status: "verified", isActive: false }), "Verificada");
  assert.equal(receivingAccountLabel({ status: "verified", isActive: true }), "Activa");
  assert.equal(receivingAccountLabel({ status: "disabled", isActive: false }), "Desactivada");
  assert.equal(receivingAccountLabel({ status: "rejected", isActive: false }), "Rechazada");
});

void it("distinguishes a missing person from an invalid split", () => {
  assert.match(splitGuidance(0, true, "$10.00"), /Agrega al menos una persona/);
  assert.match(splitGuidance(1, false, "$10.00"), /\$10\.00 MXN/);
  assert.match(splitGuidance(2, false, "$10.00"), /total/);
  assert.doesNotMatch(splitGuidance(1, true, "$10.00"), /Agrega|mínimo/);
});

void it("gives the payment code pending guidance while the account is in validation", () => {
  assert.match(profileCodeHint(true, true), /Muéstralo/);
  assert.match(profileCodeHint(false, true), /cuando se active/);
  assert.doesNotMatch(profileCodeHint(false, true), /Vincula/);
  assert.match(profileCodeHint(false, false), /Vincula/);
});
