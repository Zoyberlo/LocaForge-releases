// A line left blank ON PURPOSE (Silksong's install plan, decision 5, 2026-12-11): a title card cut into pieces has
// "The" alone, and Ukrainian has no article — the right translation is nothing. The store keeps it as a mark
// (`blank`), the line counts as translated, the checks answer only for the game's markup, the agent may give it
// (`{ id, blank: true }`), and every way a translation travels (repeats, history, import / export / merge, copies, a
// re-extraction, a team) keeps it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { lineHistory } from "../src/translate/history.mjs";
import { checkLine, checkProject } from "../src/qa/checks.mjs";
import { packLines, applyLines, lineId } from "../src/agent/lines.mjs";
import { lineState } from "../src/exchange/rows.mjs";
import * as team from "../src/team/team.mjs";
import { ROOT } from "../src/root.mjs";

const made = [];
let n = 0;
function project(files) {
  const A = `_test_blank_${process.pid}_${++n}`;
  made.push(A);
  store.setSource(A, "Blank Test", { source: "en", files });
  return A;
}
after(() => {
  for (const A of made) for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true });
});
const TITLES = [{ file: "Titles", entries: [
  { key: "BOSS_A_SUPER", source: "The" },
  { key: "BOSS_A_MAIN", source: "Last Judge" },
  { key: "BOSS_B_SUPER", source: "The" },                               // a repeat of the first
  { key: "AREA_C_SUPER", source: "{0} the" },                           // markup: can't be left blank without an error
  { key: "AREA_D_SUPER", source: "<b>The</b>" },
] }];
const view = (A) => store.buildView(A, "uk").files[0].entries;
const line = (A, key) => view(A).find((e) => e.key === key);

test("the store: the mark instead of a text, translated in the progress, taken off by a text or a clear", () => {
  const A = project(TITLES);
  assert.deepEqual(store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "ignored", { blank: true }), { ok: true });
  const loc = store.getLocale(A, "uk");
  assert.equal(loc.blank.Titles.BOSS_A_SUPER, true);
  assert.equal(loc.entries.Titles.BOSS_A_SUPER, undefined);           // no text: the mark is the translation
  assert.ok(loc.src.Titles.BOSS_A_SUPER);                              // its source snapshot, as a text's
  const e = line(A, "BOSS_A_SUPER");
  assert.equal(e.target, "");
  assert.equal(e.blank, true);
  assert.equal(e.mt, undefined);
  assert.equal(e.stale, false);
  let p = store.progress(A, "uk");
  assert.deepEqual([p.total, p.translated, p.machine], [5, 1, 0]);
  // the line's history: the blank version is a translation (`b`), the clear after it is not
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "Цей");
  assert.equal(line(A, "BOSS_A_SUPER").blank, undefined);
  assert.equal(store.getLocale(A, "uk").blank.Titles.BOSS_A_SUPER, undefined);
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true, mt: true });
  assert.equal(line(A, "BOSS_A_SUPER").mt, true);                      // a machine's blank line is "Machine" like a text
  p = store.progress(A, "uk");
  assert.deepEqual([p.translated, p.machine], [1, 1]);
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "");
  assert.equal(line(A, "BOSS_A_SUPER").blank, undefined);
  assert.equal(store.progress(A, "uk").translated, 0);
  const h = lineHistory(store.paths(A).dir, "uk", "Titles", "BOSS_A_SUPER");
  assert.deepEqual(h.map((v) => [v.v, v.o, v.b || 0]), [["", "clear", 0], ["", "mt", 1], ["Цей", "own", 0], ["", "own", 1]]);
});

