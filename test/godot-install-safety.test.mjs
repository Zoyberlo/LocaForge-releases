// Inventory 6b (2026-12-04): the Godot install, its removal and status, the extraction while our translation is in, several
// translation tables, Godot 3, and startJob. Each test drives the real installer through the plugin registry with a
// synthetic .pck in temp; the temp projects are `_test_g6b_*` and go with their `_backups` / `_installs` folders.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { loadPlugins } from "../src/plugins/load.mjs";
import { getInstaller, getExtractor } from "../src/plugins/registry.mjs";
import { jobStatus, startJob } from "../src/server/util.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { decodeTranslation, parseResource, serializeResource } from "../src/godot/translation.mjs";
import { extractGodotText } from "../src/godot/extract.mjs";
import { godotSlots, installGodot, uninstallGodot } from "../src/godot/install.mjs";
import { detectGodotLocalization } from "../src/detect/godot-localization.mjs";
import { recoGodot } from "../src/detect/reco.mjs";
import { buildPck, buildPlainTranslation, buildOptimizedTranslation } from "./_godot-fixture.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-g6b-"));
const appids = [];
let n = 0;
const newAppid = () => { const a = `_test_g6b_${process.pid}_${++n}`; appids.push(a); return a; };
let G;
before(async () => { await loadPlugins(); G = getInstaller("Godot"); });
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const a of appids) for (const d of [store.paths(a).dir, path.join(ROOT, "projects", "_backups", a), path.join(ROOT, "projects", "_installs", a)]) fs.rmSync(d, { recursive: true, force: true });
});

const sha = (f) => crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const backupOf = (appid) => path.join(ROOT, "projects", "_installs", appid, "godot-install.json");
const wait = async (key) => {
  for (let i = 0; i < 400; i++) { const s = jobStatus(key); if (s.finished) return s; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("the job did not finish: " + key);
};
const texts = (pck, p) => { const pk = readPck(pck); return decodeTranslation(extractEntry(pck, pk.entries.find((e) => e.path === p))).entries.map((e) => e.source); };
function game(name, files, build = buildPck) {
  const p = path.join(dir, name + ".pck");
  fs.writeFileSync(p, build(files, { md5: true }));
  return p;
}
const twoLangs = () => [
  { path: "world.scn", data: Buffer.from("scene-bytes-v1") },
  { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
  { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
];
function project(appid, tr = { A: "Привіт", B: "Світ" }) {
  store.setSource(appid, "G6b " + appid, { source: "en", locales: ["en", "de"], system: "test",
    files: [{ file: "text.en.translation", entries: [{ key: "A", source: "Hello" }, { key: "B", source: "World" }] }] });
  for (const [k, v] of Object.entries(tr)) store.setEntry(appid, "uk", "text.en.translation", k, v);
}
async function install(appid, pck, slot = "de") {
  assert.equal(G.install({ appid, analysis: { godot: { pck } }, target: "uk", slot }).installing, true);
  return wait("install:" + appid);
}

// a Godot 4.4 pack (format v3): the data first, the directory at the end
function pckV3(files) {
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
  const HEADER = 96;
  let rel = 0; const datas = [], dirParts = [u32(files.length)];
  for (const f of files) {
    const raw = Buffer.from("res://" + f.path, "utf8"), p = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)]);
    dirParts.push(u32(p.length), p, u64(rel), u64(f.data.length), crypto.createHash("md5").update(f.data).digest(), u32(0));
    datas.push(f.data); rel += f.data.length;
  }
  const head = Buffer.alloc(HEADER);
  head.writeUInt32LE(0x43504447, 0); head.writeUInt32LE(3, 4); head.writeUInt32LE(4, 8); head.writeUInt32LE(4, 12);
  head.writeBigUInt64LE(BigInt(HEADER), 24); head.writeBigUInt64LE(BigInt(HEADER + rel), 32);
  return Buffer.concat([head, ...datas, ...dirParts]);
}
// a Godot 3 pack (format v1): 84-byte header, entries without flags, absolute offsets
function pckV1(files) {
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
  const head = Buffer.concat([u32(0x43504447), u32(1), u32(3), u32(5), u32(1), Buffer.alloc(64)]);
  const paths = files.map((f) => { const raw = Buffer.from("res://" + f.path, "utf8"); return Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)]); });
  let off = head.length + 4 + paths.reduce((s, p) => s + 4 + p.length + 32, 0);
  const dirParts = [u32(files.length)];
  files.forEach((f, i) => { dirParts.push(u32(paths[i].length), paths[i], u64(off), u64(f.data.length), crypto.createHash("md5").update(f.data).digest()); off += f.data.length; });
  return Buffer.concat([head, ...dirParts, ...files.map((f) => f.data)]);
}
// Godot 3's compiled CSV import: the same table layout as Godot 4's OptimizedTranslation, class PHashTranslation
const phash = (loc, pairs) => {
  const p = parseResource(buildOptimizedTranslation(loc, pairs));
  return serializeResource({ ...p, verMajor: 3, verMinor: 5, verFormat: 3, type: "PHashTranslation", resType: "PHashTranslation" });
};

