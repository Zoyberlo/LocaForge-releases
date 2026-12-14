// Inventory 17 (2026-12-05): the plugin host and the spelling dictionaries — each test failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPlugins, approvePlugin } from "../src/plugins/load.mjs";
import { readPluginFile } from "../src/plugins/pack.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { zipBuffer } from "../src/package/zip.mjs";
import { dictFor, dictInfo, dictReady } from "../src/spell/dicts.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv17-"));
after(async () => { await loadPlugins(); fs.rmSync(tmp, { recursive: true, force: true }); });   // the app's own plugins back
const mk = (dir, files) => { for (const [rel, data] of Object.entries(files)) { const p = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); } };
const manifest = (id, extra = {}) => JSON.stringify({ id, name: id, version: "1.0.0", ...extra });
// a plugins folder with these plugins, each approved
function folder(name, plugins) {
  const dir = path.join(tmp, name);
  for (const [id, files] of Object.entries(plugins)) mk(path.join(dir, id), files);
  for (const id of Object.keys(plugins)) assert.equal(approvePlugin(id, { dir }).ok, true, id);
  return dir;
}
const endpoint = (id, p = "hello") => `export function register(host) { host.registerEndpoint("GET", "${p}", () => ({ id: "${id}" })); }\n`;

test("#1 a plugins folder with # or % in its path still loads its plugins (the main imported by a real file URL)", async () => {
  for (const name of ["a#b", "a%41b"]) {
    const dir = folder(name, { p1: { "manifest.json": manifest("p1", { main: "index.mjs" }), "index.mjs": endpoint("p1") } });
    const r = await loadPlugins({ dir });
    assert.deepEqual(r.loaded, ["p1"], name);
  }
});

test("#2 a plugin whose main throws leaves nothing registered — and a built-in it replaced comes back", async () => {
  const dir = folder("throws", { bad: {
    "manifest.json": manifest("bad", { main: "index.mjs", contributes: { themes: ["t17"] } }),
    "themes/t17.css": ":root{--x:1}",
    "index.mjs": `export function register(host) {
      host.registerInstaller("Unity", { install() { return { mine: true }; } });
      host.registerEndpoint("GET", "early", () => ({}));
      throw new Error("boom");
    }\n`,
  } });
  const r = await loadPlugins({ dir });
  assert.deepEqual(r.loaded, []);
  assert.ok(!registry.themes.has("t17"), "its theme is gone");
  assert.ok(!registry.endpoints.some((e) => e.pluginId === "bad"), "its endpoint is gone");
  assert.equal(registry.installers.get("Unity")?.pluginId, "builtin", "the built-in Unity installer is back");
});

test("#3 a plugin can't register an endpoint in another plugin's namespace, nor the same one twice", async () => {
  const dir = folder("ns", {
    aaa: { "manifest.json": manifest("aaa", { main: "index.mjs" }), "index.mjs": `export function register(host) {
      host.registerEndpoint("GET", "/api/x/zzz/hello", () => ({ id: "aaa" }));
      host.registerEndpoint("GET", "/api/x/aaa/own", () => ({}));
      host.registerEndpoint("GET", "own", () => ({}));
    }\n` },
    zzz: { "manifest.json": manifest("zzz", { main: "index.mjs" }), "index.mjs": endpoint("zzz") },
  });
  await loadPlugins({ dir });
  const at = (p) => registry.endpoints.filter((e) => e.path === p).map((e) => e.pluginId);
  assert.deepEqual(at("/api/x/zzz/hello"), ["zzz"]);
  assert.deepEqual(at("/api/x/aaa/own"), ["aaa"]);
});

test("#4 two loads at once register every plugin once", async () => {
  const dir = folder("twice", { p4: { "manifest.json": manifest("p4", { main: "index.mjs" }), "index.mjs": endpoint("p4") } });
  await Promise.all([loadPlugins({ dir }), loadPlugins({ dir })]);
  assert.equal(registry.endpoints.filter((e) => e.pluginId === "p4").length, 1);
});

test("#5 an approval whose state can't be written says so", () => {
  const dir = path.join(tmp, "nostate");
  mk(path.join(dir, "p5"), { "manifest.json": manifest("p5") });
  fs.mkdirSync(path.join(dir, "state.json"), { recursive: true });       // a folder where the file goes
  const r = approvePlugin("p5", { dir });
  assert.ok(r.error && !r.ok, JSON.stringify(r));
});

test("#6 a .lfplugin with an empty path segment is refused (its hash could never match the folder's)", () => {
  const z = zipBuffer([{ name: "manifest.json", data: Buffer.from(manifest("p6")) }, { name: "a//b.txt", data: Buffer.from("x") }]);
  assert.throws(() => readPluginFile(z), /outside its folder/);
});

test("#7 a language named like an object's property is no dictionary", () => {
  for (const lang of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(dictFor(lang), null, lang);
    assert.equal(dictReady(lang), false, lang);
    assert.doesNotThrow(() => dictInfo(lang), lang);
  }
  assert.ok(dictFor("uk-UA"), "a real one still is");
});

