// The player package (src/package/*): the zip writer/reader, the player's README, and an Unreal package installed and
// removed by its own installer (tools/lfsetup.exe — Windows with the .NET Framework only).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { spawnSync, spawn } from "node:child_process";
import { buildPlainTranslation } from "./_godot-fixture.mjs";
import { writeZip, readZip, zipBuffer } from "../src/package/zip.mjs";
import { readPluginFile } from "../src/plugins/pack.mjs";
import { buildPackage, readme } from "../src/package/build.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { writePak, readPakFlatLite } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { setupExe } from "../src/package/installer.mjs";
import { readRecord, removeRecorded } from "../src/install/record.mjs";
import * as store from "../src/translate/store.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test("zip round trip: UTF-8 names, deflated and stored entries, CRC checked", () => {
  const dir = tmp("lf-zip-");
  try {
    const file = path.join(dir, "a.zip");
    const entries = [{ name: "Встановити українську.exe", data: Buffer.from("MZ" + "x".repeat(500)) },
      { name: "files/BepInEx/core/a.dll", data: crypto.getRandomValues(Buffer.alloc(300)) }, { name: "empty.txt", data: Buffer.alloc(0) }];
    writeZip(file, entries);
    assert.deepEqual(readZip(file).map((e) => [e.name, e.data.toString("hex")]), entries.map((e) => [e.name, e.data.toString("hex")]));
    const raw = fs.readFileSync(file);
    raw[raw.indexOf(entries[1].data.subarray(0, 32)) + 5] ^= 1;          // one flipped byte in a stored (random) body…
    fs.writeFileSync(file, raw);
    assert.throws(() => readZip(file), /CRC|invalid|incorrect/i);       // …is caught
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a zip whose folders are separated with \\ (Windows PowerShell 5.1's Compress-Archive) reads as folders; such a .lfplugin installs (DEF-43)", () => {
  const plain = zipBuffer([{ name: "manifest.json", data: Buffer.from(JSON.stringify({ id: "zip-test", name: "Zip test", version: "1.0.0" })) },
    { name: "themes/dark2.css", data: Buffer.from(":root{}") }]);
  const ps = Buffer.from(plain.toString("latin1").replaceAll("themes/dark2", "themes\\dark2"), "latin1");   // the name only: the CRC is the data's
  assert.deepEqual(readZip(ps).map((e) => e.name), ["manifest.json", "themes/dark2.css"]);
  assert.deepEqual(readPluginFile(ps).files.map((f) => f.rel), ["manifest.json", "themes/dark2.css"]);
  const out = Buffer.from(plain.toString("latin1").replaceAll("themes/dark2", "x\\..\\..\\dk22"), "latin1");   // the same length: the name field stays right
  assert.throws(() => readPluginFile(out), /outside its folder/, "a way out stays refused");
});

test("the README tells the player how to install, remove and what the translation is", () => {
  const m = { tool: "LocaForge 0.9.0", game: { name: "Game", build: "123" },
    translation: { version: "1.0", authors: "Team", machine: "unedited", play: "slot", slot: "fr", warnings: ["antiCheat"] },
    install: { files: [{ path: "BepInEx/core/BepInEx.dll" }] } };
  const t = readme(m);
  assert.ok(t.startsWith("\uFEFF"), "a BOM, so Notepad reads it as UTF-8");
  assert.match(t, /Версія 1\.0 · Team/);
  assert.match(t, /збірки гри 123/);
  assert.match(t, /машинний переклад, людина його не вичитувала/);
  assert.match(t, /мову «французька»/);
  assert.match(t, /античитом/);
  assert.ok(!/\n\r?\n\r?\n/.test(t), "no double blank lines");
  assert.doesNotMatch(readme({ ...m, translation: { ...m.translation, machine: "none", play: "auto", warnings: [] } }), /машинн|античит/);
  // the installer is LocaForge's (GPL-3.0-or-later): the README names its licence file and where its source is
  assert.match(t, /GNU GPL v3 або новішою \(licenses\/LocaForge — GPL-3\.0\.txt\)/);
  assert.match(t, /Вихідний код: https:\/\/github\.com\/LocaForgeUA\/LocaForge/);
});

