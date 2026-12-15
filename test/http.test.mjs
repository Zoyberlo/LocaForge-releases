// HTTP level (stage A, docs/ROADMAP.md): the key paths through the real route table — analyze, extract, save, install,
// uninstall, the copies of a project, reset + restore, the source-language choice and the origin guard. The game is a
// synthetic Godot one (a .pck next to an exe), so this runs anywhere: no installed game, no Python.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { gameConfigPath } from "../src/translate/config.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { decodeTranslation } from "../src/godot/translation.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { spawnSync } from "node:child_process";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { startJob } from "../src/server/util.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = "_test_http_5151";
const dir = path.join(os.tmpdir(), `lf-http-${process.pid}`);
const pck = path.join(dir, "Game.pck");
let server, base, analysis;
let steamBuild = null;                                                     // the installed Steam build, as the test says

before(async () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Game.exe"), "MZ");                    // an exe next to the pck = a Godot game
  fs.writeFileSync(pck, buildPck([
    { path: "world.scn", data: Buffer.from("scene-bytes") },
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
  ]));
  await loadPlugins();                                                     // the built-in extractors / installers
  // `steamBuildId` stands in for Steam's appmanifest_<appid>.acf (no Steam game here)
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {},
    steamBuildId: (appid) => (appid === APPID ? steamBuild : null) }));
  // the player-package test runs its installer for ~10 s: an idle keep-alive socket must outlive it, or the next POST is
  // sent on one the server closed at Node's 5 s and fails with ECONNRESET (pitfalls.md #29)
  server.keepAliveTimeout = 60_000;
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of [store.paths(APPID).dir, path.join(ROOT, "projects", "_backups", APPID), path.join(ROOT, "projects", "_installs", APPID), gameConfigPath(APPID)]) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

const get = async (p, headers = {}) => { const r = await fetch(base + p, { headers }); return { status: r.status, body: await r.json() }; };
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const finished = async (p) => {                                            // poll a background job until it is done
  for (let i = 0; i < 300; i++) { const s = (await get(p)).body; if (s.finished) return s; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("job did not finish: " + p);
};
const q = encodeURIComponent;
const sha = (f) => crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const progress = async () => (await get(`/api/progress?appid=${APPID}`)).body;
const deSlot = () => { const p = readPck(pck); return decodeTranslation(extractEntry(pck, p.entries.find((e) => e.path === "loc/text.de.translation"))); };

test("analyze → extract → save → install → uninstall (the game files come back byte for byte)", async () => {
  const a = await get(`/api/analyze?path=${q(dir)}&appid=${APPID}`);
  assert.equal(a.status, 200);
  assert.equal(a.body.engine.name, "Godot");
  analysis = a.body;

  const pr = await post("/api/project", { appid: APPID, name: "HTTP Test", analysis, target: "uk" });
  assert.equal(pr.body.extracting, true);
  const job = await finished(`/api/extract-progress?appid=${APPID}`);
  assert.equal(job.error, null);
  const p0 = await progress();
  assert.equal(p0.total, 2);
  assert.equal(p0.translated, 0);
  assert.equal(p0.source, "en");

  const view = (await post("/api/project", { appid: APPID, name: "HTTP Test", analysis, target: "uk" })).body.project;
  const byText = Object.fromEntries(view.files.flatMap((f) => f.entries.map((e) => [e.source, { file: f.file, key: e.key }])));
  for (const [src, uk] of [["Hello", "Привіт"], ["World", "Світ"]]) {
    const r = await post("/api/save", { appid: APPID, locale: "uk", ...byText[src], value: uk });
    assert.equal(r.status, 200);
  }
  assert.equal((await progress()).translated, 2);

  const before = sha(pck);
  assert.equal((await post("/api/install-runtime", { appid: APPID, analysis, target: "uk", slot: "de" })).body.installing, true);
  const inst = await finished(`/api/install-progress?appid=${APPID}`);
  assert.equal(inst.error, null);
  assert.deepEqual(deSlot().entries.map((e) => e.source).sort(), ["Привіт", "Світ"]);
  assert.equal((await get(`/api/install-status?appid=${APPID}&pck=${q(pck)}`)).body.installed, true);

  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis })).body.uninstalled, true);
  assert.equal(sha(pck), before, "uninstall restores the .pck byte for byte");
  assert.equal((await get(`/api/install-status?appid=${APPID}&pck=${q(pck)}`)).body.installed, false);
});

