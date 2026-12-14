// The separate locale (roadmap U3, src/install/locale.mjs): the data file our plugin reads, which lines go in, the csc
// command for both .NET profiles, which games can have it, and the install record carrying the plugin's files — with a
// stand-in compiler and placeholder DLLs (no game's DLLs in the tests; the real compile is checked on real games).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  escapeField, unescapeField, localeDataText, parseLocaleData, localeGroups, localeLines, managedProfile, localeCompileArgs,
  separateLocaleEligibility, stageLocalePlugin, readBackLocale, LOCALE_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG, UKRAINIAN,
  dotnetTypeNames, localeSystems, askedAssemblies, compileLocalePlugin, LOCALE_SOURCE, LOCALE_DIR,
  LOCALE_SYSTEMS, localeOverlay, localeNeedsOverlay, localeConfigText, rspLine, CMD_ONLY,
} from "../src/install/locale.mjs";
import { pseudoView } from "../src/install/pseudo.mjs";
import { installUnityRuntime, uninstallUnityRuntime, packageUnityRuntime, UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP,
  UNITY_LOCALE_GROUP_ALONE, isOverlayPath, liveUpdateUnity } from "../src/install/unity.mjs";
import { readRecord } from "../src/install/record.mjs";
import * as store from "../src/translate/store.mjs";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { buildPackage, readme } from "../src/package/build.mjs";
import { readZip } from "../src/package/zip.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { listenLoopback } from "../src/server/port.mjs";
const readSrc = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");   // a CRLF checkout reads as LF (DEF-246)

const temps = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const put = (dir, rel, data = "") => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out[path.relative(base, p).split(path.sep).join("/") + "/"] = "dir"; snapshot(p, base, out); }
    else out[path.relative(base, p).split(path.sep).join("/")] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
  }
  return out;
}

/** A mscorlib.dll stand-in: only the CLI metadata root ("BSJB", the version string at +16) that managedProfile reads. */
function mscorlib(version) {
  const v = Buffer.alloc(12); v.write(version, "latin1");
  const head = Buffer.alloc(16); head.write("BSJB", 0, "latin1"); head.writeUInt32LE(12, 12);
  return Buffer.concat([Buffer.alloc(300, 1), head, v, Buffer.alloc(64)]);
}

/** A minimal .NET assembly: a PE file whose CLI metadata holds a Module row and a TypeDef row per "Namespace.Name" —
 *  what dotnetTypeNames reads (the real readers are checked against the games' own DLLs). */
function fakeAssembly(types) {
  const strs = [0]; const at = {};
  const str = (s) => { if (!(s in at)) { at[s] = strs.length; strs.push(...Buffer.from(s, "utf8"), 0); } return at[s]; };
  const defs = ["<Module>", ...types].map((t) => { const i = t.lastIndexOf("."); return { ns: i > 0 ? str(t.slice(0, i)) : 0, name: str(i > 0 ? t.slice(i + 1) : t) }; });
  str("Fake.dll");
  const tbl = Buffer.alloc(24 + 8 + 10 + defs.length * 14);
  tbl[4] = 2; tbl.writeBigUInt64LE(0b101n, 8);                           // tables present: Module (0), TypeDef (2)
  tbl.writeUInt32LE(1, 24); tbl.writeUInt32LE(defs.length, 28);
  tbl.writeUInt16LE(at["Fake.dll"], 32 + 2);                             // Module: Generation, Name, 3 GUIDs
  defs.forEach((d, i) => { const o = 42 + i * 14; tbl.writeUInt16LE(d.name, o + 4); tbl.writeUInt16LE(d.ns, o + 6); });
  const strings = Buffer.from(strs.concat(Array((4 - (strs.length % 4)) % 4).fill(0)));
  const md = Buffer.alloc(32 + 12 + 20); md.write("BSJB", 0, "latin1"); md.writeUInt32LE(12, 12); md.write("v4.0.30319", 16, "latin1");
  md.writeUInt16LE(2, 30);
  const tOff = md.length, sOff = tOff + tbl.length;
  md.writeUInt32LE(tOff, 32); md.writeUInt32LE(tbl.length, 36); md.write("#~", 40, "latin1");
  md.writeUInt32LE(sOff, 44); md.writeUInt32LE(strings.length, 48); md.write("#Strings", 52, "latin1");
  const cli = Buffer.alloc(72); cli.writeUInt32LE(72, 0); cli.writeUInt32LE(0x2000 + 72, 8);
  const body = Buffer.concat([cli, md, tbl, strings]);
  const head = Buffer.alloc(0x200); head.write("MZ", 0, "latin1"); head.writeUInt32LE(0x80, 0x3c); head.write("PE\0\0", 0x80, "latin1");
  head.writeUInt16LE(1, 0x86); head.writeUInt16LE(224, 0x94); head.writeUInt16LE(0x10b, 0x98);
  head.writeUInt32LE(0x2000, 0x98 + 208); head.writeUInt32LE(72, 0x98 + 212);                  // the CLI header's directory
  const sec = 0x98 + 224; head.write(".text", sec, "latin1");
  head.writeUInt32LE(body.length, sec + 8); head.writeUInt32LE(0x2000, sec + 12); head.writeUInt32LE(body.length, sec + 16); head.writeUInt32LE(0x200, sec + 20);
  return Buffer.concat([head, body]);
}

const I2_NEW = ["I2.Loc.LocalizationManager", "I2.Loc.LanguageSourceData", "I2.Loc.LanguageSource", "I2.Loc.TermData"];
const I2_OLD = ["I2.Loc.LocalizationManager", "I2.Loc.LanguageSource", "I2.Loc.TermData"];

/** A Unity Mono game folder with placeholder DLLs (empty files named like the game's), Unity Localization in it — or
 *  `dlls` = {name: [types]}: game DLLs defining those types (I2 in Assembly-CSharp, Dialogue System in its own DLLs). */
function monoGame({ ul = true, profile = "4", dlls = {} } = {}) {
  const game = tmp("lf-u3-game-");
  put(game, "Game.exe", "MZ"); put(game, "readme.txt", "the game's readme");
  const m = "Game_Data/Managed/";
  put(game, m + "mscorlib.dll", mscorlib(profile === "2" ? "v2.0.50727" : "v4.0.30319"));
  for (const n of ["UnityEngine.dll", "UnityEngine.CoreModule.dll", "System.dll", "System.Core.dll", ...(profile === "2" ? [] : ["netstandard.dll"]),
    ...(ul ? ["Unity.Localization.dll", "Unity.ResourceManager.dll", "Unity.Addressables.dll"] : [])]) put(game, m + n, "placeholder");
  for (const [n, types] of Object.entries(dlls)) put(game, m + n, fakeAssembly(types));
  return { game, dataDir: path.join(game, "Game_Data"), managed: path.join(game, "Game_Data", "Managed") };
}

/** A stand-in for csc, run through node: checks the define, writes a PE-looking DLL at /out: — or fails like csc;
 *  `needs` = an assembly it asks for (CS0012) until it is referenced. */
function fakeCsc({ fail = false, define = "LF_UL", needs = null } = {}) {
  const f = path.join(tmp("lf-u3-csc-"), "csc.mjs");
  fs.writeFileSync(f, [
    "import fs from 'node:fs';",
    "const raw = process.argv.slice(2);",
    "const args = raw.flatMap((a) => a.startsWith('@') ? fs.readFileSync(a.slice(1), 'utf8').replace(/^\\uFEFF/, '').split(/\\r?\\n/).filter(Boolean).map((l) => l.replace(/^(\\/\\w+:)?\"(.*)\"$/, '$1$2')) : [a]);",
    fail ? "console.log('LocaForgeLocale.cs(1,1): error CS0246: The type or namespace name could not be found'); process.exit(1);" : "",
    `if (!args.some((a) => a === '/define:${define}')) { console.log('no ${define}'); process.exit(2); }`,
    needs ? `if (!args.some((a) => a.startsWith('/reference:') && a.endsWith('${needs}.dll'))) { console.log("x.cs(1,1): error CS0012: The type 'T' is defined in an assembly that is not referenced. You must add a reference to assembly '${needs}, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null'."); process.exit(1); }` : "",
    "const out = args.find((a) => a.startsWith('/out:')).slice(5);",
    "fs.writeFileSync(out, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126)]));",
  ].join("\n"));
  return [process.execPath, f];
}

const view = (over = {}) => ({
  source: "en", locales: ["en", "de", "ru"],
  files: [
    { file: "GUI", system: "ul", entries: [{ key: "244777480192", source: "Open", target: "Відкрити" }, { key: "-5", source: "Close", target: "" }] },
    { file: "Dialogue_Baker", system: "ul", entries: [{ key: "4559915100446720", source: "Oh!\nHello\tthere.", target: "Ой!\nПривіт\tтобі." }] },
    { file: "UI text", entries: [{ key: "txt_0123456789ab", source: "Play", target: "Грати" }] },
  ],
  ...over,
});

// What Luma Island's first launches taught (2026-12-01): the game destroys BepInEx's manager object right after the
// start, so the plugin's per-frame work must live on an object of its own; and a hang inside the language switch must
// leave its last step in the log. The C# can't run here (Unity) — its source is held to both.
test("the plugin's source: its frame on a hidden object of its own, its risky steps said before they happen", () => {
  const cs = readSrc(LOCALE_SOURCE);
  assert.match(cs, /class Driver : MonoBehaviour/, "a driver component of its own");
  assert.match(cs, /hideFlags = HideFlags\.HideAndDontSave;[\s\S]{0,80}DontDestroyOnLoad\(go\);[\s\S]{0,80}AddComponent<Driver>\(\)/, "on a hidden object kept across scenes");
  assert.match(cs, /void Update\(\) \{ if \(!driven\) Frame\(\); \}/, "the plugin's own Update only when there is no driver");
  // Luma Island, the second check (2026-12-03): the manager object destroyed, Unity's == says the plugin is null — a
  // driver that asked "Host != null" never called it once. The plugin is looked at as a plain C# reference.
  const driver = cs.slice(cs.indexOf("internal sealed class Driver"), cs.indexOf("internal sealed class LocaleData"));
  assert.match(driver, /void Update\(\) \{ if \(!ReferenceEquals\(Host, null\)\) Host\.Frame\(\); \}/, "the driver calls the plugin whatever Unity says of its component");
  assert.ok(!/Host\s*[!=]=\s*null/.test(driver), "no Unity == / != on the plugin in the driver");
  const step = cs.slice(cs.indexOf("void Step()"), cs.indexOf("bool CanSwitch("));
  assert.ok(step.indexOf("selecting Ukrainian (") > -1 && step.indexOf("selecting Ukrainian (") < step.indexOf("SelectSafe(Uk)"), "the switch is said before it is made");
  // Haste, the second check (2026-12-03): a switch at frame 1, inside the game's own async scene load, hung the game.
  // Every switch of the plugin's (Ukrainian selected or put back, the hotkey) waits until no scene is loading.
  assert.ok(step.indexOf('CanSwitch("selecting Ukrainian")') > -1 && step.indexOf('CanSwitch("selecting Ukrainian")') < step.indexOf("SelectSafe(Uk)"), "Ukrainian is selected only when no scene is loading");
  assert.match(step, /if \(toggleWanted && CanSwitch\("the hotkey"\)\) \{ toggleWanted = false; Toggle\(\); \}/, "the hotkey's switch waits too");
  assert.equal((step.match(/Toggle\(\)/g) || []).length, 1, "Toggle is called from one place only");
  const loading = cs.slice(cs.indexOf("static string LoadingScene()"), cs.indexOf("void NoteInput()"));
  assert.match(loading, /SceneManager\.sceneCount[\s\S]*GetSceneAt\(i\)[\s\S]*if \(!s\.isLoaded\)/, "a scene in the list that isn't loaded yet = a load in progress");
  assert.ok(![...cs].some((c) => c.charCodeAt(0) > 127), "the source stays ASCII (csc reads it in any codepage)");
});

