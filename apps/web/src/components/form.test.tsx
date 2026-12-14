import assert from "node:assert/strict";
import { it } from "node:test";

import { Form } from "./cozi.tsx";
import { renderSection } from "./landing/test-utils.tsx";

void it("keeps credentials out of the URL before the submit handler is ready", async () => {
  const html = await renderSection(
    <Form submit="Entrar" onSubmit={() => Promise.resolve()}>
      <input name="email" type="email" />
      <input name="password" type="password" />
    </Form>,
  );

  assert.match(html, /<form\b[^>]*method="post"/);
  assert.match(html, /<button\b(?=[^>]*type="submit")[^>]*\bdisabled/);
});
