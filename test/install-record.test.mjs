// The install record (src/install/record.mjs) and LocaForge's Unity install on top of it (src/install/unity.mjs):
// removal takes away exactly what was added — another mod's BepInEx plugins and the game's own files stay — and
// installs made before records are removed without the old damage; a game that ships its own MonoMod gets Doorstop's
// DLL search path override in our doorstop config (Haste).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { applyTree, readRecord, removeRecorded, RECORD_DIR } from "../src/install/record.mjs";
import { uninstallUnityRuntime, unityRuntimeInstalled, installUnityRuntime, packageUnityRuntime, doorstopSearchPath, installedDoorstop, UNITY_PACKAGE_GROUPS } from "../src/install/unity.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { getInstaller } from "../src/plugins/registry.mjs";
import { readme } from "../src/package/build.mjs";
import { unityClaim, ownMonoMod } from "../src/detect/engine.mjs";
import { PY, py } from "./_python.mjs";
import { ROOT } from "../src/root.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (dir, rel, data) => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
/** Every file under `dir` → its SHA-1: the state to compare before and after. */
function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) snapshot(p, base, out);
    else out[path.relative(base, p).split(path.sep).join("/")] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
  }
  return out;
}
const dirsOf = (dir, base = dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) { const p = path.join(dir, e.name); out.push(path.relative(base, p)); dirsOf(p, base, out); } return out; };

function fixture() {
  const game = tmp("lf-game-"), stage = tmp("lf-stage-");
  put(game, "Game.exe", "MZ"); put(game, "changelog.txt", "Game 1.2: fixed the boss"); put(game, "readme.txt", "the game's readme");
  put(stage, "BepInEx/core/BepInEx.dll", "bepinex"); put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "xuat");
  put(stage, "BepInEx/Translation/uk/Text/_LocaForge.txt", "Play=Грати"); put(stage, "winhttp.dll", "doorstop");
  put(stage, "readme.txt", "our readme");                                     // a game file we replace
  return { game, stage };
}

