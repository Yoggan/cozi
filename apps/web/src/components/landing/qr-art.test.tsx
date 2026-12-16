import assert from "node:assert/strict";
import { it } from "node:test";

import { QrArt } from "./qr-art.tsx";
import { RAW_HEX, renderSection } from "./test-utils.tsx";

void it("renders the decorative QR art with token fills only", async () => {
  const html = await renderSection(<QrArt />);

  assert.match(html, /<svg[^>]*aria-hidden="true"/);
  assert.match(html, /viewBox="0 0 21 21"/);
  assert.equal(html.match(/<path\b/g)?.length ?? 0, 3);
  assert.match(html, /var\(--primary-foreground\)/);
  assert.doesNotMatch(html, RAW_HEX);
});