test("repeats get the mark, a blank line is held against auto-translate, the memory and find & replace leave it", () => {
  const A = project(TITLES);
  const r = store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true, repeats: true });
  assert.deepEqual(r.repeats, [{ file: "Titles", key: "BOSS_B_SUPER" }]);
  assert.equal(line(A, "BOSS_B_SUPER").blank, true);
  assert.equal(lineHistory(store.paths(A).dir, "uk", "Titles", "BOSS_B_SUPER")[0].b, 1);
  // auto-translate (ifEmpty) finds the line translated
  assert.deepEqual(store.setEntry(A, "uk", "Titles", "BOSS_B_SUPER", "Цей", { mt: true, ifEmpty: true }).kept, { value: "", mt: false, blank: true });
  assert.deepEqual(store.setEntries(A, "uk", [{ file: "Titles", key: "BOSS_B_SUPER", value: "Цей", mt: true }], { ifEmpty: true }).kept,
    [{ file: "Titles", key: "BOSS_B_SUPER", value: "", mt: false, blank: true }]);
  assert.equal(line(A, "BOSS_B_SUPER").blank, true);
  assert.equal(store.translatedLines(A, "uk").length, 0);              // no "The" → "" in the memory
  assert.deepEqual(store.replaceEntries(A, "uk", [{ file: "Titles", key: "BOSS_B_SUPER", from: "", value: "Х" }]), { replaced: 0, skipped: 1 });
  // many in one write, as the agent's apply does
  const s = store.setEntries(A, "uk", [{ file: "Titles", key: "BOSS_A_MAIN", value: "x", blank: true, mt: true }], { origin: "agent:test" });
  assert.equal(s.saved, 1);
  assert.deepEqual([line(A, "BOSS_A_MAIN").target, line(A, "BOSS_A_MAIN").blank, line(A, "BOSS_A_MAIN").mt], ["", true, true]);
  const v = lineHistory(store.paths(A).dir, "uk", "Titles", "BOSS_A_MAIN")[0];
  assert.deepEqual([v.v, v.o, v.b], ["", "agent:test", 1]);
  store.clearLocale(A, "uk", "Titles");
  assert.equal(store.progress(A, "uk").translated, 0);
  assert.equal(store.getLocale(A, "uk").blank?.Titles, undefined);
});

test("the checks: no `untranslated`, no lost end mark, no consistency — but a source's placeholder or tag is an error", () => {
  assert.deepEqual(checkLine("The", "", { lang: "uk", blank: true }), []);
  assert.deepEqual(checkLine("The.", "", { lang: "uk", blank: true, max: 2 }), []);
  assert.deepEqual(checkLine("{0} the", "", { lang: "uk", blank: true }).map((i) => [i.kind, i.sev, i.missing]), [["placeholders", "error", ["{0}"]]]);
  assert.deepEqual(checkLine("<b>The</b>", "", { lang: "uk", blank: true }).map((i) => i.kind), ["tags"]);
  assert.deepEqual(checkLine("{0} the", "", { lang: "uk" }), []);       // an untranslated line still has none
  const A = project(TITLES);
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true });
  store.setEntry(A, "uk", "Titles", "BOSS_B_SUPER", "Цей");             // the same source translated: not "consistency"
  store.setEntry(A, "uk", "Titles", "AREA_C_SUPER", "", { blank: true });
  const r = checkProject(store.buildView(A, "uk").files, { lang: "uk" });
  assert.equal(r.issues.get("Titles\u0000BOSS_A_SUPER"), undefined);
  assert.equal(r.issues.get("Titles\u0000BOSS_B_SUPER"), undefined);
  assert.deepEqual(r.issues.get("Titles\u0000AREA_C_SUPER").map((i) => i.kind), ["placeholders"]);
  assert.equal(r.errorLines, 1);
});