test("Godot: an update (an install over our install), then removal — the ORIGINAL .pck comes back", async () => {
  const before = sha(pck);
  const install = async () => {
    assert.equal((await post("/api/install-runtime", { appid: APPID, analysis, target: "uk", slot: "de" })).body.installing, true);
    assert.equal((await finished(`/api/install-progress?appid=${APPID}`)).error, null);
  };
  await install();
  // a line changes, and the author presses "Update the translation"
  const view = (await post("/api/project", { appid: APPID, name: "HTTP Test", analysis, target: "uk" })).body.project;
  const hello = view.files.flatMap((f) => f.entries.map((e) => ({ file: f.file, key: e.key, source: e.source }))).find((e) => e.source === "Hello");
  await post("/api/save", { appid: APPID, locale: "uk", file: hello.file, key: hello.key, value: "Вітаю" });
  await install();
  assert.deepEqual(deSlot().entries.map((e) => e.source).sort(), ["Вітаю", "Світ"]);
  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis })).body.uninstalled, true);
  assert.equal(sha(pck), before, "removal after an update puts the game's own .pck back, not the previous translation");
  await post("/api/save", { appid: APPID, locale: "uk", file: hello.file, key: hello.key, value: "Привіт" });   // as the next tests expect
});

test("a re-extraction keeps the translations, saves a copy first and reports what changed", async () => {
  await post("/api/refresh", { appid: APPID, name: "HTTP Test", analysis });
  const job = await finished(`/api/extract-progress?appid=${APPID}`);
  assert.deepEqual(job.result.diff, { added: 0, changed: 0, removed: 0 });
  assert.equal((await progress()).translated, 2);
  const copies = (await get(`/api/snapshots?appid=${APPID}`)).body.snapshots;
  assert.equal(copies[0].reason, "re-extract");
  assert.equal(copies[0].translated, 2);
});

test("the single-file copy restores what was changed after it; another game's copy is refused", async () => {
  const copy = (await get(`/api/project-copy?appid=${APPID}`)).body;
  assert.equal(copy.format, "locaforge-project");
  const view = (await post("/api/project", { appid: APPID, name: "HTTP Test", analysis, target: "uk" })).body.project;
  const hello = view.files.flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file }))).find((e) => e.source === "Hello");
  await post("/api/save", { appid: APPID, locale: "uk", file: hello.file, key: hello.key, value: "Зламано" });
  assert.equal((await post("/api/project-restore", { appid: APPID, copy })).status, 200);
  const back = (await post("/api/project", { appid: APPID, name: "HTTP Test", analysis, target: "uk" })).body.project;
  assert.equal(back.files.flatMap((f) => f.entries).find((e) => e.source === "Hello").target, "Привіт");
  const other = await post("/api/project-restore", { appid: "_test_http_other", copy });
  assert.equal(other.status, 400);
  assert.match(other.body.error, /another game/);
  assert.equal((await post("/api/project-restore", { appid: APPID })).status, 400);
});

test("reset game data, then the automatic copy brings the project back — with the sources added on the Text tab", async () => {
  assert.equal((await post("/api/sources", { appid: APPID, include: ["Quest.text"] })).status, 200);
  assert.equal((await post("/api/clear", { appid: APPID })).status, 200);
  assert.equal((await progress()).total, 0);
  assert.deepEqual((await get(`/api/sources?appid=${APPID}`)).body.include, [], "the reset removed the game's config");
  const reset = (await get(`/api/snapshots?appid=${APPID}`)).body.snapshots.find((c) => c.reason === "reset");
  assert.ok(reset, "a copy was made before the reset");
  assert.equal((await post("/api/snapshot-restore", { appid: APPID, id: reset.id })).status, 200);
  const p = await progress();
  assert.equal(p.total, 2);
  assert.equal(p.translated, 2);
  assert.deepEqual((await get(`/api/sources?appid=${APPID}`)).body.include, ["Quest.text"], "and its config came back");
});

test("the source language choice is stored for the next extraction; unknown games get 404", async () => {
  const r = await post("/api/source-language", { appid: APPID, source: "de" });
  assert.equal(r.body.sourceOverride, "de");
  assert.equal((await progress()).sourceOverride, "de");
  assert.equal((await post("/api/source-language", { appid: APPID })).body.sourceOverride, null);
  assert.equal((await post("/api/source-language", { appid: "_test_http_none", source: "de" })).status, 404);
});