// ── an Unreal package end to end ──
const APPID = "_test_pkg_ue_6161";
const canBuildInstaller = process.platform === "win32" && !!findCsc();
let game;
before(async () => { await loadPlugins(); });
after(() => { if (game) fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true }); });

(canBuildInstaller ? test : test.skip)("Unreal: the package carries our _P.pak; its installer copies it in, leaves the game's files alone, removes it", async () => {
  game = tmp("lf-pkg-ue-");
  const paks = path.join(game, "RGame", "Content", "Paks");
  fs.mkdirSync(paks, { recursive: true });
  const loc = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
    { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 0x1111, value: "Play" }] }] });
  fs.writeFileSync(path.join(paks, "pakchunk0-WindowsClient.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: loc }]));
  store.setSource(APPID, "Unreal Test", { source: "en", locales: ["en"], files: [{ file: "Game.locres", entries: [{ key: "NS::Play", source: "Play" }] }] });
  store.setEntry(APPID, "uk", "Game.locres", "NS::Play", "Грати");
  const analysis = { engine: { name: "Unreal" }, root: game, unreal: { paksDir: paks }, localization: { encrypted: false } };
  const out = tmp("lf-pkg-out-"), unpacked = tmp("lf-pkg-un-");
  try {
    const r = await buildPackage({ appid: APPID, name: "Unreal Test", analysis, target: "uk", version: "0.1", outDir: out, lbk: true });
    assert.ok(r.lbkZip, "an LBK zip: nothing to patch in place");
    assert.deepEqual(readZip(r.lbkZip).map((e) => e.name), ["RGame/Content/Paks/pakchunk99-WindowsClient_LocaForge_P.pak"], "the LBK zip mirrors the game folder");
    for (const e of readZip(r.zip)) { const f = path.join(unpacked, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
    const exe = path.join(unpacked, "Встановити українську.exe");
    const before = fs.readdirSync(paks).sort();
    assert.equal(spawnSync(exe, ["/S", `/DIR=${path.join(game, "nope")}`]).status, 1, "a folder that isn't the game is refused");
    assert.equal(spawnSync(exe, ["/S", `/DIR=${game}`], { encoding: "utf8" }).status, 0);
    const ours = path.join(paks, "pakchunk99-WindowsClient_LocaForge_P.pak");
    assert.ok(readPakFlatLite(ours).records.some((x) => x.path.endsWith("/uk/Game.locres")));
    fs.writeFileSync(path.join(game, ".lbk-translation.json"), "{}");                   // LBK put a translation in since
    assert.equal(spawnSync(exe, ["/S", `/DIR=${game}`]).status, 1, "never on top of an LBK translation");
    fs.rmSync(path.join(game, ".lbk-translation.json"));
    // the game running holds our pak: the removal touches nothing and says so; once it is closed, it goes (DEF-39)
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", `$a=[IO.File]::Open('${ours.replace(/'/g, "''")}','Open','Read','Read'); Write-Output LOCKED; [Console]::In.ReadLine() | Out-Null; $a.Close()`]);
    await new Promise((res, rej) => { child.stdout.on("data", (d) => String(d).includes("LOCKED") && res()); child.on("exit", () => rej(new Error("no lock"))); });
    try {
      const busy = spawnSync(exe, ["/S", "/uninstall", `/DIR=${game}`], { encoding: "utf8" });
      assert.equal(busy.status, 1);
      assert.match(busy.stderr, /Нічого не змінено/);
      assert.ok(fs.existsSync(ours) && fs.existsSync(path.join(game, ".locaforge", "install.json")), "the pak and the record kept");
    } finally { child.stdin.end("\n"); await new Promise((res) => child.on("exit", res)); }
    assert.equal(spawnSync(exe, ["/S", "/uninstall", `/DIR=${game}`]).status, 0);
    assert.deepEqual(fs.readdirSync(paks).sort(), before);
    assert.deepEqual(fs.readdirSync(game).sort(), ["RGame"], "no record, no backup folder left");
    // `checkCreated` (a described game's package): a file we added that the game wrote since — an update brought its
    // own — is left in place by the removal (DEF-40)
    const mf = path.join(unpacked, "package.json"), m = JSON.parse(fs.readFileSync(mf, "utf8"));
    m.install.checkCreated = true;
    fs.writeFileSync(mf, JSON.stringify(m));
    assert.equal(spawnSync(exe, ["/S", `/DIR=${game}`]).status, 0);
    fs.writeFileSync(ours, "the game's own file now");
    const left = spawnSync(exe, ["/S", "/uninstall", `/DIR=${game}`], { encoding: "utf8" });
    assert.equal(left.status, 0);
    // said, not "the game's files as they were" (DEF-44)
    assert.match(left.stdout, /Гра змінила цей файл .* лишено як є: RGame\/Content\/Paks\/pakchunk99-WindowsClient_LocaForge_P\.pak\./);
    assert.equal(fs.readFileSync(ours, "utf8"), "the game's own file now");
    assert.ok(!fs.existsSync(path.join(game, ".locaforge")), "the record is gone");
  } finally { fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(unpacked, { recursive: true, force: true }); }
});

// A run of the exe cut off after its K-th file (the window closed mid-install, the PC switched off): the record written
// before the first change (`partial`) lets the exe's removal — or its next run, which removes first — take out what it
// had done. It used to come only at the end: the next run backed our file up as the game's "original" (DEF-42).
(canBuildInstaller ? test : test.skip)("installer: a run cut off after any file is taken out by the removal or the next run (DEF-42)", () => {
  const root = tmp("lf-pkg-cut-"), pkg = path.join(root, "pkg"), game2 = path.join(root, "game");
  const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const files = [["data/a.txt", "OURS"], ["New/sub/b.txt", "NEW"], ["data/c.txt", "C"]];
  const snap = (d, b = d, o = {}) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { o[path.relative(b, p) + "/"] = ""; snap(p, b, o); } else o[path.relative(b, p)] = fs.readFileSync(p, "utf8"); } return o; };
  try {
    for (const [r, s] of files) put(path.join(pkg, "files", r), s);
    put(path.join(pkg, "package.json"), JSON.stringify({ format: "locaforge-package", version: 1, id: "t-uk", game: { name: "T", check: ["Game.exe"] },
      translation: { language: "uk", version: "1" },
      install: { files: files.map(([p, s]) => ({ path: p, size: s.length, sha1: createHash("sha1").update(s).digest("hex") })), patches: [], groups: [], keepIfForeign: [], fetch: [] } }));
    fs.copyFileSync(setupExe(), path.join(pkg, "setup.exe"));
    const run = (stop, ...a) => spawnSync(path.join(pkg, "setup.exe"), ["/S", ...a, `/DIR=${game2}`], { encoding: "utf8", env: { ...process.env, LOCAFORGE_SETUP_STOP: stop || "" } });
    for (let k = 1; k <= files.length; k++) for (const then of ["removal", "next run"]) {
      fs.rmSync(game2, { recursive: true, force: true });
      put(path.join(game2, "Game.exe"), "MZ"); put(path.join(game2, "data", "a.txt"), "ORIGINAL");
      const clean = snap(game2);
      assert.equal(run(`file${k}`).status, 9);
      assert.equal(JSON.parse(fs.readFileSync(path.join(game2, ".locaforge", "install.json"), "utf8")).partial, true);
      if (then === "next run") {
        const r = run(null);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(fs.readFileSync(path.join(game2, "data", "a.txt"), "utf8"), "OURS");
        assert.equal(JSON.parse(fs.readFileSync(path.join(game2, ".locaforge", "install.json"), "utf8")).partial, undefined);
      }
      const u = run(null, "/uninstall");
      assert.equal(u.status, 0, u.stderr);
      assert.deepEqual(snap(game2), clean, `cut after file ${k}, then the ${then}: the game as before — data/a.txt its own`);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── stage C2: the game fonts chosen on the Install tab reach the package ──
// A stand-in engine part (the real Unreal one downloads Noto Sans and its licence on first use): it records the `fonts`
// it gets and answers like Unreal's — a pak with the replacement inside, `fontsReplaced` for the README, the OFL as a
// notice. The package must carry that licence in BOTH zips (the LBK zip ships the same pak) and name the fonts.
const FONTS_APPID = "_test_pkg_fonts_6262";
const FONT = "RGame/Content/UI/Fonts/Bebas.ufont", OFL = "licenses/Noto Sans — OFL.txt";
const OUR_PAK = "RGame/Content/Paks/pakchunk99-WindowsClient_LocaForge_P.pak";
const fontsSeen = [];
function registerFontsEngine() {
  createHost("_test-fonts").registerInstaller("_TestFonts", {
    install() { return { error: "not used here" }; },
    package(b, { stageDir }) {
      fontsSeen.push(b.fonts);
      const pak = path.join(stageDir, "files", ...OUR_PAK.split("/"));
      fs.mkdirSync(path.dirname(pak), { recursive: true });
      fs.writeFileSync(pak, `our pak${b.fonts.length ? " with Noto Sans at " + b.fonts.join(", ") : ""}`);
      return { count: 1, play: "culture", check: ["RGame/Content/Paks"],
        fontsReplaced: b.fonts.map(() => ({ was: "Bebas Neue", donor: "Noto Sans" })),
        notices: b.fonts.length ? [{ name: OFL, data: Buffer.from("SIL OPEN FONT LICENSE Version 1.1") }] : [] };
    },
  });
}
const fontsCleanup = () => {
  registry.installers.delete("_TestFonts");
  for (const d of [store.paths(FONTS_APPID).dir, path.join(path.dirname(store.paths(FONTS_APPID).dir), "_backups", FONTS_APPID)]) fs.rmSync(d, { recursive: true, force: true });
};
const fontsProject = () => store.setSource(FONTS_APPID, "Fonts Test", { source: "en", locales: ["en"], files: [{ file: "Game.locres", entries: [{ key: "NS::Play", source: "Play" }] }] });

(canBuildInstaller ? test : test.skip)("fonts: the chosen fonts reach the engine part; their licence goes into both zips and the README names them", async () => {
  registerFontsEngine(); fontsProject(); fontsSeen.length = 0;
  const out = tmp("lf-pkg-fonts-");
  try {
    const analysis = { engine: { name: "_TestFonts" }, root: out };
    const r = await buildPackage({ appid: FONTS_APPID, name: "Fonts Test", analysis, outDir: out, lbk: true, fonts: [FONT] });
    assert.deepEqual(fontsSeen, [[FONT]], "the engine part got the fonts the user chose");
    const main = readZip(r.zip), names = main.map((e) => e.name);
    assert.ok(names.includes(`files/${OUR_PAK}`), "the pak with the replacement");
    assert.match(main.find((e) => e.name === OFL)?.data.toString("utf8") || "", /OPEN FONT LICENSE/, "the font's licence");
    assert.match(main.find((e) => e.name === "README.txt").data.toString("utf8"), /Шрифти гри без українських літер \(Bebas Neue\) замінено вільним шрифтом Noto Sans — ліцензія в теці licenses/);
    assert.deepEqual(JSON.parse(main.find((e) => e.name === "package.json").data).translation.fontsReplaced, [{ was: "Bebas Neue", donor: "Noto Sans" }]);
    const lbk = readZip(r.lbkZip);
    assert.deepEqual(lbk.map((e) => e.name).sort(), [OUR_PAK, OFL].sort(), "the LBK zip: the same pak and its font's licence, nothing else of ours");
    // nothing chosen → no licence, no README line
    const none = await buildPackage({ appid: FONTS_APPID, name: "Fonts Test", analysis, outDir: out, lbk: true, version: "1.1" });
    assert.deepEqual(fontsSeen.at(-1), [], "no fonts → an empty list, not undefined");
    assert.ok(!readZip(none.zip).some((e) => e.name === OFL) && !readZip(none.lbkZip).some((e) => e.name === OFL));
    assert.doesNotMatch(readZip(none.zip).find((e) => e.name === "README.txt").data.toString("utf8"), /Шрифти гри/);
  } finally { fontsCleanup(); fs.rmSync(out, { recursive: true, force: true }); }
});

(canBuildInstaller ? test : test.skip)("fonts: POST /api/package passes the Install tab's `fonts` on to the package", async () => {
  registerFontsEngine(); fontsProject(); fontsSeen.length = 0;
  const out = tmp("lf-pkg-fonts-http-");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = await fetch(base + "/api/package", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appid: FONTS_APPID, analysis: { engine: { name: "_TestFonts" }, root: out }, target: "uk", outDir: out, fonts: [FONT] }) });
    assert.equal((await post.json()).packaging, true);
    let job;
    for (let i = 0; i < 300 && !job?.finished; i++) {
      job = await (await fetch(`${base}/api/package-progress?appid=${FONTS_APPID}`)).json();
      if (!job.finished) await new Promise((ok) => setTimeout(ok, 50));
    }
    assert.equal(job.error, null);
    assert.deepEqual(fontsSeen, [[FONT]]);
    assert.ok(readZip(job.result.zip).some((e) => e.name === OFL));
  } finally { server.close(); fontsCleanup(); fs.rmSync(out, { recursive: true, force: true }); }
});

