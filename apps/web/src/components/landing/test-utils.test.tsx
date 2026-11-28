import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Link } from "@tanstack/react-router";

import { renderSection } from "./test-utils.tsx";

await describe("renderSection", async () => {
  await it("renders Link hrefs inside the memory router", async () => {
    const html = await renderSection(<Link to="/dashboard">Crea tu cuenta</Link>);
    assert.match(html, /href="\/dashboard"/);
  });
});
