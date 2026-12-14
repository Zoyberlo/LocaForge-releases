// scripts/dev/gamecheck.mjs — the dev-only harness for checks in a real game (never shipped). Only its pure parts are
// tested here (scripts/dev/gamecheck-lib.mjs): Unity's app.info → the PlayerPrefs key and LocalLow folder, the SHA-1
// list of a folder and its diff, Valve's KeyValues text, IL2CPP's metadata version, a .NET DLL's members, the run's log
// filter and its screenshot events — plus the CLI's help and the build leaving scripts/ and .claude/ out.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseAppInfo, unityUserData, sha1List, diffLists, topCounts, parseVdf, metadataVersion, wanted, loaderUp, hangHit, unityLibsZip, shotRules, dotnetMembers, runtimeMissing, runtimeEntry } from "../scripts/dev/gamecheck-lib.mjs";
import { isOverlayPath } from "../src/install/unity.mjs";
import { LOCALE_IL2CPP_BUILT } from "../src/install/locale.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-gamecheck-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("app.info: company + product (a BOM, CRLF, spaces), else null", () => {
  assert.deepEqual(parseAppInfo(String.fromCharCode(0xfeff) + "SCREEN JUICE\r\nMorbid Metal\r\n"), { company: "SCREEN JUICE", product: "Morbid Metal" });
  assert.deepEqual(parseAppInfo("Motion Twin\nWindblown"), { company: "Motion Twin", product: "Windblown" });
  assert.equal(parseAppInfo("only one line"), null);
  assert.equal(parseAppInfo(null), null);
  const u = unityUserData({ company: "SCREEN JUICE", product: "Morbid Metal" }, "C:\\Users\\x");
  assert.equal(u.reg, "HKCU\\Software\\SCREEN JUICE\\Morbid Metal");
  assert.equal(u.appdata, path.join("C:\\Users\\x", "AppData", "LocalLow", "SCREEN JUICE", "Morbid Metal"));
});

test("the SHA-1 list: sorted D / F lines; the diff names what is gone and what is new; a missing folder = no lines", () => {
  const d = path.join(tmp, "game");
  fs.mkdirSync(path.join(d, "Game_Data", "Managed"), { recursive: true });
  fs.writeFileSync(path.join(d, "Game.exe"), "abc");
  fs.writeFileSync(path.join(d, "Game_Data", "Managed", "a.dll"), "");
  const base = sha1List(d);
  assert.deepEqual(base.lines, [
    "D Game_Data", "D Game_Data/Managed",
    "F Game.exe\t3\ta9993e364706816aba3e25717850c26c9cd0d89d",
    "F Game_Data/Managed/a.dll\t0\tda39a3ee5e6b4b0d3255bfef95601890afd80709",
  ]);
  assert.equal(base.files, 2); assert.equal(base.dirs, 2); assert.equal(base.bytes, 3);
  assert.equal(diffLists(base.lines, sha1List(d).lines).same, true);
  fs.writeFileSync(path.join(d, "Game.exe"), "abd");                          // changed: in both lists
  fs.mkdirSync(path.join(d, "BepInEx", "core"), { recursive: true });
  fs.writeFileSync(path.join(d, "BepInEx", "core", "x.dll"), "x");
  const diff = diffLists(base.lines, sha1List(d).lines);
  assert.equal(diff.same, false);
  assert.deepEqual(diff.gone, ["F Game.exe\t3\ta9993e364706816aba3e25717850c26c9cd0d89d"]);
  assert.equal(diff.added.length, 4);
  assert.deepEqual(topCounts(diff.added), { BepInEx: 3, "Game.exe": 1 });
  assert.equal(sha1List(d, { skip: (r) => r.startsWith("BepInEx") }).files, 2);
  assert.deepEqual(sha1List(path.join(tmp, "none")).lines, []);
});

test("Valve's KeyValues: nesting, escapes, comments-free text, garbage → {}", () => {
  const vdf = parseVdf(`"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"apps"\n\t\t{\n\t\t\t"1866130"\t\t"17510000000"\n\t\t}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"A:\\\\games\\\\steam"\n\t}\n}\n`);
  assert.equal(vdf.libraryfolders["0"].path, "C:\\Program Files (x86)\\Steam");
  assert.equal(vdf.libraryfolders["0"].apps["1866130"], "17510000000");
  assert.equal(vdf.libraryfolders["1"].path, "A:\\games\\steam");
  const acf = parseVdf(`"AppState"\n{\n\t"appid"\t"1866130"\n\t"name"\t"Say \\"hi\\""\n\t"UserConfig"\n\t{\n\t\t"language"\t"english"\n\t}\n}`);
  assert.equal(acf.AppState.name, 'Say "hi"');
  assert.equal(acf.AppState.UserConfig.language, "english");
  assert.deepEqual(parseVdf(null), {});
  assert.deepEqual(parseVdf("}}}"), {});
});

