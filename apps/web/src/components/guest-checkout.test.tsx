import assert from "node:assert/strict";
import { it } from "node:test";

import { GuestCheckout } from "./guest-checkout.tsx";
import type { GuestCheckoutData } from "./guest-checkout.tsx";
import { NotificationOptIn } from "./guest-payment.tsx";
import type { SplitGuest } from "./guest-split.tsx";
import { renderSection } from "./landing/test-utils.tsx";

const base: GuestCheckoutData = {
  publicId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  isBillSplitRequest: undefined,
  requester: { name: "Mariana López", handle: "mariana" },
  note: "Cena del viernes",
  totalCents: 75_000,
  confirmedCents: 0,
  outstandingCents: 75_000,
  state: "open",
  live: true,
  mock: false,
  unresolved: false,
  unresolvedMethod: null,
  pushAvailable: false,
  reference: "Cozi P2P · A1B2C3D4",
  attempt: null,
  closure: null,
  push: null,
  split: null,
};

// React separates adjacent text nodes with comment markers; strip them to assert on copy.
const render = async (checkout: Partial<GuestCheckoutData>, split?: SplitGuest) =>
  (
    await renderSection(
      <GuestCheckout
        checkout={{ ...base, ...checkout }}
        onStart={async () => undefined}
        onNotify={async () => undefined}
        onRefresh={async () => undefined}
        split={split}
      />,
    )
  ).replaceAll("<!-- -->", "");

void it("offers the Cozi app entry for a reimbursement link", async () => {
  const html = await render({ isBillSplitRequest: true });

  assert.match(html, /href="cozi:\/\/cobro\/a1b2c3d4e5f60718293a4b5c6d7e8f90"/);
  assert.doesNotMatch(await render({}), /Abrir en Cozi/);
});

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

void it("offers a verified phone only when supplied and keeps opt-in explicit", async () => {
  const full = await render({ mock: true, pushAvailable: true });

  assert.match(full, /¿No puedes importar el QR\?/);
  assert.doesNotMatch(full, /Usar mi número verificado/);

  const verifiedPhone = "0000000000";

  const split = await renderSection(
    <NotificationOptIn verifiedPhone={verifiedPhone} onSend={async () => undefined} />,
  );

  assert.match(split, /type="checkbox"[^>]*name="optIn"|name="optIn"[^>]*type="checkbox"/);
  assert.match(split, /Usar mi número verificado/);
  assert.match(split, /Celular activo en CoDi/);
  assert.ok(!split.includes(verifiedPhone));
});