// docs/PLAN-GAME-PAGE-2026-12.md step 2: the work page's «Гра» tab keeps the install choices per game; the game page's
// reinstall and the player package read them back from /api/progress
test("the install choices are kept per game: set, kept by key, cleared by null; never a Russian slot; unknown games 404", async () => {
  let r = await post("/api/install-prefs", { appid: APPID, separateLocale: true, fonts: ["a/b.ttf"], slot: "de" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.install, { separateLocale: true, fonts: ["a/b.ttf"], slot: "de" });
  r = await post("/api/install-prefs", { appid: APPID, fonts: [] });            // only the fonts change
  assert.deepEqual(r.body.install, { separateLocale: true, fonts: [], slot: "de" });
  assert.deepEqual((await progress()).installPrefs, { separateLocale: true, fonts: [], slot: "de" });
  assert.equal((await post("/api/install-prefs", { appid: APPID, slot: "ru" })).status, 400);
  assert.deepEqual((await progress()).installPrefs.slot, "de", "a refused slot changes nothing");
  r = await post("/api/install-prefs", { appid: APPID, separateLocale: null, fonts: null, slot: null });
  assert.equal(r.body.install, null);
  assert.equal((await progress()).installPrefs, null);
  assert.equal((await post("/api/install-prefs", { appid: "_test_http_none", slot: "de" })).status, 404);
});

test("the history of changes: an install and a removal are events; the journal's lines per day; 404 without a project", async () => {
  const before = sha(pck);
  await post("/api/install-runtime", { appid: APPID, analysis, target: "uk", slot: "de" });
  assert.equal((await finished(`/api/install-progress?appid=${APPID}`)).error, null);
  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis })).body.uninstalled, true);
  assert.equal(sha(pck), before);
  const r = await get(`/api/changes?appid=${APPID}&target=uk`);
  assert.equal(r.status, 200);
  const events = r.body.days.flatMap((d) => d.events);
  const inst = events.find((e) => e.k === "install");
  assert.ok(inst, "the install's end is in the history");
  assert.equal(inst.locale, "uk");
  assert.equal(inst.slot, "de");
  assert.ok(events.findIndex((e) => e.k === "remove") < events.indexOf(inst), "newest first: the removal before the install");
  assert.ok(r.body.since && "lines" in r.body.since);
  assert.equal((await get("/api/changes?appid=_test_http_none")).status, 404);
});

// DEF-262: a plugin game's install job (src/described/plugin.mjs) does its work without an await, so it has ended before
// the route reads its answer — the route must not take that for "no job started" and drop what the job installs
test("the history of changes: an install whose job ends at once is an event too (a plugin game's)", async () => {
  const ENGINE = "_test_sync_install";
  registry.installers.set(ENGINE, { pluginId: "test", install(b) {
    startJob("install:" + b.appid, async () => ({ count: 2 }));
    return { installing: true };
  } });
  try {
    assert.equal((await post("/api/install-runtime", { appid: APPID, analysis: { engine: { name: ENGINE } }, target: "uk", slot: "es" })).body.installing, true);
    assert.equal((await finished(`/api/install-progress?appid=${APPID}`)).error, null);
    const events = (await get(`/api/changes?appid=${APPID}&target=uk`)).body.days.flatMap((d) => d.events);
    const inst = events.find((e) => e.k === "install");
    assert.equal(inst?.slot, "es", "the newest install is this one, with its slot");
    assert.equal(inst.lines, 2);
  } finally { registry.installers.delete(ENGINE); }
});

test("Godot: \"Reset game data\" with the translation installed — the game can still be put back", async () => {
  const before = sha(pck);
  await post("/api/install-runtime", { appid: APPID, analysis, target: "uk", slot: "de" });
  assert.equal((await finished(`/api/install-progress?appid=${APPID}`)).error, null);
  assert.notEqual(sha(pck), before);
  assert.equal((await post("/api/clear", { appid: APPID })).status, 200);
  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis })).body.uninstalled, true);
  assert.equal(sha(pck), before, "the undo data survived the reset");
  const reset = (await get(`/api/snapshots?appid=${APPID}`)).body.snapshots.find((c) => c.reason === "reset");
  assert.ok(reset);
  await post("/api/snapshot-restore", { appid: APPID, id: reset.id });   // the project back for the next test
});

