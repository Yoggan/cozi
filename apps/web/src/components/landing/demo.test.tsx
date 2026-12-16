import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Demo } from "./demo.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

const text = (fragment: string) =>
  fragment
    .replaceAll(/<[^>]+>/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();

await describe("Demo (app demo)", async () => {
  const html = await renderSection(<Demo />);

  await it("is the #demo section labelled by its h2 with the player copy", () => {
    assert.match(html, /<section[^>]*id="demo"[^>]*aria-labelledby="demo-title"/);
    assert.match(html, /<h2[^>]*id="demo-title"[^>]*>Míralo en acción\.<\/h2>/);
    assert.equal(html.match(/<h1[\s>]/g)?.length ?? 0, 0);
    assert.equal(html.match(/<h2[\s>]/g)?.length ?? 0, 1);
    assert.match(html, /Demo de la app/);
    assert.match(html, /role="img"[^>]*aria-label="Demo animada de Cozi/);
  });

  await it("renders seven chapter buttons and the player controls", () => {
    assert.equal(html.match(/aria-label="Capítulo \d de 7:/g)?.length ?? 0, 7);

    for (const chapter of ["Inicio", "Enviar", "Monto", "Banco", "Listo", "Cobrar", "Dividir"]) {
      assert.match(html, new RegExp(`aria-label="Capítulo \\d de 7: ${chapter}"`));
    }

    assert.match(html, /<button[^>]*type="button"[^>]*aria-label="Reproducir demo"/);
    assert.match(html, /aria-current="step"/);
    assert.match(html, /0:00 \/ 0:24/);
    assert.match(html, /aria-live="off"/);
    assert.doesNotMatch(html, /aria-live="polite"/);
    assert.match(html, /<b>Inicio<\/b> · Abres Cozi y tocas Enviar\./);
  });

  await it("includes all seven scenes with shared money formatting and tones", () => {
    const copy = text(html.replaceAll(/<style[\s\S]*?<\/style>/g, ""));
    assert.match(copy, /Listo, ya le llegó a @ana\.lu\./);
    assert.match(copy, /Confirma en la app de tu banco/);
    assert.match(copy, /Pagado por @dani_mx/);
    assert.match(copy, /Divide la cuenta/);
    assert.match(copy, /Todos pagaron/);
    assert.match(html, /\+\$180\.00/);
    assert.match(html, /\$1,480\.00/);
    assert.match(html, /\$370\.00/);
    assert.match(html, /\$250\.00/);
    assert.match(html, /class="amt"/);
    assert.match(html, /class="m in"/);
    assert.doesNotMatch(html, /text-red|destructive|[\s"]-red-/);
  });

  await it("uses tokens only and keeps copy in tú", () => {
    assert.doesNotMatch(html, RAW_HEX);
    assert.doesNotMatch(text(html), /\busted\b|\bsu cuenta\b/i);
  });
});