// ── 6b #1: a failed removal kept nothing — the only copy of the slot's original entry was deleted ──
test("a removal while the game holds its .pck: «close the game», the undo data kept; once closed, removed byte for byte", { skip: process.platform !== "win32" && "file locks are Windows'" }, async () => {
  const appid = newAppid(), pck = game("held", twoLangs()), orig = sha(pck);
  project(appid);
  assert.equal((await install(appid, pck)).error, null);
  const child = spawn("powershell.exe", ["-NoProfile", "-Command", `$a=[IO.File]::Open('${pck.replace(/'/g, "''")}','Open','Read','Read'); Write-Output LOCKED; [Console]::In.ReadLine() | Out-Null; $a.Close()`]);
  await new Promise((res, rej) => { child.stdout.on("data", (d) => String(d).includes("LOCKED") && res()); child.on("exit", () => rej(new Error("no lock"))); });
  try {
    const r = await G.uninstall({ appid, analysis: { godot: { pck }, root: dir } });
    assert.equal(r.code, "in-use", JSON.stringify(r));
    assert.match(r.error, /close the game and try again — nothing was changed/);
    assert.deepEqual(r.failed, ["held.pck"]);
    assert.ok(fs.existsSync(backupOf(appid)), "the undo data stays");
    assert.equal(G.status({ appid }), true, "still installed");
  } finally { child.stdin.end("\n"); await new Promise((res) => child.on("exit", res)); }
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
  assert.equal(sha(pck), orig);
  assert.ok(!fs.existsSync(backupOf(appid)));
});

// ── 6b #2: the undo data was written AFTER the .pck was patched ──
test("the undo data is written before the .pck: when it can't be, the game is not touched — and a reinstall never takes our entry as the game's", async () => {
  const appid = newAppid(), pck = game("blocked", twoLangs()), orig = sha(pck);
  project(appid);
  const blocker = path.join(ROOT, "projects", "_installs", appid);
  fs.mkdirSync(path.dirname(blocker), { recursive: true });
  fs.writeFileSync(blocker, "a file where the folder goes: a full disk, a read-only folder");
  try {
    const j = await install(appid, pck);
    assert.match(String(j.error), /undo data could not be written/);
    assert.equal(sha(pck), orig, "the .pck as it was");
    assert.equal(G.status({ appid }), false);
  } finally { fs.rmSync(blocker, { force: true }); }
  assert.equal((await install(appid, pck)).error, null);
  assert.deepEqual(texts(pck, "loc/text.de.translation"), ["Привіт", "Світ"]);
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
  assert.equal(sha(pck), orig, "the game's German is back");
});

test("an install cut off after its undo data (before or after the patch) is removed, or taken out by the next install", async () => {
  const appid = newAppid(), pck = game("cut", twoLangs()), orig = sha(pck);
  const lines = [{ key: "A", source: "Hello", target: "Привіт" }];
  const keep = (backup) => { fs.mkdirSync(path.dirname(backupOf(appid)), { recursive: true }); fs.writeFileSync(backupOf(appid), JSON.stringify({ ...backup, pck, unfinished: true })); };
  // killed after the undo data, before the first write
  const r0 = installGodot({ pck }, lines, { slot: "de", beforeWrite: (b) => { keep(b); throw Object.assign(new Error("killed"), { code: "KILL" }); } });
  assert.equal(r0.error.includes("undo data could not be written"), true);
  assert.equal(sha(pck), orig);
  assert.equal(G.status({ appid }), true, "the unfinished undo data: Remove is offered");
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
  assert.equal(sha(pck), orig);
  // killed after the patch, before the undo data was marked complete
  assert.equal(installGodot({ pck }, lines, { slot: "de", beforeWrite: keep }).ok, true);
  assert.deepEqual(texts(pck, "loc/text.de.translation"), ["Привіт", "World"]);
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
  assert.equal(sha(pck), orig);
  // again, and then the next install takes it out first
  project(appid);
  assert.equal(installGodot({ pck }, lines, { slot: "de", beforeWrite: keep }).ok, true);
  assert.equal((await install(appid, pck)).error, null);
  assert.deepEqual(texts(pck, "loc/text.de.translation"), ["Привіт", "Світ"]);
  assert.equal(JSON.parse(fs.readFileSync(backupOf(appid), "utf8")).unfinished, undefined, "the new undo data is complete");
  await G.uninstall({ appid, analysis: { godot: { pck } } });
  assert.equal(sha(pck), orig, "the game's own entry, not the cut-off install's");
});

