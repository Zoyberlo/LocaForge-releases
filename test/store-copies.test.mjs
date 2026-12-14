// Stage A (docs/ROADMAP.md): what a re-extraction changed, game.json fields that survive it, automatic copies of a
// project before risky steps, and the single-file copy.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";

const APPID = "_test_copies_7771";
const OTHER = "_test_copies_7772";
const backups = (id) => path.join(ROOT, "projects", "_backups", id);
const config = (id) => path.join(ROOT, "configs", "plugins", "games", `${id}.json`);
after(() => {
  for (const id of [APPID, OTHER]) for (const d of [store.paths(id).dir, backups(id), config(id)]) fs.rmSync(d, { recursive: true, force: true });
});

const v1 = { source: "en", locales: ["en", "fr"], system: "test", files: [
  { file: "UI", entries: [{ key: "play", source: "Play" }, { key: "quit", source: "Quit" }, { key: "opts", source: "Options" }] },
  { file: "Other", entries: [{ key: "txt_aaaaaaaaaaaa", source: "Loose line" }] },
] };
const v2 = { source: "en", locales: ["en", "fr"], system: "test", files: [
  { file: "UI", entries: [{ key: "play", source: "Play game" }, { key: "quit", source: "Quit" }, { key: "load", source: "Load" }] },
  { file: "Moved", entries: [{ key: "txt_aaaaaaaaaaaa", source: "Loose line" }] },     // a text key changed file only
] };

test("a re-extraction reports added / changed / removed lines and keeps the build and the user's source choice", () => {
  assert.equal(store.setSource(APPID, "Copies Test", { ...v1, buildid: "100" }), null);           // first extraction: no diff
  assert.equal(store.getGame(APPID).buildid, "100");
  store.setGameMeta(APPID, { sourceOverride: "fr" });
  const diff = store.setSource(APPID, "Copies Test", { ...v2, buildid: "200", sourceGuessed: true });
  assert.deepEqual(diff, { added: 1, changed: 1, removed: 1 });
  const g = store.getGame(APPID);
  assert.equal(g.buildid, "200");
  assert.equal(g.sourceOverride, "fr");
  assert.equal(g.sourceGuessed, true);
  assert.equal(g.diff.fromBuild, "100");
  assert.equal(g.diff.toBuild, "200");
  assert.equal(store.setGameMeta(APPID, { sourceOverride: undefined }).sourceOverride, undefined);
  assert.equal(store.setGameMeta("_test_copies_none", { a: 1 }), null);
});

test("automatic copies: listed newest first, restore brings the translations back, the newest 10 are kept", () => {
  store.setEntry(APPID, "uk", "UI", "quit", "Вийти");
  const id = store.snapshot(APPID, "re-extract");
  assert.match(id, /^\d{8}-\d{9}-re-extract$/);
  store.setEntry(APPID, "uk", "UI", "quit", "Зламано");
  store.setEntry(APPID, "de", "UI", "quit", "Beenden");                        // a locale the copy doesn't have
  const list = store.listSnapshots(APPID);
  assert.equal(list[0].id, id);
  assert.equal(list[0].reason, "re-extract");
  assert.equal(list[0].translated, 1);
  store.restoreSnapshot(APPID, id);
  assert.equal(store.buildView(APPID, "uk").files[0].entries.find((e) => e.key === "quit").target, "Вийти");
  assert.ok(!store.listLocales(APPID).includes("de"), "the restore made the project exactly the copy");
  assert.ok(store.listSnapshots(APPID).some((s) => s.reason === "before-restore"), "the state before the restore is kept too");
  for (let i = 0; i < 12; i++) store.snapshot(APPID, "loop");
  assert.equal(store.listSnapshots(APPID).length, 10);
  const last = store.snapshot(APPID, "a-reason");                              // newest, though "a…" sorts before "loop"
  assert.equal(store.listSnapshots(APPID)[0].id, last, "a copy made in the same second is still the newest, not pruned");
  assert.throws(() => store.restoreSnapshot(APPID, "nope"), /no such copy/);
});

test("a copy taken before a reset survives deleting the game's folder", () => {
  const id = store.snapshot(APPID, "reset");
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
  assert.equal(store.getGame(APPID), null);
  store.restoreSnapshot(APPID, id);
  assert.equal(store.getGame(APPID).name, "Copies Test");
  assert.equal(store.buildView(APPID, "uk").files[0].entries.find((e) => e.key === "quit").target, "Вийти");
});

test("the single-file copy round-trips; another game's copy and junk are refused", () => {
  store.setGlossary(APPID, [{ term: "Raya", note: "name" }]);
  const copy = JSON.parse(JSON.stringify(store.exportProject(APPID)));       // as it travels: through JSON
  assert.equal(copy.format, "locaforge-project");
  assert.ok(copy.files["locales/uk.json"] && copy.files["glossary.json"] && copy.files["source.json"]);
  store.setEntry(APPID, "uk", "UI", "quit", "Інше");
  store.setGlossary(APPID, []);
  store.importProject(APPID, copy);
  assert.equal(store.buildView(APPID, "uk").files[0].entries.find((e) => e.key === "quit").target, "Вийти");
  assert.equal(store.getGlossary(APPID)[0].term, "Raya");
  assert.throws(() => store.importProject(OTHER, copy), /another game/);
  assert.throws(() => store.importProject(APPID, { format: "zip" }), /not a LocaForge project copy/);
  const evil = { ...copy, files: { ...copy.files, "../../escape.json": { x: 1 } } };
  store.importProject(APPID, evil);
  assert.ok(!fs.existsSync(path.join(ROOT, "escape.json")), "only the project's own file names are written");
  assert.equal(store.exportProject(OTHER), null);
});

test("a copy holds the game's extraction config: restored with the project, removed when the copy had none", () => {
  fs.mkdirSync(path.dirname(config(APPID)), { recursive: true });
  fs.writeFileSync(config(APPID), JSON.stringify({ fieldPaths: { include: ["Quest.text"], exclude: [] } }));
  const withConfig = store.snapshot(APPID, "config");
  assert.deepEqual(store.exportProject(APPID).files["config.json"].fieldPaths.include, ["Quest.text"]);
  fs.rmSync(config(APPID));                                                    // what "Reset game data" does
  const without = store.snapshot(APPID, "re-extract");
  store.restoreSnapshot(APPID, withConfig);
  assert.deepEqual(JSON.parse(fs.readFileSync(config(APPID), "utf8")).fieldPaths.include, ["Quest.text"]);
  store.restoreSnapshot(APPID, without);
  assert.ok(!fs.existsSync(config(APPID)), "the copy had no config → after the restore there is none");
  store.setGlossary(APPID, [{ term: "Extra" }]);
  store.restoreSnapshot(APPID, withConfig);
  assert.equal(store.getGlossary(APPID).length, 1, "files the copy has come back");
  const noGlossary = store.exportProject(APPID);
  delete noGlossary.files["glossary.json"];
  store.importProject(APPID, noGlossary);
  assert.deepEqual(store.getGlossary(APPID), [], "a file the copy doesn't have is removed");
});

test("the backups folder is not a game in the library", () => {
  assert.ok(!store.listProjects().some((p) => p.appid === "_backups"));
});
