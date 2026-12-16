import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Steps } from "./steps.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

const text = (fragment: string) => fragment.replaceAll(/<[^>]+>/g, "").trim();

await describe("Steps (cómo funciona)", async () => {
  const html = await renderSection(<Steps />);

  await it("renders the como-funciona section labelled by its h2", () => {
    assert.match(html, /^<section id="como-funciona" aria-labelledby="como-funciona-title"/);
    const labelledBy = html.match(/aria-labelledby="([^"]+)"/)?.[1];
    assert.ok(labelledBy);
    assert.equal(html.split(`id="${labelledBy}"`).length - 1, 1);
  });

  await it("has exactly one h2 with the title and no h1", () => {
    assert.doesNotMatch(html, /<h1[\s>]/);
    const h2s = [...html.matchAll(/<h2([^>]*)>([\s\S]*?)<\/h2>/g)];
    assert.equal(h2s.length, 1);
    assert.match(h2s[0][1], /id="como-funciona-title"/);
    assert.equal(text(h2s[0][2]), "Tres pasos y listo.");
  });

  await it("lists exactly three numbered steps in order", () => {
    const ols = [...html.matchAll(/<ol[\s>][\s\S]*?<\/ol>/g)];
    assert.equal(ols.length, 1);
    const items = [...ols[0][0].matchAll(/<li[\s>][\s\S]*?<\/li>/g)].map((m) => m[0]);
    assert.equal(items.length, 3);
    assert.deepEqual(
      items.map((li) => text(li.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "")),
      ["Elige tu @", "Agrega tu CLABE una sola vez.", "Manda y cobra."],
    );
    items.forEach((li, i) => {
      assert.ok(text(li).startsWith(`0${i + 1}`), `step ${i + 1} numbering`);
    });
    assert.match(html, /steps-rail/);
  });

  await it("uses tokens only and tú copy", () => {
    assert.doesNotMatch(html, RAW_HEX);
    assert.doesNotMatch(html, /text-red|destructive/);
    assert.doesNotMatch(html, /\busted\b|\bsu cuenta\b/i);
  });
});
