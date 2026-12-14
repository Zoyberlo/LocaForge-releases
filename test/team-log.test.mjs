// A member's own log after a write cut off (a full disk): the next change starts on a new line, so it isn't glued to the
// torn one and lost with it (DEF-53).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import * as team from "../src/team/team.mjs";

const A = `_test_teamlog_a_${process.pid}`, B = `_test_teamlog_b_${process.pid}`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-teamlog-"));
const source = { source: "en", files: [{ file: "ui", entries: [{ key: "start", source: "Start" }, { key: "quit", source: "Quit" }] }] };
for (const app of [A, B]) store.setSource(app, "Team log test", source);
after(() => {
  for (const app of [A, B]) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  fs.rmSync(folder, { recursive: true, force: true });
});
const target = (app, key) => store.buildView(app, "uk").files[0].entries.find((e) => e.key === key).target;

test("a change after a torn line of my log starts on a new line and reaches the team (DEF-53)", () => {
  team.createTeam(A, folder, { name: "Ann", locale: "uk" });
  team.joinTeam(B, folder, { name: "Bo", checkGame: false });
  store.setEntry(A, "uk", "ui", "start", "Почати");
  team.syncTeam(B);
  assert.equal(target(B, "start"), "Почати");
  const log = path.join(folder, "log", `${team.teamState(A).me.id}.jsonl`);
  fs.appendFileSync(log, '{"t":17,"by":"');                       // what a write cut off by a full disk leaves
  store.setEntry(A, "uk", "ui", "quit", "Вийти");
  team.syncTeam(B);
  assert.equal(target(B, "quit"), "Вийти", "not glued to the torn line");
  assert.equal(target(B, "start"), "Почати");
});
