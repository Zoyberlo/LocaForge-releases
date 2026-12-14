import { test } from "node:test";
import assert from "node:assert/strict";
import { clampWidth } from "../gui/src/lib/resize.js";

test("clampWidth keeps a dragged pane between its bounds, in whole CSS px", () => {
  assert.equal(clampWidth(400.4, 320, 960), 400);
  assert.equal(clampWidth(100, 320, 960), 320);        // the editor's side panel never under 320 (its tabs wrap)
  assert.equal(clampWidth(5000, 220, 520), 520);       // the game list never over 520
  assert.equal(clampWidth(700, 320, Infinity), 700);   // no max given
});
