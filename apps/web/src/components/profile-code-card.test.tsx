import assert from "node:assert/strict";
import { it } from "node:test";

import { encodeProfileQr } from "./profile-code-card.tsx";

void it("encodes the longest handle in a fixed-size code with the logo area cleared", () => {
  const short = encodeProfileQr("cozi://send?handle=ana");
  const long = encodeProfileQr(`cozi://send?handle=${"a".repeat(20)}`);

  // Version 6 is 41 modules plus a 4-module quiet zone on each side.
  assert.equal(short.viewBox, "0 0 49 49");
  assert.equal(long.viewBox, "0 0 49 49");
  assert.ok(long.path.length > 0);

  // The center module (24, 24) sits under the logo and must stay empty.
  assert.doesNotMatch(long.path, /M24 24h1/);
});
