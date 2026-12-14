// DEF-11: a table import that keeps a line's text but changes its marks — a Machine line confirmed (PO without fuzzy,
// XLIFF final), a line brought back from "not for translation" — reaches the team, and the other side applies the mark
// though the text is the same. The line's history (its text's versions) doesn't change.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { lineHistory } from "../src/translate/history.mjs";
import * as team from "../src/team/team.mjs";

const A = `_test_b9m_a_${process.pid}`, B = `_test_b9m_b_${process.pid}`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-team-marks-"));
const source = { source: "en", files: [{ file: "ui", entries: [{ key: "start", source: "Start" }, { key: "quit", source: "Quit" }, { key: "back", source: "Back" }] }] };
for (const app of [A, B]) store.setSource(app, "Team marks", source);
after(() => {
  for (const app of [A, B]) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  fs.rmSync(folder, { recursive: true, force: true });
});
const view = (app) => Object.fromEntries(store.buildView(app, "uk").files.flatMap((f) => f.entries.map((e) => [`${f.file}.${e.key}`, e])));
const logOf = (app) => fs.readFileSync(path.join(folder, "log", `${team.teamState(app).me.id}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const versions = (app, key) => lineHistory(store.paths(app).dir, "uk", "ui", key).map((x) => [x.v, x.o]);

test("a table import that confirms a Machine line or un-skips one, text unchanged, reaches the teammate", () => {
  store.setEntry(A, "uk", "ui", "quit", "Вийти", { mt: true, origin: "mt:google" });
  store.setEntry(A, "uk", "ui", "back", "Назад");
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", "ui", "quit", 0, true);
  team.createTeam(A, folder, { name: "Ann", locale: "uk" });
  team.joinTeam(B, folder, { name: "Bo", checkGame: false });
  store.setSkip(A, "uk", "ui", "back", true);                       // a translated line marked not for translation
  team.syncTeam(B);
  let b = view(B);
  assert.deepEqual([b["ui.quit"].target, b["ui.quit"].mt, b["ui.quit"].proof, b["ui.back"].target, b["ui.back"].skip], ["Вийти", true, [true], "Назад", true]);
  const historyA = versions(A, "quit"), historyB = versions(B, "quit"), changedB = b["ui.quit"].changed;

  // B's table: the same words, the line checked (no machine mark) — and the skipped line translated as it is
  store.importLocale(B, "uk", { entries: { ui: { quit: "Вийти", back: "Назад" } }, mt: {} }, "overlay", { unskip: true });
  b = view(B);
  assert.deepEqual([b["ui.quit"].mt, b["ui.quit"].changed, b["ui.back"].skip], [undefined, changedB, undefined], "the import flags nothing");
  const sent = logOf(B).slice(-2);
  assert.deepEqual(sent.map((o) => [o.op, o.k, o.v, !!o.mt, o.x]), [["v", "quit", "Вийти", false, undefined], ["s", "back", undefined, false, false]]);
  assert.deepEqual(versions(B, "quit"), historyB, "the text didn't change: its history neither");

  // A applies both, though the text is the same: the mark only — no history, not "changed after a tick", ticks kept
  const r = team.syncTeam(A);
  assert.equal(r.applied, 2);
  assert.deepEqual(r.lines.map((l) => [l.key, l.mt, l.skip, l.changed]).sort(), [["back", false, false, false], ["quit", false, false, false]]);
  const a = view(A);
  assert.deepEqual([a["ui.quit"].target, a["ui.quit"].mt, a["ui.quit"].changed, a["ui.quit"].proof, a["ui.quit"].stale], ["Вийти", undefined, undefined, [true], false]);
  assert.equal(a["ui.back"].skip, undefined);
  assert.deepEqual(versions(A, "quit"), historyA);
  assert.equal(store.progress(A, "uk").machine, 0);
  // read again: nothing changes back, nothing echoes
  team.resyncTeam(A);
  assert.equal(view(A)["ui.quit"].mt, undefined);
  assert.equal(team.syncTeam(B).applied, 0);

  // the other way: a table that marks the same words machine-made says so too
  store.importLocale(B, "uk", { entries: { ui: { quit: "Вийти" } }, mt: { ui: { quit: true } } }, "overlay", { unskip: true });
  team.syncTeam(A);
  assert.equal(view(A)["ui.quit"].mt, true);
});

test("applyRemote: a value equal to the line's own changes only its machine mark; the same mark again changes nothing", () => {
  const out = store.applyRemote(A, "uk", [{ kind: "value", f: "ui", k: "quit", v: "Вийти", mt: false, by: "0123abcd" }]);
  assert.deepEqual([out.count, out.lines], [1, [{ file: "ui", key: "quit" }]]);
  assert.equal(view(A)["ui.quit"].mt, undefined);
  assert.equal(store.applyRemote(A, "uk", [{ kind: "value", f: "ui", k: "quit", v: "Вийти", mt: false, by: "0123abcd" }]).count, 0);
  assert.equal(store.applyRemote(A, "uk", [{ kind: "value", f: "ui", k: "start", v: "", mt: true, by: "0123abcd" }]).count, 0, "an empty line has no mark");
});
