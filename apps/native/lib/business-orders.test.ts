/// <reference types="node" />
import assert from "node:assert/strict";
import { it } from "node:test";

import { businessSummary, counterOrderGuidance } from "../../shared/business-orders";

void it("states which recent orders the gross collected and outstanding totals cover", () => {
  const summary = businessSummary([
    { status: "paid", totalCents: 4500 },
    { status: "fulfilled", totalCents: 1001 },
    { status: "draft", totalCents: 9000 },
    { status: "awaiting_payment", totalCents: 199 },
    { status: "cancelled", totalCents: 7000 },
    { status: "expired", totalCents: 5000 },
  ]);

  assert.equal(summary.caption, "Últimos 6 pedidos · Antes de reembolsos");
  assert.equal(summary.collectedCents, 5501);
  assert.equal(summary.pendingCents, 9199);
  assert.equal(summary.pendingLabel, "2 pedidos");
});

void it("handles an empty business and a single pending order without a misleading range", () => {
  assert.equal(businessSummary([]).caption, "Aún no hay pedidos");
  const one = businessSummary([{ status: "draft", totalCents: 12_345 }]);
  assert.equal(one.caption, "Último pedido · Antes de reembolsos");
  assert.equal(one.pendingLabel, "1 pedido");
});

void it("explains the first incomplete order field without changing the submitted amount", () => {
  assert.match(counterOrderGuidance(0, 0, null) ?? "", /Agrega al menos/);
  assert.match(counterOrderGuidance(1, 99, 500) ?? "", /\$1\.00 MXN antes de la propina/);
  assert.match(counterOrderGuidance(1, 100, null) ?? "", /Corrige la propina/);
  assert.equal(counterOrderGuidance(1, 100, 0), null);
});
