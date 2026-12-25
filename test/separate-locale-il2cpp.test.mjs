// The separate locale for Unity IL2CPP games (roadmap U3, IL2CPP steps 1-2): the prebuilt BepInEx 6 plugin
// (tools/localeplugin/il2cpp) — which IL2CPP games may have it (Unity Localization ones: `IL2CPP_ADAPTERS`), staging the
// prebuilt DLL with the same data / memory / settings files, the install / package dispatch (src/install/unity.mjs, with
// a stand-in staging step), its build entry (scripts/localeplugin.mjs, with a stand-in dotnet), and its source held to
// the Mono plugin's rules and the recon's (the C# runs only inside a game).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  separateLocaleEligibility, stageLocalePluginIl2cpp, readBackLocale, parseLocaleData, localeGroups, localeConfigText, il2cppPluginBuilt,
  IL2CPP_ADAPTERS, LOCALE_IL2CPP_DLL, LOCALE_IL2CPP_SOURCE, LOCALE_SOURCE, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG, LOCALE_DLL,
} from "../src/install/locale.mjs";
import { findCore, buildLocalePlugin, CORE_DLLS, PROJECT } from "../scripts/localeplugin.mjs";
import { installUnityRuntime, uninstallUnityRuntime, packageUnityRuntime, UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP, UNITY_LOCALE_GROUP_IL2CPP } from "../src/install/unity.mjs";
import { readRecord } from "../src/install/record.mjs";
const readSrc = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");   // a CRLF checkout reads as LF (DEF-246)

const temps = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const put = (dir, rel, data = "") => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
const pe = () => Buffer.concat([Buffer.from("MZ"), Buffer.alloc(126)]);

/** An IL2CPP game folder: GameAssembly.dll, the data folder with its metadata, no Managed DLLs. */
function il2cppGame() {
  const game = tmp("lf-u3i-game-");
  put(game, "Game.exe", "MZ"); put(game, "GameAssembly.dll", "MZ");
  put(game, "Game_Data/il2cpp_data/Metadata/global-metadata.dat", "meta");
  return { game, dataDir: path.join(game, "Game_Data") };
}
const view = (over = {}) => ({
  source: "en", locales: ["en", "de", "ru"],
  files: [
    { file: "UI", system: "ul", entries: [{ key: "278575787197587456", source: "Play", target: "Грати" }, { key: "12", source: "Quit", target: "" }] },
    { file: "Codex Entries", system: "ul", entries: [{ key: "4559915100446720", source: "A\tB\nC", target: "А\tБ\nВ" }] },
    { file: "UI text", entries: [{ key: "txt_0123456789ab", source: "Play", target: "Грати" }] },
  ],
  ...over,
});

test("the IL2CPP plugin has the Unity Localization adapter (step 2); a plugin with none refuses every IL2CPP game (`il2cpp`)", () => {
  assert.deepEqual([...IL2CPP_ADAPTERS], ["ul"], "I2 and Dialogue System have no IL2CPP adapter yet");
  const { dataDir } = il2cppGame();
  const plugin = put(tmp("lf-u3i-built-"), "LocaForge.Locale.IL2CPP.dll", pe());
  const el = separateLocaleEligibility({ dataDir, view: view(), gameSystem: "Unity Localization", csc: null, il2cppPlugin: plugin });
  assert.equal(el.eligible, true, "the default adapters: a Unity Localization game, no compiler needed"); assert.equal(el.il2cpp, true);
  for (const v of [view(), null]) {
    const no = separateLocaleEligibility({ dataDir, view: v, gameSystem: "Unity Localization", csc: "csc.exe", il2cppAdapters: [], il2cppPlugin: plugin });
    assert.equal(no.eligible, false); assert.equal(no.reason, "il2cpp");
  }
});

