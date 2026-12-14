// DEF-20 / DEF-21: a member's starting state puts its ticks and "not for translation" at time 1 and its values at their
// history's time, so a joiner applied the value after them — as a new translation over a tick (flagged "changed after a
// tick") and over a skip (un-skipped). The joiner must end up with the member's state; the member's LATER changes still
// act as translations do, and a re-read changes nothing back.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import * as team from "../src/team/team.mjs";

const A = `_test_b9j_a_${process.pid}`, B = `_test_b9j_b_${process.pid}`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-team-join-"));
const source = { source: "en", files: [{ file: "ui", entries: [{ key: "quit", source: "Quit" }, { key: "back", source: "Back" }, { key: "logo", source: "LOGO" }] }] };
for (const app of [A, B]) store.setSource(app, "Team join", source);
after(() => {
  for (const app of [A, B]) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  fs.rmSync(folder, { recursive: true, force: true });
});
const state = (app) => {
  const v = Object.fromEntries(store.buildView(app, "uk").files.flatMap((f) => f.entries.map((e) => [e.key, e])));
  const loc = store.getLocale(app, "uk");
  return ["quit", "back", "logo"].map((k) => [k, v[k].target || "", !!loc.changed?.ui?.[k], !!loc.skip?.ui?.[k], (loc.proof?.ui?.[k] || []).some(Boolean)]);
};

test("a joiner gets the member's ticked and skipped lines as they are; later changes act as translations", () => {
  store.addProofRound(A, "uk");
  store.setEntry(A, "uk", "ui", "quit", "Вийти");
  store.setProof(A, "uk", "ui", "quit", 0, true);                   // proofread
  store.setEntry(A, "uk", "ui", "back", "Назад");
  store.setSkip(A, "uk", "ui", "back", true);                       // translated, then marked not for translation
  store.setSkip(A, "uk", "ui", "logo", true);                       // not for translation, no text
  team.createTeam(A, folder, { name: "Ann", locale: "uk" });
  const want = [["quit", "Вийти", false, false, true], ["back", "Назад", false, true, false], ["logo", "", false, true, false]];
  assert.deepEqual(state(A), want);

  team.joinTeam(B, folder, { name: "Bo", checkGame: false });
  assert.deepEqual(state(B), want, "B joins: not «changed after a tick» (DEF-20), still not for translation (DEF-21)");

  // A's later changes: a proofread line edited → changed after its tick; a skipped line translated → un-skipped
  store.setEntry(A, "uk", "ui", "quit", "Вихід");
  store.setEntry(A, "uk", "ui", "logo", "ЛОГО");
  const later = [["quit", "Вихід", true, false, true], ["back", "Назад", false, true, false], ["logo", "ЛОГО", false, false, false]];
  assert.deepEqual(state(A), later);
  team.syncTeam(B);
  assert.deepEqual(state(B), later);

  // every log read again: nothing comes back — the skip of «logo» neither (its un-skip is in A's log now)
  team.resyncTeam(B);
  assert.deepEqual(state(B), later);
  team.resyncTeam(A);
  assert.deepEqual(state(A), later);
});