test("export, import (overlay / fill), merge and the project's copies keep the mark", () => {
  const A = project(TITLES);
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true, mt: true });
  store.setEntry(A, "uk", "Titles", "BOSS_A_MAIN", "Останній Суддя");
  const out = store.exportLocale(A, "uk");
  assert.equal(out.blank.Titles.BOSS_A_SUPER, true);
  // into a fresh language: the mark, its machine mark and its snapshot come in
  assert.equal(store.importLocale(A, "pl", out).files, 1);
  const pl = store.buildView(A, "pl").files[0].entries.find((e) => e.key === "BOSS_A_SUPER");
  assert.deepEqual([pl.blank, pl.mt, pl.stale], [true, true, false]);
  assert.equal(lineHistory(store.paths(A).dir, "pl", "Titles", "BOSS_A_SUPER")[0].b, 1);
  // fill keeps a line's own text; overlay puts the blank line over it; a text that comes in takes the mark off
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "Цей");
  store.importLocale(A, "uk", out, "fill");
  assert.equal(line(A, "BOSS_A_SUPER").target, "Цей");
  store.importLocale(A, "uk", out, "overlay");
  assert.deepEqual([line(A, "BOSS_A_SUPER").target, line(A, "BOSS_A_SUPER").blank], ["", true]);
  store.importLocale(A, "uk", { entries: { Titles: { BOSS_A_SUPER: "Той" } } });
  assert.deepEqual([line(A, "BOSS_A_SUPER").target, line(A, "BOSS_A_SUPER").blank], ["Той", undefined]);
  // a file that marks a line blank AND gives it a text: the text wins
  store.importLocale(A, "uk", { entries: { Titles: { BOSS_B_SUPER: "Х" } }, blank: { Titles: { BOSS_B_SUPER: true, BOSS_A_MAIN: "yes" } } });
  assert.deepEqual([line(A, "BOSS_B_SUPER").target, line(A, "BOSS_B_SUPER").blank, line(A, "BOSS_A_MAIN").target], ["Х", undefined, "Останній Суддя"]);
  // merge from another language
  store.mergeLocale(A, "uk", "pl", "overlay");
  assert.equal(line(A, "BOSS_A_SUPER").blank, true);
  // a copy: counted, restored
  const id = store.snapshot(A, "test");
  assert.ok(id);
  assert.equal(store.listSnapshots(A, "uk").find((s) => s.id === id).translated, 3);   // the blank line counted
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "");
  store.restoreSnapshot(A, id);
  assert.equal(line(A, "BOSS_A_SUPER").blank, true);
});

test("a re-extraction moves the mark with its line (a new key, the same text), and flags it stale when the text changes", () => {
  const A = project(TITLES);
  store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true, mt: true });
  store.setProof(A, "uk", "Titles", "BOSS_A_SUPER", 0, true);          // no stage yet: refused, nothing changes
  store.setEntry(A, "uk", "Titles", "AREA_D_SUPER", "", { blank: true });
  store.setSource(A, "Blank Test", { source: "en", files: [{ file: "Titles", entries: [
    { key: "BOSS_A_SUPER_2", source: "The" },                         // re-keyed
    { key: "BOSS_A_MAIN", source: "Last Judge" },
    { key: "AREA_D_SUPER", source: "<b>A</b>" },                      // changed text
  ] }] });
  const loc = store.getLocale(A, "uk");
  assert.equal(loc.blank.Titles.BOSS_A_SUPER, undefined);
  assert.equal(loc.blank.Titles.BOSS_A_SUPER_2, true);
  assert.equal(loc.mt.Titles.BOSS_A_SUPER_2, true);
  const moved = line(A, "BOSS_A_SUPER_2");
  assert.deepEqual([moved.blank, moved.stale, moved.mt], [true, false, true]);
  const changed = line(A, "AREA_D_SUPER");
  assert.deepEqual([changed.blank, changed.stale], [true, true]);
  assert.deepEqual(store.progress(A, "uk").translated, 2);
});

test("a team: the change is announced as blank, and a teammate's blank line is applied as one", () => {
  const A = project(TITLES);
  const heard = [];
  const off = store.onChange((appid, locale, changes) => { if (appid === A) heard.push(...changes); });
  try { store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true }); } finally { off(); }
  assert.deepEqual(heard, [{ kind: "value", f: "Titles", k: "BOSS_A_SUPER", v: "", o: "own", mt: false, blank: true }]);
  const r = store.applyRemote(A, "uk", [{ kind: "value", f: "Titles", k: "BOSS_B_SUPER", v: "", mt: true, blank: true, by: "0123abcd" }]);
  assert.equal(r.count, 1);
  assert.deepEqual([line(A, "BOSS_B_SUPER").blank, line(A, "BOSS_B_SUPER").mt], [true, true]);
  assert.equal(lineHistory(store.paths(A).dir, "uk", "Titles", "BOSS_B_SUPER")[0].o, "team:0123abcd");
  // the same again changes nothing; a clear from the team takes the mark off
  assert.equal(store.applyRemote(A, "uk", [{ kind: "value", f: "Titles", k: "BOSS_B_SUPER", v: "", mt: true, blank: true, by: "0123abcd" }]).count, 0);
  store.applyRemote(A, "uk", [{ kind: "value", f: "Titles", k: "BOSS_B_SUPER", v: "", mt: false, by: "0123abcd" }]);
  assert.equal(line(A, "BOSS_B_SUPER").blank, undefined);
});

