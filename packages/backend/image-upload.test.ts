import { describe, expect, test } from "vitest";

import { fitWithin } from "./image-upload";

describe("fitWithin", () => {
  test("reduce el lado largo y conserva la proporción", () => {
    expect(fitWithin(4032, 3024, 800)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(3024, 4032, 800)).toEqual({ width: 600, height: 800 });
    expect(fitWithin(3000, 3000, 400)).toEqual({ width: 400, height: 400 });
  });

  test("no agranda fotos pequeñas", () => {
    expect(fitWithin(640, 480, 800)).toEqual({ width: 640, height: 480 });
  });

  test("nunca devuelve un lado de 0", () => {
    expect(fitWithin(8000, 2, 800)).toEqual({ width: 800, height: 1 });
  });
});