// The start rule (StartRule, shared by both plugins): Morbid Metal re-applied its saved language ~21 s after the
// plugin's switch, outside the 15 s window (the IL2CPP check, 2026-12-03). Input is not judged (the player's own press
// leaving the warning screen came 2.5–3 s before the re-apply in the second check; the author dropped that condition) —
// LastInput only words it for the log. The class is pure C#: compiled here with the .NET Framework csc and run.
test("the start rule: the first change back to the start language, ≤ 90 s, once per start, input not judged (compiled + run)", { skip: !findCsc() && "no .NET Framework csc here" }, () => {
  const cs = readSrc(LOCALE_SOURCE);
  const at = cs.indexOf("    internal sealed class StartRule");
  const cls = cs.slice(at, cs.indexOf("\n    }\n", at) + 7);
  assert.ok(cls.length > 1500 && !/UnityEngine|Plugin\./.test(cls), "the rule needs no Unity and no plugin");
  const main = `using System; using System.Globalization;
namespace T {
${cls}
  static class P {
    static void Say(string name, bool r, string note) { Console.WriteLine(name + "|" + r + "|" + (note ?? "-")); }
    static void Main() {
      string n; StartRule s;
      s = new StartRule(0f); s.Switched("en"); s.Switched("de");
      Say("morbid", s.Judge("en", 31f, true, out n), n); Say("again", s.Judge("en", 40f, true, out n), n);
      s = new StartRule(9f); s.Switched("EN"); Say("pressed", s.Judge("EN", 38f, true, out n), n); Say("player-next", s.Judge("EN", 60f, true, out n), n);
      s = new StartRule(0f); s.Switched("en"); Say("edge90", s.Judge("en", 90f, true, out n), n);
      s = new StartRule(0f); s.Switched("en"); Say("late", s.Judge("en", 95f, true, out n), n);
      s = new StartRule(0f); Say("unarmed", s.Judge("en", 20f, true, out n), n);
      s = new StartRule(0f); s.Switched(null); s.Switched(""); Say("no-start", s.Judge("en", 20f, true, out n), n);
      s = new StartRule(0f); s.Switched("en"); Say("other", s.Judge("fr", 20f, true, out n), n); Say("then-en", s.Judge("EN", 25f, true, out n), n);
      s = new StartRule(0f); s.Switched("en"); Say("not-uk", s.Judge("en", 20f, false, out n), n);
      s = new StartRule(0f); s.Switched("en"); s.Answered("fr"); Say("answered-other", s.Judge("en", 20f, true, out n), n);
      Console.WriteLine("input|" + StartRule.LastInput(null, -100f, 30f) + "|" + StartRule.LastInput("a key", 35.5f, 38f) + "|" + StartRule.LastInput("a gamepad button", 0f, 12.34f) + "|" + StartRule.LastInput("a click", 5f, 5f));
      s = new StartRule(0f); s.Switched("en"); s.Answered("en"); Say("answered", s.Judge("en", 20f, true, out n), n);
      Console.WriteLine("from|" + s.From + "|" + s.Armed);
    }
  }
}`;
  const dir = tmp("lf-startrule-");
  fs.writeFileSync(path.join(dir, "t.cs"), main);
  const c = spawnSync(findCsc(), ["/nologo", "/target:exe", `/out:${path.join(dir, "t.exe")}`, path.join(dir, "t.cs")], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stdout);
  const out = spawnSync(path.join(dir, "t.exe"), [], { encoding: "utf8" }).stdout.trim().split(/\r?\n/);
  assert.deepEqual(out, [
    "morbid|True|the start rule: the first change back to 'en', 31 s after the start",
    "again|False|-",                                                       // once per start: every later change is the player's
    "pressed|True|the start rule: the first change back to 'EN', 29 s after the start",   // Morbid's 2nd check: a press 2.5 s before
    "player-next|False|-",                                                 // the player picks it again: it stays
    "edge90|True|the start rule: the first change back to 'en', 90 s after the start",
    "late|False|the start rule: 95 s after the start, later than 90 s",
    "unarmed|False|-",                                                     // the plugin never selected Ukrainian itself this start
    "no-start|False|-",
    "other|False|-",                                                       // not back to the start language: not the rule's
    "then-en|True|the start rule: the first change back to 'en', 25 s after the start",
    "not-uk|False|the start rule: the remembered choice isn't Ukrainian",
    "answered-other|True|the start rule: the first change back to 'en', 20 s after the start",
    "input|no key, click or gamepad button seen since the start|the last input: a key, 2.5 s before|the last input: a gamepad button, 12.3 s before|the last input: a click, 0.0 s before",
    "answered|False|-",                                                    // the restore window answered the first change back
    "from|en|False",
  ]);
});

