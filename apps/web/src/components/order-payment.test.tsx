import assert from "node:assert/strict";
import { it } from "node:test";

import type { Id } from "@cozi/backend/convex/_generated/dataModel";
import type { CodiPresentation } from "@cozi/backend/convex/lib/codiPresentation";
import { codiPresentationAt } from "@cozi/backend/convex/lib/codiPresentationDeadline";

import { renderSection } from "./landing/test-utils.tsx";
import { PaymentPanel } from "./order-payment.tsx";

const EXPIRES_AT = 1_800_000_000_000;

const active = {
  kind: "active",
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SAFETY: the id is never rendered.
  paymentId: "payment" as Id<"payments">,
  method: "codi_qr",
  processing: false,
  expiresAt: EXPIRES_AT,
  qrString: '{"IDC":"qr_test"}',
  qrImageUrl: null,
} satisfies CodiPresentation;

async function render(codi: CodiPresentation, now = EXPIRES_AT - 1) {
  const state = codiPresentationAt(codi, now);

  assert.ok(state.kind === "active" || state.kind === "confirming");

  return await renderSection(
    <PaymentPanel
      state={state}
      deepLink="https://codi.example/pay"
      onCheck={async () => undefined}
    />,
  );
}

const PAYABLE = /Código QR de CoDi|Escanea el código|Abrir CoDi|Confirma el cobro en la app/;
const NEW_CHARGE = /Preparar pago|Renovar cobro|Método de pago/;

void it("waiting: shows the QR and the CoDi link", async () => {
  const html = await render(active);

  assert.match(html, /Código QR de CoDi para este pago/);
  assert.match(html, /href="https:\/\/codi\.example\/pay"[^>]*>Abrir CoDi/);
  assert.match(html, /Verificar pago/);
  assert.doesNotMatch(html, /Confirmando pago/);
});

void it("processing: hides every way to pay and announces the wait", async () => {
  for (const method of ["codi_qr", "codi_push"] as const) {
    const html = await render({ ...active, method, processing: true });

    assert.match(html, /role="status"[^>]*>.*Confirmando pago/);
    assert.match(html, /Espera la confirmación del banco antes de volver a pagar\./);
    assert.match(html, /Verificar pago/);
    assert.doesNotMatch(html, PAYABLE);
    assert.doesNotMatch(html, NEW_CHARGE);
  }
});

void it("elapsed: waits and checks, with no QR, link or new charge", async () => {
  for (const processing of [false, true]) {
    const html = await render({ ...active, processing }, EXPIRES_AT);

    assert.match(html, /Pago anterior por confirmar/);
    assert.match(html, /No generes otro cobro ni pidas que paguen de nuevo/);
    assert.match(html, /Verificar pago/);
    assert.doesNotMatch(html, PAYABLE);
    assert.doesNotMatch(html, NEW_CHARGE);
    // A private Order has no public link to hand to support.
    assert.doesNotMatch(html, /enlace/);
  }
});
