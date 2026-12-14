// The Checks tab's spelling by words (gui/src/lib/spellgroups.js): the grouping, the glossary's term forms, sounds and
// participles — Windblown's real words (2026-12-12).
import { test } from "node:test";
import assert from "node:assert/strict";
import { stemOf, glossaryTermWords, glossStemMap, groupSpelling, termOnlyLines, soundLike, calqueLike, hasStem }
  from "../gui/src/lib/spellgroups.js";

test("stemOf: a term's case forms share a stem", () => {
  for (const w of ["пульсор", "пульсора", "пульсором", "пульсорами", "Пульсору"]) assert.equal(stemOf(w), "пульсор");
  for (const w of ["альтератака", "альтератаки", "альтератакою"]) assert.equal(stemOf(w), "альтератак");
  assert.equal(stemOf("Хедбенґера"), stemOf("Хедбенґер"));
  assert.equal(stemOf("п'ять"), stemOf("пять"));
  assert.equal(stemOf("ой"), "ой");                       // a stem keeps 3 letters
});

const glossary = [
  { term: "Pulsor", translation: "Пульсор", type: "term" },
  { term: "Headbanger", translation: "Хедбенґер", type: "character" },
  { term: "Hex", translation: "наврок", type: "term" },
  { term: "CUT13", translation: "КАТ13", type: "character" },
  { term: "Crusher", translation: "Розчавлюючий удар", type: "item" },
];

test("glossaryTermWords: terms lower-cased, names as written, no Latin or short capitals", () => {
  const ws = glossaryTermWords(glossary).map((x) => x.w);
  assert.deepEqual(ws, ["пульсор", "Хедбенґер", "наврок", "розчавлюючий", "удар"]);
});

test("glossaryTermWords: one word per stem — the nominative of a single-word term, not its genitive inside a name", () => {
  const ws = glossaryTermWords([
    { term: "Pulsor Pearl", translation: "Перлина пульсора", type: "item" },
    { term: "Pulsor", translation: "Пульсор", type: "term" },
    { term: "Slime King", translation: "Король слизнів", type: "character" },
  ]);
  assert.deepEqual(ws.map((x) => [x.w, x.inner]), [["перлина", false], ["пульсор", false], ["Король", false], ["слизнів", true]]);
});

test("groupSpelling: one group per stem, its lines and forms; a glossary term's group named by the term", () => {
  const stems = glossStemMap(glossary);
  const flagged = {
    a: [{ w: "пульсора" }, { w: "БзЗз" }],
    b: [{ w: "пульсором" }],
    c: [{ w: "пульсора" }, { w: "Хедбенґера" }],
    d: [{ w: "зброяa", mixed: true }],
  };
  const g = groupSpelling(flagged, stems);
  assert.equal(g[0].w, "пульсор");
  assert.equal(g[0].lines, 3);
  assert.deepEqual(g[0].forms, [["пульсора", 2], ["пульсором", 1]]);
  assert.ok(g[0].gl);
  const sound = g.find((x) => x.w === "БзЗз");
  assert.ok(sound.sound && !sound.gl);
  const mixed = g.find((x) => x.mixed);
  assert.ok(mixed && !mixed.gl && !mixed.sound);
  assert.equal(termOnlyLines(flagged, stems), 2);         // b and c: a holds a sound, d a mixed word
  assert.ok(hasStem(flagged.c, g[0].k) && !hasStem(flagged.d, g[0].k));
});

test("sounds and participles", () => {
  for (const w of ["БзЗз", "Пф-ф", "Аааа"]) assert.ok(soundLike(w), w);
  for (const w of ["пульсор", "Хедбенґер"]) assert.ok(!soundLike(w), w);
  for (const w of ["розчавлюючий", "Палаючого", "стріляюча"]) assert.ok(calqueLike(w), w);
  for (const w of ["пульсор", "ключ", "удар"]) assert.ok(!calqueLike(w), w);
});