test("the start rule's wiring, both plugins: armed by the first own switch, the window first, then the rule; the last input logged", () => {
  const il2 = path.join(path.dirname(LOCALE_SOURCE), "il2cpp", "LocaForgeLocale.IL2CPP.cs");
  for (const file of [LOCALE_SOURCE, il2]) {
    const cs = readSrc(file), name = path.basename(file);
    const step = cs.slice(cs.indexOf("void Step()"), cs.indexOf("bool CanSwitch("));
    assert.match(step, /if \(SelectSafe\(Uk\)\)\s*\{[\s\S]*?startRule\.Switched\(cur\);/, `${name}: the plugin's own switch arms the rule with the game's language then`);
    const on = cs.slice(cs.indexOf("internal void OnChanged(string code)"), cs.indexOf("void PutBack("));
    const win = on.indexOf("now < windowUntil"), answered = on.indexOf("startRule.Answered(code)"), judge = on.indexOf("startRule.Judge(code, now, RememberedUk, out note)");
    assert.ok(win > -1 && answered > win && judge > answered, `${name}: the restore window first (it spends the rule), then the start rule`);
    assert.match(on, /the restore window: within/, `${name}: the log says the window fired`);
    const ruleAt = cs.indexOf("    internal sealed class StartRule"), rule = cs.slice(ruleAt, cs.indexOf("\n    }\n", ruleAt));
    assert.ok(ruleAt > -1 && !/startRule\.Judge\([^)]*lastInput/.test(on) && !/Grace|lastInput/.test(rule), `${name}: the start rule doesn't judge input`);
    assert.match(on, /string input = StartRule\.LastInput\(lastKind, lastInput, now\);/, `${name}: the last input is worded once per change`);
    assert.match(on, /just before; " \+ input \+ "\) - Ukrainian put back"/, `${name}: the window's log says the last input`);
    assert.match(on, /again \(its own saved language - " \+ note \+ "; " \+ input \+ "\) - Ukrainian put back, once this start/, `${name}: the log says the start rule fired, and the last input`);
    assert.match(on, /the player chose '" \+ code \+ "' - remembered \(" \+ \(note != null \? note \+ "; " : ""\) \+ input \+ "\)"/, `${name}: a change the rule declined says why, and the last input`);
    assert.equal((on.match(/PutBack\(code, /g) || []).length, 2, `${name}: both rules put back through PutBack`);
    assert.match(cs.slice(cs.indexOf("void PutBack(")), /^\s*void PutBack\(string code, string reason\)\s*\{\s*if \(!IsRussian\(code\)\) \{ state\.Previous = code;[^\n]*\n\s*wantUk = true; why = reason;/m, `${name}: put back = wantUk (Step's CanSwitch: never in a scene load), never Russian as the way back`);
    assert.match(cs, /startRule = new StartRule\((Time\.realtimeSinceStartup|Now)\);/, `${name}: the rule's clock starts with the plugin`);
    assert.match(cs, /"dpad\.up", "dpad\.down", "dpad\.left", "dpad\.right"/, `${name}: a gamepad's buttons and d-pad count as input`);
    assert.ok(![...cs].some((c) => c.charCodeAt(0) > 127), `${name} stays ASCII`);
  }
  const mono = readSrc(LOCALE_SOURCE);
  const note = mono.slice(mono.indexOf("void NoteInput()"), mono.indexOf("internal void OnChanged("));
  assert.match(note, /kind = "a click";\s*else if \(input\.anyKeyDown\) kind = "a key";/, "Mono: UnityInput's clicks first (anyKeyDown counts them too), then keys");
  assert.match(note, /if \(Pad\.AnyPressed\(\) && kind != "a click"\) kind = "a gamepad button";/, "Mono: a pad's button");
  assert.match(note, /if \(kind != null\) \{ lastInput = Time\.realtimeSinceStartup; lastKind = kind; \}/, "Mono: when and what");
  const il = readSrc(il2);
  assert.match(il, /public static string AnyPressed\(\)\s*\{\s*string k = KeyOrClick\(\);\s*return PadPressed\(\) && k != "a click" \? "a gamepad button" : k;/, "IL2CPP: keys and clicks, or a pad - by kind");
  assert.match(il.slice(il.indexOf("void NoteInput()")), /^void NoteInput\(\)\s*\{\s*string kind = GameInput\.AnyPressed\(\);\s*if \(kind != null\) \{ lastInput = Now; lastKind = kind; \}/, "IL2CPP: when and what");
});

// LocaForge never works with Russian (decisions.md): Haste's saved language was "ru" — the plugin's way back from
// Ukrainian must be English then, and nothing in it may select Russian. Held to the source (the C# can't run here).
test("the plugin's source: never Russian — no way back to it, every selection guarded, Previous never set to it", () => {
  const cs = readSrc(LOCALE_SOURCE);
  const plugin = cs.slice(cs.indexOf("public class Plugin : BaseUnityPlugin"), cs.indexOf("internal sealed class Driver"));
  const body = (name) => { const i = plugin.indexOf(name); assert.ok(i > -1, name); return plugin.slice(i, plugin.indexOf("\n        }", i)); };
  const isRu = body("internal static bool IsRussian(string s)");
  for (const c of ['"ru"', '"rus"', '"russian"']) assert.ok(isRu.includes(c), `IsRussian knows ${c}`);
  const stem = [0x440, 0x443, 0x441, 0x441, 0x43a].map((c) => "\\u0" + c.toString(16)).join("");   // the native name, escaped in the ASCII source
  assert.ok(isRu.includes(`b.StartsWith("${stem}"`), "IsRussian knows the native name (DEF-50, as russian.mjs)");
  assert.match(isRu, /Base\(s\)/, "ru-RU, ru_RU, \"Russian (Russia)\" by their base");
  assert.match(body("bool SelectSafe(string code)"), /if \(IsRussian\(code\)\)[^\n]*return false;[\s\S]*primary\.Select\(code\)/, "the one place that selects refuses Russian");
  assert.equal(plugin.split("primary.Select(").length - 1, 1, "every selection goes through SelectSafe");
  const back = body("string Back()");
  assert.match(back, /!IsRussian\(p\) && primary\.Has\(p\)/, "the language before Ukrainian only when it isn't Russian");
  assert.match(back, /primary\.SourceCode;[\s\S]*!IsRussian\(s\)/, "else the source (English), never Russian");
  assert.match(body("void Toggle()"), /if \(Same\(cur, Uk\)\) to = Back\(\);/, "the hotkey goes back through Back");
  for (const line of plugin.split("\n").filter((l) => /state\.Previous = /.test(l))) assert.match(line, /if \(!IsRussian\((code|cur)\)\)[^;]*state\.Previous = (code|cur)/, line.trim());
});

// The hotkey is the LEFT Alt + L (the author's call, 2026-12-01): on Windows AltGr is Ctrl+Alt, and Luma Island's Ctrl+L
// is its bug reporter. Every place that tells the player the key says so.
test("every place that names the hotkey says the left Alt", async () => {
  const { readme } = await import("../src/package/build.mjs");
  const read = (rel) => fs.readFileSync(path.join(path.dirname(LOCALE_SOURCE), "..", "..", ...rel.split("/")), "utf8");
  const en = JSON.parse(read("gui/i18n/en.json")), uk = JSON.parse(read("gui/i18n/uk.json"));
  assert.match(en["gp.sep.what"], /Left Alt\+L/);
  assert.match(uk["gp.sep.what"], /Лівий Alt\+L/);
  const text = readme({ game: { name: "G" }, tool: "LocaForge 1", install: { files: [] }, translation: { version: "1", play: "auto", separateLocale: { lines: 1 } } });
  const alts = text.match(/[^\s]+ Alt\+L/g) || [];
  assert.ok(alts.length >= 2 && alts.every((a) => /^(Лівий|лівий)/.test(a)), alts.join(" | "));
  for (const doc of ["docs/GUIDE.md", "skill/locaforge/references/engines.md"]) {
    const hits = read(doc).match(/[^\s*]*\**\s?Alt\+L/g) || [];
    assert.ok(hits.length && hits.every((h) => /(лівий|left)/i.test(h)), `${doc}: ${hits.join(" | ")}`);
  }
  assert.match(readSrc(LOCALE_SOURCE), /new KeyboardShortcut\(KeyCode\.L, KeyCode\.LeftAlt\)/, "the default stays left Alt + L");
});

test("the data file: every field escaped, read back as the plugin reads it; cut short → refused", () => {
  const nasty = "a\\b\tc\nd\re \\n not a newline ʼ’ Українська";
  assert.equal(unescapeField(escapeField(nasty)), nasty);
  assert.ok(!/[\t\n\r]/.test(escapeField(nasty)), "no raw tab or line break left in a field");
  const lines = [{ system: "ul", group: "GUI\tx", key: "1", text: nasty }, { system: "ul", group: "Story", key: "-7", text: "Гуго" }];
  const text = localeDataText({ source: "en", target: "uk", lines });
  assert.match(text, /^LocaForge\.Locale\t1\nsource\ten\ntarget\tuk\nnative\tУкраїнська\n/);
  assert.ok(text.endsWith("count\t2\n"));
  const p = parseLocaleData(text);
  assert.equal(p.error, undefined);
  assert.deepEqual(p.lines, lines);
  assert.equal(p.native, UKRAINIAN);
  assert.equal(parseLocaleData(text.replace(/\n/g, "\r\n")).count, 2, "CRLF line ends read too");
  const cut = text.split("\n").slice(0, -2).join("\n");                // the count line lost
  assert.match(parseLocaleData(cut).error, /incomplete/);
  assert.match(parseLocaleData(text.replace(/^T.*\n/m, "")).error, /incomplete: 1 lines, 2 expected/);
  assert.match(parseLocaleData("hello\n").error, /not a LocaForge/);
});

test("which groups go in: tagged Unity Localization tables, or — an older project — integer keys in a UL game", () => {
  assert.deepEqual(localeGroups(view(), "Unity Localization"), { ul: ["GUI", "Dialogue_Baker"], i2: [], ds: [], tc: [] });
  const old = view({ files: view().files.map(({ system: _s, ...f }) => f).concat([
    { file: "I2Localization", entries: [{ key: "Menu/Play", source: "Play" }] },
    { file: "Dialogue Database", entries: [{ key: "1:2", source: "Hi" }, { key: "1:2:menu", source: "Hi?" }, { key: "item:3:Description", source: "A key" }] },
    { file: "Dialogue System: actors", entries: [{ key: "actor:1", source: "PLAYER" }] },
    { file: "Other fields", entries: [{ key: "12", source: "x" }] },             // LocaForge's own group name
  ]) });
  assert.deepEqual(localeGroups(old, "Unity Localization + UI text"), { ul: ["GUI", "Dialogue_Baker"], i2: [], ds: [], tc: [] });
  assert.deepEqual(localeGroups(old, "I2 Localization"), { ul: [], i2: ["I2Localization"], ds: [], tc: [] }, "not a Unity Localization game");
  assert.deepEqual(localeGroups(old, "Dialogue System + Pixel Crushers Text Table").ds, ["Dialogue Database", "Dialogue System: actors"],
    "an older project's database groups by their keys (its text tables need a new extraction)");
  const tagged = view({ files: [...view().files, { file: "I2Localization", system: "i2", entries: [] }, { file: "WTIH Localized UI Data", system: "ds", entries: [] }] });
  assert.deepEqual(localeGroups(tagged, ""), { ul: ["GUI", "Dialogue_Baker"], i2: ["I2Localization"], ds: ["WTIH Localized UI Data"], tc: [] }, "tags win");
  const lines = localeLines(view(), { ul: ["GUI", "Dialogue_Baker"] });
  assert.deepEqual(lines.map((l) => [l.group, l.key, l.text]), [["GUI", "244777480192", "Відкрити"], ["Dialogue_Baker", "4559915100446720", "Ой!\nПривіт\tтобі."]],
    "translated lines only, by the game's own keys");
});

test("a Unity Localization line's Smart String plural gets Ukrainian's three forms (UL's rule throws on fewer: Windblown)", () => {
  const two = "ЇYou lost {Asset.Resources:plural:{} resource|{} resources}. ґєї";
  const three = "Втрачено {Asset.Resources:plural:{} ресурс|{} ресурси|{} ресурсів} і {Asset.State:cond:=0?нічого|щось}";
  const v = { source: "en", files: [
    { file: "BoscoMenus", system: "ul", entries: [{ key: "1", source: "x", target: two }, { key: "2", source: "x", target: three },
      { key: "3", source: "x", target: "{Goal:p:{} вбивство|{} вбивства} і {EffectsNb:plural:{} ефект}" }] },
    { file: "I2Localization", system: "i2", entries: [{ key: "Menu/Lost", source: "x", target: two }] },
  ] };
  const lines = localeLines(v, { ul: ["BoscoMenus"], i2: ["I2Localization"] });
  assert.equal(lines[0].text, "ЇYou lost {Asset.Resources:plural:{} resource|{} resources|{} resources}. ґєї", "the last form copied as the third");
  assert.equal(lines[1].text, three, "three forms already: unchanged, and a cond: is not a plural");
  assert.equal(lines[2].text, "{Goal:p:{} вбивство|{} вбивства|{} вбивства} і {EffectsNb:plural:{} ефект|{} ефект|{} ефект}", "p: too, every plural in the line");
  assert.equal(lines[3].text, two, "I2 has no SmartFormat: untouched");
  assert.equal(localeLines(v, { ul: ["BoscoMenus"] }, "en")[0].text, two, "English needs two");
  assert.equal(v.files[0].entries[0].target, two, "the project's own text is not changed");
});

test("an IMPLICIT Smart String plural ({X:a|b}, no formatter named) is filled too, also one nested in a cond branch (Windblown)", () => {
  const v = { source: "en", files: [{ file: "BoscoDictionary", system: "ul", entries: [
    { key: "1", source: "x", target: "{Asset.Value0:{} перлину покращено!|{} перлини покращено!}" },
    { key: "2", source: "x", target: "<b>{Asset.Value0:підсилення|підсилень}</b> і {Comp.HasDifficulty: {Comp.DifficultyIcon}|}" },
    { key: "3", source: "x", target: "{Asset.State:cond:=0?Голодна!|=1?Через {Asset.RemainingKills:plural:{} вбивство|{} вбивства}.|Готова!}" },
  ] }] };
  assert.deepEqual(localeLines(v, { ul: ["BoscoDictionary"] }).map((l) => l.text), [
    "{Asset.Value0:{} перлину покращено!|{} перлини покращено!|{} перлини покращено!}",
    "<b>{Asset.Value0:підсилення|підсилень|підсилень}</b> і {Comp.HasDifficulty: {Comp.DifficultyIcon}||}",   // a bool: the 3rd part ignored
    "{Asset.State:cond:=0?Голодна!|=1?Через {Asset.RemainingKills:plural:{} вбивство|{} вбивства|{} вбивства}.|Готова!}",
  ]);
});

test("the csc command: 4.x against the Framework + netstandard, 2.0 against the game's own mscorlib", () => {
  const core = tmp("lf-u3-core-");
  put(core, "BepInEx.dll"); put(core, "0Harmony.dll");
  const g4 = monoGame(), g2 = monoGame({ profile: "2" });
  assert.equal(managedProfile(g4.managed), "4");
  assert.equal(managedProfile(g2.managed), "2");
  assert.equal(managedProfile(tmp("lf-u3-none-")), null);
  const a4 = localeCompileArgs({ out: "X.dll", src: "S.cs", core, managed: g4.managed, profile: "4", systems: ["ul"] }).args;
  assert.ok(a4.includes("/define:LF_UL") && a4.includes("/out:X.dll") && a4.at(-1) === "S.cs");
  assert.ok(!a4.includes("/nostdlib+") && !a4.some((a) => a.endsWith("mscorlib.dll")), "the Framework's own mscorlib");
  for (const n of ["BepInEx.dll", "0Harmony.dll", "UnityEngine.dll", "UnityEngine.CoreModule.dll", "netstandard.dll", "Unity.Localization.dll", "Unity.ResourceManager.dll", "Unity.Addressables.dll"])
    assert.ok(a4.some((a) => a.startsWith("/reference:") && a.endsWith(path.sep + n)), n);
  const a2 = localeCompileArgs({ out: "X.dll", src: "S.cs", core, managed: g2.managed, profile: "2", systems: [] }).args;
  assert.ok(a2.includes("/noconfig") && a2.includes("/nostdlib+"));
  for (const n of ["mscorlib.dll", "System.dll", "System.Core.dll"]) assert.ok(a2.includes(`/reference:${path.join(g2.managed, n)}`), n);
  assert.ok(!a2.some((a) => a.startsWith("/define:")), "no system, no define");
  assert.deepEqual(localeCompileArgs({ out: "X.dll", core: tmp("lf-u3-nocore-"), managed: g4.managed, systems: ["ul"] }).missing, ["BepInEx.dll"]);
  const noUl = monoGame({ ul: false });
  assert.deepEqual(localeCompileArgs({ out: "X.dll", core, managed: noUl.managed, systems: ["ul"] }).missing, ["Unity.Localization.dll", "Unity.ResourceManager.dll", "Unity.Addressables.dll"]);
});

test("which DLL defines what: the metadata's TypeDef table; I2 new / old and Dialogue System found where the game has them", () => {
  const dir = tmp("lf-u3-asm-");
  put(dir, "A.dll", fakeAssembly(["I2.Loc.LocalizationManager", "Game.Player", "Global"]));
  assert.deepEqual([...dotnetTypeNames(path.join(dir, "A.dll"))].sort(), ["Game.Player", "Global", "I2.Loc.LocalizationManager"]);
  put(dir, "B.dll", "placeholder"); put(dir, "C.dll", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(0x300)]));
  assert.equal(dotnetTypeNames(path.join(dir, "B.dll")), null);
  assert.equal(dotnetTypeNames(path.join(dir, "C.dll")), null, "a PE without CLI metadata");
  assert.equal(dotnetTypeNames(path.join(dir, "none.dll")), null);
  const name = (g) => Object.fromEntries(Object.entries(localeSystems(g.managed)).map(([k, v]) => [k, [v.define, v.dlls.map((d) => path.basename(d))]]));
  assert.deepEqual(name(monoGame({ ul: false, dlls: { "Assembly-CSharp.dll": I2_NEW } })), { i2: ["LF_I2", ["Assembly-CSharp.dll"]] });
  assert.deepEqual(name(monoGame({ ul: false, profile: "2", dlls: { "Assembly-CSharp.dll": I2_OLD } })), { i2: ["LF_I2_OLD", ["Assembly-CSharp.dll"]] }, "GRIS");
  assert.deepEqual(name(monoGame({ ul: false, dlls: { "I2.dll": I2_NEW, "Assembly-CSharp.dll": ["Game.Player"] } })), { i2: ["LF_I2", ["I2.dll"]] }, "Nine Sols");
  assert.deepEqual(name(monoGame({ ul: false, dlls: { "DialogueSystem.dll": ["PixelCrushers.DialogueSystem.DialogueManager"], "PixelCrushers.dll": ["PixelCrushers.TextTable"] } })),
    { ds: ["LF_DS", ["DialogueSystem.dll", "PixelCrushers.dll"]] }, "Bo: two DLLs");
  assert.deepEqual(name(monoGame({ ul: false, dlls: { "Assembly-CSharp.dll": ["PixelCrushers.DialogueSystem.DialogueManager"] } })), {}, "no Text Table: no adapter");
  assert.deepEqual(Object.keys(localeSystems(monoGame().managed)), ["ul"]);
  // the compile: the system's DLLs, its define; an assembly csc asks for (CS0012) is added and the compile retried
  const core = tmp("lf-u3-core-"); put(core, "BepInEx.dll");
  const g = monoGame({ ul: false, dlls: { "Assembly-CSharp-firstpass.dll": I2_NEW } });
  const a = localeCompileArgs({ out: "X.dll", src: "S.cs", core, managed: g.managed, systems: ["i2"] }).args;
  assert.ok(a.includes("/define:LF_I2") && a.includes(`/reference:${path.join(g.managed, "Assembly-CSharp-firstpass.dll")}`));
  assert.deepEqual(localeCompileArgs({ out: "X.dll", core, managed: g.managed, systems: ["ds"] }).missing, ["Dialogue System"]);
  assert.deepEqual(askedAssemblies("error CS0012: … You must add a reference to assembly 'UnityEngine.UI, Version=1.0.0.0, Culture=neutral'", g.managed), [],
    "only what the game has");
  put(g.managed, "UnityEngine.UI.dll", "placeholder");
  assert.deepEqual(askedAssemblies("You must add a reference to assembly 'UnityEngine.UI, Version=1.0.0.0'", g.managed), [path.join(g.managed, "UnityEngine.UI.dll")]);
  return compileLocalePlugin({ out: path.join(tmp("lf-u3-out-"), "L.dll"), core, managed: g.managed, systems: ["i2"], csc: fakeCsc({ define: "LF_I2", needs: "UnityEngine.UI" }) })
    .then((r) => { assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual(r.defines, ["LF_I2"]); assert.deepEqual(r.extra, ["UnityEngine.UI.dll"]); });
});

test("which games can have it: Mono, Unity Localization, English source, no own Ukrainian, translated lines, a compiler", () => {
  const ok = monoGame(), csc = "csc.exe";
  const el = separateLocaleEligibility({ dataDir: ok.dataDir, view: view(), gameSystem: "Unity Localization", csc });
  assert.equal(el.eligible, true);
  assert.deepEqual(el.systems, ["ul"]);
  assert.equal(el.lines, 2); assert.equal(el.tables, 2);
  const why = (o) => separateLocaleEligibility({ dataDir: ok.dataDir, view: view(), gameSystem: "Unity Localization", csc, ...o }).reason;
  assert.equal(why({ dataDir: null }), "no-game");
  assert.equal(why({ csc: null }), "no-csc");
  assert.equal(why({ view: null }), "no-project");
  assert.equal(why({ view: view({ source: "de" }) }), "not-english");
  assert.equal(why({ view: view({ locales: ["en", "uk"] }) }), "has-target");
  assert.equal(why({ view: view({ files: view().files.map((f) => ({ ...f, entries: f.entries.map((e) => ({ ...e, target: "" })) })) }) }), "no-lines");
  const il2cpp = monoGame(); put(il2cpp.game, "GameAssembly.dll");
  // an IL2CPP game on Unity Localization has the prebuilt plugin's adapter since U3 IL2CPP step 2 (its own tests:
  // separate-locale-il2cpp.test.mjs); refused when the plugin has no adapter for the game's system
  assert.equal(why({ dataDir: il2cpp.dataDir, il2cppAdapters: [] }), "il2cpp");
  assert.equal(why({ dataDir: monoGame({ ul: false }).dataDir }), "no-system");
  const b6 = monoGame(); put(b6.game, "BepInEx/core/BepInEx.Core.dll");
  assert.equal(why({ dataDir: b6.dataDir }), "bepinex6");
  assert.equal(why({ dataDir: b6.dataDir, forPackage: true }), undefined, "a package brings its own BepInEx 5: this PC's 6 doesn't count");
  const empty = tmp("lf-u3-empty-"); fs.mkdirSync(path.join(empty, "Game_Data"));
  assert.equal(why({ dataDir: path.join(empty, "Game_Data") }), "no-managed");
  assert.equal(why({ steamLocales: ["en", "fr", "uk"] }), "has-target", "Steam says the game ships Ukrainian");
  assert.equal(why({ view: view({ locales: ["English", "Ukrainian"] }) }), "has-target", "an I2 / Text Table column named so");
  assert.equal(why({ view: view({ files: [{ file: "Dialogue & sentences", entries: [{ key: "raw_Dia_0", source: "Hi", target: "Привіт" }] }] }), gameSystem: "Raw heuristic scan" }),
    "re-extract", "a raw-scan project holds none of the game's tables (Moonlighter, While the Iron's Hot before)");
});

test("I2 and Dialogue System games: their groups, their lines, the old project read without a new extraction", () => {
  const csc = "csc.exe";
  const i2 = monoGame({ ul: false, dlls: { "Assembly-CSharp-firstpass.dll": I2_NEW } });
  const v = view({ files: [
    { file: "I2Localization", entries: [{ key: "Global/backToMainMenu", source: "Back To Main Menu", target: "До головного меню" }, { key: "LANGUAGE", source: "English", target: "" }] },
    { file: "Fungus", entries: [{ key: "txt_1", source: "Hi", target: "Привіт" }] },
    { file: "UI text", entries: [{ key: "txt_2", source: "Play", target: "Грати" }] }] });
  const el = separateLocaleEligibility({ dataDir: i2.dataDir, view: v, gameSystem: "Fungus + I2 Localization + Field text + UI text", csc });
  assert.equal(el.eligible, true, JSON.stringify(el));
  assert.deepEqual(el.groups, { i2: ["I2Localization"] }, "the overlay keeps the Fungus and UI-text lines");
  assert.deepEqual(localeLines(v, el.groups), [{ system: "i2", group: "I2Localization", key: "Global/backToMainMenu", text: "До головного меню" }]);
  const ds = monoGame({ ul: false, dlls: { "Assembly-CSharp-firstpass.dll": ["PixelCrushers.DialogueSystem.DialogueManager", "PixelCrushers.TextTable"] } });
  const dv = view({ files: [
    { file: "Script Database", system: "ds", entries: [{ key: "6:2", source: "Neat ring!", target: "Гарна каблучка!" }, { key: "6:2:menu", source: "Ring?", target: "" }] },
    { file: "Dialogue System: actors", system: "ds", entries: [{ key: "actor:2", source: "DRYSTAN", target: "ДРІСТАН" }] },
    { file: "Localized UI Data", system: "ds", entries: [{ key: "ALCHEMISTS_Name", source: "Lupal", target: "Люпал" }] }] });
  const del = separateLocaleEligibility({ dataDir: ds.dataDir, view: dv, gameSystem: "Dialogue System + Pixel Crushers Text Table", csc });
  assert.equal(del.eligible, true, JSON.stringify(del));
  assert.deepEqual(del.systems, ["ds"]); assert.equal(del.lines, 3); assert.equal(del.tables, 3);
  assert.equal(separateLocaleEligibility({ dataDir: ds.dataDir, view: dv, csc, steamLocales: ["uk"] }).reason, "has-target", "While the Iron's Hot, Bo, Nine Sols");
});

/** install_runtime.py's place in the install: BepInEx + XUnity + the overlay file into the stage (no download). */
function fakeStager() {
  return async (_gameDir, _viewFile, target) => {
    const stage = tmp("lf-u3-stage-");
    put(stage, "BepInEx/core/BepInEx.dll", "bepinex"); put(stage, "BepInEx/core/0Harmony.dll", "harmony");
    put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "xuat"); put(stage, "winhttp.dll", "doorstop");
    put(stage, `BepInEx/Translation/${target}/Text/_LocaForge.txt`, "Play=Грати");
    return { stage, result: { bepinex: true, xuat: true, translations: 1, errors: [] } };
  };
}

test("the install carries the plugin, its data, memory and settings in the record; removal leaves the game as it was", async () => {
  const { game, dataDir } = monoGame();
  const before = snapshot(game);
  const v = view(), groups = localeGroups(v, "Unity Localization");
  const r = await installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups, csc: fakeCsc() }, stageRuntime: fakeStager() });
  assert.deepEqual(r.separateLocale.systems, ["ul"]);
  assert.equal(r.separateLocale.lines, 2);
  assert.equal(r.separateLocale.readBack.ok, true);
  const rec = readRecord(game);
  for (const f of [LOCALE_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG]) assert.ok(rec.created.includes(f), f);
  assert.deepEqual(rec.meta.separateLocale, { systems: ["ul"], lines: 2, tables: 2 });
  assert.equal(parseLocaleData(fs.readFileSync(path.join(game, ...LOCALE_DATA.split("/")), "utf8")).count, 2);
  assert.match(fs.readFileSync(path.join(game, ...LOCALE_STATE.split("/")), "utf8"), /^last=uk$/m, "the first start is Ukrainian");
  // the plugin at runtime: its memory and BepInEx's log change — removal still takes everything
  put(game, LOCALE_STATE, "last=en\nprevious=en\n"); put(game, "BepInEx/LogOutput.log", "LocaForge.Locale: uk registered");
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before, "every file and folder as before");
});

