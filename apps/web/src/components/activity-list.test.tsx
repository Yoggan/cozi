import assert from "node:assert/strict";
import { it } from "node:test";

import { ActivityRows } from "./activity-list.tsx";
import { renderSection } from "./landing/test-utils.tsx";

void it("links an incoming request to its detail without telling the requester to pay", async () => {
  const html = await renderSection(
    <ActivityRows
      items={[
        {
          kind: "request",
          direction: "in",
          status: "draft",
          amountCents: 25_000,
          publicId: "cena",
          note: "Cena de prueba",
          createdAt: 1,
          expiresAt: 0,
          counterpartName: "Beto",
          counterpartHandle: "beto_prueba",
        },
      ]}
    />,
  );

  assert.match(html, /href="\/order\/cena"/);
  assert.match(html, /@beto_prueba/);
  assert.match(html, /\$250\.00/);
  assert.match(html, /Tu cobro/);
  assert.match(html, /Esperando pago/);
  assert.doesNotMatch(html, /Por pagar|Recibido/);
});

void it("keeps a settled incoming amount and its full handle legible beside a long note", async () => {
  const html = await renderSection(
    <ActivityRows
      items={[
        {
          kind: "send",
          direction: "in",
          status: "paid",
          amountCents: 1_999_975,
          publicId: "vacaciones",
          note: "Anticipo de vacaciones para toda la familia ".repeat(3),
          createdAt: 1,
          expiresAt: 0,
          counterpartName: "María Ana",
          counterpartHandle: "maria_ana_del_centro",
        },
      ]}
    />,
  );

  assert.match(html, /@maria_ana_del_centro/);
  assert.match(html, /Recibido/);
  assert.match(html, /\+\$19,999\.75/);
});
