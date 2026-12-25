// Inventory 6b #8, #10, #11 (2026-12-04): what the packages carry that others made, and what they must never carry.
// - pack-linux ships what the Windows build ships of tools/ (never what the app downloaded or found on this PC) and
//   THIRD-PARTY-NOTICES.txt; its strip list is checked against scripts/build.ps1's and release.mjs's own.
// - THIRD-PARTY-NOTICES.txt names the code ported into src/ (smaz's BSD-3-Clause codebook in src/godot/smaz.mjs).
// - A player package carries the licence of every runtime part among its files (BepInEx, Doorstop, HarmonyX, MonoMod,
//   Mono.Cecil, XUnity.AutoTranslator) — the file names below are the ones a real BepInEx 5 + XUnity 5.6.2 install and a
//   BepInEx 6 IL2CPP one carry (seen in two installed games' folders, read only).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { NOT_SHIPPED, shipped, leakedFiles, noticesText, INCLUDE_FILES } from "../scripts/pack-linux.mjs";
import { render, PORTED } from "../scripts/notices.mjs";
import { runtimeParts, runtimeNotices, LICENSES_DIR } from "../src/package/notices.mjs";
import { buildPackage, readme } from "../src/package/build.mjs";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registry } from "../src/plugins/registry.mjs";
import * as store from "../src/translate/store.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const touch = (root, rel, data = "x") => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

// ── #8: pack-linux ──────────────────────────────────────────────────────────────────────────────────────────────

/** The tools/ paths scripts/build.ps1 strips from the Windows build (read from the script itself, so the two can't drift). */
function buildPs1Strips() {
  const ps = fs.readFileSync(path.join(REPO, "scripts", "build.ps1"), "utf8");
  const strs = (s) => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(/\\/g, "/"));
  const out = [];
  const dl = ps.match(/foreach \(\$dl in @\(([^)]*)\)\)/);
  assert.ok(dl, "build.ps1's list of what the app downloaded");
  out.push(...strs(dl[1]));
  for (const m of ps.matchAll(/\$\w+ = Join-Path \$out "(tools\\[^"]+)"; if \(Test-Path \$\w+\) \{ Remove-Item/g)) out.push(m[1].replace(/\\/g, "/"));
  const lp = ps.match(/\$lpOut = Join-Path \$out "([^"]+)"/), lpDirs = ps.match(/foreach \(\$d in @\(([^)]*)\)\) \{ \$p = Join-Path \$lpOut/);
  assert.ok(lp && lpDirs, "build.ps1's IL2CPP plugin build output");
  for (const d of strs(lpDirs[1])) out.push(`${lp[1].replace(/\\/g, "/")}/${d}`);
  return out;
}

test("pack-linux: never ships what build.ps1 strips — what the app downloaded or found on this PC", () => {
  const strips = buildPs1Strips();
  for (const need of ["tools/python", "tools/cpp2il", "tools/media", "tools/oodle-dll.json", "tools/repak", "tools/uetool"]) {
    assert.ok(strips.includes(need), `build.ps1 still strips ${need}`);
  }
  for (const p of strips) {
    assert.ok(NOT_SHIPPED.includes(p), `pack-linux's NOT_SHIPPED lists ${p}`);
    assert.equal(shipped(p), false, p);
    assert.equal(shipped(`${p}/some/file.bin`), false, `${p}/…`);
  }
  for (const p of ["tools/media/whisper/ggml-large.bin", "tools/media/ffmpeg/ffmpeg", "tools/oodle-dll.json", "tools\\media\\x.bin",
    "tools/python/bin/python3", "tools/__pycache__/a.pyc", "tools/localeplugin/il2cpp/obj/project.assets.json"]) {
    assert.equal(shipped(p), false, p);
  }
  // what the app needs stays: the Python tools, oodle.exe (run through Wine), the plugin's sources, src/, the interface
  for (const p of ["tools/extract_unity.py", "tools/install_runtime.py", "tools/oodle.exe", "tools/localeplugin/il2cpp/LocaleIl2Cpp.cs",
    "src/godot/pck.mjs", "gui/dist/index.html", "configs/x.json", "THIRD-PARTY-NOTICES.txt", ...INCLUDE_FILES]) {
    assert.equal(shipped(p), true, p);
  }
});