test("an I2 game's install: the plugin built with LF_I2 against the DLL that holds I2, its lines by term; removal exact", async () => {
  const { game, dataDir } = monoGame({ ul: false, dlls: { "Assembly-CSharp.dll": I2_NEW } });
  const before = snapshot(game);
  const v = view({ files: [{ file: "I2Localization", system: "i2", entries: [{ key: "ITEMS/AC_ADAPTER_NAME", source: "AC Adapter", target: "Адаптер" }] }] });
  const r = await installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups: localeGroups(v, ""), csc: fakeCsc({ define: "LF_I2" }) }, stageRuntime: fakeStager() });
  assert.deepEqual(r.separateLocale.systems, ["i2"]);
  assert.equal(r.separateLocale.readBack.lines, 1);
  const data = parseLocaleData(fs.readFileSync(path.join(game, ...LOCALE_DATA.split("/")), "utf8"));
  assert.deepEqual(data.lines, [{ system: "i2", group: "I2Localization", key: "ITEMS/AC_ADAPTER_NAME", text: "Адаптер" }]);
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before);
});

test("a plugin that doesn't compile: refused before an earlier install comes out, nothing new left in the game", async () => {
  const { game, dataDir } = monoGame();
  const v = view(), groups = localeGroups(v, "Unity Localization");
  await installUnityRuntime(game, "-", "uk", { stageRuntime: fakeStager() });              // an earlier overlay install
  const installed = snapshot(game);
  await assert.rejects(installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups, csc: fakeCsc({ fail: true }) }, stageRuntime: fakeStager() }),
    /could not be compiled \(compile\)[\s\S]*CS0246/);
  assert.deepEqual(snapshot(game), installed, "the earlier install is untouched");
  // no BepInEx in the game (no precheck possible): the staged compile fails → nothing installed
  uninstallUnityRuntime(game);
  const clean = snapshot(game);
  await assert.rejects(installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups, csc: fakeCsc({ fail: true }) }, stageRuntime: fakeStager() }), /CS0246/);
  assert.deepEqual(snapshot(game), clean);
  assert.equal(readRecord(game), null);
});

