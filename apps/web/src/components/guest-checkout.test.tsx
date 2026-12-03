import assert from "node:assert/strict";
import { it } from "node:test";

import { GuestCheckout } from "./guest-checkout.tsx";
import type { GuestCheckoutData } from "./guest-checkout.tsx";
import { renderSection } from "./landing/test-utils.tsx";

const base: GuestCheckoutData = {
  publicId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  requester: { name: "Mariana López", handle: "mariana" },
  note: "Cena del viernes",
  totalCents: 75_000,
  confirmedCents: 0,
  outstandingCents: 75_000,
  state: "open",
  live: true,
  mock: false,
  unresolved: false,
  reference: "Cozi P2P · A1B2C3D4",
  attempt: null,
};

// React separates adjacent text nodes with comment markers; strip them to assert on copy.
const render = async (checkout: Partial<GuestCheckoutData>) =>
  (
    await renderSection(
      <GuestCheckout
        checkout={{ ...base, ...checkout }}
        onStart={async () => undefined}
        onRefresh={async () => undefined}
      />,
    )
  ).replaceAll("<!-- -->", "");

void it("leads with the requester, total, confirmed and outstanding amounts and asks for no phone", async () => {
  const html = await render({});

  assert.match(html, /Mariana López/);
  assert.match(html, /@mariana te cobra por Cozi/);
  assert.match(html, /Total del cobro/);
  assert.match(html, /Falta por pagar/);
  assert.match(html, /Usar un código QR/);
  assert.doesNotMatch(html, /type="tel"|name="phone"|Inicia sesión/);
  assert.doesNotMatch(html, /Cobro pagado/);
});

void it("shows the saveable QR, exact amount, bank reference and beneficiary guidance", async () => {
  const html = await render({
    attempt: { confirming: false, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(html, /Guardar QR para pagar/);
  assert.match(html, /Cozi P2P · A1B2C3D4/);
  assert.match(html, /Verifica el beneficiario y el monto en tu app bancaria/);
  assert.match(html, /confirma directamente con Mariana López/);
  assert.match(html, /Esperando tu pago/);
  assert.doesNotMatch(html, /Cobro pagado/);
});

void it("distinguishes a payment being confirmed from a confirmed one", async () => {
  const confirming = await render({
    attempt: { confirming: true, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(confirming, /Estamos confirmando tu pago/);
  assert.doesNotMatch(confirming, /Cobro pagado/);

  const paid = await render({ state: "paid", confirmedCents: 75_000, outstandingCents: 0 });

  assert.match(paid, /Cobro pagado/);
  assert.match(paid, /Haz tu primer cobro con Cozi/);
  assert.doesNotMatch(paid, /Usar un código QR|Guardar QR/);
});

void it("keeps live guest payments gated and explains closed Requests", async () => {
  const gated = await render({ live: false });

  assert.match(gated, /aún no están disponibles/);
  assert.doesNotMatch(gated, /Usar un código QR/);

  assert.match(await render({ state: "closed" }), /Cobro cerrado/);
  assert.match(await render({ state: "expired" }), /Este cobro venció/);
});

void it("never shows a QR or a start button while an earlier attempt may still settle", async () => {
  const html = await render({ unresolved: true });

  assert.match(html, /Estamos verificando un pago anterior/);
  assert.match(html, /Revisar estado/);
  assert.doesNotMatch(html, /Usar un código QR|Guardar QR|Cobro pagado/);

  // A closed or expired Request with a possibly payable earlier attempt waits, never renews.
  for (const state of ["expired", "closed", "unavailable"] as const) {
    const waiting = await render({ state, unresolved: true });

    assert.match(waiting, /Estamos verificando un pago anterior/);
    assert.match(waiting, /ni debes pagar de nuevo/);
    assert.match(waiting, /avísale a Mariana López/);
    assert.doesNotMatch(
      waiting,
      /enlace nuevo|cobro nuevo|nuevo cobro|venció|Cobro cerrado|Cobro pagado/,
    );
  }
});

void it("labels the explicit development stub so nobody mistakes it for a real charge", async () => {
  assert.match(await render({ mock: true }), /Modo de pruebas/);
  assert.doesNotMatch(await render({}), /Modo de pruebas/);
  assert.doesNotMatch(await render({ mock: true, state: "paid" }), /Modo de pruebas/);
});

void it("derives waiting and confirming only from the attempt, never from the checkout click", async () => {
  const waiting = await render({
    attempt: { confirming: false, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(waiting, /Esperando tu pago/);
  assert.doesNotMatch(waiting, /Estamos confirmando tu pago/);
});

void it("offers plain-Spanish CoDi activation help beside the saved QR and returns to the same Request", async () => {
  const html = await render({
    attempt: { confirming: false, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(html, /¿No encuentras CoDi o tu banco no te deja pagar\?/);
  assert.match(html, /busca <strong>CoDi<\/strong>/);
  assert.match(html, /Si tu banco no ofrece CoDi/);
  assert.match(html, /avísale a Mariana López/);
  assert.match(html, /href="#pago-codi"[^>]*>Volver a mi cobro/);
  assert.match(html, /id="pago-codi"/);
  // Help keeps the existing attempt: the only start control is absent and no renewal copy appears.
  assert.doesNotMatch(html, /Usar un código QR|Generar otro|nuevo código|enlace nuevo/);
});

void it("hides activation help before a QR exists and once the payment is being confirmed", async () => {
  assert.doesNotMatch(await render({}), /¿No encuentras CoDi/);
  assert.doesNotMatch(
    await render({
      attempt: { confirming: true, qrString: '{"IDC":"qr_test"}', expiresAt: null },
    }),
    /¿No encuentras CoDi/,
  );
});
