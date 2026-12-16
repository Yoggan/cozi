import assert from "node:assert/strict";
import { it } from "node:test";

import { Fireflies } from "./fireflies.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

void it("renders a decorative fireflies canvas", async () => {
  const html = await renderSection(<Fireflies />);

  assert.match(html, /<canvas[^>]*aria-hidden="true"/);
  assert.match(html, /class="ff"/);
  assert.doesNotMatch(html, RAW_HEX);
});

void it("accepts a custom class name", async () => {
  const html = await renderSection(<Fireflies className="custom-glow" />);

  assert.match(html, /class="custom-glow"/);
});