test("staging alone; the read-back catches a data file cut short", async () => {
  const { game, dataDir } = monoGame();
  const stage = tmp("lf-u3-only-");
  put(stage, "BepInEx/core/BepInEx.dll", "bepinex");
  const v = view();
  const r = await stageLocalePlugin(stage, { gameDir: game, dataDir, view: v, groups: localeGroups(v, ""), csc: fakeCsc() });
  assert.deepEqual(r, { systems: ["ul"], lines: 2, tables: 2, profile: "4" });
  assert.equal(readBackLocale(stage, { lines: 2 }).ok, true);
  const data = path.join(stage, ...LOCALE_DATA.split("/"));
  fs.writeFileSync(data, fs.readFileSync(data, "utf8").split("\n").slice(0, 3).join("\n"));
  assert.match(readBackLocale(stage, { lines: 2 }).error, /does not read back: incomplete/);
  await assert.rejects(stageLocalePlugin(stage, { gameDir: game, dataDir, view: v, groups: { ul: ["No such table"] }, csc: fakeCsc() }), /nothing translated in the game's tables/);
});

test("the store keeps a group's system tag through the source and the view", () => {
  const APPID = `_test_u3_${process.pid}`;
  try {
    store.setSource(APPID, "U3", { source: "en", locales: ["en"], system: "Unity Localization", files: [
      { file: "GUI", system: "ul", entries: [{ key: "1", source: "Open" }] }, { file: "UI text", system: "Bad Value!", entries: [{ key: "txt_a", source: "Play" }] }] });
    assert.equal(store.getSource(APPID).files[0].system, "ul");
    assert.equal(store.getSource(APPID).files[1].system, undefined, "only a short id");
    assert.equal(store.buildView(APPID, "uk").files[0].system, "ul");
  } finally { fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true }); }
});

// ── the player package (roadmap U3): the plugin compiled here against this copy of the game, in a group of its own ──
test("a package's Unity part: the plugin, its data, memory and settings under files/, in the locale group", async () => {
  const { dataDir } = monoGame();
  const v = view(), stageDir = tmp("lf-u3-pkg-stage-");
  const part = await packageUnityRuntime(dataDir, "-", "uk", stageDir,
    { locale: { view: v, groups: localeGroups(v, "Unity Localization"), csc: fakeCsc() }, stageRuntime: fakeStager() });
  assert.deepEqual(part.separateLocale, { systems: ["ul"], lines: 2, tables: 2 });
  assert.deepEqual(part.groups, [...UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP]);
  assert.deepEqual(part.check, ["Game_Data", "Game.exe"]);
  for (const f of [LOCALE_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG]) assert.ok(fs.existsSync(path.join(stageDir, "files", ...f.split("/"))), f);
  assert.equal(readBackLocale(path.join(stageDir, "files"), { lines: 2 }).ok, true);
  // without the choice: the package as before — no plugin, no locale group
  const plain = tmp("lf-u3-pkg-plain-");
  const p2 = await packageUnityRuntime(dataDir, "-", "uk", plain, { stageRuntime: fakeStager() });
  assert.deepEqual(p2.groups, UNITY_PACKAGE_GROUPS);
  assert.equal(p2.separateLocale, undefined);
  assert.ok(!fs.existsSync(path.join(plain, "files", ...LOCALE_DLL.split("/"))));
  assert.ok(fs.existsSync(path.join(plain, "files", "BepInEx", "core", "BepInEx.dll")));
  // a plugin that doesn't compile: no part, nothing staged
  const bad = tmp("lf-u3-pkg-bad-");
  await assert.rejects(packageUnityRuntime(dataDir, "-", "uk", bad,
    { locale: { view: v, groups: localeGroups(v, ""), csc: fakeCsc({ fail: true }) }, stageRuntime: fakeStager() }), /CS0246/);
  assert.ok(!fs.existsSync(path.join(bad, "files")));
});

const canBuildInstaller = process.platform === "win32" && !!findCsc();
const PKG_APPID = `_test_u3_pkg_${process.pid}`;
const sepSeen = [];
/** A stand-in engine whose package part is the real Unity one with the stager and compiler of these tests. */
function registerU3Engine(dataDir, v) {
  createHost("_test-u3").registerInstaller("_TestU3", {
    install() { return { error: "not used here" }; },
    async package(b, { stageDir }) {
      sepSeen.push(!!b.separateLocale);
      return packageUnityRuntime(dataDir, "-", b.target, stageDir, { stageRuntime: fakeStager(),
        locale: b.separateLocale ? { view: v, groups: localeGroups(v, "Unity Localization"), csc: fakeCsc() } : null });
    },
  });
}
const u3Cleanup = () => {
  registry.installers.delete("_TestU3");
  for (const d of [store.paths(PKG_APPID).dir, path.join(path.dirname(store.paths(PKG_APPID).dir), "_backups", PKG_APPID)]) fs.rmSync(d, { recursive: true, force: true });
};

(canBuildInstaller ? test : test.skip)("the player package carries the plugin; its installer puts it in, it reads back, removal leaves the game as it was", async () => {
  const { game, dataDir } = monoGame();
  registerU3Engine(dataDir, view());
  try {
    const out = tmp("lf-u3-pkg-out-"), un = tmp("lf-u3-pkg-un-");
    const r = await buildPackage({ appid: PKG_APPID, name: "U3 Test", analysis: { engine: { name: "_TestU3" } }, target: "uk", outDir: out, separateLocale: true });
    assert.deepEqual(r.separateLocale, { systems: ["ul"], lines: 2, tables: 2 });
    const zip = readZip(r.zip), names = zip.map((e) => e.name);
    for (const f of [LOCALE_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG]) assert.ok(names.includes(`files/${f}`), f);
    const m = JSON.parse(zip.find((e) => e.name === "package.json").data);
    assert.deepEqual(m.translation.separateLocale, { systems: ["ul"], lines: 2, tables: 2 });
    assert.deepEqual(m.install.groups.at(-1), UNITY_LOCALE_GROUP);
    const text = zip.find((e) => e.name === "README.txt").data.toString("utf8");
    assert.match(text, /окремий пункт «Українська»/);
    assert.match(text, /Alt\+L/);
    assert.match(text, /й плагін LocaForge\.Locale — частини LocaForge/, "the plugin goes out under LocaForge's licence");
    for (const e of zip) { const f = path.join(un, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
    const exe = path.join(un, "Встановити українську.exe");
    const run = (...args) => spawnSync(exe, ["/S", ...args, `/DIR=${game}`], { encoding: "utf8" });
    const before = snapshot(game);
    assert.equal(run().status, 0);
    assert.equal(readBackLocale(game, { lines: 2 }).ok, true, "the plugin and its data as packaged");
    const rec = readRecord(game);
    assert.equal(rec.by, "player-installer");
    for (const f of [LOCALE_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG]) assert.ok(rec.created.includes(f), f);
    put(game, LOCALE_STATE, "last=en\nprevious=uk\n");                       // the plugin's memory, at runtime
    assert.equal(run("/uninstall").status, 0);
    assert.deepEqual(snapshot(game), before, "every file and folder as before");
    // a player's BepInEx 6: our plugin (BepInEx 5's) is left out; the rest goes in as for any package
    put(game, "BepInEx/core/BepInEx.Core.dll", "bepinex 6");
    const b6 = snapshot(game);
    assert.equal(run().status, 0);
    assert.ok(!fs.existsSync(path.join(game, ...LOCALE_DLL.split("/"))), "no BepInEx 5 plugin in a BepInEx 6");
    assert.ok(fs.existsSync(path.join(game, "BepInEx", "plugins", "XUnity.AutoTranslator", "XUnity.dll")));
    assert.equal(run("/uninstall").status, 0);
    assert.deepEqual(snapshot(game), b6);
  } finally { u3Cleanup(); }
});

(canBuildInstaller ? test : test.skip)("POST /api/package passes the separate locale on and remembers it with the form", async () => {
  await loadPlugins();                                                   // (clears the registry: the stand-in after it)
  const { dataDir } = monoGame();
  registerU3Engine(dataDir, view()); sepSeen.length = 0;
  store.setSource(PKG_APPID, "U3 Test", { source: "en", locales: ["en"], files: [{ file: "GUI", system: "ul", entries: [{ key: "1", source: "Open" }] }] });
  const out = tmp("lf-u3-pkg-http-");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = await fetch(base + "/api/package", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appid: PKG_APPID, analysis: { engine: { name: "_TestU3" } }, target: "uk", outDir: out, separateLocale: true }) });
    assert.equal((await post.json()).packaging, true);
    let job;
    for (let i = 0; i < 300 && !job?.finished; i++) {
      job = await (await fetch(`${base}/api/package-progress?appid=${PKG_APPID}`)).json();
      if (!job.finished) await new Promise((ok) => setTimeout(ok, 50));
    }
    assert.equal(job.error, null);
    assert.deepEqual(sepSeen, [true]);
    assert.equal(job.result.separateLocale.lines, 2);
    assert.equal(store.getGame(PKG_APPID).package.separateLocale, true, "the form remembers it (the Install tab ticks it again)");
  } finally { server.close(); u3Cleanup(); }
});

// ── Team Cherry's localization (LF_TC — Hollow Knight: Silksong, 2026-12-11) ──
const TC_DLLS = { "TeamCherry.Localization.dll": ["TeamCherry.Localization.Language", "TeamCherry.Localization.LanguageCode"],
  "TeamCherry.SharedUtils.dll": ["TeamCherry.SharedUtils.Encryption"], "Assembly-CSharp.dll": ["GameManager", "UnityEngine.UI.MenuLanguageSetting", "TMProOld.TMP_FontAsset"] };
const tcView = (over = {}) => view({ locales: ["de", "en", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh", "zh-TW"], files: [
  { file: "MainMenu", system: "tc", entries: [{ key: "LANG_CURRENT", source: "English", target: "" }, { key: "MAIN_START", source: "Start Game", target: "Почати гру" }] },
  { file: "Song", system: "tc", entries: [{ key: "SONG_1", source: "Sing.<page>Again & again", target: "Співай.<page>Знову & знову" }] },
  { file: "UI text", entries: [{ key: "txt_1", source: "Play", target: "Грати" }] }], ...over });