// ── the installer: a .pck patch that fails half-way, and the build of a folder found any way ──
// A Godot 4.4+ .pck (pack format v3): header, the files' data, then the directory at `dirOffset` to the end of the file.
// `tail` = 4 bytes after the directory counted as one more entry: its path length. Longer than what follows, it is no
// entry (both readers stop there) — until our patch is appended after it: then the installer's read-back parses it, runs
// out of file and fails AFTER the .pck was written. That is the rollback this checks.
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
function buildPckV3(files, withTail) {
  const HEADER = 96, dataLen = files.reduce((n, f) => n + f.data.length, 0);
  const header = Buffer.alloc(HEADER);
  header.writeUInt32LE(0x43504447, 0); header.writeUInt32LE(3, 4); header.writeUInt32LE(4, 8); header.writeUInt32LE(4, 12);
  header.writeBigUInt64LE(BigInt(HEADER), 24); header.writeBigUInt64LE(BigInt(HEADER + dataLen), 32);   // fileBase, dirOffset
  const dir = [u32(files.length + (withTail ? 1 : 0))];
  let rel = 0;
  for (const f of files) {
    const raw = Buffer.from("res://" + f.path, "utf8"), padded = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)]);
    dir.push(u32(padded.length), padded, u64(rel), u64(f.data.length), Buffer.alloc(16), u32(0));
    rel += f.data.length;
  }
  return Buffer.concat([header, ...files.map((f) => f.data), ...dir, ...(withTail ? [u32(0x7fffffff)] : [])]);
}
const sha1 = (f) => createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const GODOT_APPID = "_test_pkg_godot_6363";