test("pack-linux: never ships what stays private — the agents' docs, every CLAUDE.md, the internal docs/", () => {
  for (const p of [".agent/context/decisions.md", "CLAUDE.md", "src/plugins/CLAUDE.md", "docs/HISTORY.md", "docs/ROADMAP.md", ".claude/launch.json"]) {
    assert.equal(shipped(p), false, p);
  }
  for (const p of ["docs", "docs/GUIDE.md", "docs/LINUX.md", "README.md"]) assert.equal(shipped(p), true, p);
});

test("pack-linux: release.mjs's private paths are never staged either", () => {
  const rel = fs.readFileSync(path.join(REPO, "scripts", "release.mjs"), "utf8");
  const m = rel.match(/const PRIVATE = \/(.+)\/i;/);
  assert.ok(m, "release.mjs's PRIVATE");
  const PRIVATE = new RegExp(m[1], "i");
  for (const p of ["tools/python/python.exe", "tools/media/whisper/model.bin", "tools/oodle-dll.json"]) {
    assert.ok(PRIVATE.test(`LocaForge/${p}`), `release.mjs calls ${p} private`);
    assert.equal(shipped(p), false, p);
  }
});

test("pack-linux: leakedFiles finds a staged file that never ships; THIRD-PARTY-NOTICES.txt is not one", () => {
  const stage = tmp("lf-6b-stage-");
  try {
    for (const f of ["src/a.mjs", "tools/extract_unity.py", "tools/oodle.exe", "tools/oodle-dll.json", "tools/media/whisper/m.bin",
      "tools/cpp2il/123/Assembly-CSharp.dll", "THIRD-PARTY-NOTICES.txt", "START-HERE.txt", "LocaForge.sh"]) touch(stage, f);
    assert.deepEqual(leakedFiles(stage).sort(), ["tools/cpp2il", "tools/media", "tools/oodle-dll.json"]);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
});

test("pack-linux: its THIRD-PARTY-NOTICES.txt — the interface's packages with their licence texts, and smaz's BSD-3; none without the list", () => {
  const root = tmp("lf-6b-notices-");
  try {
    const dist = path.join(root, "dist"), nm = path.join(root, "node_modules");
    touch(dist, "bundled-packages.json", JSON.stringify(["fake-pkg", "@scope/nolic"]));
    touch(nm, "fake-pkg/package.json", JSON.stringify({ name: "fake-pkg", version: "1.2.3", license: "MIT" }));
    touch(nm, "fake-pkg/LICENSE", "The fake package's own MIT text");
    touch(nm, "@scope/nolic/package.json", JSON.stringify({ name: "@scope/nolic", version: "0.1.0", license: "ISC" }));
    const n = noticesText(dist, nm);
    assert.ok(n, "the notices are written");
    assert.match(n.text, /fake-pkg 1\.2\.3 — MIT/);
    assert.match(n.text, /The fake package's own MIT text/);
    assert.match(n.text, /@scope\/nolic 0\.1\.0 — ISC \(ships no licence file\)/);
    assert.deepEqual(n.without, ["@scope/nolic"]);
    assert.match(n.text, /Code ported into LocaForge's own sources \(src\/\)/);
    assert.match(n.text, /smaz .* — BSD-3-Clause/);
    assert.match(n.text, /Redistribution and use in source and binary forms/);
    assert.doesNotMatch(n.text, /runtime\/node\/node\.exe/, "the Linux package bundles no Node");
    fs.rmSync(path.join(dist, "bundled-packages.json"));
    assert.equal(noticesText(dist, nm), null, "no list of the interface's packages → no notices → no package");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── #11: the Windows build's notices (scripts/notices.mjs, run by build.ps1) carry smaz ──────────────────────────

test("notices: render() and the CLI build.ps1 runs both carry the ported smaz codebook's BSD-3-Clause text", () => {
  assert.ok(PORTED.some((p) => /smaz/.test(p.name) && p.license === "BSD-3-Clause" && p.texts.length));
  const text = render({ node: { version: "v22.0.0" }, npm: [], crates: null });
  assert.match(text, /smaz/);
  assert.match(text, /Neither the name of/);
  const root = tmp("lf-6b-cli-");
  try {
    touch(root, "dist/bundled-packages.json", "[]");
    const out = path.join(root, "THIRD-PARTY-NOTICES.txt");
    const r = spawnSync(process.execPath, [path.join(REPO, "scripts", "notices.mjs"), out, "--gui", path.join(root, "dist")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const written = fs.readFileSync(out, "utf8");
    assert.match(written, /Code ported into LocaForge's own sources/);
    assert.match(written, /BSD-3-Clause/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ── #10: the player package's runtime licences ───────────────────────────────────────────────────────────────

// A Unity Mono package's runtime as BepInEx 5.4.23 + XUnity 5.6.2 lay it out (the names of a real install)
const MONO = [
  "winhttp.dll", "doorstop_config.ini", ".doorstop_version",
  ...["0Harmony.dll", "0Harmony.xml", "0Harmony20.dll", "BepInEx.Harmony.dll", "BepInEx.Harmony.xml", "BepInEx.Preloader.dll", "BepInEx.dll",
    "BepInEx.xml", "HarmonyXInterop.dll", "Mono.Cecil.Mdb.dll", "Mono.Cecil.Pdb.dll", "Mono.Cecil.Rocks.dll", "Mono.Cecil.dll",
    "MonoMod.RuntimeDetour.dll", "MonoMod.Utils.dll", "XUnity.Common.dll"].map((f) => `BepInEx/core/${f}`),
  "BepInEx/plugins/XUnity.AutoTranslator/ExIni.dll", "BepInEx/plugins/XUnity.AutoTranslator/Translators/GoogleTranslate.dll",
  "BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll", "BepInEx/plugins/XUnity.ResourceRedirector/XUnity.ResourceRedirector.dll",
  "BepInEx/plugins/LocaForge.Locale/LocaForge.Locale.dll", "BepInEx/config/AutoTranslatorConfig.ini", "BepInEx/Translation/uk/Text/_LocaForge.txt",
];

test("package notices: each runtime part among the files, with its licence; ours and the text files are not third-party", () => {
  const { parts, unknown } = runtimeParts(MONO);
  assert.deepEqual(parts.map((p) => `${p.name} ${p.license}`),
    ["BepInEx LGPL-2.1", "Unity Doorstop LGPL-2.1", "HarmonyX MIT", "MonoMod MIT", "Mono.Cecil MIT", "XUnity.AutoTranslator MIT"]);
  const by = Object.fromEntries(parts.map((p) => [p.name, p]));
  assert.deepEqual(by["BepInEx"].files, ["BepInEx/core/BepInEx.Harmony.dll", "BepInEx/core/BepInEx.Harmony.xml", "BepInEx/core/BepInEx.Preloader.dll",
    "BepInEx/core/BepInEx.dll", "BepInEx/core/BepInEx.xml"]);
  assert.deepEqual(by["Unity Doorstop"].files, ["winhttp.dll", "doorstop_config.ini", ".doorstop_version"]);
  assert.deepEqual(by["HarmonyX"].files, ["BepInEx/core/0Harmony.dll", "BepInEx/core/0Harmony.xml", "BepInEx/core/0Harmony20.dll"]);
  assert.equal(by["XUnity.AutoTranslator"].files.length, 5, "XUnity.Common + the plugin folders' DLLs (ExIni, Translators/)");
  // the LGPL parts get the FSF's text (on disk), the MIT ones the MIT text naming the project
  assert.match(by["BepInEx"].text, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1, February 1999/);
  assert.match(by["MonoMod"].text, /^MIT License[\s\S]*the authors of https:\/\/github\.com\/MonoMod\/MonoMod[\s\S]*WITHOUT WARRANTY OF ANY KIND/);
  assert.ok(parts.every((p) => p.text && !p.own), "every part has a text; no project's own licence file is in the repo yet");
  assert.deepEqual(unknown, ["BepInEx/core/HarmonyXInterop.dll"], "a DLL no part claims is listed — LocaForge.Locale.dll is ours");
  assert.ok(fs.existsSync(path.join(LICENSES_DIR, "LGPL-2.1.txt")));
});

test("package notices: a project's own licence file wins; the notice files say what they cover; a big unknown folder is one line", () => {
  const dir = tmp("lf-6b-lic-");
  try {
    fs.copyFileSync(path.join(LICENSES_DIR, "LGPL-2.1.txt"), path.join(dir, "LGPL-2.1.txt"));
    fs.writeFileSync(path.join(dir, "XUnity.AutoTranslator.txt"), "MIT License\n\nCopyright (c) 2018 the real holder\n");
    const il2cpp = ["BepInEx/core/BepInEx.Core.dll", "BepInEx/core/BepInEx.Unity.IL2CPP.dll", "BepInEx/core/Il2CppInterop.Runtime.dll",
      "BepInEx/core/XUnity.Common.dll", ...Array.from({ length: 8 }, (_, i) => `BepInEx/core/Cpp2IL.Part${i}.dll`),
      ...Array.from({ length: 12 }, (_, i) => `dotnet/System.Part${i}.dll`), "dotnet/ThirdPartyNotices.txt"];
    const n = runtimeNotices(il2cpp, { licensesDir: dir });
    assert.deepEqual(n.map((x) => x.name), ["licenses/BepInEx — LGPL-2.1.txt", "licenses/XUnity.AutoTranslator — MIT.txt", "licenses/Microsoft .NET Runtime — MIT.txt", "licenses/Other files.txt"]);
    const xu = n[1].data.toString("utf8");
    assert.match(xu, /^XUnity\.AutoTranslator — MIT\r\nThe package carries: BepInEx\/core\/XUnity\.Common\.dll\r\nSource code: https:\/\/github\.com\/bbepis\/XUnity\.AutoTranslator\r\n/);
    assert.match(xu, /Copyright \(c\) 2018 the real holder\r\n/, "the project's own file, CRLF for Notepad");
    assert.doesNotMatch(xu, /standard MIT text/);
    // dotnet/ (BepInEx 6's .NET runtime, swapped for Microsoft's 6.0.36 by install_runtime.py) is .NET's, MIT; its
    // ~190 files are counted by folder, not listed
    const net = n[2].data.toString("utf8");
    assert.match(net, /^Microsoft \.NET Runtime — MIT\r\nThe package carries: dotnet\/ \(13 files\)\r\nSource code: https:\/\/github\.com\/dotnet\/runtime\r\n/);
    assert.match(net, /Copyright \(c\) \.NET Foundation and Contributors\r\n/);
    const other = n[3].data.toString("utf8");
    assert.match(other, /BepInEx\/core\/ — 9 DLLs/, "Il2CppInterop + Cpp2IL: a big unknown folder is one line");
    assert.doesNotMatch(other, /dotnet|Cpp2IL\.Part0/);
    assert.deepEqual(runtimeNotices(["patch/en.translation", "RGame/Content/Paks/x_P.pak"]), [], "a Godot / Unreal package carries no runtime");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("package README: names the third-party programs and where their licences are", () => {
  const m = { tool: "LocaForge 0.9.0", game: { name: "G", engine: "Unity" }, translation: { language: "uk", version: "1.0", machine: "none", play: "auto", warnings: [], fontsReplaced: [], lines: {} }, install: { files: [], patches: [] } };
  assert.match(readme(m, { thirdParty: ["BepInEx", "XUnity.AutoTranslator"] }), /Ліцензії сторонніх програм в архіві \(BepInEx, XUnity\.AutoTranslator\) — у теці licenses\./);
  assert.doesNotMatch(readme(m), /сторонніх програм/);
});

// The whole build, through a stand-in engine part that stages the runtime as the Unity part does (the real one downloads
// BepInEx and XUnity): both zips carry the licences.
const canBuildInstaller = process.platform === "win32" && !!findCsc();
const APPID = `_test_6b_notices_${process.pid}`;
before(async () => { await loadPlugins(); });
after(() => {
  registry.installers.delete("_Test6bRuntime");
  for (const d of [store.paths(APPID).dir, path.join(path.dirname(store.paths(APPID).dir), "_backups", APPID)]) fs.rmSync(d, { recursive: true, force: true });
});

(canBuildInstaller ? test : test.skip)("package: the zips carry the runtime's licences (and the LBK zip, which carries the same files)", async () => {
  createHost("_test-6b-runtime").registerInstaller("_Test6bRuntime", {
    install() { return { error: "not used here" }; },
    package(_b, { stageDir }) {
      for (const f of MONO) touch(path.join(stageDir, "files"), f, `bytes of ${f}`);
      return { count: 1, play: "auto", check: ["Game_Data"] };
    },
  });
  const out = tmp("lf-6b-pkg-");
  try {
    const r = await buildPackage({ appid: APPID, name: "Runtime Test", analysis: { engine: { name: "_Test6bRuntime" }, root: out }, outDir: out, lbk: true });
    const want = ["licenses/BepInEx — LGPL-2.1.txt", "licenses/Unity Doorstop — LGPL-2.1.txt", "licenses/HarmonyX — MIT.txt", "licenses/MonoMod — MIT.txt",
      "licenses/Mono.Cecil — MIT.txt", "licenses/XUnity.AutoTranslator — MIT.txt", "licenses/Other files.txt"];
    const main = readZip(r.zip), names = main.map((e) => e.name);
    for (const w of want) assert.ok(names.includes(w), `the zip: ${w}`);
    assert.ok(names.includes("licenses/LocaForge — GPL-3.0.txt"), "our installer's own licence, as before");
    assert.match(main.find((e) => e.name === "licenses/BepInEx — LGPL-2.1.txt").data.toString("utf8"), /GNU LESSER GENERAL PUBLIC LICENSE/);
    assert.match(main.find((e) => e.name === "README.txt").data.toString("utf8"), /Ліцензії сторонніх програм в архіві \(BepInEx, Unity Doorstop, HarmonyX, MonoMod, Mono\.Cecil, XUnity\.AutoTranslator\)/);
    const lbk = readZip(r.lbkZip).map((e) => e.name);
    for (const w of want) assert.ok(lbk.includes(w), `the LBK zip: ${w}`);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test("build.ps1 finds the pinned BepInEx 6 pack and its SHA-256 in install_runtime.py, not the comment that quotes the line (DEF-286)", () => {
  const here = (...p) => new URL(["..", ...p].join("/"), import.meta.url);
  const patterns = [...fs.readFileSync(here("scripts", "build.ps1"), "utf8").matchAll(/install_runtime\.py"\) -Pattern '([^']+)'/g)].map((m) => new RegExp(m[1]));
  assert.equal(patterns.length, 2);
  const lines = fs.readFileSync(here("tools", "install_runtime.py"), "utf8").split(/\r?\n/);
  const first = (re) => lines.map((l) => re.exec(l)).find(Boolean)?.[1];   // Select-String … | Select-Object -First 1
  assert.match(first(patterns[0]), /^https:\/\/thunderstore\.io\/package\/download\/BepInEx\/BepInExPack_IL2CPP\/\d+\.\d+\.\d+\/$/);
  assert.match(first(patterns[1]), /^[0-9a-f]{64}$/);
});