test("Team Cherry's localization: found by its DLLs' types (+ the game's TMProOld: its fonts), compiled with LF_TC, its sheets' lines by sheet and key", () => {
  const name = (g) => Object.fromEntries(Object.entries(localeSystems(g.managed)).map(([k, v]) => [k, [v.define, v.dlls.map((d) => path.basename(d))]]));
  const g = monoGame({ ul: false, dlls: TC_DLLS });
  assert.deepEqual(name(g), { tc: ["LF_TC", ["TeamCherry.Localization.dll", "TeamCherry.SharedUtils.dll", "Assembly-CSharp.dll"]] });
  const { "TeamCherry.SharedUtils.dll": _, ...noCrypto } = TC_DLLS;
  assert.deepEqual(name(monoGame({ ul: false, dlls: noCrypto })), {}, "no decryption to read the English sheets with: no adapter");
  const core = tmp("lf-u3-core-"); put(core, "BepInEx.dll"); put(core, "0Harmony.dll");
  const a = localeCompileArgs({ out: "X.dll", src: "S.cs", core, managed: g.managed, systems: ["tc"] }).args;
  assert.ok(a.includes("/define:LF_TC"));
  for (const n of ["TeamCherry.Localization.dll", "TeamCherry.SharedUtils.dll", "Assembly-CSharp.dll", "0Harmony.dll"]) assert.ok(a.includes(`/reference:${path.join(n === "0Harmony.dll" ? core : g.managed, n)}`), n);
  const v = tcView();
  assert.deepEqual(localeGroups(v, "Team Cherry Localization"), { ul: [], i2: [], ds: [], tc: ["MainMenu", "Song"] });
  assert.deepEqual(localeGroups(view({ files: [{ file: "MainMenu", entries: [{ key: "A", source: "a" }] }] }), "Team Cherry Localization").tc, [],
    "an untagged project: none (the sheets were tagged from their first extraction)");
  const el = separateLocaleEligibility({ dataDir: g.dataDir, view: v, gameSystem: "Team Cherry Localization", csc: "csc.exe" });
  assert.equal(el.eligible, true, JSON.stringify(el));
  assert.deepEqual(el.groups, { tc: ["MainMenu", "Song"] }, "the overlay keeps the UI-text line");
  assert.equal(el.lines, 2); assert.equal(el.tables, 2);
  assert.deepEqual(localeLines(v, el.groups), [
    { system: "tc", group: "MainMenu", key: "MAIN_START", text: "Почати гру" },
    { system: "tc", group: "Song", key: "SONG_1", text: "Співай.<page>Знову & знову" }], "the text as the translator wrote it: the plugin escapes it for the game");
  const why = (o) => separateLocaleEligibility({ dataDir: g.dataDir, view: v, gameSystem: "Team Cherry Localization", csc: "csc.exe", ...o }).reason;
  assert.equal(why({ steamLocales: ["en", "uk"] }), "has-target");
  assert.equal(why({ view: tcView({ source: "ru" }) }), "not-english");
});

test("a Team Cherry game's install: the plugin built with LF_TC, the data file's lines by sheet, the letters' fonts; removal exact", async () => {
  const { game, dataDir } = monoGame({ ul: false, dlls: TC_DLLS });
  const before = snapshot(game);
  const v = tcView();
  const r = await installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups: localeGroups(v, ""), csc: fakeCsc({ define: "LF_TC" }) }, stageRuntime: fakeStager() });
  assert.deepEqual(r.separateLocale.systems, ["tc"]);
  assert.equal(r.separateLocale.readBack.ok, true);
  assert.deepEqual(readRecord(game).meta.separateLocale, { systems: ["tc"], lines: 2, tables: 2, overlay: false }, "no XUnity with it (the test below)");
  const data = parseLocaleData(fs.readFileSync(path.join(game, ...LOCALE_DATA.split("/")), "utf8"));
  assert.deepEqual(data.lines.map((l) => [l.system, l.group, l.key]), [["tc", "MainMenu", "MAIN_START"], ["tc", "Song", "SONG_1"]]);
  // Team Cherry's fonts (test/tc-fonts.test.mjs): the OFL letters and their licences next to the plugin, read back
  assert.deepEqual(fs.readdirSync(path.join(game, ...LOCALE_DIR.split("/"), "fonts")).sort(), ["OFL-EBGaramond.txt", "OFL-Forum.txt", "body.lffont", "title.lffont"]);
  assert.equal(r.separateLocale.readBack.fonts, 4);
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before);
});

// The author's decision 1 for Silksong (logs/silksong/install-plan.md, 2026-12-11): no XUnity with Team Cherry's separate
// locale — its config sets OverrideFont=Arial for UGUI text even with no lines, and its TMP hooks don't see TMProOld.
// Decided by the system's own property (`overlay: false`), never by the game's name.
test("Team Cherry's separate locale wants no XUnity — the system's own `overlay: false`; every other system keeps it", () => {
  assert.equal(LOCALE_SYSTEMS.tc.overlay, false);
  for (const s of ["ul", "i2", "ds"]) assert.notEqual(LOCALE_SYSTEMS[s].overlay, false, s);
  assert.deepEqual([localeOverlay(["tc"]), localeOverlay(["ul"]), localeOverlay(["tc", "ul"]), localeOverlay([])], [false, true, true, true],
    "with another system, its text outside the tables still needs XUnity");
  const g = monoGame({ ul: false, dlls: TC_DLLS }), v = tcView();
  const el = separateLocaleEligibility({ dataDir: g.dataDir, view: v, gameSystem: "Team Cherry Localization", csc: "csc.exe" });
  assert.equal(el.overlay, false, "/api/separate-locale says it before the install");
  // DEF-255: the package the author built without ticking it carried XUnity — the game's only route is now taken unasked
  assert.equal(el.required, true, "every system wants no XUnity: the separate locale is the game's only route");
  assert.equal(separateLocaleEligibility({ dataDir: g.dataDir, view: null, csc: "csc.exe" }).required, true, "a refusal says it too (no-project)");
  assert.equal(separateLocaleEligibility({ dataDir: monoGame().dataDir, view: view(), csc: "csc.exe" }).required, undefined, "Unity Localization: a choice");
  const services = fs.readFileSync(new URL("../src/plugins/builtin/services.mjs", import.meta.url), "utf8");
  assert.equal(services.match(/if \(b\.separateLocale \|\| el\.required\)/g)?.length, 2, "the Unity install and package both take it unasked");
  assert.equal(localeNeedsOverlay({ view: v, groups: el.groups }), false);
  assert.equal(separateLocaleEligibility({ dataDir: monoGame().dataDir, view: view(), csc: "csc.exe" }).overlay, true);
  const untranslatedTc = view({ files: [...view().files, { file: "MainMenu", system: "tc", entries: [{ key: "A", source: "a", target: "" }] }] });
  assert.equal(localeNeedsOverlay({ view: untranslatedTc, groups: { ul: ["GUI"], tc: ["MainMenu"] } }), true, "a system without lines isn't compiled in: it doesn't decide");
  assert.match(localeConfigText({ xunity: false }), /^DriveXUnity = false$/m);
  assert.match(localeConfigText(), /^DriveXUnity = true$/m);
  for (const p of ["BepInEx/plugins/XUnity.AutoTranslator/X.dll", "BepInEx/plugins/XUnity.ResourceRedirector/", "BepInEx/core/XUnity.Common.dll",
    "BepInEx/config/AutoTranslatorConfig.ini", "BepInEx/Translation/uk/Text/_LocaForge.txt", "arialuni_sdf_u2019"]) assert.ok(isOverlayPath(p), p);
  for (const p of ["BepInEx/core/BepInEx.dll", "BepInEx/plugins/", "BepInEx/", LOCALE_DLL, LOCALE_CONFIG, "winhttp.dll", "doorstop_config.ini"]) assert.ok(!isOverlayPath(p), p);
});

// A line left blank on purpose (the store's `blank` mark: buildView gives `target: "", blank: true`) — Silksong's lone
// "The" of a title card (the author's decision 5). Team Cherry's plugin serves "" for it (TcSheets, the compiled test
// below); the other systems' adapters are untested with "", so their lines stay out and the game shows its English.
test("a blank line: Team Cherry's data file carries it as an empty text (read back); every other system leaves it out", () => {
  assert.equal(LOCALE_SYSTEMS.tc.blank, true);
  for (const s of ["ul", "i2", "ds"]) assert.notEqual(LOCALE_SYSTEMS[s].blank, true, s);
  const v = tcView({ files: [
    { file: "Titles", system: "tc", entries: [{ key: "BONEBOTTOM_SUPER", source: "The", target: "", blank: true }, { key: "BONEBOTTOM_MAIN", source: "Bone Bottom", target: "Кістяне Дно" },
      { key: "MOSS_SUPER", source: "The", target: "" }] }] });
  const lines = localeLines(v, { tc: ["Titles"] });
  assert.deepEqual(lines, [{ system: "tc", group: "Titles", key: "BONEBOTTOM_SUPER", text: "" }, { system: "tc", group: "Titles", key: "BONEBOTTOM_MAIN", text: "Кістяне Дно" }],
    "blank: an empty text; merely untranslated: left out (English)");
  const parsed = parseLocaleData(localeDataText({ lines }));
  assert.equal(parsed.count, 2);
  assert.deepEqual(parsed.lines[0], { system: "tc", group: "Titles", key: "BONEBOTTOM_SUPER", text: "" }, "an empty fifth field reads back as an empty text");
  const ul = view({ files: [{ file: "GUI", system: "ul", entries: [{ key: "1", source: "The", target: "", blank: true }, { key: "2", source: "Open", target: "Відкрити" }] }] });
  assert.deepEqual(localeLines(ul, { ul: ["GUI"] }).map((l) => l.key), ["2"], "Unity Localization: not yet (deferred-work.md → Blank lines in the installers)");
  const g = monoGame({ ul: false, dlls: TC_DLLS });
  const el = separateLocaleEligibility({ dataDir: g.dataDir, view: v, gameSystem: "Team Cherry Localization", csc: "csc.exe" });
  assert.deepEqual([el.eligible, el.lines], [true, 2], "a blank line counts as one of the plugin's lines");
});

test("a Team Cherry game's install: BepInEx and the plugin only — XUnity a stager brought is dropped, the record reads back without it; removal exact", async () => {
  const { game, dataDir } = monoGame({ ul: false, dlls: TC_DLLS });
  const before = snapshot(game);
  const v = tcView(), seen = [], loc = () => ({ dataDir, view: v, groups: localeGroups(v, ""), csc: fakeCsc({ define: "LF_TC" }) });
  const withXunity = async (gd, vf, tg, opts) => {                 // a runtime folder made for other games: XUnity and all
    seen.push(opts);
    const s = await fakeStager()(gd, vf, tg);
    put(s.stage, "BepInEx/core/XUnity.Common.dll", "xu"); put(s.stage, "BepInEx/config/AutoTranslatorConfig.ini", "[Behaviour]\nOverrideFont=Arial\n");
    put(s.stage, "arialuni_sdf_u2019", "font");
    return s;
  };
  const textures = () => { throw new Error("the edited textures go in only through XUnity"); };
  const r = await installUnityRuntime(game, "-", "uk", { textures, locale: loc(), stageRuntime: withXunity });
  assert.equal(seen[0].overlay, false, "the stager is told (install_runtime.py --no-xunity)");
  assert.equal(seen[0].textures, null);
  assert.deepEqual([r.overlay, r.xuat, r.translations], [false, false, 0]);
  assert.deepEqual(r.textures, { staged: 0, shared: 0, skipped: "no-overlay" }, "said, not lost silently");
  assert.equal(r.separateLocale.overlay, false);
  assert.equal(r.separateLocale.readBack.ok, true);
  const rec = readRecord(game);
  assert.equal(rec.meta.separateLocale.overlay, false, "what /api/install-status passes on as info.separateLocale");
  assert.deepEqual([...rec.created, ...rec.replaced].filter(isOverlayPath), [], "nothing of XUnity's is ours in the game");
  for (const f of [LOCALE_DLL, LOCALE_DATA, "BepInEx/core/BepInEx.dll", "winhttp.dll"]) assert.ok(rec.created.includes(f), f);
  for (const p of ["BepInEx/plugins/XUnity.AutoTranslator", "BepInEx/Translation", "BepInEx/config/AutoTranslatorConfig.ini", "BepInEx/core/XUnity.Common.dll", "arialuni_sdf_u2019"]) {
    assert.ok(!fs.existsSync(path.join(game, ...p.split("/"))), p);
  }
  assert.match(fs.readFileSync(path.join(game, ...LOCALE_CONFIG.split("/")), "utf8"), /^DriveXUnity = false$/m, "the plugin never looks for an XUnity");
  assert.deepEqual(liveUpdateUnity(game, "uk", v), { live: false, reason: "no-overlay" }, "no file for an XUnity to read");
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before);
  // the real staging with --no-xunity: BepInEx alone, `xuat` false — enough
  const bare = async () => {
    const stage = tmp("lf-u3-bare-"); put(stage, "BepInEx/core/BepInEx.dll", "bepinex"); put(stage, "winhttp.dll", "doorstop");
    return { stage, result: { bepinex: true, xuat: false, overlay: false, translations: 0, errors: [] } };
  };
  assert.equal((await installUnityRuntime(game, "-", "uk", { locale: loc(), stageRuntime: bare })).separateLocale.readBack.ok, true);
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before, "every file and folder as before");
  await assert.rejects(installUnityRuntime(game, "-", "uk", { locale: loc(), stageRuntime: async () => ({ stage: tmp("lf-u3-none-"), result: { bepinex: false, xuat: false, errors: [] } }) }),
    /^Error: BepInEx could not be downloaded$/, "no BepInEx: refused, and XUnity isn't named");
  // a Unity Localization game: XUnity with the plugin, as before
  const ul = monoGame();
  const ru = await installUnityRuntime(ul.game, "-", "uk", { locale: { dataDir: ul.dataDir, view: view(), groups: localeGroups(view(), ""), csc: fakeCsc() }, stageRuntime: fakeStager() });
  assert.notEqual(ru.overlay, false);
  assert.equal(readRecord(ul.game).meta.separateLocale.overlay, undefined);
  assert.ok(fs.existsSync(path.join(ul.game, "BepInEx", "plugins", "XUnity.AutoTranslator", "XUnity.dll")));
  assert.match(fs.readFileSync(path.join(ul.game, ...LOCALE_CONFIG.split("/")), "utf8"), /^DriveXUnity = true$/m);
  uninstallUnityRuntime(ul.game);
});