test("unreadable undo data is not installed over; a Godot 4.4 entry already appended without undo data is refused", async () => {
  const appid = newAppid(), pck = game("garbled", twoLangs());
  project(appid);
  assert.equal((await install(appid, pck)).error, null);
  const installed = sha(pck);
  fs.writeFileSync(backupOf(appid), "{ not json");
  assert.match(String((await install(appid, pck)).error), /undo data can't be read/);
  assert.equal(sha(pck), installed, "nothing written over it");
  assert.match((await G.uninstall({ appid, analysis: { godot: { pck } } })).error, /can't be read/);
  fs.rmSync(backupOf(appid), { force: true });
  // Godot 4.4: our entry with its undo data lost — its data lies after the directory
  const v3 = game("v3", twoLangs(), pckV3), v3orig = sha(v3);
  const lost = installGodot({ pck: v3 }, [{ key: "A", source: "Hello", target: "Привіт" }], { slot: "de" });
  assert.equal(lost.ok, true);
  const again = await install(appid, v3);
  assert.match(String(again.error), /already replaced .* no undo data/);
  assert.equal(uninstallGodot({ pck: v3 }, lost.backup).uninstalled, true);
  assert.equal(sha(v3), v3orig);
  assert.equal((await install(appid, v3)).error, null, "the game's own .pck installs");
  assert.deepEqual(texts(v3, "loc/text.de.translation"), ["Привіт", "Світ"]);
  await G.uninstall({ appid, analysis: { godot: { pck: v3 } } });
  assert.equal(sha(v3), v3orig);
});

// ── 6b #5 + #6: a game update replaced the .pck ──
test("a game update replaced the .pck: the status says not installed, the removal says changed and leaves the new .pck", async () => {
  const appid = newAppid(), pck = game("updated", twoLangs());
  project(appid);
  assert.equal((await install(appid, pck)).error, null);
  const upd = twoLangs(); upd[0] = { path: "world.scn", data: Buffer.from("scene-bytes-v2-patched") };
  fs.writeFileSync(pck, buildPck(upd, { md5: true }));
  const updated = sha(pck);
  assert.equal(G.status({ appid }), false, "the translation went with the update");
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true, changed: true });
  assert.equal(sha(pck), updated, "the new .pck untouched");
  assert.ok(!fs.existsSync(backupOf(appid)));
});

// ── 6b #3: our text in the source language's slot read back as the game's source ──
test("installed into the source language's slot: a re-extraction and a package read the game's own text", async () => {
  const appid = newAppid(), pck = game("srcslot", twoLangs());
  project(appid, { A: "Привіт" });
  assert.deepEqual(godotSlots({ pck }), ["de", "en"], "every slot is still offered");
  assert.equal((await install(appid, pck, "en")).error, null);
  assert.deepEqual(texts(pck, "loc/text.en.translation"), ["Привіт", "World"]);
  const analysis = { engine: { name: "Godot" }, godot: { pck }, root: dir };
  assert.deepEqual(await getExtractor("Godot").fn({ appid, name: "G6b", analysis }), { extracting: true });
  assert.equal((await wait("extract:" + appid)).error, null);
  const src = store.buildView(appid, "uk").files.flatMap((f) => f.entries.map((e) => `${e.key}=${e.source}`));
  assert.deepEqual(src, ["A=Hello", "B=World"], "the game's English, not our Ukrainian");
  // a player package built meanwhile: from the game's English too (A untranslated now → English, not our earlier text)
  store.setEntry(appid, "uk", "text.en.translation", "A", "");
  store.setEntry(appid, "uk", "text.en.translation", "B", "Світ");
  const stage = fs.mkdtempSync(path.join(dir, "stage-"));
  const part = await G.package({ appid, analysis, target: "uk", slot: "en" }, { stageDir: stage });
  assert.equal(part.error, undefined, part.error);
  assert.deepEqual(decodeTranslation(fs.readFileSync(path.join(stage, ...part.patches[0].data.split("/")))).entries.map((e) => e.source), ["Hello", "Світ"]);
  assert.deepEqual(await G.uninstall({ appid, analysis }), { uninstalled: true });
});