void it("derives waiting and confirming only from the attempt, never from the checkout click", async () => {
  const waiting = await render({
    attempt: { confirming: false, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(waiting, /Esperando tu pago/);
  assert.doesNotMatch(waiting, /Estamos confirmando tu pago/);
});

const splitData: Partial<GuestCheckoutData> = {
  split: {
    groupSize: 3,
    version: 1,
    amounts: [
      { amountCents: 33_334, available: 2 },
      { amountCents: 33_333, available: 1 },
    ],
    confirmedCount: 0,
    reservedCount: 0,
    verification: true,
  },
};

const noClaim: SplitGuest = {
  share: undefined,
  onClaim: async () => "claimed",
  onPayAnother: async () => "claimed",
  onPay: async () => undefined,
  onNotify: async () => undefined,
  onRefresh: async () => undefined,
};

void it("split: shows the available amounts before asking for any phone, with no whole-total QR", async () => {
  const html = await render(splitData, noClaim);

  assert.match(html, /Elige tu parte/);
  assert.match(html, /\$333\.34/);
  assert.match(html, /quedan 2/);
  assert.match(html, /queda 1/);
  assert.match(html, /Falta por pagar/);
  assert.doesNotMatch(html, /type="tel"|name="phone"|Usar un código QR|Guardar QR/);
});

void it("split: fails closed when phone verification is unavailable", async () => {
  const html = await render({ split: { ...splitData.split!, verification: false } }, noClaim);

  assert.match(html, /Aún no puedes reservar tu parte/);
  assert.doesNotMatch(html, /type="tel"|Sí, pagaré este monto/);
});

void it("split: a claimed share is shown apart from the group balance and starts its own QR", async () => {
  const share = {
    amountCents: 33_334,
    state: "open" as const,
    reference: "Cozi P2P · 0F0F0F0F",
    unresolved: false,
    unresolvedMethod: null,
    pushAvailable: false,
    push: null,
    attempt: null,
    paidCents: 0,
    canPayAnother: false,
  };

  const start = await render(splitData, { ...noClaim, share });

  assert.match(start, /Tu parte/);
  assert.match(start, /Falta por pagar/);
  assert.match(start, /Usar un código QR/);
  assert.doesNotMatch(start, /Elige tu parte|type="tel"/);

  const qr = await render(splitData, {
    ...noClaim,
    share: {
      ...share,
      attempt: { confirming: true, qrString: '{"IDC":"qr_share"}', expiresAt: null },
    },
  });

  assert.match(qr, /Guardar QR para pagar/);
  assert.match(qr, /Cozi P2P · 0F0F0F0F/);
  assert.match(qr, /Estamos confirmando tu pago/);
});

void it("split: a confirmed share is paid while the group Request stays open", async () => {
  const html = await render(
    { ...splitData, confirmedCents: 33_334, outstandingCents: 66_667 },
    {
      ...noClaim,
      share: {
        amountCents: 33_334,
        state: "paid",
        reference: "Cozi P2P · 0F0F0F0F",
        unresolved: false,
        unresolvedMethod: null,
        pushAvailable: false,
        push: null,
        attempt: null,
        paidCents: 33_334,
        canPayAnother: false,
      },
    },
  );

  assert.match(html, /Tu parte está pagada/);
  assert.match(html, /Haz tu primer cobro con Cozi/);
  assert.doesNotMatch(html, /Cobro pagado|Pagar otra parte/);
});

void it("split: Pagar otra parte is offered only after payment and claims nothing until confirmed", async () => {
  const paid = {
    amountCents: 33_334,
    state: "paid" as const,
    reference: "Cozi P2P · 0F0F0F0F",
    unresolved: false,
    unresolvedMethod: null,
    pushAvailable: false,
    push: null,
    attempt: null,
    paidCents: 33_334,
    canPayAnother: true,
  };

  const html = await render(splitData, { ...noClaim, share: paid });

  assert.match(html, /Tu parte está pagada/);
  assert.match(html, /Pagar otra parte/);
  // The amount choice and the previous/additional confirmation come only after the click.
  assert.doesNotMatch(
    html,
    /Pagarás adicionalmente|Sí, pagaré esta parte adicional|name="another-share"/,
  );

  const none = await render(
    { ...splitData, split: { ...splitData.split!, amounts: [] } },
    { ...noClaim, share: paid },
  );

  assert.doesNotMatch(none, /Pagar otra parte/);
});

void it("split: custom amounts are listed exactly, each to be confirmed before any phone", async () => {
  const html = await render(
    {
      totalCents: 100_001,
      outstandingCents: 100_001,
      split: {
        ...splitData.split!,
        version: 2,
        amounts: [
          { amountCents: 60_001, available: 1 },
          { amountCents: 30_000, available: 1 },
          { amountCents: 10_000, available: 1 },
        ],
      },
    },
    noClaim,
  );

  assert.match(html, /\$600\.01/);
  assert.match(html, /\$300\.00/);
  assert.match(html, /\$100\.00/);
  assert.doesNotMatch(html, /type="tel"|name="phone"|Sí, pagaré este monto/);
});

const closedSplit = (
  closure: NonNullable<GuestCheckoutData["closure"]>,
): Partial<GuestCheckoutData> => ({
  ...splitData,
  state: "closed",
  confirmedCents: 66_668,
  outstandingCents: 33_333,
  closure,
  split: { ...splitData.split!, amounts: [], confirmedCount: closure.confirmedCount },
});

const paidShare = {
  amountCents: 33_334,
  state: "paid" as const,
  reference: "Cozi P2P · 0F0F0F0F",
  unresolved: false,
  attempt: null,
  paidCents: 33_334,
  canPayAnother: false,
  push: null,
  unresolvedMethod: null,
  pushAvailable: false,
};

void it("split: a non-payable Request still shows the guest's pending or confirmed payment", async () => {
  for (const state of ["expired", "unavailable"] as const) {
    const checkout = { ...splitData, state };

    const pending = {
      ...paidShare,
      state: "closed" as const,
      unresolved: true,
      paidCents: 0,
    };

    // The parent subscription can update before the share subscription catches up.
    const previous = {
      ...pending,
      state: "open" as const,
      unresolved: false,
      attempt: { confirming: false, qrString: '{"IDC":"qr_share"}', expiresAt: null },
    };

    for (const share of [pending, previous]) {
      const waiting = await render(checkout, { ...noClaim, share });
      assert.match(waiting, /Estamos confirmando tu pago/);
      assert.match(waiting, /Revisar estado/);
      assert.doesNotMatch(waiting, /enlace nuevo|Guardar QR|Usar un código QR|Elige tu parte/);
    }

    const settled = await render(checkout, {
      ...noClaim,
      share: { ...paidShare, canPayAnother: true },
    });

    assert.match(settled, /Tu parte está pagada/);
    assert.doesNotMatch(settled, /enlace nuevo|Pagar otra parte|Elige tu parte/);

    const unclaimed = await render(checkout, noClaim);
    assert.doesNotMatch(unclaimed, /enlace nuevo|Elige tu parte|Usar un código QR/);
  }
});

void it("closure: a finalized Request reads Cobro cerrado with the confirmed share count, and offers nothing", async () => {
  const html = await render(closedSplit({ final: true, confirmedCount: 2, groupSize: 3 }), noClaim);

  assert.match(html, /Cobro cerrado/);
  assert.match(html, /2 de 3 partes pagadas/);
  assert.match(html, /dejó de cobrar lo que faltaba/);
  assert.doesNotMatch(
    html,
    /Elige tu parte|type="tel"|Usar un código QR|Guardar QR|Pagar otra parte|Cobro pagado/,
  );
});

void it("closure: while payments in progress are confirmed it says so and never claims the Request is over", async () => {
  const html = await render(
    closedSplit({ final: false, confirmedCount: 1, groupSize: 3 }),
    noClaim,
  );

  assert.match(html, /dejó de cobrar/);
  assert.match(html, /1 de 3 partes pagadas/);
  assert.match(html, /Estamos confirmando los pagos que ya estaban en proceso/);
  assert.doesNotMatch(html, /Cobro cerrado|Elige tu parte|Usar un código QR|Pagar otra parte/);
});

void it("closure: a guest whose own share is paid keeps seeing it, without Pagar otra parte", async () => {
  const html = await render(closedSplit({ final: true, confirmedCount: 2, groupSize: 3 }), {
    ...noClaim,
    share: paidShare,
  });

  assert.match(html, /Cobro cerrado/);
  assert.match(html, /Tu parte está pagada/);
  assert.doesNotMatch(html, /Pagar otra parte|Elige tu parte/);
});

void it("closure: a guest with a payment still being confirmed is told to wait, never to pay again", async () => {
  const html = await render(closedSplit({ final: false, confirmedCount: 1, groupSize: 3 }), {
    ...noClaim,
    share: { ...paidShare, state: "closed", unresolved: true, paidCents: 0 },
  });

  assert.match(html, /Estamos confirmando tu pago/);
  assert.match(html, /ni debes pagar de nuevo/);
  assert.match(html, /Revisar estado/);
  assert.doesNotMatch(html, /Guardar QR|Usar un código QR|Tu parte está pagada/);
});

void it("offers a bank notification only as an explicit opt-in, and only when it is available", async () => {
  const off = await render({});

  assert.doesNotMatch(off, /notificación|Celular activo en CoDi|name="optIn"/);

  const on = await render({ pushAvailable: true });

  assert.match(on, /Usar un código QR/);
  assert.match(on, /Pide una notificación a tu banco/);
  assert.match(on, /type="checkbox" required="" [^>]*name="optIn"/);
  assert.match(on, /Quiero que mi banco me envíe una notificación/);
  assert.match(on, /Celular activo en CoDi/);
  assert.match(on, /no los? guardamos/);
  assert.match(on, /no podrás cambiar después/);

  // Live push stays closed: the option is absent and says nothing about notifications.
  assert.doesNotMatch(await render({ live: true, pushAvailable: false }), /Pide una notificación/);
});

void it("after a notification: what to do, no QR, no second method, and honest waiting vs confirming", async () => {
  const waiting = await render({
    pushAvailable: true,
    push: { confirming: false, expiresAt: null },
  });

  assert.match(waiting, /Aprueba el pago en tu banco/);
  assert.match(waiting, /Notificación enviada\. Esperando tu aprobación/);
  assert.match(waiting, /Cozi P2P · A1B2C3D4/);
  assert.match(waiting, /Ya aprobé, revisar estado/);
  assert.match(waiting, /no generamos un QR ni otra notificación/);
  assert.doesNotMatch(
    waiting,
    /Usar un código QR|Guardar QR|Celular activo|Cobro pagado|confirmando/,
  );

  const confirming = await render({ push: { confirming: true, expiresAt: null } });

  assert.match(confirming, /Estamos confirmando tu pago/);
  assert.doesNotMatch(confirming, /Cobro pagado/);
});

void it("a QR already out explains why it cannot switch to a notification", async () => {
  const html = await render({
    pushAvailable: true,
    attempt: { confirming: false, qrString: '{"IDC":"qr_test"}', expiresAt: null },
  });

  assert.match(html, /no podemos cambiar a una notificación de tu banco/);
  assert.doesNotMatch(html, /Celular activo en CoDi|name="optIn"/);
});

void it("a notification that may still be approved is never replaced or hidden", async () => {
  const html = await render({
    unresolved: true,
    unresolvedMethod: "codi_push",
    pushAvailable: true,
  });

  assert.match(html, /notificación anterior a tu banco todavía podría aprobarse/);
  assert.match(html, /no debes pagar de nuevo/);
  assert.doesNotMatch(html, /Usar un código QR|Celular activo|Pide una notificación/);
});

void it("split: a restored session can enter its CoDi number without a verified-number suggestion", async () => {
  const share = {
    amountCents: 33_334,
    state: "open" as const,
    reference: "Cozi P2P · 0F0F0F0F",
    unresolved: false,
    unresolvedMethod: null,
    pushAvailable: true,
    push: null,
    attempt: null,
    paidCents: 0,
    canPayAnother: false,
  };

  const opt = await render(splitData, { ...noClaim, share });

  assert.match(opt, /Usar un código QR/);
  assert.match(opt, /Pide una notificación a tu banco/);
  assert.match(opt, /Celular activo en CoDi/);
  assert.doesNotMatch(opt, /Usar mi número verificado|value="\+?52|value="\d{10}"/);

  const sent = await render(splitData, {
    ...noClaim,
    share: { ...share, push: { confirming: false, expiresAt: null } },
  });

  assert.match(sent, /Aprueba el pago en tu banco/);
  assert.match(sent, /Cozi P2P · 0F0F0F0F/);
  assert.doesNotMatch(sent, /Usar un código QR|Celular activo/);

  // Live: the guest keeps only the QR.
  const live = await render(splitData, { ...noClaim, share: { ...share, pushAvailable: false } });

  assert.doesNotMatch(live, /Pide una notificación/);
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
