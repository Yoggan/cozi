/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { centsFromInput } from "../../shared/amount";

void describe("centsFromInput", () => {
  void it("rejects negative amounts, including pasted currency", () => {
    assert.equal(centsFromInput("-1.00"), null);
    assert.equal(centsFromInput("$-1,234.50"), null);
    assert.equal(centsFromInput("−1.00"), null);
  });

  void it("accepts plain positive amounts and a comma for centavos", () => {
    assert.equal(centsFromInput("1.00"), 100);
    assert.equal(centsFromInput("10,50"), 1050);
    assert.equal(centsFromInput("0.00"), 0);
  });

  void it("refuses a thousands separator instead of guessing", () => {
    assert.equal(centsFromInput("1,000"), null);
  });
});
