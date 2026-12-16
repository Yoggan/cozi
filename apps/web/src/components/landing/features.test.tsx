import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Features } from "./features.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

await describe("Features", async () => {
  const html = await renderSection(<Features />);
  const count = (re: RegExp) => html.match(re)?.length ?? 0;

  await it("is the #funciones section labelled by its h2", () => {
    assert.match(html, /<section[^>]*id="funciones"[^>]*aria-labelledby="funciones-title"/);
    assert.match(
      html,
      /<h2[^>]*id="funciones-title"[^>]*>Todo lo que pasa con tu dinero, claro\.<\/h2>/,
    );
  });

  await it("has exactly one h2 and no h1", () => {
    assert.equal(count(/<h2[\s>]/g), 1);
    assert.equal(count(/<h1[\s>]/g), 0);
  });

  await it("lists exactly three feature cards with the expected h3 titles", () => {
    const titles = [...html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map((m) => m[1]);

    assert.deepEqual(titles, ["Cobra con CoDi", "Divide la cuenta", "Tu gente a un toque"]);
    assert.equal(count(/<ul[\s>]/g), 1);
    assert.equal(count(/<li[\s>]/g), 3);
  });

  await it("shows the QR, split and contacts visuals", () => {
    assert.match(html, /Cobro para @cafe\.musgo/);
    assert.match(html, /\$64\.00/);
    assert.match(html, /@ana\.lu/);
    assert.match(html, /@jorgezazueta/);
    assert.match(html, /Pendiente/);
    assert.match(html, /@dani\.p/);
  });

  await it("uses only tokens, tú copy and no error colours", () => {
    assert.doesNotMatch(html, RAW_HEX);
    assert.doesNotMatch(html, /\busted\b|su cuenta/i);
    assert.doesNotMatch(html, /destructive|\bred\b|-red-/);
  });
});