// A reset without an appid deleted ALL of projects/ (the copies and the Godot undo data with it), and "." or "_backups"
// named a folder that is no game's. While asking, fs.rmSync records instead of deleting: should the guard ever break,
// this test must not take the developer's projects with it.
test("a reset never removes projects/ itself or a folder that holds no game (copies, undo data, spelling words)", async () => {
  const removed = [], rmSync = fs.rmSync;
  fs.rmSync = (p) => { removed.push(String(p)); };
  try {
    for (const body of [{}, { appid: "" }, { appid: null }, { appid: "." }, { appid: ".." }, { appid: "_backups" }, { appid: "_installs" },
      { appid: "_spelling" }, { appid: "_BACKUPS" }, { appid: "_backups." }, { appid: `${APPID}.` }]) {
      assert.equal((await post("/api/clear", body)).status, 400, JSON.stringify(body));
    }
  } finally { fs.rmSync = rmSync; }
  assert.deepEqual(removed, [], "nothing was deleted");
  assert.ok(fs.existsSync(path.join(ROOT, "projects", "_backups", APPID)), "the copies are still there");
  assert.equal((await progress()).total, 2, "and so is the project");
});

// The player package: built through the route table, then installed and removed by the package's own installer
// (tools/lfsetup.exe — Windows with the .NET Framework only) — the .pck must come back byte for byte.
const canBuildInstaller = process.platform === "win32" && !!findCsc();
(canBuildInstaller ? test : test.skip)("player package: the zip carries the installer and the .translation; its installer puts it in and takes it out", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "lf-pkg-")), unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "lf-pkgx-"));
  try {
    const r = await post("/api/package", { appid: APPID, analysis, target: "uk", slot: "de", version: "1.2", authors: "Тестова команда", machine: "unedited", outDir: out });
    assert.equal(r.body.packaging, true);
    const job = await finished(`/api/package-progress?appid=${APPID}`);
    assert.equal(job.error, null);
    assert.equal(path.basename(job.result.zip), "HTTP Test — українська 1.2.zip");
    assert.equal(job.result.lbkZip, null, "no LBK zip asked for");
    const entries = readZip(job.result.zip);
    const names = entries.map((e) => e.name);
    assert.ok(names.includes("Встановити українську.exe") && names.includes("README.txt") && names.includes("package.json"));
    const lic = entries.find((e) => e.name === "licenses/LocaForge — GPL-3.0.txt");     // the installer's licence goes with it
    assert.match(lic?.data.toString("utf8") || "", /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
    const manifest = JSON.parse(entries.find((e) => e.name === "package.json").data);
    assert.equal(manifest.format, "locaforge-package");
    assert.equal(manifest.translation.machine, "unedited");
    assert.deepEqual(manifest.game.check, ["Game.pck"]);
    assert.equal(manifest.install.patches[0].entry, "res://loc/text.de.translation");
    assert.match(entries.find((e) => e.name === "README.txt").data.toString("utf8"), /машинний переклад/);
    assert.equal((await progress()).package.version, "1.2", "the form is remembered");

    for (const e of entries) { const f = path.join(unpacked, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
    const exe = path.join(unpacked, "Встановити українську.exe");
    const before = sha(pck);
    const inst = spawnSync(exe, ["/S", `/DIR=${dir}`], { encoding: "utf8" });
    assert.equal(inst.status, 0, inst.stderr);
    assert.deepEqual(deSlot().entries.map((e) => e.source).sort(), ["Привіт", "Світ"]);
    assert.ok(fs.existsSync(path.join(dir, ".locaforge", "install.json")));
    const again = spawnSync(exe, ["/S", `/DIR=${dir}`], { encoding: "utf8" });          // an update: out first, then in
    assert.equal(again.status, 0, again.stderr);
    const un = spawnSync(exe, ["/S", "/uninstall", `/DIR=${dir}`], { encoding: "utf8" });
    assert.equal(un.status, 0, un.stderr);
    assert.equal(sha(pck), before, "the .pck is back byte for byte");
    assert.ok(!fs.existsSync(path.join(dir, ".locaforge")));
    assert.equal(spawnSync(exe, ["/S", "/uninstall", `/DIR=${dir}`]).status, 2, "nothing left to remove");
  } finally { fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(unpacked, { recursive: true, force: true }); }
});

test("a request from another site is refused: a cross-site page can't reset a game or even read", async () => {
  const reset = await fetch(base + "/api/clear", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ appid: APPID }) });
  assert.equal(reset.status, 403);
  assert.equal((await progress()).total, 2, "the project is still there");
  const read = await fetch(`${base}/api/progress?appid=${APPID}`, { headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(read.status, 403);
});

