import { test } from "node:test";
import assert from "node:assert/strict";
import { isTranslatable } from "../gui/src/lib/text.js";

test("isTranslatable skips technical rows, keeps real text", () => {
  // real text → translate
  for (const s of ["Teardrop Cave", "Beside the Megalith", "GAME OVER", "%s gold", "<b>Hello</b> world", "Dance Hall"])
    assert.equal(isTranslatable(s), true, s);
  // technical → skip
  for (const s of ["{Rep_DungeonName_HTE_Anc} - B2F", "B2F", "HP", "{PlayerName}", "123", "", "   ", "%s"])
    assert.equal(isTranslatable(s), false, s);
});

test("isTranslatable: hex ids are technical, leet speech and hex-letter words are not", () => {
  // Windblown's BoscoAssets (Unity Localization) holds asset ids; their "ca" / "fd" counted as a word
  for (const s of ["90243e385d660f1459b520e91ca7f005", "c961707cf6c016b4ab846c9381ac5fd0", "3f2504e0-4f89-11d3-9a0c-0305e82c3301", "lIΔ"])
    assert.equal(isTranslatable(s), false, s);
  for (const s of ["SPL1T P3RS0NNAL1TY ERR0R!", "Defaced", "Accede to the decade", "Level 2 cleared"])
    assert.equal(isTranslatable(s), true, s);
});
