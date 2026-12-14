// An OPTIONAL line (2026-12-13, the author's «Так, роби»): a piece the game leaves empty in the source language — Team
// Cherry's title cards (`Titles` `<KEY>_SUPER` / `_SUB`, src/teamcherry/sheets.mjs optionalPiece) — kept so a long name can
// be split over two lines as the official translations do (Silksong's «ЗАГУБЛЕНА ЛЕЙС» edge to edge → «Загублена» above
// «Лейс»). Not for translation until filled: out of the progress, the work and every engine; a text makes it an ordinary
// translated line, which the plugin installs by its key; nothing repeats an empty source, and no translation moves to or
// from an empty text in a re-extraction.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { packLines, applyLines, lineId } from "../src/agent/lines.mjs";
import { localeLines } from "../src/install/locale.mjs";
import { ROOT } from "../src/root.mjs";

const made = [];
let n = 0;
function project(files) {
  const A = `_test_optional_${process.pid}_${++n}`;
  made.push(A);
  store.setSource(A, "Optional Test", { source: "en", files });
  return A;
}
after(() => {
  for (const A of made) for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true });
});
const CARDS = () => [{ file: "Titles", system: "tc", entries: [
  { key: "LOST_LACE_SUPER", source: "", optional: true },
  { key: "LOST_LACE_MAIN", source: "Lost Lace" },
  { key: "LOST_LACE_SUB", source: "", optional: true },
  { key: "GARMOND_SUPER", source: "", optional: true },
  { key: "ODD_SUPER", source: "Not empty", optional: true },          // the flag holds only with an empty source
] }];
const line = (A, key) => store.buildView(A, "uk").files[0].entries.find((e) => e.key === key);

test("the store: kept with an empty source only; not for translation and out of the progress until filled", () => {
  const A = project(CARDS());
  const src = store.getSource(A).files[0].entries;
  assert.equal(src.find((e) => e.key === "LOST_LACE_SUPER").optional, true);
  assert.equal(src.find((e) => e.key === "ODD_SUPER").optional, undefined, "a text: an ordinary line");
  let e = line(A, "LOST_LACE_SUPER");
  assert.deepEqual([e.optional, e.skip, e.target], [true, true, ""]);
  let p = store.progress(A, "uk");
  assert.deepEqual([p.total, p.skipped], [2, 3]);                     // Lost Lace + the ODD line; three empty pieces
  // filled: an ordinary translated line — no repeat into the other empty pieces
  const r = store.setEntry(A, "uk", "Titles", "LOST_LACE_SUPER", "Загублена", { repeats: true });
  assert.deepEqual(r, { ok: true }, "an empty source repeats nothing");
  e = line(A, "LOST_LACE_SUPER");
  assert.deepEqual([e.optional, e.skip, e.target], [true, undefined, "Загублена"]);
  assert.equal(line(A, "LOST_LACE_SUB").target, "");
  assert.equal(line(A, "GARMOND_SUPER").target, "");
  p = store.progress(A, "uk");
  assert.deepEqual([p.total, p.translated, p.skipped], [3, 1, 2]);
  assert.deepEqual(store.progressBy(A, "uk", () => "all"), { all: { total: 3, translated: 1, machine: 0 } });
  assert.equal(store.translatedLines(A, "uk").length, 0, "an empty source teaches the memory nothing");
  // cleared: optional again
  store.setEntry(A, "uk", "Titles", "LOST_LACE_SUPER", "");
  assert.equal(line(A, "LOST_LACE_SUPER").skip, true);
  assert.equal(store.progress(A, "uk").total, 2);
});

test("the agent: never offered an empty piece, but may fill one by its id — not leave it 'blank'", () => {
  const A = project(CARDS());
  assert.deepEqual(packLines(A, "uk", { state: "empty" }).lines.map((l) => l.text).sort(), ["Lost Lace", "Not empty"]);
  const id = (key) => lineId("Titles", key, line(A, key).source);
  const r = applyLines(A, "uk", { agent: "tester", items: [{ id: id("LOST_LACE_SUPER"), text: "Загублена" }, { id: id("LOST_LACE_MAIN"), text: "Лейс" },
    { id: id("LOST_LACE_SUB"), blank: true }] });
  assert.equal(r.saved, 2);
  assert.deepEqual(r.rejected.map((x) => x.reason), ["empty"]);
  assert.equal(line(A, "LOST_LACE_SUPER").target, "Загублена");
  // the plugin gets both by their keys (the game's empty entry takes the line — TcSheets.Merge)
  const tc = localeLines(store.buildView(A, "uk"), { tc: ["Titles"] }).map((l) => [l.key, l.text]);
  assert.deepEqual(tc, [["LOST_LACE_SUPER", "Загублена"], ["LOST_LACE_MAIN", "Лейс"]]);
});

test("a re-extraction moves no translation to or from an empty text", () => {
  const A = project([{ file: "Titles", system: "tc", entries: [{ key: "OLD_MAIN", source: "Gone Name" }, { key: "X_SUPER", source: "", optional: true },
    { key: "Y_SUPER", source: "", optional: true }] }]);
  store.setEntry(A, "uk", "Titles", "X_SUPER", "Верх");
  store.setEntry(A, "uk", "Titles", "OLD_MAIN", "Зникла назва");
  // the next build: X's piece and the old name are gone, two new empty pieces came
  store.setSource(A, "Optional Test", { source: "en", files: [{ file: "Titles", system: "tc", entries: [
    { key: "Y_SUPER", source: "", optional: true }, { key: "Z_SUPER", source: "", optional: true }, { key: "W_SUB", source: "", optional: true }] }] });
  for (const k of ["Y_SUPER", "Z_SUPER", "W_SUB"]) assert.equal(line(A, k).target, "", `${k} got nobody's translation`);
});