// the review of the uncommitted fixes, #3: the undo data keeps the .pck's absolute path — a game folder that moved (a
// Steam library move, another drive letter) is still installed, and its re-extraction still reads the game's own text
test("the game folder moved after the install: still installed, the re-extraction reads the game's own text, removal works", async () => {
  const appid = newAppid(), home = path.join(dir, "home-old"), moved = path.join(dir, "home-new");
  fs.mkdirSync(home);
  const pck0 = path.join(home, "Game.pck");
  fs.writeFileSync(pck0, buildPck(twoLangs(), { md5: true }));
  const clean = sha(pck0);
  project(appid);
  assert.equal((await install(appid, pck0, "en")).error, null);
  fs.renameSync(home, moved);
  const pck = path.join(moved, "Game.pck"), analysis = { engine: { name: "Godot" }, godot: { pck }, root: moved };
  assert.equal(G.status({ appid, root: moved }), true, "installed where the game is now");
  assert.deepEqual(await getExtractor("Godot").fn({ appid, name: "G6b", analysis }), { extracting: true });
  assert.equal((await wait("extract:" + appid)).error, null);
  const src = store.buildView(appid, "uk").files.flatMap((f) => f.entries.map((e) => `${e.key}=${e.source}`));
  assert.deepEqual(src, ["A=Hello", "B=World"], "the game's English, not our Ukrainian");
  assert.deepEqual(await G.uninstall({ appid, analysis }), { uninstalled: true });
  assert.equal(sha(pck), clean, "the .pck back byte for byte");
});

// ── 6b #4: several translation tables per language ──
const tables = (prefix, { csv = true } = {}) => [
  ...(csv ? [{ path: `${prefix}/ui.csv`, data: Buffer.from("keys,en,de,fr\nPLAY,Play,Spielen,Jouer\nTITLE,Menu,Menü,Menu\n") },
    { path: `${prefix}/dialog.csv`, data: Buffer.from("keys,en,de\nHI,Hi there,Hallo du\nTITLE,The talk,Das Gespräch\n") }] : []),
  { path: `${prefix}/ui.en.translation`, data: buildPlainTranslation("en", [["PLAY", "Play"], ["TITLE", "Menu"]]) },
  { path: `${prefix}/ui.de.translation`, data: buildPlainTranslation("de", [["PLAY", "Spielen"], ["TITLE", "Menü"]]) },
  { path: `${prefix}/ui.fr.translation`, data: buildPlainTranslation("fr", [["PLAY", "Jouer"], ["TITLE", "Menu"]]) },
  { path: `${prefix}/dialog.en.translation`, data: buildOptimizedTranslation("en", [["HI", "Hi there"], ["TITLE", "The talk"]]) },
  { path: `${prefix}/dialog.de.translation`, data: buildOptimizedTranslation("de", [["HI", "Hallo du"], ["TITLE", "Das Gespräch"]]) },
];
const UK = { "ui:PLAY": "Грати", "ui:TITLE": "Меню", "dialog:HI": "Привіт", "dialog:TITLE": "Розмова" };
const decoded = (pck, p) => { const pk = readPck(pck); return Object.fromEntries(decodeTranslation(extractEntry(pck, pk.entries.find((e) => e.path === p))).entries.map((e) => [e.key, e.source])); };