(canBuildInstaller ? test : test.skip)("installer: a .pck patch failing after the write is rolled back byte for byte; the build of a chosen folder is checked", async () => {
  // the game inside a Steam library folder, so its build can be read from the appmanifest beside it
  const lib = tmp("lf-pkg-gd-"), game = path.join(lib, "steamapps", "common", "Godot Test"), out = tmp("lf-pkg-gdout-"), unpacked = tmp("lf-pkg-gdun-");
  const pck = path.join(game, "Game.pck");
  try {
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.join(game, "Game.exe"), "MZ");
    fs.writeFileSync(pck, buildPckV3([
      { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
      { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
    ], true));
    store.setSource(GODOT_APPID, "Godot Test", { source: "en", locales: ["en", "de"], files: [{ file: "text", entries: [{ key: "A", source: "Hello" }, { key: "B", source: "World" }] }] });
    store.setEntry(GODOT_APPID, "uk", "text", "A", "Привіт"); store.setEntry(GODOT_APPID, "uk", "text", "B", "Світ");
    const analysis = { engine: { name: "Godot" }, root: game, godot: { pck, exe: path.join(game, "Game.exe"), embedded: false } };
    const r = await buildPackage({ appid: GODOT_APPID, name: "Godot Test", analysis, target: "uk", slot: "de", outDir: out });
    for (const e of readZip(r.zip)) { const f = path.join(unpacked, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
    const exe = path.join(unpacked, "Встановити українську.exe"), mf = path.join(unpacked, "package.json");
    const m = JSON.parse(fs.readFileSync(mf, "utf8"));
    Object.assign(m.game, { appid: "999999917", build: "100" });                 // a Steam game, the text from build 100
    fs.writeFileSync(mf, JSON.stringify(m));
    const acf = (build) => fs.writeFileSync(path.join(lib, "steamapps", "appmanifest_999999917.acf"),
      `"AppState"\n{\n\t"appid"\t\t"999999917"\n\t"installdir"\t\t"Godot Test"\n\t"buildid"\t\t"${build}"\n}\n`);
    const tail = (n) => { const b = fs.readFileSync(pck); b.writeUInt32LE(n, b.length - 4); fs.writeFileSync(pck, b); };
    const run = (...args) => spawnSync(exe, ["/S", ...args, `/DIR=${game}`], { encoding: "utf8" });

    // the read-back fails after the patch went in: exit 1, the .pck exactly as before, no record
    acf("200");
    tail(m.install.patches[0].size - 10);
    const before = sha1(pck);
    const failed = run();
    assert.equal(failed.status, 1, "the read-back failed");
    assert.match(failed.stdout, /100\D+200/, "/DIR= alone: the player's build (200) is told apart from the text's (100)");
    assert.equal(sha1(pck), before, "the .pck was put back byte for byte");
    assert.ok(!fs.existsSync(path.join(game, ".locaforge")), "no record left");

    // a .pck the read-back can parse: installed (with the warning), removed byte for byte
    tail(0x7fffffff);
    const clean = sha1(pck);
    // a run cut off (the window closed, the PC off) with the bytes appended but the entry not yet pointed at them, or
    // after the patch: the `partial` record takes it out — LocaForge's removal, the exe's (DEF-42)
    const cutAt = (point) => spawnSync(exe, ["/S", `/DIR=${game}`], { encoding: "utf8", env: { ...process.env, LOCAFORGE_SETUP_STOP: point } });
    assert.equal(cutAt("patch1-half").status, 9);
    assert.ok(fs.statSync(pck).size > m.install.patches[0].size && readRecord(game)?.partial, "appended, the record unfinished");
    assert.equal(removeRecorded(game).failed.length, 0);
    assert.equal(sha1(pck), clean, "LocaForge's removal: the .pck byte for byte");
    assert.equal(cutAt("patch1").status, 9);
    assert.equal(run("/uninstall").status, 0);
    assert.equal(sha1(pck), clean, "the exe's removal: the .pck byte for byte");
    assert.ok(!fs.existsSync(path.join(game, ".locaforge")));
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /100\D+200/);
    // the patched entry's MD5 is the new bytes' (DEF-41: it stayed the old one, which a .pck checker refuses)
    const de = readPck(pck).entries.find((x) => x.path.endsWith("text.de.translation"));
    assert.equal(de.md5, createHash("md5").update(extractEntry(pck, de)).digest("hex"));
    assert.equal(run("/uninstall").status, 0);
    assert.equal(sha1(pck), clean);
    acf("100");                                                                   // the same build: no warning
    const same = run();
    assert.equal(same.status, 0, same.stderr);
    assert.doesNotMatch(same.stdout, /100\D+200/);
    assert.equal(run("/uninstall").status, 0);
    assert.equal(sha1(pck), clean);
  } finally {
    for (const d of [lib, out, unpacked, store.paths(GODOT_APPID).dir]) fs.rmSync(d, { recursive: true, force: true });
  }
});
