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

void it("explains an empty counter order and keeps both submit buttons disabled before hydration", async () => {
  const empty = await form(0, 0);
  assert.match(empty, /Agrega al menos un producto para crear el pedido\./);
  const populated = await form(1, 4500);
  const disabledSubmit = /<button[^>]*type="submit"[^>]*\sdisabled(?:=|\s|>)/;
  assert.match(empty, disabledSubmit);
  assert.match(populated, disabledSubmit);
  assert.doesNotMatch(populated, /Agrega al menos un producto/);
});
