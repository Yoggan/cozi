import assert from "node:assert/strict";
import { it } from "node:test";

import {
  customerRefundStatus,
  refundOutcome,
  requestStatus,
} from "../../../shared/refund-order.ts";

void it("distinguishes approval, transfer and confirmed receipt", () => {
  assert.equal(requestStatus.refund_due, "Aprobada");
  assert.doesNotMatch(customerRefundStatus.approved, /enviado|recibido/i);
  assert.equal(customerRefundStatus.sent, "Reembolso enviado · Recepción por confirmar");
  assert.equal(customerRefundStatus.refunded, "Recepción del reembolso confirmada");
});

void it("shows a receipt outcome only once a refund was sent", () => {
  assert.equal(refundOutcome("paid"), null);
  assert.equal(refundOutcome("unpaid"), null);
  assert.equal(refundOutcome("refund_sent"), customerRefundStatus.sent);
  assert.equal(refundOutcome("refunded"), customerRefundStatus.refunded);
});
