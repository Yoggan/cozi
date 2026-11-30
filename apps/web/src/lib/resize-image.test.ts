import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pickOutputType } from "./resize-image.ts";

const MAX_BYTES = 1024 * 1024;

await describe("pickOutputType", async () => {
  await it("keeps a transparent photo as PNG while it fits", () => {
    assert.equal(pickOutputType(true, 200 * 1024, MAX_BYTES), "image/png");
  });

  await it("flattens a transparent photo to JPEG when the PNG passes the cap", () => {
    assert.equal(pickOutputType(true, MAX_BYTES + 1, MAX_BYTES), "image/jpeg");
  });

  await it("always encodes opaque photos as JPEG", () => {
    assert.equal(pickOutputType(false, 20 * 1024, MAX_BYTES), "image/jpeg");
  });
});
