// Interface scale (gui/src/lib/scale.js): "auto" = 100% up to 1920 px wide → 150% at 3840; a fixed factor never
// squeezes the layout below 1200 CSS px.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoZoom, effectiveZoom } from "../gui/src/lib/scale.js";

test("auto scale: 100% up to Full HD, then in 5% steps to 150% at 4K", () => {
  assert.deepEqual([1366, 1920, 2048, 2560, 3072, 3840, 5120].map(autoZoom), [1, 1, 1.05, 1.15, 1.3, 1.5, 1.5]);
});

test("fixed scale: as chosen, but the layout keeps >= 1200 CSS px; prefs arrive as strings", () => {
  assert.equal(effectiveZoom("auto", 3840), 1.5);
  assert.equal(effectiveZoom(1.25, 1920), 1.25);
  assert.equal(effectiveZoom("1.1", 2560), 1.1);
  assert.equal(effectiveZoom(1.5, 1366), 1.14);       // 1366 / 1.5 would leave 911 px for three panes
  assert.equal(effectiveZoom(0.9, 1366), 0.9);
  assert.equal(effectiveZoom("bogus", 1920), 1);
});
