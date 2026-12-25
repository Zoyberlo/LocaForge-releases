// The Russianism check's second level: the dictionaries' hints and the person's list (src/qa/ruhints.mjs,
// docs/PLAN-RUSSIANISMS-2026-12.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHints, suggestionWords, hintsIn } from "../src/qa/ruhints.mjs";
import fs from "node:fs";
import zlib from "node:zlib";
import { hintTable, hintOpts, HINTS_FILE } from "../src/qa/hintdata.mjs";
import { WORD_DATA } from "../scripts/notices.mjs";
import { checkLine, checkProject, ruHintsOf } from "../src/qa/checks.mjs";

const TABLE = parseHints([
  "# a comment",
  "L\t0\tслідуючий\th\tнаступний|черговий; дальший",
  "L\t1\tдоставка\thb\tдоставляння|постачання",
  "L\t2\tвражаючий\tb\t",
  "слідуючий\t0", "слідуючого\t0", "доставка\t1", "доставку\t1", "вражаючий\t2",
].join("\n"));
const opts = (o = {}) => ({ lang: "uk", ruHints: { table: TABLE, on: true, add: new Set(), never: new Set(), ...o } });

test("the table: lemmas, forms, suggestions as single words", () => {
  assert.equal(TABLE.lemmas.length, 3);
  assert.deepEqual(TABLE.forms.get("слідуючого"), [0]);
  assert.deepEqual(suggestionWords("наступний|черговий; дальший"), ["наступний", "черговий", "дальший"]);
  assert.deepEqual(suggestionWords("на підставі (чого)|згідно з"), []);
  const h = hintsIn("Доставку \u0001\u0001 слідуючого", TABLE);
  assert.deepEqual(h.map((x) => [x.word, x.lemma, x.s]), [["Доставку", "доставка", 0], ["слідуючого", "слідуючий", 12]]);
  assert.deepEqual(hintsIn("доставку", TABLE, new Set(["доставку"])), []);
});

test("hints: only when on, never what the person decided, the short list's words or a glossary word", () => {
  assert.deepEqual(ruHintsOf("", "Доставка вражаючий", { lang: "uk", ruHints: { ...opts().ruHints, on: false } }), []);
  assert.deepEqual(ruHintsOf("", "Доставка вражаючий", { ...opts(), lang: "en" }), []);
  assert.deepEqual(ruHintsOf("", "Доставка вражаючий", opts()).map((h) => h.word), ["Доставка", "вражаючий"]);
  assert.deepEqual(ruHintsOf("", "Доставка вражаючий", opts({ never: new Set(["доставка"]) })).map((h) => h.word), ["вражаючий"]);
  assert.deepEqual(ruHintsOf("", "Доставка вражаючий", opts({ add: new Set(["вражаючий"]) })).map((h) => h.word), ["Доставка"]);
  // «слідуючого» is the short list's: a Russianism already, no hint beside it
  assert.deepEqual(ruHintsOf("", "слідуючого разу", opts()), []);
  const glossary = [{ term: "Delivery", translation: "Доставка", type: "term" }];
  assert.deepEqual(ruHintsOf("", "Доставка", { ...opts(), glossary }), []);
});

test("the person's list: a russianism in every check, a button only for the lemma's own form", () => {
  const add = (w) => opts({ add: new Set([w]), on: false });
  const ru = (t, o) => checkLine("", t, o).find((i) => i.kind === "russianism")?.found;
  assert.deepEqual(ru("Доставка прибула", add("доставка")).map((f) => [f.id, f.word, f.to]),
    [["list", "Доставка", ["Доставляння", "Постачання"]]]);
  assert.deepEqual(ru("Чекаю доставку", add("доставка")).map((f) => [f.id, f.to]), [["list", []]]);
  assert.equal(ru("Доставка прибула", opts({ on: false })), undefined);
  // the short list wins where both say it, once
  assert.deepEqual(ru("Слідуючий раз", add("слідуючий")).map((f) => f.id), ["slid"]);
});

test("checkProject keeps the hints apart: never an issue, never counted", () => {
  const files = [{ file: "f", entries: [{ key: "a", source: "x", target: "Доставка" }, { key: "b", source: "y", target: "Гаразд" },
    { key: "c", source: "z", target: "Доставка", skip: true }] }];
  const r = checkProject(files, opts());
  assert.deepEqual([...r.hints.keys()], ["f\u0000a"]);
  assert.equal(r.issues.size, 0);
  assert.equal(r.warnLines, 0);
  assert.equal(checkProject(files, { lang: "uk" }).hints.size, 0);
});

test("the real table: the measured homonyms are out, the plain slips in; read only when asked", () => {
  const t = hintTable();
  assert.ok(t && t.forms.size > 100000);
  for (const w of ["вона", "хай", "їх", "схоже", "так"]) assert.equal(t.forms.has(w), false, w);
  assert.ok(t.forms.has("слідуючого"));
  assert.equal(hintOpts("uk", { hints: false }, { add: [], never: [] }), null);
  assert.equal(hintOpts("en", { hints: true }, { add: ["x"] }), null);
  const o = hintOpts("uk", { hints: true }, { add: [], never: ["доставка"] });
  assert.equal(o.on, true);
  assert.ok(o.never.has("доставка"));
});

test("the real table is made from LGPL data only: dict_uk's other files are CC BY-NC-SA (DEF-276)", () => {
  const head = zlib.gunzipSync(fs.readFileSync(HINTS_FILE)).toString("utf8").split("\n").filter((l) => l.startsWith("#")).join("\n");
  assert.match(head, /morfologik-ukrainian-lt/);
  assert.ok(!/dict_corp/.test(head), "never dict_corp_vis.txt");
  for (const w of WORD_DATA) { assert.equal(w.license, "LGPL-2.1-or-later", w.name); assert.match(w.texts[0]?.text || "", /GNU LESSER GENERAL PUBLIC LICENSE/, w.name); }
});
