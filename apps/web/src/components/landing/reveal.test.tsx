import assert from "node:assert/strict";
import { it } from "node:test";

import { Reveal, RevealItem } from "./reveal.tsx";
import { renderSection } from "./test-utils.tsx";

void it("keeps server-rendered content visible with JS off", async () => {
  const html = await renderSection(
    <Reveal className="reveal-test">
      <p>Contenido visible</p>
    </Reveal>,
  );

  assert.match(html, /class="reveal-test"/);
  assert.match(html, /Contenido visible/);
  assert.doesNotMatch(html, /opacity:\s*0(?:\D|$)/);
  assert.doesNotMatch(html, /visibility:\s*hidden/);
});

void it("can render as a list item", async () => {
  const html = await renderSection(
    <ul>
      <RevealItem>
        <span>Paso</span>
      </RevealItem>
    </ul>,
  );

  assert.match(html, /<li[^>]*>.*Paso.*<\/li>/);
});