test("IL2CPP's metadata version from the header; anything else → null", () => {
  const h = Buffer.alloc(8); h.writeUInt32LE(0xFAB11BAF, 0); h.writeUInt32LE(31, 4);
  assert.equal(metadataVersion(h), 31);
  assert.equal(metadataVersion(Buffer.from("MZ......")), null);
  assert.equal(metadataVersion(Buffer.alloc(4)), null);
  assert.equal(metadataVersion(null), null);
});

test("the run's log filter: the --filter regex, and BepInEx's errors always", () => {
  const f = /LocaForge/;
  assert.equal(wanted("[Info   :LocaForge.Locale] Ukrainian selected", f), true);
  assert.equal(wanted("[Error  :  BepInEx] Could not load plugin", f), true);
  assert.equal(wanted("[Fatal  :Il2CppInterop] boom", f), true);
  assert.equal(wanted("[Warning:XUnity.AutoTranslator] Method unstripping failed", f), false);
  assert.equal(wanted("[Message:   BepInEx] Chainloader startup complete", f), false);
  assert.equal(wanted("[Message:InteropManager] Downloading unity base libraries from https://unity.bepinex.dev/libraries/6000.0.83.zip", f), true);
  assert.equal(wanted("[Message:InteropManager] Extracting unity base libraries from A:\\g\\BepInEx\\unity-libs\\6000.0.83.zip", f), false);
});

test("the hang watch: not counted before BepInEx's chainloader (--hang-start), then --hang from the later of the freeze and it", () => {
  assert.equal(loaderUp("[Message:   BepInEx] Chainloader initialized"), true);
  assert.equal(loaderUp("[Info   :   BepInEx] Loading [LocaForge Ukrainian locale 1.0.0]"), true);
  assert.equal(loaderUp("[Message:   BepInEx] Chainloader startup complete"), true);
  assert.equal(loaderUp("[Message:   BepInEx] Chainloader ready"), true);
  assert.equal(loaderUp("[Info   :InteropManager] Generating interop assemblies"), false);
  assert.equal(loaderUp("[Message: Preloader] BepInEx 6.0.0-be.755 - Morbid Metal"), false);
  const t = { hang: 20000, hangStart: 300000 };
  assert.equal(hangHit({ ...t, stuckSince: null, readyAt: null, now: 1e6 }), 0);
  assert.equal(hangHit({ ...t, stuckSince: 0, readyAt: null, now: 299999 }), 0);         // interop generation: waited
  assert.equal(hangHit({ ...t, stuckSince: 0, readyAt: null, now: 300000 }), 300000);
  assert.equal(hangHit({ ...t, stuckSince: 0, readyAt: 15000, now: 34999 }), 0);         // frozen before, counted from the chainloader
  assert.equal(hangHit({ ...t, stuckSince: 0, readyAt: 15000, now: 35000 }), 20000);
  assert.equal(hangHit({ ...t, stuckSince: 50000, readyAt: 15000, now: 70000 }), 20000);
});

test("BepInEx 6's unity-libs zip name for a Unity version", () => {
  assert.equal(unityLibsZip("6000.0.83f1"), "6000.0.83.zip");
  assert.equal(unityLibsZip("2022.3.62f2"), "2022.3.62.zip");
  assert.equal(unityLibsZip("2021.3.5"), "2021.3.5.zip");
  assert.equal(unityLibsZip(null), null);
  assert.equal(unityLibsZip("unknown"), null);
});

