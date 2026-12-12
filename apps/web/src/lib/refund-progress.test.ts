import assert from "node:assert/strict";
import { it } from "node:test";

import { refundProgress, refundOutcome, requestStatus } from "../../../shared/refund-order.ts";

void it("distinguishes approval, transfer and confirmed receipt", () => {
  assert.equal(requestStatus.refund_due, "Aprobada");
  assert.doesNotMatch(refundProgress.approved, /enviado|recibido/i);
  assert.equal(refundProgress.sent, "Reembolso enviado · Recepción por confirmar");
  assert.equal(refundProgress.refunded, "Recepción del reembolso confirmada");
});

void it("shows a receipt outcome only once a refund was sent", () => {
  assert.equal(refundOutcome("paid"), null);
  assert.equal(refundOutcome("unpaid"), null);
  assert.equal(refundOutcome("refund_sent"), refundProgress.sent);
  assert.equal(refundOutcome("refunded"), refundProgress.refunded);
});
