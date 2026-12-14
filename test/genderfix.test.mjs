import { test } from "node:test";
import assert from "node:assert/strict";
import { charactersIn, willGenderFix } from "../src/translate/genderfix.mjs";

const GLOSS = [
  { term: "Asuna", type: "character", gender: "f", translation: "Асуна" },
  { term: "Kirito", type: "character", gender: "m", translation: "Кіріто" },
  { term: "Aincrad", type: "place", gender: "n", translation: "Айнкрад" },   // not a character
  { term: "Ghost", type: "character", gender: "?", translation: "Привид" },   // unknown gender
];

test("charactersIn returns only gendered characters present in the source line", () => {
  assert.deepEqual(charactersIn(GLOSS, "Asuna entered Aincrad.").map((c) => c.term), ["Asuna"]);
  assert.deepEqual(charactersIn(GLOSS, "The Ghost appeared.").map((c) => c.term), []); // gender "?" excluded
  assert.deepEqual(charactersIn(GLOSS, "Nothing here.").map((c) => c.term), []);
});

test("willGenderFix runs only for a clean, pronoun-free name line in a supported language", () => {
  const M = "some-model";
  // fires: character present, no pronoun, supported lang, model given
  assert.equal(willGenderFix("Asuna was ready.", "Асуна був готовий.", GLOSS, "uk", M), true);
});

test("willGenderFix is skipped when a pronoun could be misattributed (do-no-harm)", () => {
  const M = "some-model";
  // "вона" refers to someone else — must NOT run (this is the corruption case)
  assert.equal(willGenderFix("Kirito saw what she did.", "Кіріто бачив, що вона зробила.", GLOSS, "uk", M), false);
  assert.equal(willGenderFix("x", "Асуна переміг боса, і він утік.", GLOSS, "uk", M), false); // "він"
});

test("willGenderFix is skipped without a model, character, or supported language", () => {
  assert.equal(willGenderFix("Asuna was ready.", "Асуна був готовий.", GLOSS, "uk", ""), false);      // no model
  assert.equal(willGenderFix("Just an item.", "Просто предмет.", GLOSS, "uk", "m"), false);            // no character
  assert.equal(willGenderFix("Asuna was ready.", "アスナは準備ができた。", GLOSS, "ja", "m"), false);   // unsupported lang
  assert.equal(willGenderFix("Asuna was ready.", "", GLOSS, "uk", "m"), false);                        // empty translation
});
