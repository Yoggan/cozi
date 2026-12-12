import assert from "node:assert/strict";
import { it } from "node:test";

import {
  buyerOrderLabels,
  businessOrderText,
  isSoldOut,
  sellerOrderLabels,
  stockLabel,
} from "../../../shared/business-orders.ts";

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

void it("labels a business order from the buyer's side like a personal payment", () => {
  assert.equal(buyerOrderLabels.draft, "Por pagar");
  assert.equal(buyerOrderLabels.awaiting_payment, "Pago pendiente");
  assert.equal(buyerOrderLabels.expired, "Vencido");
});

void it("uses the personal-payment word for an order awaiting payment on both sides", () => {
  assert.equal(sellerOrderLabels.awaiting_payment, "Pago pendiente");
  assert.equal(sellerOrderLabels.awaiting_payment, buyerOrderLabels.awaiting_payment);
});

void it("shows oversold stock as sold out", () => {
  assert.equal(stockLabel(-1), "Agotado");
  assert.equal(isSoldOut(-1), true);
  assert.equal(isSoldOut(0), true);
  assert.equal(isSoldOut(1), false);
  assert.equal(isSoldOut(null), false);
});
