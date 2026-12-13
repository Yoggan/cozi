/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseAmountToCents } from "./money";

void describe("parseAmountToCents", () => {
  void it("rejects negative amounts, including pasted currency", () => {
    assert.equal(parseAmountToCents("-1.00"), null);
    assert.equal(parseAmountToCents("$-1,234.50"), null);
    assert.equal(parseAmountToCents("\u22121.00"), null);
  });

  void it("still accepts positive amounts with currency formatting", () => {
    assert.equal(parseAmountToCents("1.00"), 100);
    assert.equal(parseAmountToCents("$1,234.50"), 123_450);
    assert.equal(parseAmountToCents("0.00"), 0);
  });
});
