import assert from "node:assert/strict";
import { it } from "node:test";

import { businessOrderText, stockLabel } from "../../../shared/business-orders.ts";

void it("describes a counter order from the seller's side and includes a known customer's handle", () => {
  const order = {
    status: "draft",
    channel: "pos",
    customerName: null,
    customerHandle: null,
    itemCount: 1,
  } as const;

  assert.deepEqual(businessOrderText(order), {
    customer: "Pedido de mostrador",
    status: "Por cobrar",
    items: "1 artículo",
  });
  assert.deepEqual(
    businessOrderText({
      ...order,
      customerName: "Ana",
      customerHandle: "ana_prueba",
      status: "fulfilled",
      itemCount: 3,
    }),
    { customer: "Ana · @ana_prueba", status: "Entregado", items: "3 artículos" },
  );
});

void it("distinguishes sold out, one unit and unlimited inventory", () => {
  assert.equal(stockLabel(null), "Sin límite de inventario");
  assert.equal(stockLabel(0), "Agotado");
  assert.equal(stockLabel(1), "1 disponible");
  assert.equal(stockLabel(12), "12 disponibles");
});