test("a Team Cherry game's package part: BepInEx and the plugin — groups bepinex + locale (its own note), no XUnity, no font fetch; the README names no XUnity", async () => {
  const { dataDir } = monoGame({ ul: false, dlls: TC_DLLS });
  const v = tcView(), stageDir = tmp("lf-u3-tc-pkg-"), seen = [];
  const stager = async (gd, vf, tg, opts) => {
    seen.push(opts);
    const s = await fakeStager()(gd, vf, tg);
    return { ...s, result: { ...s.result, fontFetch: { file: "arialuni_sdf_u2019", url: "https://example.invalid/fonts.7z" } } };
  };
  const part = await packageUnityRuntime(dataDir, "-", "uk", stageDir, { textures: () => { throw new Error("not without XUnity"); },
    locale: { view: v, groups: localeGroups(v, ""), csc: fakeCsc({ define: "LF_TC" }) }, stageRuntime: stager });
  assert.deepEqual([seen[0].overlay, seen[0].forPackage, seen[0].textures], [false, true, null]);
  assert.deepEqual(part.separateLocale, { systems: ["tc"], lines: 2, tables: 2, overlay: false });
  assert.deepEqual(part.groups, [UNITY_PACKAGE_GROUPS.find((g) => g.name === "bepinex"), UNITY_LOCALE_GROUP_ALONE]);
  assert.match(UNITY_LOCALE_GROUP_ALONE.skipNote, /^Переклад не встановлено: у грі вже є BepInEx 6/, "a player's BepInEx 6: nothing of the translation goes in — not «a text swap»");
  assert.deepEqual([part.count, part.textures, part.fetch], [2, 0, []], "the plugin's lines; no TMP bundle to fetch");
  const files = snapshot(path.join(stageDir, "files"));
  const names = Object.keys(files).filter((k) => files[k] !== "dir");
  assert.deepEqual(names.filter(isOverlayPath), []);
  for (const f of [LOCALE_DLL, LOCALE_DATA, "BepInEx/core/BepInEx.dll", "winhttp.dll"]) assert.ok(names.includes(f), f);
  const m = { tool: "LocaForge 1.0.0", game: { name: "Silk", engine: "Unity" }, translation: { language: "uk", version: "1.0", machine: "none", play: "auto",
    warnings: part.warnings, separateLocale: part.separateLocale, lines: {} }, install: { files: names.map((p) => ({ path: p })), patches: [] } };
  const text = readme(m, { thirdParty: ["BepInEx"] });
  assert.match(text, /Лише переклад і BepInEx, та плагін LocaForge\.Locale/);
  assert.doesNotMatch(text, /XUnity/);
});

// The game's code was read from its IL (TeamCherry.Localization.dll, Assembly-CSharp.dll — 2026-12-11); the adapter
// can't run here (Unity, Harmony). Its source is held to the hooks' order and to decision 2 (the game saves English).
test("the plugin's source: Team Cherry's hooks — the sheets first, the game's restore answered, English saved", () => {
  const cs = readSrc(LOCALE_SOURCE);
  const tc = cs.slice(cs.indexOf("#if LF_TC\n    /// <summary>Team Cherry"), cs.lastIndexOf("#endif"));
  assert.ok(tc.length > 5000, "the adapter is there");
  assert.match(cs, /#if LF_TC\n\s*adapters\.Add\(new TcAdapter\(this\)\);/);
  const body = (name) => { const i = tc.indexOf(name); assert.ok(i > -1, name); return tc.slice(i, tc.indexOf("\n        }\n", i)); };
  const early = body("public override void Early()");
  const order = ["\"GetLanguageFileContents\"", "\"HasLanguageFile\"", "\"LoadAvailableLanguages\"", "\"RestoreLanguageSelection\"", "SaveMethods()", "\"SaveGameOptionsSettings\"", "\"RefreshAvailableLanguages\""]
    .map((s) => early.indexOf(s));
  assert.ok(order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1])), `hooked in this order: ${order}`);
  assert.match(early.slice(0, early.indexOf("\"HasLanguageFile\"")), /"BeforeSheet"[\s\S]*Failed = true;\s*return;/, "no sheets' hook: nothing else is hooked");
  assert.match(body("static bool BeforeSheet("), /if \(TcLang\.CurrentLanguage\(\) != a\.uk\) return true;\s*__result = a\.Sheet\(__0\);\s*return false;/, "only while Ukrainian is current");
  assert.match(body("static void AfterHasFile("), /if \(__result\) \{ a\.ownUk = true; return; \}[^\n]*\n\s*__result = true;/, "the game's own Ukrainian: ours stays out");
  assert.match(body("static void AfterRestore("), /if \(!a\.Host\.RememberedUk\) return;[\s\S]*__result = a\.ukName;/, "the game's restore answered by the plugin's memory");
  assert.match(body("static void BeforeSaveLanguage("), /__0 != a\.uk\) return;\s*__0 = a\.source;/, "M2H_lastLanguage: English for Ukrainian");
  assert.match(body("static void BeforeSaveOptions("), /SetValue\(__instance, Enum\.ToObject\(optionsLanguage\.FieldType, \(int\)a\.source\)\);\s*__state = \(int\)a\.uk;/, "GameLang: English for the save");
  assert.match(body("static void AfterSaveOptions("), /SetValue\(__instance, Enum\.ToObject\(optionsLanguage\.FieldType, __state\)\)/, "… and Ukrainian back in memory after it");
  assert.match(body("static List<MethodInfo> SaveMethods()"), /BindingFlags\.DeclaredOnly[\s\S]*!m\.IsAbstract/, "the virtual's bodies, not the static facade (12 bytes: inlined)");
  assert.ok(!/optionsLanguage|gameLanguage|SetValue/.test(body("public override bool Select(string code)")), "the plugin's own switch never touches the saved options");
  assert.match(body("public override string Current"), /if \(!listed\) return null;/, "no list with UK yet: not ready");
  // DEF-254: Harmony's first patch of a Language method runs its static constructor (Player.log, 2026-12-11) - the list
  // and the restore made before the other hooks; made again right after them, before the first scene (no 10 s wait)
  assert.match(early, /try \{ TcWeight\.Hook\(h\); \}[^\n]*\n[^\n]*catch[^\n]*\n\s*Restart\(\);\s*$/, "the start made again after every hook");
  const restart = body("void Restart()");
  assert.match(restart, /if \(!listed\) TcLang\.GetLanguages\(\);[\s\S]*TcLang\.LoadAvailableLanguages\(\);[\s\S]*if \(Failed \|\| !listed \|\| !available \|\| !restoreHooked \|\| !Host\.RememberedUk\) return;[\s\S]*if \(now == uk\) return;[\s\S]*TcLang\.LoadLanguage\(\);/,
    "the list again, then the game's own restore - only while the plugin's memory says Ukrainian and the restore is hooked");
  assert.ok(!/SwitchLanguage|optionsLanguage|SetValue/.test(restart), "the game's own LoadLanguage: its restore answered by AfterRestore, English saved");
  assert.ok(!/ListGrace|listAfter/.test(tc), "no 10 s wait for the list");
  assert.match(body("void Refresh()"), /gmRefresh\.Invoke\(o, null\);[\s\S]*SetOnceAgain\(\);/, "after a switch of the plugin's: the texts the game sets once set again too");
  assert.match(body("static void SetOnceAgain()"), /"SetTextMeshProGameText, Assembly-CSharp"[\s\S]*"UpdateText"/);
  assert.match(body("void AddToMenu()"), /Array\.CreateInstance\(el, langs\.Length \+ 1\)[\s\S]*menuOptions\.SetValue\(null, names\)[\s\S]*map\[uk\] = entry;/, "the menu row's three lists");
});

// DEF-264: TMProOld's ReleaseFallbackMaterial destroyed a material the next sub-mesh was about to get (read from its IL,
// reproduced in the game by a probe, 2026-12-13). The release is deferred to a sweep a frame later, as later TMP does.
test("the plugin's source: Team Cherry's fallback materials released a frame later — counted down, swept only at 0 (DEF-264)", () => {
  const cs = readSrc(LOCALE_SOURCE);
  const tc = cs.slice(cs.indexOf("#if LF_TC\n    /// <summary>Team Cherry"), cs.lastIndexOf("#endif"));
  const at = tc.indexOf("internal static class TcRelease");
  assert.ok(at > -1, "TcRelease is in the Team Cherry part");
  const cls = tc.slice(at, tc.indexOf("\n    }\n", at));
  const body = (name) => { const i = cls.indexOf(name); assert.ok(i > -1, name); return cls.slice(i, cls.indexOf("\n        }\n", i)); };
  const hook = body("public static void Hook(");
  for (const n of ["\"m_fallbackMaterials\"", "\"m_fallbackMaterialLookup\"", "\"FallbackMaterial\"", "\"count\"", "\"fallbackMaterial\"", "\"ReleaseFallbackMaterial\""])
    assert.ok(hook.includes(n), `the game's own cache and count by name: ${n}`);
  assert.match(hook, /if \(missing\.Count > 0\)[\s\S]*return;\s*\}\s*h\.Patch\(release, Method\("BeforeRelease"\), null\);/, "anything missing: not hooked, the game's release stays");
  assert.match(hook, /entry\.IsValueType\) missing\.Add/, "the count set on the game's own object, never on a boxed copy");
  const release = body("static bool BeforeRelease(");
  assert.match(release, /if \(on == null \|\| !on\(\)\) return true;/, "our letters out: the game's own release");
  assert.match(release, /if \(n > 0\) count\.SetValue\(fm, --n\);\s*if \(n < 1\) waiting\[\(long\)key\] = false;\s*return false;/, "counted down (never below 0), queued at 0");
  assert.ok(!/Destroy/.test(release), "nothing destroyed in the release");
  assert.match(release, /catch \(Exception e\) \{ Error\("a release: " \+ e\); return true; \}/, "a failure: the game's own release runs");
  const sweep = body("public static void Frame()");
  assert.match(sweep, /if \(fm == null \|\| \(int\)count\.GetValue\(fm\) > 0\) continue;[\s\S]*fallbacks\.Remove\(kv\.Key\);[\s\S]*lookup\.Remove\(m\.GetInstanceID\(\)\);[\s\S]*Destroy\(m\)/,
    "the sweep: only a material still at 0 leaves the cache and is destroyed");
  assert.match(sweep, /\}\s*waiting\.Clear\(\);\s*$/, "the queue emptied every sweep (the game's own Cleanup never empties its list)");
  assert.match(body("static void BeforeAdd("), /\|\| again\) return;[\s\S]*kept\+\+;/, "logged only for a material held from before its release");
  const early = tc.slice(tc.indexOf("public override void Early()"));
  assert.match(early, /try \{ TcRelease\.Hook\(h, delegate \{ return !Failed && !ownUk; \}\); \}/, "hooked with the fonts' own condition");
  const init = tc.slice(tc.indexOf("public override bool Init()"), tc.indexOf("if (Failed) return false;", tc.indexOf("public override bool Init()")));
  assert.match(init, /TcRelease\.Frame\(\);/, "swept before the adapter is ready too (the menu's texts)");
  const tick = tc.slice(tc.indexOf("public override void Tick()"), tc.indexOf("if (cur == null || cur == last) return;", tc.indexOf("public override void Tick()")));
  assert.match(tick, /TcRelease\.Frame\(\);/, "swept every frame");
});