test("several tables: every one is extracted (compiled only, or CSVs under loc/ and localization/) and installed into its own slot file", async () => {
  // compiled only: both tables read, the Optimized one's key names from the scene
  const scene = { path: "main.tscn", data: Buffer.from('[node] text = "HI" tooltip = "TITLE"') };
  const only = game("tables-compiled", [scene, ...tables("lang", { csv: false })]);
  const ex = extractGodotText({ pck: only });
  assert.deepEqual(ex.files.map((f) => [f.file, f.entries.map((e) => `${e.key}=${e.source}`)]),
    [["ui.en.translation", ["PLAY=Play", "TITLE=Menu"]], ["dialog.en.translation", ["HI=Hi there", "TITLE=The talk"]]]);
  for (const prefix of ["loc", "localization"]) {
    const pck = game("tables-" + prefix, tables(prefix)), orig = sha(pck);
    const r = extractGodotText({ pck });
    assert.deepEqual(r.files.map((f) => f.file).sort(), ["dialog.csv", "ui.csv"], `both CSVs under ${prefix}/`);
    const appid = newAppid();
    store.setSource(appid, "Tables", r);
    for (const f of r.files) for (const e of f.entries) store.setEntry(appid, "uk", f.file, e.key, UK[`${f.file.replace(".csv", "")}:${e.key}`]);
    assert.equal((await install(appid, pck, "de")).error, null);
    // each table's own lines — the shared key TITLE gets each table's translation, never the other's
    assert.deepEqual(decoded(pck, `${prefix}/ui.de.translation`), { PLAY: "Грати", TITLE: "Меню" });
    assert.deepEqual(Object.values(decoded(pck, `${prefix}/dialog.de.translation`)).sort(), ["Привіт", "Розмова"]);
    // French: only ui has it — dialog keeps its own files, German stays German
    assert.equal((await install(appid, pck, "fr")).error, null);
    assert.deepEqual(decoded(pck, `${prefix}/ui.fr.translation`), { PLAY: "Грати", TITLE: "Меню" });
    assert.deepEqual(decoded(pck, `${prefix}/ui.de.translation`), { PLAY: "Spielen", TITLE: "Menü" });
    assert.equal(texts(pck, `${prefix}/dialog.de.translation`).includes("Hallo du"), true);
    assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
    assert.equal(sha(pck), orig);
  }
});

// two tables of one name in different folders (menu/ui, shop/ui), a key in both: their own groups, each line into its own
// table (the review of the uncommitted fixes: they shared a group "ui.en.translation", one TITLE over the other)
test("two tables of one name in different folders: two groups, each table gets its own lines", async () => {
  const pck = game("same-name", [
    { path: "menu/ui.en.translation", data: buildPlainTranslation("en", [["TITLE", "Main menu"], ["PLAY", "Play"]]) },
    { path: "menu/ui.de.translation", data: buildPlainTranslation("de", [["TITLE", "Hauptmenü"], ["PLAY", "Spielen"]]) },
    { path: "shop/ui.en.translation", data: buildPlainTranslation("en", [["TITLE", "Shop"], ["BUY", "Buy"]]) },
    { path: "shop/ui.de.translation", data: buildPlainTranslation("de", [["TITLE", "Laden"], ["BUY", "Kaufen"]]) },
  ]);
  const r = extractGodotText({ pck });
  assert.deepEqual(r.files.map((f) => f.file).sort(), ["menu/ui.en.translation", "shop/ui.en.translation"]);
  const appid = newAppid();
  store.setSource(appid, "Same", r);
  const UK2 = { "menu:TITLE": "Головне меню", "menu:PLAY": "Грати", "shop:TITLE": "Крамниця", "shop:BUY": "Купити" };
  for (const f of r.files) for (const e of f.entries) store.setEntry(appid, "uk", f.file, e.key, UK2[`${f.file.split("/")[0]}:${e.key}`]);
  assert.equal((await install(appid, pck, "de")).error, null);
  assert.deepEqual(decoded(pck, "menu/ui.de.translation"), { TITLE: "Головне меню", PLAY: "Грати" });
  assert.deepEqual(decoded(pck, "shop/ui.de.translation"), { TITLE: "Крамниця", BUY: "Купити" });
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
});