test("install → the game's runtime output and an original we replaced; removal leaves the folder exactly as before", () => {
  const { game, stage } = fixture();
  try {
    const before = snapshot(game), beforeDirs = dirsOf(game);
    const rec = applyTree(game, stage, { meta: { kind: "test" }, keepIfForeign: ["BepInEx/plugins/"] });
    assert.deepEqual(rec.replaced, ["readme.txt"]);
    assert.deepEqual(rec.owned, ["BepInEx"]);
    assert.equal(fs.readFileSync(path.join(game, "readme.txt"), "utf8"), "our readme");
    assert.ok(readRecord(game));
    put(game, "BepInEx/LogOutput.log", "log"); put(game, "BepInEx/cache/chainloader.dat", "cache");   // BepInEx at runtime
    assert.throws(() => applyTree(game, stage), /already installed/);
    const r = removeRecorded(game);
    assert.equal(r.restored, 1);
    assert.deepEqual(snapshot(game), before, "every file as before — the game's changelog.txt untouched");
    assert.deepEqual(dirsOf(game).sort(), beforeDirs.sort(), "no folder left behind");
    assert.ok(!fs.existsSync(path.join(game, RECORD_DIR)));
    assert.equal(removeRecorded(game), null);
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

test("another mod's plugin in our BepInEx stays; an original the game updated since is not put back over it", () => {
  const { game, stage } = fixture();
  try {
    applyTree(game, stage, { keepIfForeign: ["BepInEx/plugins/"] });
    put(game, "BepInEx/plugins/OtherMod/Other.dll", "another mod");
    put(game, "readme.txt", "the game's readme, v1.3");                       // Steam updated the file we replaced
    const r = removeRecorded(game);
    assert.deepEqual(r.kept.sort(), ["BepInEx/plugins/OtherMod/Other.dll", "readme.txt"]);
    assert.deepEqual(r.changed, ["readme.txt"], "what the game changed since is told apart from another mod's files (DEF-44)");
    assert.equal(fs.readFileSync(path.join(game, "BepInEx", "plugins", "OtherMod", "Other.dll"), "utf8"), "another mod");
    assert.equal(fs.readFileSync(path.join(game, "readme.txt"), "utf8"), "the game's readme, v1.3");
    assert.ok(!fs.existsSync(path.join(game, "BepInEx", "core")), "our BepInEx files are gone");
    assert.ok(!fs.existsSync(path.join(game, "winhttp.dll")));
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

// a player package's record (lfsetup.cs) with a .pck patch, the game's .pck gone since (the game uninstalled, the folder
// left): the patch has nothing left to undo — as lfsetup.cs's UndoPatch — not a removal stuck on "in use" (review 1)
test("a removal whose patched .pck is gone: the patch counts as done, the rest removed, the record gone", () => {
  const { game, stage } = fixture();
  try {
    applyTree(game, stage, { keepIfForeign: ["BepInEx/plugins/"] });
    const f = path.join(game, RECORD_DIR, "install.json"), rec = JSON.parse(fs.readFileSync(f, "utf8"));
    rec.patches = [{ kind: "godot-pck-entry", pck: "Game.pck", entry: "loc/text.de.translation", dirPos: 100, offset: 0, size: 10,
      newOffset: 500, newSize: 20, origSize: 500, newTotal: 520 }];
    fs.writeFileSync(f, JSON.stringify(rec));
    const r = removeRecorded(game);
    assert.ok(!r.inUse, "not in use");
    assert.deepEqual(r.failed, []);
    assert.ok(!fs.existsSync(path.join(game, RECORD_DIR)), "the record is gone");
    assert.ok(!fs.existsSync(path.join(game, "winhttp.dll")), "the rest removed");
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

// a file of ours with the read-only attribute is not "in use": the removal goes on (the review of the uncommitted
// fixes, #2 — DEF-39's check opened it "r+", got EPERM and refused for good with "close the game")
test("a removal with read-only files of ours (created and replaced): removed and put back, not refused", async () => {
  const { game, stage } = fixture();
  try {
    const before = snapshot(game);
    applyTree(game, stage, { keepIfForeign: ["BepInEx/plugins/"] });
    for (const r of ["winhttp.dll", "readme.txt"]) fs.chmodSync(path.join(game, r), 0o444);
    const r = removeRecorded(game);
    assert.ok(!r.inUse, "not refused as in use");
    assert.deepEqual([r.failed, r.restored], [[], 1]);
    assert.deepEqual(snapshot(game), before);
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

// a running game holds its loaded DLLs and open files without delete / write sharing (DEF-39)
test("a removal while the game holds our files: nothing touched, the record kept; once closed, removed whole", { skip: process.platform !== "win32" && "file locks are Windows'" }, async () => {
  const { game, stage } = fixture();
  try {
    const before = snapshot(game);
    applyTree(game, stage, { keepIfForeign: ["BepInEx/plugins/"] });
    const installed = snapshot(game);
    const lock = (rel) => `[IO.File]::Open('${path.join(game, ...rel.split("/")).replace(/'/g, "''")}','Open','Read','Read')`;
    const { spawn } = await import("node:child_process");
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", `$a=${lock("winhttp.dll")}; $b=${lock("readme.txt")}; Write-Output LOCKED; [Console]::In.ReadLine() | Out-Null; $a.Close(); $b.Close()`]);
    await new Promise((res, rej) => { child.stdout.on("data", (d) => String(d).includes("LOCKED") && res()); child.on("exit", () => rej(new Error("no lock"))); });
    try {
      const r = removeRecorded(game);
      assert.equal(r.inUse, true);
      assert.deepEqual(r.failed.sort(), ["readme.txt", "winhttp.dll"]);
      assert.deepEqual(snapshot(game), installed, "nothing removed, nothing put back, the record and backup kept");
    } finally { child.stdin.end("\n"); await new Promise((res) => child.on("exit", res)); }
    const r = removeRecorded(game);
    assert.deepEqual([r.failed, r.restored], [[], 1]);
    assert.deepEqual(snapshot(game), before);
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

test("a removal that fails midway keeps the record of what is left — and its backup —, so removing again finishes (DEF-39)", () => {
  const { game, stage } = fixture();
  try {
    const before = snapshot(game);
    applyTree(game, stage, { keepIfForeign: ["BepInEx/plugins/"] });
    // the original can't be put back now (here: its backup unreadable as a file), after the check found nothing busy
    const bak = path.join(game, RECORD_DIR, "backup", "readme.txt"), saved = fs.readFileSync(bak);
    fs.rmSync(bak); fs.mkdirSync(bak);
    const r = removeRecorded(game);
    assert.deepEqual(r.failed, ["readme.txt"]);
    const left = readRecord(game);
    assert.deepEqual([left.created, left.replaced, Object.keys(left.ours)], [[], ["readme.txt"], ["readme.txt"]], "only what is left");
    assert.ok(!fs.existsSync(path.join(game, "winhttp.dll")) && !fs.existsSync(path.join(game, "BepInEx")), "the rest came out");
    fs.rmdirSync(bak); fs.writeFileSync(bak, saved);
    assert.deepEqual(removeRecorded(game).failed, []);
    assert.deepEqual(snapshot(game), before, "the game's original back, no record");
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

test("checkCreated: a file we added that the game wrote since (its own Ukrainian from an update) stays; so does one in a folder we made (DEF-40, DEF-132)", () => {
  const game = tmp("lf-game-"), stage = tmp("lf-stage-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "Text/en.txt", "english");
    put(stage, "Text/uk.txt", "our fan translation"); put(stage, "Text/fr.txt", "our other slot"); put(stage, "LocaForgeFonts/f.ttf", "font");
    const rec = applyTree(game, stage, { checkCreated: true });
    assert.deepEqual(Object.keys(rec.ours).sort(), ["LocaForgeFonts/f.ttf", "Text/fr.txt", "Text/uk.txt"], "a file in our own folder has its hash too: the game never writes there (DEF-132)");
    put(game, "Text/uk.txt", "the game's official Ukrainian"); put(game, "LocaForgeFonts/f.ttf", "changed");
    const r = removeRecorded(game);
    assert.deepEqual(r.kept.sort(), ["LocaForgeFonts/f.ttf", "Text/uk.txt"]);
    assert.deepEqual(r.changed.sort(), ["LocaForgeFonts/f.ttf", "Text/uk.txt"]);
    assert.equal(fs.readFileSync(path.join(game, "Text", "uk.txt"), "utf8"), "the game's official Ukrainian");
    assert.ok(!fs.existsSync(path.join(game, "Text", "fr.txt")) && fs.existsSync(path.join(game, "LocaForgeFonts", "f.ttf")));
    fs.rmSync(path.join(game, "LocaForgeFonts"), { recursive: true });
    // without it (Unity: BepInEx, XUnity and our plugin rewrite their own files) a created file goes whatever it holds
    applyTree(game, stage);
    put(game, "Text/fr.txt", "rewritten at runtime");
    removeRecorded(game);
    assert.ok(!fs.existsSync(path.join(game, "Text", "fr.txt")));
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

// A run killed at its K-th file copy (a backup or a file going in), with that copy half written: what the cut-off run
// left is taken out by a removal, and LocaForge's next install (which removes first) goes in whole (DEF-42: the record
// came only at the end — a run cut off left none, and the next one backed our files up as the game's "originals")
test("an install cut off at any copy, half written: its `partial` record takes it out whole (DEF-42)", () => {
  const RECORD = pathToFileURL(path.join(ROOT, "src", "install", "record.mjs")).href;
  const cut = `import fs from "node:fs"; const copy = fs.copyFileSync; let n = 0;
    fs.copyFileSync = (a, b) => { if (++n === Number(process.argv[3])) { fs.writeFileSync(b, fs.readFileSync(a).subarray(0, 3)); process.exit(9); } copy(a, b); };
    const { applyTree } = await import(${JSON.stringify(RECORD)});
    applyTree(process.argv[1], process.argv[2], { checkCreated: true });`;
  const { game, stage } = fixture();
  const copies = Object.keys(snapshot(stage)).length + 1;                     // readme.txt's backup, then every file
  try {
    const before = snapshot(game), beforeDirs = dirsOf(game);
    for (let k = 1; k <= copies; k++) {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", cut, game, stage, String(k)], { encoding: "utf8" });
      assert.equal(r.status, 9, r.stderr);
      assert.equal(readRecord(game)?.partial, true, `cut at copy ${k}: the record is there, marked unfinished`);
      if (k % 2) {
        assert.equal(removeRecorded(game).failed.length, 0);
      } else {                                                                 // the next install removes first
        assert.throws(() => applyTree(game, stage), /already installed/);
        removeRecorded(game);
        const rec = applyTree(game, stage, { checkCreated: true });
        assert.equal(rec.partial, undefined, "a finished install drops the mark");
        assert.equal(fs.readFileSync(path.join(game, "readme.txt"), "utf8"), "our readme");
        removeRecorded(game);
      }
      assert.deepEqual(snapshot(game), before, `cut at copy ${k}: every file as before — readme.txt the game's own`);
      assert.deepEqual(dirsOf(game).sort(), beforeDirs.sort(), `cut at copy ${k}: no folder left`);
    }
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

test("an install made before records: removed without another mod's plugins and without the game's changelog", () => {
  const legacy = (withMod) => {
    const game = tmp("lf-legacy-");
    put(game, "Game.exe", "MZ"); put(game, "changelog.txt", "Game 1.2"); put(game, "arialuni_sdf_u2019", "font");
    put(game, "winhttp.dll", "doorstop"); put(game, "doorstop_config.ini", "[General]");
    put(game, "BepInEx/core/BepInEx.dll", "b"); put(game, "BepInEx/plugins/XUnity.AutoTranslator/X.dll", "x");
    put(game, "BepInEx/Translation/uk/Text/_LocaForge.txt", "Play=Грати");
    if (withMod) put(game, "BepInEx/plugins/OtherMod/Other.dll", "another mod");
    return game;
  };
  const clean = legacy(false), shared = legacy(true);
  try {
    assert.equal(unityRuntimeInstalled(clean), true);
    assert.deepEqual(uninstallUnityRuntime(clean).uninstalled, true);
    assert.deepEqual(fs.readdirSync(clean).sort(), ["Game.exe", "changelog.txt"], "BepInEx, doorstop and the font bundle gone; the game's changelog kept");
    assert.equal(unityRuntimeInstalled(clean), false);
    const r = uninstallUnityRuntime(shared);
    assert.equal(r.partial, true);
    assert.ok(fs.existsSync(path.join(shared, "BepInEx", "plugins", "OtherMod", "Other.dll")), "the other mod keeps working");
    assert.ok(fs.existsSync(path.join(shared, "BepInEx", "core", "BepInEx.dll")));
    assert.ok(!fs.existsSync(path.join(shared, "BepInEx", "plugins", "XUnity.AutoTranslator")));
    assert.ok(!fs.existsSync(path.join(shared, "BepInEx", "Translation", "uk", "Text", "_LocaForge.txt")));
  } finally { fs.rmSync(clean, { recursive: true, force: true }); fs.rmSync(shared, { recursive: true, force: true }); }
});

// tools/install_runtime.py in staging mode, no downloads (BepInEx + XUnity are "already in the game")
const t = PY ? test : test.skip;
t("Unity 6 staging: the TMP fallback is the system Arial, no font bundle; an old config with the Unity 6 bundle is corrected", () => {
  const game = tmp("lf-u6-"), stage = tmp("lf-u6s-");
  try {
    put(game, "Game_Data/globalgamemanagers", Buffer.concat([Buffer.alloc(20), Buffer.from("6000.0.23f1\0")]));
    put(game, "BepInEx/core/BepInEx.dll", "b"); put(game, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll", "x");
    const view = path.join(stage, "..", path.basename(stage) + "-view.json");
    fs.writeFileSync(view, JSON.stringify({ source: "en", files: [{ file: "UI", entries: [{ key: "a", source: "Play", target: "Грати" }] }] }));
    const run = () => spawnSync(PY, [path.join(ROOT, "tools", "install_runtime.py"), game, view, "uk", "--no-download", "--stage", stage], { encoding: "utf8" });
    assert.equal(run().status, 0);
    const cfg = fs.readFileSync(path.join(stage, "BepInEx", "config", "AutoTranslatorConfig.ini"), "utf8");
    assert.match(cfg, /^FallbackFontTextMeshPro=Arial$/m);
    assert.match(cfg, /^OverrideFontTextMeshPro=$/m);
    assert.ok(!fs.readdirSync(stage).some((f) => f.startsWith("arialuni")), "no bundle for Unity 6");
    assert.equal(fs.readFileSync(path.join(stage, "BepInEx", "Translation", "uk", "Text", "_LocaForge.txt"), "utf8"), "Play=Грати");
    assert.ok(!fs.existsSync(path.join(game, "BepInEx", "config")), "the game itself is only read");
    // an earlier LocaForge wrote the Unity 6 bundle (no Cyrillic) into the game's config → staged corrected
    fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(stage);
    put(game, "BepInEx/config/AutoTranslatorConfig.ini", "[Behaviour]\nOverrideFontTextMeshPro=arialuni_sdf_u6000\nFallbackFontTextMeshPro=arialuni_sdf_u6000\nMyEdit=1\n");
    assert.equal(run().status, 0);
    const fixed = fs.readFileSync(path.join(stage, "BepInEx", "config", "AutoTranslatorConfig.ini"), "utf8");
    assert.match(fixed, /^FallbackFontTextMeshPro=Arial$/m);
    assert.match(fixed, /^MyEdit=1$/m, "the user's other settings stay");
    fs.unlinkSync(view);
  } finally { fs.rmSync(game, { recursive: true, force: true }); fs.rmSync(stage, { recursive: true, force: true }); }
});

// ── a game that ships its own MonoMod (Haste 1.3): Doorstop's DLL search path override in OUR doorstop config ──
// BepInEx 5.4.23.5's own doorstop_config.ini (Doorstop 4.5.0), shortened: CRLF, the key in [UnityMono], empty.
const DOORSTOP_INI = ["# General options for Unity Doorstop", "[General]", "", "enabled = true", "target_assembly=BepInEx\\core\\BepInEx.Preloader.dll", "",
  "# Options specific to running under Unity Mono runtime", "[UnityMono]", "", "# Overrides default Mono DLL search path", "dll_search_path_override =", "",
  "debug_enabled = false"].join("\r\n");

t("install_runtime.py: the game's own MonoMod found in Managed; our doorstop config gets BepInEx\\core first, nothing else changes", () => {
  const out = py(`import install_runtime as r, tempfile, os
g = tempfile.mkdtemp(); m = os.path.join(g, "Game_Data", "Managed"); os.makedirs(m)
none = r.game_monomod(g)
for n in ("MonoMod.Utils.dll", "MonoMod.RuntimeDetour.dll", "monomod.core.dll", "Mono.Cecil.dll", "UnityEngine.dll"): open(os.path.join(m, n), "w").write("x")
found = r.game_monomod(g)
d = tempfile.mkdtemp(); f = os.path.join(d, "doorstop_config.ini")
open(f, "wb").write(${JSON.stringify(DOORSTOP_INI)}.encode("utf-8"))
first = r.doorstop_override(f); text = open(f, "rb").read().decode("utf-8")
again = r.doorstop_override(f); same = open(f, "rb").read().decode("utf-8") == text
open(f, "wb").write(b"[UnityMono]\\r\\ndll_search_path_override = unstripped_corlib\\r\\n"); kept = r.doorstop_override(f)
open(f, "wb").write(b"[UnityDoorstop]\\r\\nenabled=true\\r\\n"); nokey = r.doorstop_override(f); old = open(f, "rb").read()
open(f, "wb").write(b"\\xef\\xbb\\xbf[UnityMono]\\ndebug_enabled = false\\n"); added = r.doorstop_override(f); bom = open(f, "rb").read()
print(json.dumps([none, found, first, text, again, same, kept, nokey, old.decode(), added, bom.decode("latin1"), r.doorstop_search_path(text),
  r.doorstop_search_path("[General]\\ndll_search_path_override = x\\n"), os.path.exists(os.path.join(d, "missing.ini")) or r.doorstop_override(os.path.join(d, "missing.ini"))]))`);
  const [none, found, first, text, again, same, kept, nokey, old, added, bom, read, wrongSection, missing] = out;
  assert.deepEqual(none, []);
  assert.deepEqual(found, ["MonoMod.RuntimeDetour.dll", "MonoMod.Utils.dll", "monomod.core.dll"], "MonoMod*.dll only, any case");
  assert.equal(first, "written");
  assert.equal(text, DOORSTOP_INI.replace("dll_search_path_override =", "dll_search_path_override = BepInEx\\core"), "one line changed, CRLF kept");
  assert.deepEqual([again, same], ["written", true], "already ours: nothing rewritten");
  assert.equal(kept, "kept", "someone's own search path is left alone");
  assert.deepEqual([nokey, old], ["no-key", "[UnityDoorstop]\r\nenabled=true\r\n"], "not Doorstop 4's file: nothing written");
  assert.equal(added, "written");
  assert.equal(bom, "\xef\xbb\xbf[UnityMono]\ndll_search_path_override = BepInEx\\core\ndebug_enabled = false\n", "the key added under its section, the BOM kept");
  assert.equal(read, "BepInEx\\core");
  assert.equal(doorstopSearchPath(text), "BepInEx\\core", "the JS reader agrees");
  assert.equal(doorstopSearchPath(DOORSTOP_INI), "");
  assert.deepEqual([wrongSection, doorstopSearchPath("[General]\ndll_search_path_override = x\n")], [null, null], "only [UnityMono]'s key");
  assert.equal(missing, "no-file");
});

t("install_runtime.py --stage: our staged BepInEx gets the override only in a game with its own MonoMod; a game's own BepInEx keeps its config", () => {
  const run = (game, stage, view) => {
    const r = spawnSync(PY, ["-X", "utf8", path.join(ROOT, "tools", "install_runtime.py"), game, view, "uk", "--no-download", "--stage", stage], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.split("@@LF_RESULT@@")[1].split("@@LF_END@@")[0]);
  };
  const dirs = [];
  const mk = (p) => { const d = tmp(p); dirs.push(d); return d; };
  try {
    const view = path.join(mk("lf-mm-view-"), "view.json");
    fs.writeFileSync(view, JSON.stringify({ source: "en", files: [{ file: "UI", entries: [{ key: "a", source: "Play", target: "Грати" }] }] }));
    // Haste's layout: MonoMod in Managed; BepInEx's files staged before the script runs (as an offline stager does)
    const haste = mk("lf-mm-game-"), stage = mk("lf-mm-stage-");
    put(haste, "Game_Data/Managed/MonoMod.Utils.dll", "x"); put(haste, "Game_Data/Managed/UnityEngine.dll", "x");
    put(stage, "doorstop_config.ini", DOORSTOP_INI); put(stage, "BepInEx/core/BepInEx.dll", "b");
    const r = run(haste, stage, view);
    assert.deepEqual(r.doorstopOverride, { monomod: ["MonoMod.Utils.dll"], override: "written", value: "BepInEx\\core" });
    assert.equal(doorstopSearchPath(fs.readFileSync(path.join(stage, "doorstop_config.ini"), "utf8")), "BepInEx\\core");
    assert.ok(!fs.existsSync(path.join(haste, "doorstop_config.ini")), "the game itself is only read");
    // a game without its own MonoMod: the staged config byte for byte as BepInEx ships it
    const plain = mk("lf-mm-plain-"), stage2 = mk("lf-mm-stage2-");
    put(plain, "Game_Data/Managed/UnityEngine.dll", "x"); put(stage2, "doorstop_config.ini", DOORSTOP_INI);
    assert.equal(run(plain, stage2, view).doorstopOverride, null);
    assert.equal(fs.readFileSync(path.join(stage2, "doorstop_config.ini"), "utf8"), DOORSTOP_INI);
    // the game keeps a BepInEx of its own (another mod's): its config is not ours — said, not changed
    const mod = mk("lf-mm-mod-"), stage3 = mk("lf-mm-stage3-");
    put(mod, "Game_Data/Managed/MonoMod.Utils.dll", "x"); put(mod, "BepInEx/core/BepInEx.dll", "b"); put(mod, "doorstop_config.ini", DOORSTOP_INI);
    assert.equal(run(mod, stage3, view).doorstopOverride.override, "not-ours");
    assert.ok(!fs.existsSync(path.join(stage3, "doorstop_config.ini")));
    put(mod, "doorstop_config.ini", DOORSTOP_INI.replace("dll_search_path_override =", "dll_search_path_override = BepInEx/core/"));
    assert.equal(run(mod, mk("lf-mm-stage4-"), view).doorstopOverride.override, "game-has", "it set the override itself");
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

// --no-xunity: the separate locale of a system XUnity has no part in (Team Cherry's — src/install/locale.mjs `overlay: false`)
t("install_runtime.py --stage --no-xunity: BepInEx alone — no XUnity, config, translation file or TMP bundle; a player's XUnity config untouched", () => {
  const dirs = [];
  const mk = (p) => { const d = tmp(p); dirs.push(d); return d; };
  const run = (game, stage, view, ...more) => {
    const r = spawnSync(PY, ["-X", "utf8", path.join(ROOT, "tools", "install_runtime.py"), game, view, "uk", "--no-download", "--stage", stage, ...more], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.split("@@LF_RESULT@@")[1].split("@@LF_END@@")[0]);
  };
  try {
    const view = path.join(mk("lf-nx-view-"), "view.json");
    fs.writeFileSync(view, JSON.stringify({ source: "en", files: [{ file: "UI", entries: [{ key: "a", source: "Play", target: "Грати" }] }] }));
    // Unity 2019 (a TMP bundle would be wanted), BepInEx's files staged before the script runs (as an offline stager does)
    const game = mk("lf-nx-game-"), stage = mk("lf-nx-stage-");
    put(game, "Game_Data/globalgamemanagers", Buffer.concat([Buffer.alloc(20), Buffer.from("2019.4.40f1\0")]));
    put(game, "Game_Data/Managed/UnityEngine.dll", "x");
    put(game, "BepInEx/config/AutoTranslatorConfig.ini", "[General]\nLanguage=ru\n");   // a player's own, left as it is
    put(stage, "BepInEx/core/BepInEx.dll", "b"); put(stage, "doorstop_config.ini", DOORSTOP_INI);
    const r = run(game, stage, view, "--no-xunity");
    assert.deepEqual([r.overlay, r.xuat, r.translations, r.tmpFont, r.fontFetch, r.xunityLanguage], [false, false, 0, null, null, undefined]);
    const staged = [];
    const walk = (d, rel = "") => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), q); else staged.push(q); } };
    walk(stage);
    assert.deepEqual(staged.sort(), ["BepInEx/core/BepInEx.dll", "doorstop_config.ini"], "nothing added to BepInEx's own files");
    assert.equal(fs.readFileSync(path.join(stage, "doorstop_config.ini"), "utf8"), DOORSTOP_INI);
    assert.equal(fs.readFileSync(path.join(game, "BepInEx", "config", "AutoTranslatorConfig.ini"), "utf8"), "[General]\nLanguage=ru\n");
    // the package's set (--package): the same, and no TMP bundle for the player's installer to fetch
    const pkg = mk("lf-nx-pkg-");
    put(pkg, "BepInEx/core/BepInEx.dll", "b");
    const p = run(game, pkg, "-", "--package", "--no-xunity");
    assert.deepEqual([p.overlay, p.fontFetch, p.translations], [false, null, 0]);
    assert.ok(!fs.existsSync(path.join(pkg, "BepInEx", "config")) && !fs.existsSync(path.join(pkg, "BepInEx", "Translation")));
    // without the flag, as before: XUnity's config, the translation file, the bundle named for the package
    const p2 = run(game, mk("lf-nx-pkg2-"), view, "--package");
    assert.deepEqual([p2.overlay, p2.translations, p2.fontFetch?.file], [true, 1, "arialuni_sdf_u2019"]);
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

/** install_runtime.py's place in the install: BepInEx's files (its doorstop config with or without the override) + XUnity. */
function monoModStager(override) {
  return async () => {
    const stage = tmp("lf-mm-st-");
    put(stage, "BepInEx/core/BepInEx.dll", "b"); put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "x");
    put(stage, "winhttp.dll", "doorstop"); put(stage, "doorstop_config.ini", override ? DOORSTOP_INI.replace("override =", "override = BepInEx\\core") : DOORSTOP_INI);
    return { stage, result: { bepinex: true, xuat: true, translations: 0, errors: [], doorstopOverride: { monomod: ["MonoMod.Utils.dll"], override: "written", value: "BepInEx\\core" } } };
  };
}

test("the install records the override, reads it back and takes it out; a config that doesn't read back → nothing installed", async () => {
  const game = tmp("lf-mm-inst-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "Game_Data/Managed/MonoMod.Utils.dll", "the game's own");
    const before = snapshot(game);
    const r = await installUnityRuntime(game, "-", "uk", { stageRuntime: monoModStager(true) });
    assert.equal(r.doorstopOverride.override, "written");
    assert.equal(readRecord(game).meta.doorstopOverride, "BepInEx\\core");
    assert.ok(readRecord(game).created.includes("doorstop_config.ini"));
    assert.equal(doorstopSearchPath(fs.readFileSync(path.join(game, "doorstop_config.ini"), "utf8")), "BepInEx\\core");
    uninstallUnityRuntime(game);
    assert.deepEqual(snapshot(game), before, "removal takes our doorstop config with the rest");
    await assert.rejects(installUnityRuntime(game, "-", "uk", { stageRuntime: monoModStager(false) }), /dll_search_path_override reads back as ""/);
    assert.deepEqual(snapshot(game), before, "nothing left in the game");
    assert.equal(readRecord(game), null);
  } finally { fs.rmSync(game, { recursive: true, force: true }); }
});

test("the record keeps what became of the override — another mod's BepInEx left alone too — and the Install tab's status says it (DEF-12)", async () => {
  await loadPlugins();
  const status = (game) => getInstaller("Unity").status({ dataDir: path.join(game, "Game_Data") });
  const game = tmp("lf-mm-st-game-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "Game_Data/Managed/MonoMod.Utils.dll", "the game's own");
    // ours written: the record says so, and the status passes it on (the tab's Workshop note)
    await installUnityRuntime(game, "-", "uk", { stageRuntime: monoModStager(true) });
    assert.equal(readRecord(game).meta.doorstop, "written");
    assert.deepEqual(await status(game), { doorstop: "written" });
    uninstallUnityRuntime(game);
    // another mod's BepInEx without the override: install_runtime.py stages no BepInEx and says "not-ours" — its config
    // stays as it was, the record says why nothing was written, the status passes it on (the tab's warning)
    put(game, "BepInEx/core/BepInEx.dll", "another mod's"); put(game, "doorstop_config.ini", DOORSTOP_INI);
    const before = snapshot(game);
    const notOurs = async () => {
      const stage = tmp("lf-mm-st-");
      put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "x"); put(stage, "BepInEx/Translation/uk/Text/_LocaForge.txt", "Play=Грати");
      return { stage, result: { bepinex: true, xuat: true, translations: 1, errors: [], doorstopOverride: { monomod: ["MonoMod.Utils.dll"], override: "not-ours", value: "BepInEx\\core" } } };
    };
    const r = await installUnityRuntime(game, "-", "uk", { stageRuntime: notOurs });
    assert.equal(r.doorstopOverride.override, "not-ours", "the window reads the install's own result");
    const meta = readRecord(game).meta;
    assert.equal(meta.doorstop, "not-ours");
    assert.equal(meta.doorstopOverride, undefined, "nothing written");
    assert.equal(fs.readFileSync(path.join(game, "doorstop_config.ini"), "utf8"), DOORSTOP_INI, "another mod's config untouched");
    assert.deepEqual(await status(game), { doorstop: "not-ours" });
    uninstallUnityRuntime(game);
    assert.deepEqual(snapshot(game), before);
    // the records of 2026-12-01…04 have only `doorstopOverride` (it was written); a game without its own MonoMod: nothing
    assert.equal(installedDoorstop({ doorstopOverride: "BepInEx\\core" }), "written");
    assert.equal(installedDoorstop({ kind: "unity-runtime" }), null);
    assert.equal(installedDoorstop(undefined), null);
  } finally { fs.rmSync(game, { recursive: true, force: true }); }
});

test("a player package for such a game: the override in files/, the README's Workshop line; the game's MonoMod in the analysis", async () => {
  const game = tmp("lf-mm-pkg-"), out = tmp("lf-mm-pkg-out-"), bad = tmp("lf-mm-pkg-bad-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "UnityPlayer.dll", "MZ"); put(game, "Game_Data/Managed/MonoMod.Utils.dll", "x"); put(game, "Game_Data/Managed/MonoMod.Core.dll", "x");
    const dataDir = path.join(game, "Game_Data");
    const part = await packageUnityRuntime(dataDir, "-", "uk", out, { stageRuntime: monoModStager(true) });
    assert.deepEqual(part.warnings, ["antiCheat", "ownMonoMod"]);
    assert.equal(part.doorstopOverride, "BepInEx\\core");
    assert.equal(doorstopSearchPath(fs.readFileSync(path.join(out, "files", "doorstop_config.ini"), "utf8")), "BepInEx\\core");
    assert.ok(UNITY_PACKAGE_GROUPS.find((g) => g.name === "bepinex").paths.includes("doorstop_config.ini"),
      "a player who keeps their own BepInEx keeps their own doorstop config (the group is skipped whole)");
    assert.match((await packageUnityRuntime(dataDir, "-", "uk", bad, { stageRuntime: monoModStager(false) })).error, /dll_search_path_override/);
    const m = { game: { name: "Haste" }, tool: "LocaForge 0.9.0", install: { files: [{ path: "BepInEx/core/BepInEx.dll" }] },
      translation: { version: "1.0", machine: "none", play: "auto", warnings: part.warnings } };
    assert.match(readme(m), /моди гри зі Steam Workshop можуть не працювати/);
    assert.doesNotMatch(readme({ ...m, translation: { ...m.translation, warnings: ["antiCheat"] } }), /Steam Workshop/);
    // what the Install tab reads: the game's own MonoMod in the Unity analysis (the same rule as install_runtime.py)
    assert.deepEqual(unityClaim(game).unity.ownMonoMod, ["MonoMod.Core.dll", "MonoMod.Utils.dll"]);
    assert.deepEqual(ownMonoMod(dataDir), ["MonoMod.Core.dll", "MonoMod.Utils.dll"]);
    fs.rmSync(path.join(game, "Game_Data", "Managed", "MonoMod.Utils.dll")); fs.rmSync(path.join(game, "Game_Data", "Managed", "MonoMod.Core.dll"));
    assert.equal(unityClaim(game).unity.ownMonoMod, undefined);
  } finally { for (const d of [game, out, bad]) fs.rmSync(d, { recursive: true, force: true }); }
});

// DEF-124: the player's own XUnity config, changed by the install (the [Texture] keys of edited textures) and rewritten
// by XUnity at the game's first start (it adds its every key) — the removal put nothing back and said the game had
// changed it (DEF-44's "(an update?)"), leaving our keys in the player's config.
test("a config the installed mod rewrites as the game runs: its original comes back at the removal, not \"changed by the game\"", async () => {
  const PLAYER = "[General]\nLanguage=uk\nFromLanguage=en\n";
  const ours = PLAYER + "\n[Texture]\nEnableTextureTranslation=True\n", xunity = ours + "\n[Behaviour]\nMaxCharactersPerTranslation=2500\n";
  // through the Unity install: XUnity's config is one of the files it names
  const game = tmp("lf-rw-game-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "Game_Data/Managed/UnityEngine.dll", "x"); put(game, "BepInEx/config/AutoTranslatorConfig.ini", PLAYER);
    const before = snapshot(game);
    const stager = async () => {
      const stage = tmp("lf-rw-st-");
      put(stage, "BepInEx/core/BepInEx.dll", "b"); put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "x"); put(stage, "winhttp.dll", "doorstop");
      put(stage, "BepInEx/config/AutoTranslatorConfig.ini", ours);
      return { stage, result: { bepinex: true, xuat: true, translations: 0, errors: [] } };
    };
    await installUnityRuntime(game, "-", "uk", { stageRuntime: stager });
    assert.deepEqual(readRecord(game).replaced, ["BepInEx/config/AutoTranslatorConfig.ini"]);
    assert.ok(readRecord(game).rewrites.includes("BepInEx/config/AutoTranslatorConfig.ini"));
    put(game, "BepInEx/config/AutoTranslatorConfig.ini", xunity);                // the game started: XUnity rewrote it
    const r = uninstallUnityRuntime(game);
    assert.deepEqual([r.uninstalled, r.changed, r.kept], [true, [], []]);
    assert.deepEqual(snapshot(game), before, "the player's config as it was");
  } finally { fs.rmSync(game, { recursive: true, force: true }); }
  // a file not on that list keeps DEF-44's rule: changed since → left as it is, and said
  const g2 = tmp("lf-rw-g2-"), s2 = tmp("lf-rw-s2-");
  try {
    put(g2, "Game.exe", "MZ"); put(g2, "settings.ini", PLAYER); put(s2, "settings.ini", ours);
    applyTree(g2, s2, { rewrites: ["other.ini"] });
    put(g2, "settings.ini", xunity);
    assert.deepEqual(removeRecorded(g2).changed, ["settings.ini"]);
    assert.equal(fs.readFileSync(path.join(g2, "settings.ini"), "utf8"), xunity);
  } finally { for (const d of [g2, s2]) fs.rmSync(d, { recursive: true, force: true }); }
});

// ── DEF-131..135 (inventory 10b): reversibility corners of applyTree / removeRecorded / the Unity install ──
const stagerOf = (files) => async () => { const s = tmp("lf-st-"); for (const [r, d] of Object.entries(files)) put(s, r, d); return { stage: s, result: { bepinex: true, xuat: true } }; };
const UNITY_FILES = { "BepInEx/core/c.dll": "c", "BepInEx/plugins/XUnity.AutoTranslator/x.dll": "x", "BepInEx/config/AutoTranslatorConfig.ini": "ours", "BepInEx/Translation/uk/Text/_LocaForge.txt": "a=b" };

test("DEF-278: an install that says XUnity is there while the game has only its empty folder is taken out again and refused", async () => {
  const game = tmp("lf-game-");
  try {
    put(game, "Game.exe", "MZ"); fs.mkdirSync(path.join(game, "BepInEx", "plugins", "XUnity.AutoTranslator", "Translators"), { recursive: true });
    const before = snapshot(game);
    const { "BepInEx/plugins/XUnity.AutoTranslator/x.dll": _dll, ...noXunity } = UNITY_FILES;
    await assert.rejects(installUnityRuntime(game, "-", "uk", { stageRuntime: stagerOf(noXunity) }), /XUnity\.AutoTranslator's files are not in the game/);
    assert.deepEqual(snapshot(game), before);
    await installUnityRuntime(game, "-", "uk", { stageRuntime: stagerOf(UNITY_FILES) });
    assert.ok(fs.existsSync(path.join(game, "BepInEx", "plugins", "XUnity.AutoTranslator", "x.dll")));
  } finally { fs.rmSync(game, { recursive: true, force: true }); }
});

test("DEF-131: a read-only game file the install replaces (a player's XUnity config) does not stop it; the removal puts it back read-only", async () => {
  const game = tmp("lf-game-");
  try {
    put(game, "Game.exe", "MZ"); put(game, "BepInEx/core/c.dll", "player's"); put(game, "BepInEx/config/AutoTranslatorConfig.ini", "player ini");
    const ini = path.join(game, "BepInEx", "config", "AutoTranslatorConfig.ini");
    fs.chmodSync(ini, 0o444);
    const before = snapshot(game);
    await installUnityRuntime(game, "-", "uk", { stageRuntime: stagerOf(UNITY_FILES) });
    assert.equal(fs.readFileSync(ini, "utf8"), "ours");
    uninstallUnityRuntime(game);
    assert.deepEqual(snapshot(game), before);
    assert.ok(!(fs.statSync(ini).mode & 0o200), "the player's read-only bit is back");
    assert.ok(!fs.existsSync(path.join(game, RECORD_DIR)));
  } finally { try { fs.chmodSync(path.join(game, "BepInEx", "config", "AutoTranslatorConfig.ini"), 0o666); } catch { /* */ } fs.rmSync(game, { recursive: true, force: true }); }
});

test("DEF-132: a described game's folder we made: a file the game puts there later (an update) is left and listed, the folder stays", () => {
  const game = tmp("lf-game-"), stage = tmp("lf-stage-");
  try {
    put(game, "game.exe", "x"); put(stage, "lang/uk.txt", "OURS");
    applyTree(game, stage, { checkCreated: true });
    put(game, "lang/de.txt", "the game's own");                                   // brought by the game since
    const r = removeRecorded(game);
    assert.deepEqual(r.kept, ["lang/de.txt"]);
    assert.equal(fs.readFileSync(path.join(game, "lang", "de.txt"), "utf8"), "the game's own");
    assert.ok(!fs.existsSync(path.join(game, "lang", "uk.txt")), "ours is gone");
    // the game's update brings the very file we made: it stays too (DEF-40, now inside an owned folder)
    applyTree(game, stage, { checkCreated: true }); fs.rmSync(path.join(game, "lang", "de.txt"));
    put(game, "lang/uk.txt", "GAME'S OFFICIAL UKRAINIAN");
    assert.deepEqual(removeRecorded(game).kept, ["lang/uk.txt"]);
    assert.equal(fs.readFileSync(path.join(game, "lang", "uk.txt"), "utf8"), "GAME'S OFFICIAL UKRAINIAN");
    // untouched: the folder goes when it ends up empty
    fs.rmSync(path.join(game, "lang"), { recursive: true });
    applyTree(game, stage, { checkCreated: true }); removeRecorded(game);
    assert.ok(!fs.existsSync(path.join(game, "lang")));
    assert.deepEqual(Object.keys(snapshot(game)), ["game.exe"]);
  } finally { for (const d of [game, stage]) fs.rmSync(d, { recursive: true, force: true }); }
});

test("DEF-134: another mod's config and scripts inside our BepInEx stay; BepInEx's own config and runtime output go", async () => {
  const game = tmp("lf-game-");
  try {
    put(game, "Game.exe", "MZ");
    await installUnityRuntime(game, "-", "uk", { stageRuntime: stagerOf(UNITY_FILES) });
    put(game, "BepInEx/plugins/Foo/foo.dll", "foo"); put(game, "BepInEx/config/com.foo.cfg", "player settings"); put(game, "BepInEx/scripts/s.cs", "s");
    put(game, "BepInEx/config/BepInEx.cfg", "generated"); put(game, "BepInEx/LogOutput.log", "log"); put(game, "BepInEx/cache/c.dat", "c");
    const r = uninstallUnityRuntime(game);
    assert.deepEqual(r.kept.sort(), ["BepInEx/config/com.foo.cfg", "BepInEx/plugins/Foo/foo.dll", "BepInEx/scripts/s.cs"]);
    assert.deepEqual(Object.keys(snapshot(game)).sort(), ["BepInEx/config/com.foo.cfg", "BepInEx/plugins/Foo/foo.dll", "BepInEx/scripts/s.cs", "Game.exe"]);
  } finally { fs.rmSync(game, { recursive: true, force: true }); }
});

test("DEF-135: a replaced file the game's update deleted is not brought back from the backup; it is reported", () => {
  const game = tmp("lf-game-"), stage = tmp("lf-stage-");
  try {
    put(game, "game.exe", "x"); put(game, "Data/t.txt", "OLD"); put(stage, "Data/t.txt", "NEW");
    applyTree(game, stage);
    fs.rmSync(path.join(game, "Data", "t.txt"));
    const r = removeRecorded(game);
    assert.ok(!fs.existsSync(path.join(game, "Data", "t.txt")), "the old file is not resurrected");
    assert.deepEqual(r.changed, ["Data/t.txt"]);
    assert.deepEqual(r.kept, ["Data/t.txt"]);
    assert.equal(r.restored, 0);
    assert.ok(!fs.existsSync(path.join(game, RECORD_DIR)));
  } finally { for (const d of [game, stage]) fs.rmSync(d, { recursive: true, force: true }); }
});
