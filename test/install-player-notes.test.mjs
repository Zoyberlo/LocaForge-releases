// The player's installer (tools/lfsetup.exe) tells the player when it leaves the separate locale's plugin out (DEF-14):
// a group of package.json skipped because its `skipIfPresent` marker is in the game says its `skipNote` — once, and
// only when the package has files in it. Hand-made packages (package.json + files/) on stand-in game folders; the exe is
// the one the repo builds (src/package/installer.mjs). Windows with the .NET Framework only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { findCsc } from "../src/unreal/csc.mjs";
import { setupExe } from "../src/package/installer.mjs";
import { UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP, UNITY_LOCALE_GROUP_IL2CPP, KEEP_IF_FOREIGN, XUNITY_CORE } from "../src/install/unity.mjs";
import { LOCALE_DLL, LOCALE_CONFIG, LOCALE_IL2CPP_DLL } from "../src/install/locale.mjs";

const canBuildInstaller = process.platform === "win32" && !!findCsc();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, data) => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const has = (root, rel) => fs.existsSync(path.join(root, ...rel.split("/")));
function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), rel = path.relative(base, p).split(path.sep).join("/");
    if (e.isDirectory()) { out[rel + "/"] = ""; snapshot(p, base, out); } else out[rel] = fs.readFileSync(p).toString("hex");
  }
  return out;
}

const TRANSLATION = "BepInEx/Translation/uk/Text/_LocaForge.txt";
/** A package for a Unity game: the overlay's files + (`plugin`) the separate locale's, with the package's groups. */
function makePackage(groups, plugin) {
  const dir = tmp("lf-notes-pkg-");
  fs.copyFileSync(setupExe(), path.join(dir, "setup.exe"));
  const files = { "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll": "xunity", [TRANSLATION]: "Play=Грати",
    ...(plugin ? { [plugin]: "MZ our plugin", [LOCALE_CONFIG]: "[General]" } : {}) };
  for (const [rel, data] of Object.entries(files)) put(dir, `files/${rel}`, data);
  const list = Object.entries(files).map(([rel, data]) => ({ path: rel, size: Buffer.byteLength(data), sha1: crypto.createHash("sha1").update(data).digest("hex") }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    format: "locaforge-package", version: 1, id: "notes-uk", game: { name: "Notes Test", appid: "", check: ["Game_Data"] },
    translation: { language: "uk", version: "1.0", play: "auto" },
    install: { files: list, patches: [], groups, keepIfForeign: KEEP_IF_FOREIGN, fetch: [] } }));
  return dir;
}
/** /S install into `game` → its stdout; the game folder is checked to come back as it was on removal. */
function install(pkg, game) {
  const exe = path.join(pkg, "setup.exe"), before = snapshot(game);
  const r = spawnSync(exe, ["/S", `/DIR=${game}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout, before, remove() { assert.equal(spawnSync(exe, ["/S", "/uninstall", `/DIR=${game}`]).status, 0); assert.deepEqual(snapshot(game), before); } };
}
const game = (extra = {}) => { const g = tmp("lf-notes-game-"); put(g, "Game_Data/Managed/UnityEngine.dll", "x"); for (const [rel, d] of Object.entries(extra)) put(g, rel, d); return g; };
const count = (s, sub) => s.split(sub).length - 1;
// the window shows the note's Ukrainian; /S's stdout is in the console's code page, so its ASCII part is what is matched
const said = (out) => count(out, "LocaForge.Locale");

(canBuildInstaller ? test : test.skip)("Mono: a player's BepInEx 6 leaves the plugin out, and the installer says why — once", () => {
  assert.ok(UNITY_LOCALE_GROUP.skipNote.includes("LocaForge.Locale") && /BepInEx 6/.test(UNITY_LOCALE_GROUP.skipNote));
  const pkg = makePackage([...UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP], LOCALE_DLL), dirs = [pkg];
  try {
    const b6 = game({ "BepInEx/core/BepInEx.Core.dll": "bepinex 6" }); dirs.push(b6);
    const a = install(pkg, b6);
    assert.equal(said(a.out), 1, `the note, once (two files of the group were left out):\n${a.out}`);
    assert.match(a.out, /BepInEx 6/);
    assert.ok(!has(b6, LOCALE_DLL) && !has(b6, LOCALE_CONFIG), "the plugin left out");
    assert.ok(has(b6, TRANSLATION), "the overlay's translation goes in");
    a.remove();
    // no BepInEx 6: the plugin goes in, nothing is said
    const plain = game(); dirs.push(plain);
    const b = install(pkg, plain);
    assert.equal(said(b.out), 0, b.out);
    assert.ok(has(plain, LOCALE_DLL));
    b.remove();
    // a package without the plugin's files: its group is skipped silently (nothing of it was left out)
    const bare = makePackage([...UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP], null); dirs.push(bare);
    const b62 = game({ "BepInEx/core/BepInEx.Core.dll": "bepinex 6" }); dirs.push(b62);
    const c = install(bare, b62);
    assert.equal(said(c.out), 0, c.out);
    c.remove();
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

(canBuildInstaller ? test : test.skip)("IL2CPP: a BepInEx 6 from before Il2CppInterop leaves the prebuilt plugin out, and the installer says why", () => {
  assert.ok(UNITY_LOCALE_GROUP_IL2CPP.skipNote.includes("Il2CppInterop"));
  const pkg = makePackage([...UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP_IL2CPP], LOCALE_IL2CPP_DLL), dirs = [pkg];
  try {
    const old = game({ "BepInEx/core/BepInEx.IL2CPP.dll": "be.500", "GameAssembly.dll": "MZ" }); dirs.push(old);
    const a = install(pkg, old);
    assert.equal(said(a.out), 1, a.out);
    assert.match(a.out, /Il2CppInterop/);
    assert.ok(!has(old, LOCALE_IL2CPP_DLL));
    a.remove();
    // a newer BepInEx 6 (Il2CppInterop): kept, and it loads our plugin — nothing to say
    const newer = game({ "BepInEx/core/BepInEx.Core.dll": "be.755", "BepInEx/core/BepInEx.Unity.IL2CPP.dll": "be.755", "GameAssembly.dll": "MZ" }); dirs.push(newer);
    const b = install(pkg, newer);
    assert.equal(said(b.out), 0, b.out);
    assert.ok(has(newer, LOCALE_IL2CPP_DLL));
    b.remove();
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

(canBuildInstaller ? test : test.skip)("a player's update: the empty folder XUnity left behind isn't taken for XUnity; a real one is left alone (DEF-278)", () => {
  const pkg = makePackage(UNITY_PACKAGE_GROUPS, null), dirs = [pkg], ours = "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll";
  try {
    const left = game(); dirs.push(left);
    fs.mkdirSync(path.join(left, "BepInEx", "plugins", "XUnity.AutoTranslator", "Translators"), { recursive: true });
    const a = install(pkg, left);
    assert.ok(has(left, ours), "XUnity goes in");
    a.remove();
    const real = game({ [XUNITY_CORE]: "the player's" }); dirs.push(real);
    const b = install(pkg, real);
    assert.ok(!has(real, ours), "the player's own XUnity is kept as it is");
    b.remove();
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});