// TcSheets is pure C#: compiled here with the .NET Framework csc and run against the game's own way of reading a sheet
// (DoSwitch: XmlReader, the first attribute, the content trimmed, then StringExtensions.UnescapeXml — read from its IL).
test("Team Cherry's sheet for Ukrainian, read the way the game reads it: our lines exactly as written, English for the rest (compiled + run)", { skip: !findCsc() && "no .NET Framework csc here" }, () => {
  const cs = readSrc(LOCALE_SOURCE);
  const at = cs.indexOf("    internal sealed class TcSheets");
  const cls = cs.slice(at, cs.indexOf("\n    }\n", at) + 7);
  assert.ok(at > -1 && cls.length > 2000 && !/UnityEngine|Plugin\.|TcLang/.test(cls), "the sheet's builder needs no Unity and no plugin");
  const main = String.raw`using System; using System.Collections.Generic; using System.Globalization; using System.IO; using System.Text;
using System.Text.RegularExpressions; using System.Xml;
namespace T {
${cls}
  static class P {
    static string Esc(string s) { return s.Replace("\\", "\\\\").Replace("\t", "\\t").Replace("\n", "\\n").Replace("\r", "\\r"); }
    static string Unesc(string s) {
      var b = new StringBuilder();
      for (int i = 0; i < s.Length; i++) { char c = s[i]; if (c == '\\' && i + 1 < s.Length) { char n = s[++i]; b.Append(n == 'n' ? '\n' : n == 't' ? '\t' : n == 'r' ? '\r' : n); } else b.Append(c); }
      return b.ToString();
    }
    // the game's Language.DoSwitch + StringExtensions.UnescapeXml
    static List<string[]> Parse(string xml) {
      var d = new List<string[]>();
      using (var r = XmlReader.Create(new StringReader(xml)))
        while (r.ReadToFollowing("entry")) {
          r.MoveToFirstAttribute(); string k = r.Value; r.MoveToElement();
          string v = r.ReadElementContentAsString().Trim();
          d.Add(new string[] { k, v.Replace("&apos;", "'").Replace("&quot;", "\"").Replace("&gt;", ">").Replace("&lt;", "<").Replace("&amp;", "&") });
        }
      return d;
    }
    static void Main(string[] a) {
      string en = File.ReadAllText(a[0], Encoding.UTF8);
      var ours = new Dictionary<string, string>(StringComparer.Ordinal);
      foreach (string l in File.ReadAllLines(a[1], Encoding.UTF8)) { if (l.Length == 0) continue; int t = l.IndexOf('\t'); ours[Unesc(l.Substring(0, t))] = Unesc(l.Substring(t + 1)); }
      int n, mine, gone;
      string uk = TcSheets.Merge(en, ours, File.ReadAllText(a[3], Encoding.UTF8), out n, out mine, out gone);
      var o = new StringBuilder("counts\t" + n + "\t" + mine + "\t" + gone + "\n");
      foreach (var kv in Parse(en)) o.Append("en\t" + Esc(kv[0]) + "\t" + Esc(kv[1]) + "\n");
      foreach (var kv in Parse(uk)) o.Append("uk\t" + Esc(kv[0]) + "\t" + Esc(kv[1]) + "\n");
      File.WriteAllText(a[2], o.ToString(), new UTF8Encoding(false));
    }
  }
}`;
  const EN = ["<?xml version=\"1.0\" encoding=\"utf-8\"?>", "<entries>",
    "<entry name=\"LANG_CURRENT\">English</entry>",
    "<entry name=\"HORNET_NAME\">Hornet</entry>",
    "<entry name=\"SAVE_WARNING\">Saves data automatically.&lt;br&gt;Please do not turn off the software.</entry>",
    "<entry name=\"QUOTE\">From &#8216;Pharloom&#8217;s Folly&#8217; &amp; more</entry>",
    "<entry name=\"TALK\">Ah... stranger.&lt;page&gt;We have met.</entry>",
    "<entry name=\"EMPTY\"/>",
    "<entry name='SINGLE'>Single-quoted</entry>",
    "<entry name=\"A&amp;B\">Fish &amp; chips</entry>",
    "<entry name=\"SPACED\">  padded  </entry>",
    "<entry name=\"LINES\">One\r\nTwo</entry>",
    "<entry name=\"BAD\">Bad</entry>",
    "<entry name=\"HORNET_NAME\">Hornet!</entry>",
    "</entries>"].join("\r\n");
  const OURS = {
    HORNET_NAME: "Хорнет",
    SAVE_WARNING: "Гра зберігається автоматично.<br>Не вимикайте її.",
    TALK: "А... чужинко.<page>\"Ми\" вже 'бачились' & &amp; &lt; &#8217; <b>так</b> &apos;",
    "A&B": "Риба & картопля",
    SINGLE: "Одинарні",
    LINES: "Один\r\nДва\tтаб",
    BAD: "За\u0001йві\u000B зна\uFFFEки 😀",
    SPACED: "",                                                             // left blank on purpose: served empty
    LANG_CURRENT: "Ukrainian",                                              // the native name wins
    GONE: "Цього ключа в грі вже немає",
  };
  const dir = tmp("lf-tcsheet-"), file = (n) => path.join(dir, n);
  fs.writeFileSync(file("t.cs"), main);
  fs.writeFileSync(file("en.xml"), EN);
  fs.writeFileSync(file("ours.tsv"), Object.entries(OURS).map(([k, t]) => `${escapeField(k)}\t${escapeField(t)}`).join("\n") + "\n");
  fs.writeFileSync(file("native.txt"), UKRAINIAN);
  const c = spawnSync(findCsc(), ["/nologo", "/target:exe", `/out:${file("t.exe")}`, file("t.cs")], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stdout);
  const run = spawnSync(file("t.exe"), [file("en.xml"), file("ours.tsv"), file("out.txt"), file("native.txt")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const rows = fs.readFileSync(file("out.txt"), "utf8").trim().split("\n").map((l) => l.split("\t").map(unescapeField));
  assert.deepEqual(rows[0], ["counts", "11", "9", "1"], "11 entries (a self-closing one isn't the extractor's), 9 ours (a key twice, a blank one), 1 no longer in the game");
  const en = rows.filter((r) => r[0] === "en").map((r) => r.slice(1)), uk = rows.filter((r) => r[0] === "uk").map((r) => r.slice(1));
  assert.deepEqual(uk.map((r) => r[0]), en.map((r) => r[0]), "every entry of the English sheet, in its order, the same keys");
  const want = (key, english) => {
    if (key === "LANG_CURRENT") return UKRAINIAN;
    if (!(key in OURS)) return english;
    // the game's XmlReader turns a CR LF into LF (its own English too); a character XML can't hold is left out
    return OURS[key].replace(/\r\n/g, "\n").replace(/[\u0001\u000B\uFFFE]/g, "");
  };
  uk.forEach(([key, shown], i) => assert.equal(shown, want(key, en[i][1]), key));
  assert.equal(uk.find((r) => r[0] === "TALK")[1], "А... чужинко.<page>\"Ми\" вже 'бачились' & &amp; &lt; &#8217; <b>так</b> &apos;", "escapes the translator typed stay as typed");
  assert.equal(uk.find((r) => r[0] === "QUOTE")[1], "From ‘Pharloom’s Folly’ & more", "an untranslated line as the game shows its English");
  assert.equal(uk.find((r) => r[0] === "A&B")[1], "Риба & картопля", "a key's own escapes read as the extractor reads them");
  assert.equal(uk.find((r) => r[0] === "EMPTY")[1], "");
  assert.equal(uk.find((r) => r[0] === "SPACED")[1], "", "a line left blank on purpose: empty, not its English (decision 5)");
  assert.equal(en.find((r) => r[0] === "SPACED")[1], "padded");
});

// Inventory 38 (2026-12-12): each case failed (or hung) before its fix.
test("inventory 38: a DLL cut short in a name — the type reader answers null, never hangs", () => {
  const whole = fakeAssembly(["Game.LongTypeName"]);
  const at = whole.indexOf(Buffer.from("LongTypeName"));
  const file = path.join(tmp("lf-inv38-"), "Cut.dll");
  fs.writeFileSync(file, whole.subarray(0, at + 4));                    // no 0 after "Long": the walk ran past the end
  // in a child with a limit: the old reader looped forever, which no test timeout can stop in the same process
  const url = new URL("../src/install/locale.mjs", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const m = await import(${JSON.stringify(url)}); console.log(JSON.stringify(m.dotnetTypeNames(${JSON.stringify(file)})));`], { encoding: "utf8", timeout: 20000 });
  assert.equal(r.signal, null, "it ended");
  assert.equal(r.stdout.trim(), "null");
  assert.deepEqual([...dotnetTypeNames(writeTmp(whole))], ["Game.LongTypeName"], "the whole file still reads");
});

function writeTmp(buf) { const f = path.join(tmp("lf-inv38-"), "Whole.dll"); fs.writeFileSync(f, buf); return f; }

test("inventory 38: csc's paths go through a response file, quoted — a folder with a comma or a semicolon", async () => {
  assert.equal(rspLine("/reference:C:\\Games, old\\Managed\\A.dll"), '/reference:"C:\\Games, old\\Managed\\A.dll"');
  assert.equal(rspLine("/out:D:\\x;y\\LocaForge.Locale.dll"), '/out:"D:\\x;y\\LocaForge.Locale.dll"');
  assert.equal(rspLine("/define:LF_UL;LF_TC"), "/define:LF_UL;LF_TC");
  assert.equal(rspLine("C:\\a b\\LocaForgeLocale.cs"), '"C:\\a b\\LocaForgeLocale.cs"');
  assert.ok(CMD_ONLY.has("/noconfig"), "csc ignores /noconfig in a response file (CS2023)");
  // the whole compile, with the stand-in reading the response file as csc does: the DLL lands in the comma folder
  const core = tmp("lf-inv38-core-"); put(core, "BepInEx.dll");
  const g = monoGame();
  const out = path.join(tmp("lf-inv38-"), "Games, old; new", "LocaForge.Locale.dll");
  const c = await compileLocalePlugin({ out, core, managed: g.managed, systems: ["ul"], csc: fakeCsc() });
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.ok(fs.existsSync(out));
});

test("inventory 38: the pseudo-translation leaves a line not for translation as it is", () => {
  const v = pseudoView({ source: "en", files: [{ file: "ui", entries: [{ key: "a", source: "PlayerSpawnPoint", target: "", skip: true }, { key: "b", source: "Start", target: "" }] }] });
  assert.equal(v.files[0].entries[0].target, "");
  assert.match(v.files[0].entries[1].target, /^ЇStart /);
});
