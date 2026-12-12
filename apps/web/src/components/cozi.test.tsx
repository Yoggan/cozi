import assert from "node:assert/strict";
import { it } from "node:test";

import { Field } from "./cozi.tsx";
import { renderSection } from "./landing/test-utils.tsx";

void it("keeps a field's name separate from its hint and retains the error description", async () => {
  const html = await renderSection(
    <Field
      announceHint
      id="amount"
      label="Monto en MXN"
      hint="Cobro mínimo de $10.00 MXN"
      aria-describedby="error"
    />,
  );

  const hintId = html.match(/<span id="([^"]+)"/)?.[1];

  assert.ok(hintId);
  assert.match(html, /<label[^>]*for="amount"[^>]*>Monto en MXN<\/label>/);
  assert.ok(html.includes(`aria-describedby="error ${hintId}"`));
  assert.match(html, /Cobro mínimo de \$10.00 MXN/);
});

void it("ties the label to its input and stays silent without announceHint", async () => {
  const html = await renderSection(<Field id="note" label="Nota" hint="Opcional" />);

  const inputId = html.match(/<input[^>]*\sid="([^"]+)"/)?.[1];

  assert.equal(inputId, "note");
  assert.match(html, new RegExp(`<label[^>]*for="${inputId}"`));
  assert.doesNotMatch(html, /aria-live/);
});
