import assert from "node:assert/strict";
import { it } from "node:test";

import { renderSection } from "./landing/test-utils.tsx";
import { OrderCartForm } from "./order-cart.tsx";

const form = (items: number, subtotal: number) =>
  renderSection(
    <OrderCartForm
      products={[]}
      quantities={new Map()}
      onQuantity={() => undefined}
      subtotal={subtotal}
      tipsEnabled
      submit="Crear pedido"
      sellerItemCount={items}
      onSubmit={async () => undefined}
    />,
  );

void it("explains an empty counter order without adding a new submission rule", async () => {
  const empty = await form(0, 0);
  assert.match(empty, /Agrega al menos un producto para crear el pedido\./);
  assert.doesNotMatch(empty, /<button[^>]*\sdisabled(?:=|\s|>)/);
  assert.doesNotMatch(await form(1, 4500), /Agrega al menos un producto/);
});