test("with an adapter (step 2): the project's system, English, translated lines, the plugin built — no compiler needed", () => {
  const { dataDir } = il2cppGame();
  const plugin = put(tmp("lf-u3i-built-"), "LocaForge.Locale.IL2CPP.dll", pe());
  const base = { dataDir, view: view(), gameSystem: "Unity Localization", csc: null, il2cppAdapters: ["ul"], il2cppPlugin: plugin };
  const el = separateLocaleEligibility(base);
  assert.equal(el.eligible, true); assert.equal(el.il2cpp, true);
  assert.deepEqual(el.systems, ["ul"]); assert.equal(el.lines, 2); assert.equal(el.tables, 2);
  const why = (o) => separateLocaleEligibility({ ...base, ...o }).reason;
  assert.equal(why({ view: null }), "no-project");
  assert.equal(why({ view: view({ locales: ["en", "uk"] }) }), "has-target");
  assert.equal(why({ steamLocales: ["en", "uk"] }), "has-target");
  assert.equal(why({ view: view({ source: "de" }) }), "not-english");
  assert.equal(why({ view: view({ files: view().files.map((f) => ({ ...f, entries: f.entries.map((e) => ({ ...e, target: "" })) })) }) }), "no-lines");
  assert.equal(why({ view: view({ files: [{ file: "UI text", entries: [{ key: "txt_1", source: "Hi", target: "Привіт" }] }] }) }), "re-extract",
    "the game is on Unity Localization, the project holds none of its tables");
  assert.equal(why({ view: view({ files: [{ file: "I2Localization", system: "i2", entries: [{ key: "Menu/Play", source: "Play", target: "Грати" }] }] }), gameSystem: "I2 Localization" }),
    "il2cpp", "a system without an IL2CPP adapter yet");
  assert.equal(why({ il2cppPlugin: path.join(tmp("lf-u3i-none-"), "missing.dll") }), "no-il2cpp-plugin", "this LocaForge was built without the .NET SDK");
  assert.equal(il2cppPluginBuilt(plugin), true);
  assert.equal(il2cppPluginBuilt(put(tmp("lf-u3i-txt-"), "x.dll", "not a PE")), false);
});