test("install --runtime: a BepInEx core of the game's kind; XUnity only when the install uses it (Team Cherry's separate locale doesn't)", () => {
  const has = (list) => (f) => list.includes(f);
  const b5 = ["BepInEx/core/BepInEx.dll"], xu = ["BepInEx/plugins/XUnity.AutoTranslator"];
  assert.equal(runtimeMissing({ has: has([...b5, ...xu]) }), null);
  assert.equal(runtimeMissing({ has: has(b5) }), "no XUnity.AutoTranslator");
  assert.equal(runtimeMissing({ has: has(b5), overlay: false }), null, "logs/gamecheck/_runtime/bepinex5-mono: BepInEx 5 alone");
  assert.equal(runtimeMissing({ has: has(xu), overlay: false }), "no BepInEx 5 core for this Mono game");
  assert.equal(runtimeMissing({ has: has(b5), il2cpp: true, overlay: false }), "no BepInEx 6 IL2CPP core for this IL2CPP game");
  // what of the folder goes into the staging tree: the runtime only; without the overlay none of XUnity's part
  const entry = (rel, o = {}) => runtimeEntry(rel, { overlayPath: isOverlayPath, ...o });
  for (const r of ["", "BepInEx", "BepInEx/core/BepInEx.dll", "winhttp.dll", "doorstop_config.ini", ".doorstop_version", "dotnet"]) assert.equal(entry(r), true, r);
  for (const r of ["SOURCE.txt", "README.md", "icon.png", "manifest.json", "changelog.txt"]) assert.equal(entry(r), false, `${r}: not the runtime`);
  assert.equal(entry("BepInEx/plugins/XUnity.AutoTranslator", { dir: true }), true, "the overlay: XUnity goes in");
  assert.equal(entry("BepInEx/plugins/XUnity.AutoTranslator", { dir: true, overlay: false }), false);
  assert.equal(entry("BepInEx/core/XUnity.Common.dll", { overlay: false }), false);
  assert.equal(entry("BepInEx/plugins", { dir: true, overlay: false }), true, "another plugin's folder is not XUnity's");
  assert.equal(entry("BepInEx/core/BepInEx.dll", { overlay: false }), true);
});

test("screenshot events: '<regex>@<s>' arms once on its first line, due <s> later, fired once", () => {
  const s = shotRules(["Ukrainian selected@8", "located '.+'@0", "no-delay"]);
  assert.deepEqual(s.rules.map((r) => [r.name, r.sec]), [["on1", 8], ["on2", 0], ["on3", 0]]);
  assert.deepEqual(s.due(1000), []);
  s.see("[Info:LocaForge.Locale] Ukrainian selected", 1000);
  s.see("[Info:LocaForge.Locale] located 'UI/Play'", 1500);
  assert.deepEqual(s.due(1500), ["on2-0s"]);
  s.see("[Info:LocaForge.Locale] Ukrainian selected", 5000);                  // a second line doesn't re-arm
  assert.deepEqual(s.due(8999), []);
  assert.deepEqual(s.due(9000), ["on1-8s"]);
  assert.deepEqual(s.due(60000), []);
  s.see("no-delay here", 61000);
  assert.deepEqual(s.due(61000), ["on3-0s"]);
});

test("a .NET DLL's types and members (the built IL2CPP plugin when it is here); not a .NET DLL → []", { skip: !fs.existsSync(LOCALE_IL2CPP_BUILT) && "the IL2CPP plugin isn't built here" }, () => {
  const b = fs.readFileSync(LOCALE_IL2CPP_BUILT);
  const whole = dotnetMembers(b, /UlAdapter$/);
  assert.ok(whole.length >= 1, "the UL adapter type is found");
  assert.ok(whole[0].methods.length > 0, "a whole-type match lists its members");
  const some = dotnetMembers(b, /^Load$/);
  assert.ok(some.every((t) => [...t.fields, ...t.methods].every((n) => n === "Load")), "a member match lists only the matching members");
  assert.deepEqual(dotnetMembers(Buffer.alloc(1024), /x/), []);
  assert.deepEqual(dotnetMembers(Buffer.from("MZ"), /x/), []);
});

test("the CLI: an overview without a command, --help per command, never Russian", () => {
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "dev", "gamecheck.mjs"), ...a], { encoding: "utf8" });
  const top = run();
  for (const c of ["baseline", "verify", "restore", "install", "remove", "extract-en", "run", "shot", "scan", "members"]) assert.match(top.stdout, new RegExp(`^  ${c} `, "m"));
  assert.match(run("run", "--help").stdout, /ONLY with the author's explicit OK/);
  assert.match(run("install", "--help").stdout, /--runtime/);
  const ru = run("install", tmp, "--target", "ru-RU", "--runtime", tmp);
  assert.equal(ru.status, 1);
  assert.match(ru.stdout, /never Russian/);
});

test("the build ships neither scripts/ nor .claude/ (gamecheck is dev-only)", () => {
  const ps = fs.readFileSync(path.join(ROOT, "scripts", "build.ps1"), "utf8");
  const list = ps.match(/foreach \(\$item in @\(([^)]*)\)\)/)[1];
  assert.match(list, /"src"/);
  assert.doesNotMatch(list, /"scripts"|"\.claude"/);
});
