import assert from "node:assert/strict";
import { it } from "node:test";

import { PaymentInstructions } from "./order-payment.tsx";
import { renderSection } from "./landing/test-utils.tsx";

for (const method of ["codi_qr", "codi_push"] as const) {
  void it(`asks the payer to wait while processing ${method}`, async () => {
    const render = (processing: boolean) =>
      renderSection(
        <PaymentInstructions
          processing={processing}
          method={method}
          qrImageUrl={method === "codi_qr" ? "/qr.png" : null}
          deepLink={null}
        />,
      );

    const html = await render(true);

    assert.match(html, /Espera la confirmación del banco/);
    assert.doesNotMatch(html, /Escanea|Confirma el cobro|preparando/);
    assert.match(await render(false), method === "codi_qr" ? /Escanea/ : /Confirma el cobro/);
  });
}