test("staging: the prebuilt DLL copied, the same data / memory / settings files; the read-back finds it by its own name", () => {
  const { game } = il2cppGame();
  const plugin = put(tmp("lf-u3i-built-"), "LocaForge.Locale.IL2CPP.dll", pe());
  const stage = tmp("lf-u3i-stage-");
  put(stage, "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "bepinex 6");
  const v = view(), groups = localeGroups(v, "Unity Localization");
  const r = stageLocalePluginIl2cpp(stage, { gameDir: game, view: v, groups, dll: plugin });
  assert.deepEqual(r, { systems: ["ul"], lines: 2, tables: 2, il2cpp: true, dll: LOCALE_IL2CPP_DLL });
  assert.ok(LOCALE_IL2CPP_DLL.startsWith(path.posix.dirname(LOCALE_DLL) + "/"), "next to the Mono plugin's files, in the same folder");
  assert.deepEqual(fs.readFileSync(path.join(stage, ...LOCALE_IL2CPP_DLL.split("/"))), fs.readFileSync(plugin));
  assert.ok(!fs.existsSync(path.join(stage, ...LOCALE_DLL.split("/"))), "no Mono plugin");
  const data = parseLocaleData(fs.readFileSync(path.join(stage, ...LOCALE_DATA.split("/")), "utf8"));
  assert.equal(data.count, 2); assert.equal(data.lines[1].text, "А\tБ\nВ");
  assert.match(fs.readFileSync(path.join(stage, ...LOCALE_STATE.split("/")), "utf8"), /^last=uk$/m, "the first start is Ukrainian");
  const cfg = fs.readFileSync(path.join(stage, ...LOCALE_CONFIG.split("/")), "utf8");
  assert.match(cfg, /# Setting type: String\n# Default value: L \+ LeftAlt\nHotkey = L \+ LeftAlt/, "BepInEx 6 for IL2CPP has no KeyboardShortcut: a String in its text");
  assert.match(localeConfigText(), /# Setting type: KeyboardShortcut/, "the Mono plugin's settings unchanged");
  assert.deepEqual(readBackLocale(stage, r), { ok: true, lines: 2, dllBytes: 128 });
  assert.match(readBackLocale(stage, { lines: 2 }).error, /DLL is not in the game/, "the Mono name is not the IL2CPP plugin");
  // what can't go in throws before anything is staged
  const empty = tmp("lf-u3i-empty-");
  assert.throws(() => stageLocalePluginIl2cpp(empty, { gameDir: game, view: v, groups, dll: path.join(empty, "none.dll") }), /no plugin for IL2CPP games/);
  assert.throws(() => stageLocalePluginIl2cpp(empty, { gameDir: game, view: v, groups, dll: plugin }), /no BepInEx 6 for IL2CPP/);
  assert.throws(() => stageLocalePluginIl2cpp(stage, { gameDir: game, view: v, groups: { ul: ["No such table"] }, dll: plugin }), /nothing translated/);
  assert.deepEqual(fs.readdirSync(empty), [], "nothing written when refused");
  // the game's own BepInEx 6 counts too (the install kept another mod's)
  put(game, "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "theirs");
  assert.equal(stageLocalePluginIl2cpp(empty, { gameDir: game, view: v, groups, dll: plugin }).lines, 2);
});

test("the build entry: the core folder from --core, then LOCAFORGE_BEPINEX6_CORE, then the cache; no SDK / no core said", () => {
  const core = (name) => { const d = tmp(`lf-u3i-${name}-`); for (const n of CORE_DLLS) put(d, n, "dll"); return d; };
  const a = core("arg"), e = core("env"), c = core("cache"), half = tmp("lf-u3i-half-");
  put(half, "BepInEx.Core.dll", "dll");
  assert.equal(findCore({ arg: a, env: e, cache: c }).from, "--core");
  assert.equal(findCore({ arg: half, env: e, cache: c }).from, "LOCAFORGE_BEPINEX6_CORE", "a folder without all five DLLs isn't one");
  assert.equal(findCore({ env: "", cache: c }).dir, path.resolve(c));
  assert.equal(findCore({ env: "", cache: half }), null);
  const calls = [];
  const run = (sdk, status = 0) => (cmd, args, opts) => {
    calls.push([cmd, ...args, opts?.cwd || ""]);
    if (args[0] === "--list-sdks") return { status: 0, stdout: sdk };
    return { status, stdout: "build output", stderr: "" };
  };
  assert.deepEqual(buildLocalePlugin({ core: a, run: run("") }), { error: "no-sdk" });
  assert.deepEqual(buildLocalePlugin({ env: "", cache: half, run: run("8.0.121 [C:\\dotnet\\sdk]") }), { error: "no-core" });
  calls.length = 0;
  const r = buildLocalePlugin({ core: a, run: run("8.0.121 [C:\\dotnet\\sdk]", 1) });
  assert.equal(r.error, "build");
  const b = calls.find((x) => x[1] === "build");
  assert.deepEqual(b.slice(0, 5), ["dotnet", "build", PROJECT, "-c", "Release"]);
  assert.ok(b.includes(`-p:BepInExCore=${path.resolve(a)}`), "built against the core folder found");
  assert.equal(b.at(-1), path.dirname(PROJECT), "run in the project's folder: its nuget.config (no package source) applies");
});

test("the project: net6.0, BepInEx 6's five core DLLs only, never copied out, no game interop; offline restore", () => {
  const dir = path.dirname(PROJECT), proj = fs.readFileSync(PROJECT, "utf8");
  assert.match(proj, /<TargetFramework>net6\.0<\/TargetFramework>/);
  assert.match(proj, /<Nullable>disable<\/Nullable>/); assert.match(proj, /<LangVersion>latest<\/LangVersion>/);
  const refs = [...proj.matchAll(/<Reference Include="([^"]+)"><HintPath>\$\(BepInExCore\)\\([^<]+)<\/HintPath><Private>false<\/Private><\/Reference>/g)];
  assert.deepEqual(refs.map((m) => `${m[1]}.dll`).sort(), [...CORE_DLLS].sort());
  assert.equal((proj.match(/<Reference /g) || []).length, 5, "nothing else is referenced");
  assert.match(proj, /\$\(LOCAFORGE_BEPINEX6_CORE\)/, "the env var names the core folder");
  assert.match(fs.readFileSync(path.join(dir, "nuget.config"), "utf8"), /<packageSources>\s*<clear \/>\s*<\/packageSources>/, "offline");
  const gi = fs.readFileSync(path.join(path.dirname(LOCALE_SOURCE), "..", "..", ".gitignore"), "utf8");
  for (const d of ["bin/", "obj/", ".bepinex6/"]) assert.ok(gi.includes(`tools/localeplugin/il2cpp/${d}`), `${d} never committed`);
});

// The IL2CPP plugin mirrors the Mono one: what can be the same text is the same text (the data file's reader, the
// memory, XUnity's switch, the adapter seam), and the rules its core keeps are held here as for the Mono source.
test("the IL2CPP source: the Mono plugin's data file, memory, XUnity switch and adapter seam, character for character", () => {
  const mono = readSrc(LOCALE_SOURCE), il = readSrc(LOCALE_IL2CPP_SOURCE);
  const shared = (cs) => cs.slice(cs.indexOf("    /// <summary>locale.tsv: tab-separated lines"), cs.indexOf("\n    }\n", cs.indexOf("internal abstract class Adapter")) + 7);
  assert.ok(shared(mono).length > 5000);
  assert.equal(shared(il), shared(mono));
  for (const m of ['GetField("Current"', 'GetField("_isInTranslatedMode"', 'GetMethod("ToggleTranslation"']) assert.ok(il.includes(m), m);
  assert.ok(![...il].some((c) => c.charCodeAt(0) > 127), "the source stays ASCII");
  assert.match(il, /public class Plugin : BasePlugin/); assert.match(il, /public const string Id = "locaforge\.locale";/, "the same id: the same cfg file");
  assert.match(il, /public const string DefaultHotkey = "L \+ LeftAlt";/, "the default stays left Alt + L");
});

test("the IL2CPP source: never Russian, its driver on a hidden object of its own, no switch while a scene loads", () => {
  const cs = readSrc(LOCALE_IL2CPP_SOURCE);
  const plugin = cs.slice(cs.indexOf("public class Plugin : BasePlugin"), cs.indexOf("public static class Driver"));
  const body = (name) => { const i = plugin.indexOf(name); assert.ok(i > -1, name); return plugin.slice(i, plugin.indexOf("\n        }", i)); };
  const isRu = body("internal static bool IsRussian(string s)");
  for (const c of ['"ru"', '"rus"', '"russian"']) assert.ok(isRu.includes(c), `IsRussian knows ${c}`);
  assert.match(body("bool SelectSafe(string code)"), /if \(IsRussian\(code\)\)[^\n]*return false;[\s\S]*primary\.Select\(code\)/);
  assert.equal(plugin.split("primary.Select(").length - 1, 1, "every selection goes through SelectSafe");
  assert.match(body("string Back()"), /!IsRussian\(p\) && primary\.Has\(p\)[\s\S]*primary\.SourceCode;[\s\S]*!IsRussian\(s\)/);
  for (const line of plugin.split("\n").filter((l) => /state\.Previous = /.test(l))) assert.match(line, /if \(!IsRussian\((code|cur)\)\)[^;]*state\.Previous = (code|cur)/, line.trim());
  const step = body("void Step()");
  assert.ok(step.indexOf('CanSwitch("selecting Ukrainian")') > -1 && step.indexOf('CanSwitch("selecting Ukrainian")') < step.indexOf("SelectSafe(Uk)"));
  assert.ok(step.indexOf("selecting Ukrainian (") < step.indexOf("SelectSafe(Uk)"), "said before the switch");
  assert.match(step, /if \(toggleWanted && CanSwitch\("the hotkey"\)\) \{ toggleWanted = false; Toggle\(\); \}/);
  assert.match(body("bool CanSwitch(string what)"), /Scenes\.Loading/);
  const driver = cs.slice(cs.indexOf("public static class Driver"), cs.indexOf("internal sealed class LocaleData"));
  assert.match(driver, /public static void Tick\(\) \{ Plugin p = Plugin\.Instance; if \(!ReferenceEquals\(p, null\)\) p\.Frame\(\); \}/);
  assert.ok(!/\bp\s*[!=]=\s*null/.test(driver), "no Unity == / != on the plugin");
  assert.match(driver, /hide\.SetValue\(obj, Enum\.ToObject\(flags, 61\)\);[\s\S]{0,120}keep\.Invoke\(null, new\[\] \{ obj \}\);[\s\S]*RegisterTypeInIl2Cpp\(type\)[\s\S]*AddComponent/,
    "HideAndDontSave (61) + DontDestroyOnLoad, then the registered driver added");
  assert.match(driver, /IL2CPPChainloader\.AddUnityComponent\(type\)/, "BepInEx's object only as the fallback");
  const scenes = cs.slice(cs.indexOf("internal static class Scenes"), cs.indexOf("internal static class Interop"));
  assert.match(scenes, /"sceneCount"[\s\S]*"GetSceneAt"[\s\S]*"isLoaded"/);
  const input = cs.slice(cs.indexOf("internal static class GameInput"), cs.indexOf("internal sealed class Hotkey"));
  assert.match(input, /"UnityEngine\.Input"[\s\S]*"UnityEngine\.InputSystem\.Keyboard"/, "the legacy input first, the Input System as the fallback");
  assert.match(input, /static void Neither\(string why\)\s*\{\s*mode = -1;/, "neither: said once, never polled again");
  const systems = cs.slice(cs.indexOf("internal static class Systems"), cs.indexOf("internal static class GameInput"));
  assert.match(systems, /NEVER read UL's internal dictionaries through interop/, "the recon's rules next to where the UL adapter goes");
  assert.match(systems, /Tables registered BEFORE the switch die at it/);
  assert.match(systems, /public static Adapter Make\(Found f, Plugin host\)\s*\{\s*if \(f\.Id == "ul"\) return new UlAdapter\(host\);\s*return null;\s*\}/,
    "Unity Localization only (IL2CPP_ADAPTERS = [\"ul\"])");
  assert.match(body("bool CanSwitch(string what)"), /scene == null && since >= Settle/, "no switch within Settle seconds of a scene load or the start");
  const watch = body("void Watch(object _)");
  assert.ok(!/Interop\.|primary|Scenes\.|GameInput/.test(watch), "the watchdog thread touches no Unity or interop API");
});

test("a hook BepInEx's library put on a method of the game is taken back; Unity's own function, or no way to tell, is left alone (DEF-277)", () => {
  const cs = readSrc(LOCALE_IL2CPP_SOURCE);
  const load = cs.slice(cs.indexOf("public override void Load()"), cs.indexOf("// -- the watchdog"));
  const at = ["FieldValueHook.Check();", "LocaleData.Read(", "Driver.Start()"].map((s) => load.indexOf(s));
  assert.ok(at.every((x) => x > -1) && at[0] < at[1], "first of all: also when the plugin then stays off");
  assert.ok(load.lastIndexOf("FieldValueHook.Check();") > at[2], "again once the driver's own type made the library set its hooks");
  const hook = cs.slice(cs.indexOf("internal static class FieldValueHook"), cs.indexOf("internal sealed class LocaleData"));
  assert.match(hook, /if \(Reaches\([^\n]*\) return;[\s\S]*PutBack\(/, "the right function is never touched");
  assert.match(hook, /return seen\.Contains\(to\) \|\| seen\.Count < MinFunctions \|\| seen\.Count >= MaxFunctions;/, "can't tell = left alone");
  assert.match(hook, /if \(last >= Start\) return "/, "code that isn't the file's is never written over");
  assert.ok(!/DllImport|VirtualProtect/.test(cs), "no memory call of its own: BepInEx's MonoMod does it (scanners)");
});

// ── the Unity Localization adapter (step 2): what the IL2CPP recon set (deferred-work.md → U3 → IL2CPP) ──
test("the UL adapter: English held before \"uk\" is listed, tables served on the game's own ask, UL's dictionaries never read", () => {
  const cs = readSrc(LOCALE_IL2CPP_SOURCE);
  const ul = cs.slice(cs.indexOf("internal sealed class UlAdapter : Adapter"), cs.indexOf("internal static class GameInput"));
  assert.ok(ul.length > 10000);
  const body = (name) => { const i = ul.indexOf(name); assert.ok(i > -1, name); return ul.slice(i, ul.indexOf("\n        }\n", i)); };
  for (const m of ['"TableOperations"', '"SharedTableDataOperations"', "get_TableOperations", "TableOperations["]) assert.ok(!cs.includes(m), `never ${m}: the recon's AccessViolation`);
  // the English: every table loaded (GetAllTables) and held at once (UL releases that operation the next frame), each table's own operation held too
  const locales = body("void Locales()");
  assert.match(locales, /Interop\.Call\(db, null, "GetAllTables", new\[\] \{ source \}\);\s*\/\/[^\n]*\n\s*warm = Hold\(all/, "held right after it is asked for");
  assert.match(locales, /if \(Plugin\.LangIs\(c, Host\.Uk\)\) \{ own = c; break; \}[\s\S]*?if \(own != null\)\s*\{\s*Failed = true;/, "a game with its own uk (uk-UA too, by the base): our tables stay out");
  const english = body("bool English()");
  assert.match(english, /Hold\(Interop\.Call\(db, null, "GetTableAsync"/, "each English table's operation held");
  const order = ["CreateLocale", "Build(t)", "Hook()", '"AddLocale"', "Subscribe()", "live = this", "registered = true"].map((s) => english.indexOf(s));
  assert.ok(order.every((x) => x > -1) && order.every((x, i) => i === 0 || x > order[i - 1]), "uk made, tables built, the hook in place — only then uk into the game's list");
  // a copy: every English entry, ours over it by id, IsSmart copied, kept from Unity's asset GC
  const build = body("void Build(Table t)");
  assert.match(build, /KeepLoaded\(to\)/); assert.match(build, /"SharedData", shared/); assert.match(build, /Interop\.Get\(uk, "Identifier"\)/);
  assert.match(build, /if \(!ours\) text = \(string\)value\.GetValue\(en\);/, "an untranslated entry keeps its English");
  assert.match(build, /smart\.SetValue\(made, true\)/, "IsSmart copied");
  // the hook: a prefix registers ours BEFORE UL looks the table up; the string database only (the code is shared)
  assert.match(body("bool Hook()"), /"GetTableAsync"[\s\S]*harmony\.Patch\(target, prefix: [^\n]*"Before"[^\n]*postfix: [^\n]*"After"/);
  const asking = body("bool Asking(object inst, object[] args)");
  assert.match(asking, /if \(p != dbPtr\)[\s\S]*return false;[\s\S]*if \(!isUk\) return false;[\s\S]*if \(!Registered\(name\)\) Serve\(name\);/);
  assert.match(body("static void Before("), /if \(a == null \|\| busy \|\| a\.Failed\) return;\s*busy = true;[\s\S]*catch \(Exception e\) \{ a\.Trouble/, "never re-entered, never throws into the game");
  // served: the English SharedTableData of THAT moment, a completed operation, UL's own registration
  const serve = body("void Serve(string name)");
  const s = ['Interop.Get(t.English, "SharedData")', 'Interop.Set(t.Uk, "SharedData", shared)', "createOp.Invoke(rm", "registerOp.Invoke(db"].map((x) => serve.indexOf(x));
  assert.ok(s.every((x) => x > -1) && s.every((x, i) => i === 0 || x > s[i - 1]), "the English's SharedData set on ours right before it is registered");
  assert.match(serve, /if \(!Alive\(t\.English\) \|\| !Alive\(shared\)\) \{ Again\(t\); continue; \}/, "an English table gone: loaded and held again, never a table without SharedTableData");
  // an answer that isn't ours: refreshed (English, then Ukrainian again) only when the game is free, at most 3 times, quietly
  const tick = body("public override void Tick()");
  assert.match(tick, /Host\.CanSwitch\("refreshing the Ukrainian tables"\)/);
  assert.match(tick, /refreshes >= 3/);
  assert.match(tick, /quiet = true;\s*try\s*\{\s*Interop\.SetStatic\(tLS, "SelectedLocale", source\);\s*Interop\.SetStatic\(tLS, "SelectedLocale", uk\);/);
  assert.match(body("void Seen(object l)"), /if \(quiet \|\|[^\n]*return;[^\n]*\n\s*Changed\(code\);/, "our own refresh is not the player's choice");
  // the plugin selects only through Select (the host's SelectSafe: never Russian) or the refresh's English + uk
  assert.equal(ul.split('SetStatic(tLS, "SelectedLocale"').length - 1, 3);
  assert.match(body("public override bool Select(string code)"), /Interop\.SetStatic\(tLS, "SelectedLocale", l\);/);
});

// ── the install / package dispatch (src/install/unity.mjs): an IL2CPP game gets the prebuilt plugin, nothing compiled ──
function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out[path.relative(base, p).split(path.sep).join("/") + "/"] = "dir"; snapshot(p, base, out); }
    else out[path.relative(base, p).split(path.sep).join("/")] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
  }
  return out;
}
/** install_runtime.py's stand-in: BepInEx 6 for IL2CPP + XUnity + the overlay's file in a staging tree. */
function il2cppStager() {
  return async (_gameDir, _viewFile, target) => {
    const stage = tmp("lf-u3i-stage-");
    put(stage, "BepInEx/core/BepInEx.Core.dll", "bepinex 6"); put(stage, "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "bepinex 6 il2cpp");
    put(stage, "dotnet/coreclr.dll", "dotnet"); put(stage, "winhttp.dll", "doorstop");
    put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "xuat");
    put(stage, `BepInEx/Translation/${target}/Text/_LocaForge.txt`, "Play=Грати");
    return { stage, result: { il2cpp: true, bepinex: true, xuat: true, translations: 1, errors: [] } };
  };
}

test("the install (and the pseudo-translation, the same call): an IL2CPP game gets the prebuilt plugin; removal leaves it as it was", async () => {
  const { game, dataDir } = il2cppGame();
  const plugin = put(tmp("lf-u3i-built-"), "LocaForge.Locale.IL2CPP.dll", pe());
  const before = snapshot(game);
  const v = view(), groups = localeGroups(v, "Unity Localization");
  // csc: a compiler that can't run — an IL2CPP game never compiles
  const r = await installUnityRuntime(game, "-", "uk", { check: true, locale: { dataDir, view: v, groups, dll: plugin, csc: ["no-such-compiler"] }, stageRuntime: il2cppStager() });
  assert.deepEqual({ ...r.separateLocale, readBack: undefined }, { systems: ["ul"], lines: 2, tables: 2, il2cpp: true, readBack: undefined });
  assert.equal(r.separateLocale.readBack.ok, true);
  const rec = readRecord(game);
  assert.deepEqual(rec.meta.separateLocale, { systems: ["ul"], lines: 2, tables: 2, il2cpp: true });
  assert.equal(rec.meta.check, true);
  for (const f of [LOCALE_IL2CPP_DLL, LOCALE_DATA, LOCALE_STATE, LOCALE_CONFIG]) assert.ok(rec.created.includes(f), f);
  assert.ok(!rec.created.includes(LOCALE_DLL), "no Mono plugin");
  assert.deepEqual(fs.readFileSync(path.join(game, ...LOCALE_IL2CPP_DLL.split("/"))), fs.readFileSync(plugin));
  // the plugin at runtime: its memory, BepInEx's log and interop folder change — removal still takes everything of ours
  put(game, LOCALE_STATE, "last=en\nprevious=en\n"); put(game, "BepInEx/LogOutput.log", "LocaForge.Locale: uk registered");
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before, "every file and folder as before");
});

test("a package's Unity part for an IL2CPP game: the prebuilt plugin in its own locale group (skipped only for a pre-Il2CppInterop BepInEx 6)", async () => {
  const { dataDir } = il2cppGame();
  const plugin = put(tmp("lf-u3i-built-"), "LocaForge.Locale.IL2CPP.dll", pe());
  const v = view(), stageDir = tmp("lf-u3i-pkg-");
  const part = await packageUnityRuntime(dataDir, "-", "uk", stageDir, { locale: { view: v, groups: localeGroups(v, "Unity Localization"), dll: plugin }, stageRuntime: il2cppStager() });
  assert.deepEqual(part.separateLocale, { systems: ["ul"], lines: 2, tables: 2, il2cpp: true });
  assert.deepEqual(part.groups, [...UNITY_PACKAGE_GROUPS, UNITY_LOCALE_GROUP_IL2CPP]);
  assert.equal(UNITY_LOCALE_GROUP_IL2CPP.skipIfPresent, "BepInEx/core/BepInEx.IL2CPP.dll");
  assert.deepEqual(UNITY_LOCALE_GROUP_IL2CPP.paths, UNITY_LOCALE_GROUP.paths, "the same files as the Mono plugin's group");
  assert.notEqual(UNITY_LOCALE_GROUP.skipIfPresent, UNITY_LOCALE_GROUP_IL2CPP.skipIfPresent, "BepInEx.Core.dll is in every BepInEx 6: not the IL2CPP rule");
  const files = path.join(stageDir, "files");
  assert.deepEqual(readBackLocale(files, { lines: 2, dll: LOCALE_IL2CPP_DLL }), { ok: true, lines: 2, dllBytes: 128 });
  const { readme } = await import("../src/package/build.mjs");
  const text = (il2cpp) => readme({ game: { name: "G" }, tool: "LocaForge 1", install: { files: [] }, translation: { version: "1", play: "auto", separateLocale: { lines: 2, ...(il2cpp ? { il2cpp } : {}) } } });
  assert.match(text(true), /Перший запуск гри після встановлення триває довше/);
  assert.doesNotMatch(text(false), /Перший запуск/, "the Mono README as before");
});