test("#9 a target in another script is read by its own recognizer; Latin Serbian is Latin", async () => {
  const { pickRecognizers } = await import("../src/shots/ocr.mjs");
  const have = ["en-US", "ja", "el", "ar-SA", "zh-Hans-CN", "ru", "sr-Latn-RS"];
  const pick = (t) => { const r = pickRecognizers(have, "en", t); return [r.target, r.latinTarget]; };
  assert.deepEqual(pick("ja"), ["ja", false]);
  assert.deepEqual(pick("el-GR"), ["el", false]);
  assert.deepEqual(pick("ar"), ["ar-SA", false]);
  assert.deepEqual(pick("zh-Hans"), ["zh-Hans-CN", false]);
  assert.deepEqual(pick("sr-Latn-RS"), [null, true]);              // a Latin screenshot: the source's reading
  assert.deepEqual(pick("sr-Cyrl-RS"), ["ru", false]);             // Cyrillic Serbian: a Cyrillic recognizer, never the Latin one
  assert.deepEqual(pick("uk"), ["ru", false]);                     // no Ukrainian recognizer: the Cyrillic letters it shares
  assert.deepEqual(pick("fr"), [null, true]);
  assert.deepEqual(pickRecognizers(["en-US"], "en", "ko").target, null);   // none on this PC: nothing to read it with
  assert.equal(pickRecognizers(["en-US"], "en", "ko").latinTarget, false);
});

test("#8 a screenshot of a Japanese / Chinese game finds its lines: a misread character, OCR's spaces, a 2-character label", async () => {
  const { matchShot } = await import("../src/shots/match.mjs");
  const units = [
    { file: "f", key: "hello", text: "こんにちは世界へようこそ", via: "source" },
    { file: "f", key: "start", text: "ゲームを始める", via: "source" },
    { file: "f", key: "opts", text: "設定", via: "source" },
    { file: "f", key: "zh", text: "欢迎来到新世界", via: "source" },
    { file: "f", key: "en", text: "Standard Light Attacks", via: "source" },
  ];
  const keyOf = (text) => matchShot([{ text }], units).map((m) => m.key)[0] || null;
  assert.equal(keyOf("こんにちは世界へようこそ"), "hello");
  assert.equal(keyOf("こんにちは世界ヘようこそ"), "hello");          // ヘ (katakana) read for へ
  assert.equal(keyOf("こんにちは 世界へ ようこそ"), "hello");        // Windows' OCR puts spaces between pieces
  assert.equal(keyOf("ゲームを始めろ"), "start");
  assert.equal(keyOf("設定"), "opts");
  assert.equal(keyOf("欢迎来到新世 界"), "zh");
  assert.equal(keyOf("Standard Light Attaks"), "en");               // the Latin path as before
  assert.equal(keyOf("戦闘"), null);                                // not a line of this game
});

test("inventory 17 unconfirmed: a Windows device name in a .lfplugin is refused (nul.css writes to the device)", () => {
  for (const name of ["themes/nul.css", "con", "aux/x.txt", "COM1.json", "lpt9.txt"]) {
    const z = zipBuffer([{ name: "manifest.json", data: Buffer.from(manifest("pdev")) }, { name, data: Buffer.from("x") }]);
    assert.throws(() => readPluginFile(z), /device name/, name);
  }
  const ok = zipBuffer([{ name: "manifest.json", data: Buffer.from(manifest("pdev")) }, { name: "console.txt", data: Buffer.from("x") }]);
  assert.doesNotThrow(() => readPluginFile(ok));
});

test("inventory 17 unconfirmed: a plugin file named ..x.mjs is inside the plugin — Reload takes its edit", async () => {
  const dir = folder("dotdot", { pdd: { "manifest.json": manifest("pdd", { main: "index.mjs" }), "..x.mjs": "export const v = 1;\n",
    "index.mjs": `import { v } from "./..x.mjs";\nexport function register(host) { host.registerEndpoint("GET", "v", () => ({ v })); }\n` } });
  const val = async () => registry.endpoints.find((e) => e.pluginId === "pdd").handler({}, {});
  await loadPlugins({ dir });
  const first = await val();
  fs.writeFileSync(path.join(dir, "pdd", "..x.mjs"), "export const v = 2;\n");
  approvePlugin("pdd", { dir });
  await loadPlugins({ dir });
  const second = await val();
  assert.notDeepEqual(second, first, "the edited file was read again");
});

test("inventory 17 unconfirmed: a new plugin's name with a new line or $& still makes a valid index.mjs", async () => {
  const { scaffoldPlugin } = await import("../src/plugins/load.mjs");
  const dir = path.join(tmp, "scaffold");
  for (const kind of ["", "game"]) {
    const id = `pscaf${kind || "x"}`;
    const r = scaffoldPlugin({ id, name: "My\nGame $& $' x", kind, dir });
    assert.notEqual(r.ok, false, JSON.stringify(r));
    const src = fs.readFileSync(path.join(dir, id, "index.mjs"), "utf8");
    assert.ok(src.includes("My Game $& $' x"), kind);
    const { pathToFileURL } = await import("node:url");
    await import(pathToFileURL(path.join(dir, id, "index.mjs")).href);   // it parses
  }
});

test("review 7: fr_FR is French; /api/x/<own id> itself is the plugin's; a script subtag decides", async () => {
  const { checkLine } = await import("../src/qa/checks.mjs");
  assert.deepEqual(checkLine("Hello!", "Bonjour !", { lang: "fr_FR" }).filter((i) => i.kind === "spaces"), []);
  const { scriptOf } = await import("../src/shots/ocr.mjs");
  assert.deepEqual(["yue-Hant", "mn-Mong", "tg", "ky", "tt", "zh-Hant-TW", "pt-BR", "sr-Latn-RS", "az-Cyrl-AZ"].map(scriptOf),
    ["other", "other", "Cyrl", "Cyrl", "Cyrl", "other", "Latn", "Latn", "Cyrl"]);
  const { createHost } = await import("../src/plugins/host.mjs");
  createHost("p7own", { log: () => {} }).registerEndpoint("GET", "/api/x/p7own", () => ({}));
  assert.ok(registry.endpoints.some((e) => e.path === "/api/x/p7own" && e.pluginId === "p7own"));
});