test("a team round trip: the log says blank, the other member gets the mark; a starting member brings theirs", () => {
  const A = project(TITLES), B = project(TITLES), folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-blank-team-"));
  try {
    store.setEntry(A, "uk", "Titles", "BOSS_A_SUPER", "", { blank: true });        // before the team: the starting state
    team.createTeam(A, folder, { name: "Ann", locale: "uk" });
    team.joinTeam(B, folder, { name: "Bo", checkGame: false });
    assert.equal(line(B, "BOSS_A_SUPER").blank, true);
    store.setEntry(A, "uk", "Titles", "BOSS_B_SUPER", "", { blank: true });        // a change made in the team
    const log = fs.readFileSync(path.join(folder, "log", team.teamState(A).me.id + ".jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
    assert.deepEqual(log.filter((o) => o.op === "v").map((o) => [o.k, o.v, !!o.blank]), [["BOSS_A_SUPER", "", true], ["BOSS_B_SUPER", "", true]]);
    const r = team.syncTeam(B);
    assert.deepEqual(r.lines.map((l) => [l.key, l.target, l.blank]), [["BOSS_B_SUPER", "", true]]);
    assert.equal(line(B, "BOSS_B_SUPER").blank, true);
    assert.equal(team.teamView(B).members.find((m) => m.name === "Ann").translated, 2);
  } finally { team.leaveTeam(A); team.leaveTeam(B); fs.rmSync(folder, { recursive: true, force: true }); }
});

test("the agent: { id, blank: true } is saved as Machine, refused with a text or over the game's markup", () => {
  const A = project(TITLES);
  const id = (key) => lineId("Titles", key, TITLES[0].entries.find((e) => e.key === key).source);
  const r = applyLines(A, "uk", { agent: "tester", items: [
    { id: id("BOSS_A_SUPER"), blank: true },
    { id: id("BOSS_A_MAIN"), blank: true, text: "Суддя" },
    { id: id("AREA_C_SUPER"), blank: true },
    { id: id("AREA_D_SUPER"), text: "" },
  ] });
  assert.equal(r.saved, 1);
  assert.equal(r.repeats, 0);                                           // a one-word text fills no other line (DEF-249)
  assert.deepEqual(r.rejected.map((x) => [x.reason, x.lost]), [["blank-and-text", undefined], ["markup", ["{0}"]], ["empty", undefined]]);
  const e = line(A, "BOSS_A_SUPER");
  assert.deepEqual([e.blank, e.mt], [true, true]);
  assert.equal(lineHistory(store.paths(A).dir, "uk", "Titles", "BOSS_A_SUPER")[0].o, "agent:tester");
  // not handed out again as work to do; listed among the agent's own Machine lines, marked blank
  assert.deepEqual(packLines(A, "uk", {}).lines.map((l) => l.text), ["Last Judge", "The", "{0} the", "<b>The</b>"]);   // the other "The": its own line
  const mine = packLines(A, "uk", { state: "machine" }).lines;
  assert.deepEqual(mine.map((l) => [l.text, l.blank, l.current]), [["The", true, undefined]]);
  // a person's blank line is theirs
  store.setEntry(A, "uk", "Titles", "BOSS_B_SUPER", "", { blank: true });
  assert.deepEqual(applyLines(A, "uk", { items: [{ id: id("BOSS_B_SUPER"), text: "Цей" }] }).rejected.map((x) => [x.reason, x.state]), [["protected", "human"]]);
  // the exchange names it translated, not untranslated
  assert.equal(lineState(line(A, "BOSS_B_SUPER")), "translated");
  assert.equal(lineState(line(A, "BOSS_A_SUPER")), "machine");
});