// DEF-126 (the fourth review): a root-level table beside a folder table of the same name — the root one is group "ui",
// the other "menu/ui"; the fallback to a group's last part sent the root table's lines into menu/ui too, over its own
test("a root table and a folder table of one name: each gets its own lines, not the other's", async () => {
  const pck = game("root-and-folder", [
    { path: "ui.en.translation", data: buildPlainTranslation("en", [["TITLE", "Root"], ["A", "Alpha"]]) },
    { path: "ui.de.translation", data: buildPlainTranslation("de", [["TITLE", "Wurzel"], ["A", "Alfa"]]) },
    { path: "menu/ui.en.translation", data: buildPlainTranslation("en", [["TITLE", "Menu"], ["B", "Beta"]]) },
    { path: "menu/ui.de.translation", data: buildPlainTranslation("de", [["TITLE", "Menü"], ["B", "Beta"]]) },
  ]);
  const r = extractGodotText({ pck });
  assert.deepEqual(r.files.map((f) => f.file).sort(), ["menu/ui.en.translation", "ui.en.translation"]);
  const appid = newAppid();
  store.setSource(appid, "RootFolder", r);
  const UK = { "ui.en.translation:TITLE": "Корінь", "ui.en.translation:A": "Альфа", "menu/ui.en.translation:TITLE": "Меню", "menu/ui.en.translation:B": "Бета" };
  for (const f of r.files) for (const e of f.entries) store.setEntry(appid, "uk", f.file, e.key, UK[`${f.file}:${e.key}`]);
  assert.equal((await install(appid, pck, "de")).error, null);
  assert.deepEqual(decoded(pck, "ui.de.translation"), { TITLE: "Корінь", A: "Альфа" });
  assert.deepEqual(decoded(pck, "menu/ui.de.translation"), { TITLE: "Меню", B: "Бета" });
  assert.deepEqual(await G.uninstall({ appid, analysis: { godot: { pck } } }), { uninstalled: true });
});

test("nothing the game's files have translated: refused, never an English copy over the slot; a slot the game lacks is refused", async () => {
  const pck = game("nomatch", tables("loc", { csv: false })), orig = sha(pck);
  const r = installGodot({ pck }, [{ file: "menu.csv", key: "NOPE", source: "Not in the game", target: "Ні" }], { slot: "de" });
  assert.match(r.error, /none of the translated lines is in the game's translation files/);
  assert.match(installGodot({ pck }, [{ key: "PLAY", source: "Play", target: "Грати" }], { slot: "es" }).error, /no es translation/);
  assert.equal(sha(pck), orig);
});

// ── 6b #7: Godot 3 ──
test("Godot 3: the analysis says not supported (reason godot3), no slot is offered, the install refuses, the extraction says why", () => {
  const pck = game("g3", [
    { path: "main.tscn", data: Buffer.from('[gd_scene] text = "MENU_PLAY"') },
    { path: "lang/text.en.translation", data: phash("en", [["MENU_PLAY", "Play"]]) },
    { path: "lang/text.de.translation", data: phash("de", [["MENU_PLAY", "Spielen"]]) },
  ], pckV1);
  const orig = sha(pck);
  const loc = detectGodotLocalization({ pck });
  assert.deepEqual([loc.locales, loc.packFormat, loc.godot3], [["de", "en"], 1, true]);
  const reco = recoGodot({ localization: loc, godot: { pck, packFormat: 1, godotVersion: "3.5.1" } });
  assert.deepEqual([reco.supported, reco.reason], [false, "godot3"]);
  assert.equal(recoGodot({ localization: { locales: ["en"], packFormat: 2, godotVersion: "4.3.0" } }).supported, true);
  assert.deepEqual(godotSlots({ pck }), []);
  assert.match(installGodot({ pck }, [{ key: "MENU_PLAY", source: "Play", target: "Грати" }], { slot: "de" }).error, /Godot 3/);
  const ex = extractGodotText({ pck });
  assert.equal(ex.files.length, 0);
  assert.match(ex.error, /Godot 3 .*not read or written yet/);
  assert.equal(sha(pck), orig);
});

// ── 6b unconfirmed #2: startJob stuck at "running" ──
test("startJob: a synchronous throw, a rejection with null or nothing, a plain value — the job always finishes", async () => {
  const key = (s) => `_test_g6b:${process.pid}:${s}`;
  assert.doesNotThrow(() => startJob(key("sync"), () => { throw new Error("plugin broke"); }), "the route that started it goes on");
  const s0 = await wait(key("sync"));
  assert.deepEqual([s0.finished, s0.error], [true, "plugin broke"]);
  startJob(key("null"), () => Promise.reject(null));
  startJob(key("undef"), () => Promise.reject(undefined));
  startJob(key("empty"), async () => { throw new Error(""); });
  startJob(key("plain"), () => 42);
  for (const k of ["null", "undef", "empty"]) {
    const s = await wait(key(k));
    assert.equal(s.finished, true);
    assert.ok(s.error && typeof s.error === "string", `${k}: an error the page can show (${s.error})`);
  }
  const p = await wait(key("plain"));
  assert.deepEqual([p.finished, p.error, p.result], [true, null, 42]);
});
