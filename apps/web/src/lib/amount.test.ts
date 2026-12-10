import assert from "node:assert/strict";
import { it } from "node:test";

import { centsFromInput } from "../../../shared/amount.ts";

const cases: Array<[string, number | null]> = [
  ["10,50", 1050],
  ["10.50", 1050],
  ["10.", 1000],
  ["1000", 100_000],
  [" 10 ", 1000],
  ["0", 0],
  ["20000.01", 2_000_001],
  ["1,000", null],
  ["1,234.50", null],
  ["10.500", null],
  ["10,5,0", null],
  ["-10", null],
  ["$10", null],
  ["", null],
  ["   ", null],
];

for (const [input, cents] of cases) {
  await it(`reads "${input}" as ${cents === null ? "a refusal" : `${cents} centavos`}`, () => {
    assert.equal(centsFromInput(input), cents);
  });
}
