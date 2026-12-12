/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import { personalPaymentText } from "../../shared/payment-bubble";

void it("doesn't present a pending incoming transfer as money received", () => {
  const payment = personalPaymentText({ kind: "send", direction: "in", status: "draft" });

  assert.equal(payment.title, "Envío para ti");
  assert.equal(payment.status, "Pendiente");
  assert.equal(payment.sign, "");
});

void it("only emphasizes confirmed incoming money and keeps closed requests neutral", () => {
  for (const status of ["draft", "awaiting_payment", "cancelled", "expired"] as const) {
    const payment = personalPaymentText({ kind: "request", direction: "in", status });

    assert.equal(payment.received, false);
    assert.equal(payment.sign, "");
    assert.equal(payment.title, "Tu cobro");
  }

  for (const status of ["paid", "fulfilled"] as const) {
    const received = personalPaymentText({ kind: "request", direction: "in", status });
    const sent = personalPaymentText({ kind: "send", direction: "out", status });

    assert.equal(received.received, true);
    assert.equal(received.sign, "+");
    assert.equal(sent.received, false);
    assert.equal(sent.sign, "−");
  }
});
