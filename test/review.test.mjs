import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewTier, deterministicIssue, glossaryTermIssue } from "../src/translate/review.mjs";

test("reviewTier scales review depth by model param count", () => {
  assert.equal(reviewTier("aya-expanse:32b"), "strong");   // >=20B
  assert.equal(reviewTier("llama3.1:70b"), "strong");
  assert.equal(reviewTier("aya-expanse:8b"), "medium");    // 8-20B
  assert.equal(reviewTier("mistral-nemo:12b"), "medium");
  assert.equal(reviewTier("qwen2.5:3b"), "weak");          // <8B
  assert.equal(reviewTier(""), "weak");                    // unknown → weak
});

test("deterministicIssue flags untranslated / lost placeholders / leftover source language", () => {
  assert.match(deterministicIssue("Play", "Play", "uk").issue, /untranslated/);        // target == source
  assert.match(deterministicIssue("You have {0} gold", "У тебе золото", "uk").issue, /placeholder/);
  assert.match(deterministicIssue("Main Menu", "Options screen here", "uk").issue, /English/); // latin-only in a uk target
  assert.equal(deterministicIssue("Health", "Здоров'я", "uk"), null);                  // good → no flag
  assert.equal(deterministicIssue("Health", "  ", "uk"), null);                        // empty target skipped
  assert.equal(deterministicIssue("You have {0} gold", "У тебе {0} золота", "uk"), null); // placeholder kept
});

test("glossaryTermIssue catches a glossary term translated in the wrong sense", () => {
  const gl = [{ term: "mine", translation: "міна" }, { term: "Blaststone", translation: "вибуховий камінь" }];
  assert.match(glossaryTermIssue("A mine used as a trap", "Шахта як пастка", gl).issue, /mine/); // no "мін" root → flag
  assert.equal(glossaryTermIssue("A mine used as a trap", "Міна як пастка", gl), null);          // "мін" present → ok
  assert.equal(glossaryTermIssue("Place a mine", "Постав міну", gl), null);                      // inflected "міну" → ok
  assert.equal(glossaryTermIssue("cold weather", "холодна погода", [{ term: "col", translation: "кол" }]), null); // "col" not a whole word in "cold"
  assert.equal(glossaryTermIssue("A healing potion", "Лікувальне зілля", gl), null);             // no glossary term in source
  assert.equal(glossaryTermIssue("A mine", "Шахта", []), null);                                  // empty glossary → no-op
});