// Stage A: a game update = another Steam build than the one the text was extracted from (decisions.md → "A game update =
// a different Steam buildid"). The test's ctx.steamBuildId plays Steam's appmanifest.
test("analyze: the first build seen is the baseline; another build is an update until the text is extracted from it", async () => {
  const update = async () => (await get(`/api/analyze?path=${q(dir)}&appid=${APPID}`)).body.update;
  store.setGameMeta(APPID, { buildid: undefined });                       // a project from before build tracking
  try {
    steamBuild = null;
    assert.equal(await update(), undefined, "not a Steam game (no appmanifest): nothing to compare");
    assert.equal(store.getGame(APPID).buildid, undefined);
    steamBuild = "100";
    assert.equal(await update(), undefined, "the first sighting is the baseline, not an update");
    assert.equal((await progress()).buildid, "100");
    steamBuild = "101";
    assert.deepEqual(await update(), { from: "100", to: "101" });
    assert.deepEqual(await update(), { from: "100", to: "101" }, "asked again: still updated — only a re-extraction moves the baseline");
    assert.equal((await progress()).buildid, "100");
    steamBuild = "100";
    assert.equal(await update(), undefined, "back on the build the text came from");
  } finally { steamBuild = null; }
});

// Inventory 6a, code-only: a .json without `entries` (a source.json, another tool's file) was "imported" as 0 files
test("locale-import refuses a file that is not a LocaForge translation, and copies nothing", async () => {
  const copies = store.listSnapshots(APPID).length;
  for (const data of [{ files: [{ file: "x", entries: [] }] }, { entries: "abc" }, { entries: [] }]) {
    const r = await post("/api/locale-import", { appid: APPID, locale: "uk", data });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "no-entries");
  }
  assert.equal(store.listSnapshots(APPID).length, copies, "no copy made for a refused file");
  assert.equal((await post("/api/locale-import", { appid: APPID, locale: "uk", data: { entries: {} } })).status, 200, "an empty translation is still one");
});

// Inventory 6b, code-only #3 / #4: one install job per game — a second install was dropped (its caller got the first
// one's result) and a removal raced the install's record; both are refused while it runs
test("an install or a removal while an install of the game runs is refused (409 install-running)", async () => {
  let done;
  startJob("install:" + APPID, () => new Promise((r) => { done = r; }));      // another client's install, still running
  try {
    const body = { appid: APPID, analysis, target: "uk", slot: "de" };
    for (const route of ["/api/install-runtime", "/api/uninstall-runtime"]) {
      const r = await post(route, body);
      assert.equal(r.status, 409, route);
      assert.equal(r.body.code, "install-running", route);
    }
  } finally { done(); }
  await finished(`/api/install-progress?appid=${APPID}`);
  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis })).status, 200, "once it ended, a removal goes on");
});

// Inventory 6b, code-only #11: the analysis' target was taken as given — Russian too (the author's rule: never)
test("analyze refuses a Russian target", async () => {
  const r = await get(`/api/analyze?path=${q(dir)}&appid=${APPID}&target=ru`);
  assert.equal(r.status, 400);
  assert.equal(r.body.russian, true);
});

// Inventory 6b, code-only #8: the session's analysis cache served a game Steam updated meanwhile as it was before the update
test("analyze: a game Steam updated during the session is read anew, the same build comes from the cache", async () => {
  const sources = async () => (await get(`/api/analyze?path=${q(dir)}&appid=${APPID}`)).body.localization.sourceFiles;
  const before = fs.readFileSync(pck);
  try {
    steamBuild = "200";
    assert.deepEqual(await sources(), []);
    fs.writeFileSync(pck, buildPck([{ path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"]]) },
      { path: "loc/strings.csv", data: Buffer.from("keys,en\nA,Hello\n") }]));
    assert.deepEqual(await sources(), [], "the same build: the cached analysis");
    steamBuild = "201";
    assert.equal((await sources()).length, 1, "another build: the game is read again");
  } finally { fs.writeFileSync(pck, before); steamBuild = null; }
});
