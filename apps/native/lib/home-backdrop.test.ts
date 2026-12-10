/// <reference types="node" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  HOME_BACKDROP_HEIGHT,
  computeBackdropTransform,
  computeHeaderScrimOpacity,
} from "./home-backdrop";

function renderedTopEdge(scrollY: number, height = HOME_BACKDROP_HEIGHT): number {
  const { translateY, scale } = computeBackdropTransform(scrollY, height);

  // React Native applies `[{ translateY }, { scale }]` right-to-left around
  // the view's center (height / 2), so the top edge lands at translateY - (H/2)*(scale - 1).
  return translateY - (height / 2) * (scale - 1);
}

void describe("computeBackdropTransform", () => {
  void it("returns identity at rest", () => {
    assert.deepEqual(computeBackdropTransform(0), { translateY: 0, scale: 1 });
    assert.deepEqual(computeBackdropTransform(-0), { translateY: 0, scale: 1 });
  });

  void it("rises at 0.65x speed while scrolling down and clamps at -height", () => {
    const mid = computeBackdropTransform(100);
    assert.equal(mid.scale, 1);
    assert.equal(mid.translateY, -65);

    const far = computeBackdropTransform(5000);
    assert.equal(far.scale, 1);
    assert.equal(far.translateY, -HOME_BACKDROP_HEIGHT);
  });

  void it("keeps the top edge anchored at 0 during iOS pull-down overscroll", () => {
    for (const scrollY of [-1, -10, -50, -100, -150, -300, -1000]) {
      const { scale } = computeBackdropTransform(scrollY);
      const topEdge = renderedTopEdge(scrollY);

      assert.ok(scale > 1 && scale <= 1.1, `expected scale in (1, 1.1] for y=${scrollY}`);
      assert.ok(Math.abs(topEdge) < 1e-12, `expected topEdge ~ 0 for y=${scrollY}, got ${topEdge}`);
    }

    assert.equal(computeBackdropTransform(-120).scale, 1.1);
    assert.equal(computeBackdropTransform(-600).scale, 1.1);
  });

  void it("guards against non-finite scroll values and invalid heights", () => {
    assert.deepEqual(computeBackdropTransform(Number.NaN), { translateY: 0, scale: 1 });
    assert.deepEqual(computeBackdropTransform(Number.POSITIVE_INFINITY), {
      translateY: 0,
      scale: 1,
    });
    assert.deepEqual(computeBackdropTransform(Number.NEGATIVE_INFINITY), {
      translateY: 0,
      scale: 1,
    });
    assert.deepEqual(computeBackdropTransform(-50, 0), { translateY: 0, scale: 1 });
    assert.deepEqual(computeBackdropTransform(-50, -100), { translateY: 0, scale: 1 });
    assert.deepEqual(computeBackdropTransform(-50, Number.NaN), { translateY: 0, scale: 1 });
    assert.deepEqual(computeBackdropTransform(-50, Number.POSITIVE_INFINITY), {
      translateY: 0,
      scale: 1,
    });
  });
});

void describe("computeHeaderScrimOpacity", () => {
  void it("stays transparent at rest, during overscroll, and on invalid values", () => {
    assert.equal(computeHeaderScrimOpacity(0), 0);
    assert.equal(computeHeaderScrimOpacity(-40), 0);
    assert.equal(computeHeaderScrimOpacity(Number.NaN), 0);
    assert.equal(computeHeaderScrimOpacity(Number.POSITIVE_INFINITY), 0);
  });

  void it("fades smoothly into the max scrim opacity over the first 120px", () => {
    const halfway = computeHeaderScrimOpacity(60);
    assert.ok(Math.abs(halfway - 0.425) < 1e-12);

    assert.equal(computeHeaderScrimOpacity(120), 0.85);
    assert.equal(computeHeaderScrimOpacity(400), 0.85);
  });
});
