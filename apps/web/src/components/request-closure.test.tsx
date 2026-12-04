import assert from "node:assert/strict";
import { it } from "node:test";

import type { Id } from "@cozi/backend/convex/_generated/dataModel";

import { RequestClosurePanel } from "./request-closure.tsx";
import type { ClosureProgress } from "./request-closure.tsx";
import { renderSection } from "./landing/test-utils.tsx";

const base: ClosureProgress = {
  groupSize: 4,
  shares: [
    { amountCents: 25_000, status: "paid" },
    { amountCents: 25_000, status: "paid" },
    { amountCents: 25_000, status: "available" },
    { amountCents: 25_000, status: "reserved" },
  ],
  confirmedCents: 50_000,
  confirmedCount: 2,
  reservedCount: 1,
  hasClaim: true,
  outstandingCents: 50_000,
  closure: null,
};

const noop = async () => undefined;

// Only how many payments are pending is shown, so any two ids will do.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- SAFETY: only the count is rendered.
const pending = ["p0", "p1"] as Array<Id<"payments">>;

// React separates adjacent text nodes with comment markers; strip them to assert on copy.
const render = async (progress: Partial<ClosureProgress>) =>
  (
    await renderSection(
      <RequestClosurePanel
        progress={{ ...base, ...progress }}
        onStop={noop}
        onRefresh={noop}
        onReplace={noop}
      />,
    )
  ).replaceAll("<!-- -->", "");

void it("a collecting split Request offers Dejar de cobrar behind an explicit confirmation", async () => {
  const html = await render({});

  assert.match(html, /Dejar de cobrar/);
  assert.match(html, /Confirmar y dejar de cobrar/);
  assert.match(html, /Lo que ya se pagó se conserva/);
  assert.match(html, /esperamos su confirmación antes de cerrar/);
  assert.doesNotMatch(html, /Cobro cerrado|Cerrando el cobro|Crear cobro nuevo/);
});

void it("offers nothing to stop once every share is paid", async () => {
  const html = await render({
    shares: base.shares.map((share) => ({ ...share, status: "paid" as const })),
    confirmedCount: 4,
    confirmedCents: 100_000,
    outstandingCents: 0,
  });

  assert.equal(html, "");
});

void it("while payments are being confirmed it waits on them, offers no replacement, and says it is not timed", async () => {
  const html = await render({
    closure: {
      state: "closing",
      pendingPaymentIds: pending,
      remainingCents: null,
      replacementPublicId: null,
    },
  });

  assert.match(html, /Cerrando el cobro/);
  assert.match(html, /2 de 4 partes pagadas/);
  assert.match(html, /confirmando 2 pagos que ya estaban en proceso/);
  assert.match(html, /Si se confirman cuentan en el total/);
  assert.match(html, /no cerramos por tiempo/);
  assert.match(html, /Revisar pagos pendientes/);
  assert.doesNotMatch(html, /Crear cobro nuevo|Ver el cobro nuevo|Confirmar y dejar de cobrar/);
});

void it("a closed Request shows its final count and offers a new Request for exactly the unpaid balance", async () => {
  const html = await render({
    shares: base.shares.map((share, index) => ({
      ...share,
      status: index < 2 ? ("paid" as const) : ("closed" as const),
    })),
    closure: {
      state: "closed",
      pendingPaymentIds: [],
      remainingCents: 50_000,
      replacementPublicId: null,
    },
  });

  assert.match(html, /Cobro cerrado/);
  assert.match(html, /2 de 4 partes pagadas/);
  assert.match(html, /Sin cobrar/);
  assert.match(html, /Crear cobro nuevo por \$500\.00/);
  assert.match(html, /los pagos confirmados y su historial se conservan/i);
  assert.doesNotMatch(html, /Revisar pagos pendientes|Confirmar y dejar de cobrar/);
});

void it("once a replacement exists the closed Request links to it instead of offering another", async () => {
  const html = await render({
    closure: {
      state: "closed",
      pendingPaymentIds: [],
      remainingCents: 50_000,
      replacementPublicId: "newpublicid123",
    },
  });

  assert.match(html, /Ver el cobro nuevo/);
  assert.match(html, /href="\/order\/newpublicid123"/);
  assert.doesNotMatch(html, /Crear cobro nuevo/);
});
