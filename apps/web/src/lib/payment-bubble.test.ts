import assert from "node:assert/strict";
import { it } from "node:test";

import { personalPaymentText } from "../../../shared/payment-bubble.ts";

function text(kind: "send" | "request", fromViewer: boolean, status: "draft" | "paid") {
  const { title, status: label } = personalPaymentText({ kind, fromViewer, status });

  return `${title} · ${label}`;
}

await it("labels each side of a payment", () => {
  assert.equal(text("send", true, "draft"), "Tu envío · Por pagar");
  assert.equal(text("send", false, "draft"), "Envío para ti · Pendiente");
  assert.equal(text("request", true, "draft"), "Tu cobro · Esperando pago");
  assert.equal(text("request", false, "draft"), "Cobro para ti · Por pagar");
  assert.equal(text("send", true, "paid"), "Tu envío · Pagado");
  assert.equal(text("send", false, "paid"), "Envío para ti · Recibido");
  assert.equal(text("request", true, "paid"), "Tu cobro · Recibido");
  assert.equal(text("request", false, "paid"), "Cobro para ti · Pagado");
  assert.equal(
    personalPaymentText({ kind: "send", fromViewer: true, status: "expired" }).status,
    "Vencido",
  );
});

await it("never asks someone to pay again while an earlier payment can still settle", () => {
  for (const kind of ["send", "request"] as const) {
    const outgoing = personalPaymentText({ kind, direction: "out", status: "awaiting_payment" });
    assert.equal(outgoing.status, "Pago pendiente");
    assert.equal(outgoing.received, false);
  }
});

await it("matches the CoDi panel while an attempt can still settle", () => {
  for (const status of ["draft", "expired"] as const) {
    for (const codi of ["active", "confirming"] as const) {
      assert.equal(
        personalPaymentText({ kind: "request", direction: "out", status, codi }).status,
        "Pago pendiente",
      );
    }
  }

  assert.equal(
    personalPaymentText({ kind: "request", direction: "out", status: "expired", codi: "charge" })
      .status,
    "Vencido",
  );
});
