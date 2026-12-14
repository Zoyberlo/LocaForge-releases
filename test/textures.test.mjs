// Stage E (textures with text, Unity v1): XUnity's naming of a replacement picture (read from its own code), the
// project's gallery store (marks, the user's edited copy, what goes into the game), the [Texture] keys the Unity
// installer writes, the scan tool's pure parts (which textures are candidates, the picture prepared for OCR), the
// routes, and Windows' text recognition of several pictures in one run. No game, no network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { PY, UNITYPY, py } from "./_python.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { xunityHash, xunityKey, xunityFileName, parseXunityName, xunityWouldLoad, safeFileName, TEXTURE_SETTINGS } from "../src/textures/xunity.mjs";
import * as tex from "../src/textures/store.mjs";
import { textWords } from "../src/textures/scan.mjs";
import { applyTree, removeRecorded } from "../src/install/record.mjs";
import { runPsScript } from "../src/server/util.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const t = PY ? test : test.skip;
const tu = UNITYPY ? test : test.skip;          // Pillow comes with UnityPy
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-tex-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- XUnity's naming ----
test("XUnity's key: SHA-1 of the texture's name (UTF-8), upper-case hex, 10 characters — as Python's hashlib says", () => {
  assert.equal(xunityKey("title"), "3C6DE1B7DD");
  assert.equal(xunityKey("gentlebros_logo"), "3443B00CA7");
  assert.equal(xunityKey("UI_Кнопка"), "7DAC1AAD4D");                  // UTF-8, not UTF-16
  assert.equal(xunityHash(Buffer.alloc(0)), "DA39A3EE5E");
  assert.equal(xunityKey(""), null, "a texture without a name has no key");
});

test("XUnity's reading of a file name: the LAST brackets, one or two hashes, .png only", () => {
  assert.deepEqual(parseXunityName("title [3C6DE1B7DD-0123456789].png"), { key: "3C6DE1B7DD", original: "0123456789" });
  assert.deepEqual(parseXunityName("C:\\x\\a [b] name [AAA].PNG"), { key: "AAA", original: "AAA" });
  assert.equal(parseXunityName("title [A-B-C].png"), null, "three parts: 'unknown hash'");
  assert.equal(parseXunityName("title.png"), null, "no hash");
  assert.equal(parseXunityName("title [A-B].jpg"), null);
  const orig = Buffer.from("original picture"), edited = Buffer.from("edited picture");
  const name = xunityFileName("UI [Main]: Title", orig);
  assert.equal(name, `UI _Main__ Title [${xunityKey("UI [Main]: Title")}-${xunityHash(orig)}].png`, "the name part made safe, the key of the REAL name");
  assert.deepEqual(xunityWouldLoad(name, edited), { key: xunityKey("UI [Main]: Title"), loads: true });
  assert.deepEqual(xunityWouldLoad(name, orig), { key: xunityKey("UI [Main]: Title"), loads: false }, "unmodified → not loaded");
  assert.equal(xunityFileName("", orig), null);
  assert.equal(safeFileName("a/b\\c?.  "), "a_b_c_");
});

// ---- the project's store ----
const APP = `_test_tex_${process.pid}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const ITEMS = [
  { id: "aaaaaaaaaaaa", name: "UI_Title", w: 512, h: 128, format: "RGBA32", mips: 1, ui: true, sprites: 0, dupes: 0, src: { file: "sharedassets0.assets", inner: null }, pathId: "5", ocr: { lines: [{ text: "Start Game" }], words: ["Start", "Game"], english: true } },
  { id: "bbbbbbbbbbbb", name: "title", w: 256, h: 256, format: "DXT5", mips: 1, ui: true, sprites: 3, dupes: 1, src: { file: "level1", inner: null }, pathId: "9" },
];
function seed() {
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  tex.writeIndex(APP, { version: 1, at: 1, engine: "Unity", counts: { textures: 40, candidates: 2, drawn: 2 }, items: ITEMS });
  for (const it of ITEMS) { fs.mkdirSync(tex.texPaths(APP).orig, { recursive: true }); fs.writeFileSync(tex.origFile(APP, it.id), PNG); }
}
after(() => { fs.rmSync(store.paths(APP).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true }); });

test("the gallery's store: a mark, the user's copy, 'edited' = other bytes than the original, the files XUnity loads", () => {
  seed();
  let l = tex.listTextures(APP);
  assert.equal(l.scanned, true);
  assert.deepEqual([l.counts.textures, l.counts.withText, l.counts.marked, l.counts.edited], [40, 1, 0, 0]);
  assert.equal(l.items[0].key, xunityKey("UI_Title"));
  assert.equal(tex.markTexture(APP, "aaaaaaaaaaaa", true).translate, true);
  assert.equal(tex.markTexture(APP, "nothere00000", true), null);
  assert.equal(tex.getItem(APP, "../../x"), null);
  const copy = tex.prepareEdit(APP, "aaaaaaaaaaaa");
  assert.equal(path.basename(copy), "UI_Title_aaaaaaaaaaaa.png");
  assert.equal(tex.texState(APP, ITEMS[0]).edited, false, "a fresh copy is the original");
  fs.writeFileSync(copy, Buffer.concat([PNG, Buffer.from("drawn over")]));             // the outside editor saved it
  const st = tex.texState(APP, ITEMS[0]);
  assert.deepEqual([st.hasEdit, st.edited, typeof st.editedAt], [true, true, "number"]);
  assert.equal(tex.imagePath(APP, "aaaaaaaaaaaa", "edit"), copy);
  assert.equal(tex.imagePath(APP, "aaaaaaaaaaaa", "secret"), null);
  // a texture whose name another one shares is edited too — but stays out of the game
  fs.writeFileSync(tex.prepareEdit(APP, "bbbbbbbbbbbb"), Buffer.concat([PNG, Buffer.from("other")]));
  const stage = path.join(tmp, "stage");
  assert.deepEqual(tex.stageTextures(APP, "uk", stage), { staged: 1, shared: ["title"], changed: [] });
  const dir = path.join(stage, "BepInEx", "Translation", "uk", "Texture");
  const files = fs.readdirSync(dir);
  assert.deepEqual(files, [`UI_Title [${xunityKey("UI_Title")}-${xunityHash(PNG)}].png`]);
  assert.deepEqual(xunityWouldLoad(files[0], fs.readFileSync(path.join(dir, files[0]))), { key: xunityKey("UI_Title"), loads: true });
  l = tex.listTextures(APP);
  assert.deepEqual([l.counts.marked, l.counts.edited], [1, 2]);
  assert.equal(tex.resetEdit(APP, "aaaaaaaaaaaa").edited, false);
  assert.equal(tex.editedTextures(APP).length, 1);
});

test("an install with textures: the record removes the pictures with the rest, the game folder is as before", () => {
  const game = path.join(tmp, "game"), stage = path.join(tmp, "stage2");
  fs.mkdirSync(path.join(game, "Game_Data"), { recursive: true });
  fs.writeFileSync(path.join(game, "Game_Data", "level0"), "game");
  const before = fs.readdirSync(game, { recursive: true }).sort();
  seed();
  fs.writeFileSync(tex.prepareEdit(APP, "aaaaaaaaaaaa"), Buffer.concat([PNG, Buffer.from("edited")]));
  assert.equal(tex.stageTextures(APP, "uk", stage).staged, 1);
  fs.mkdirSync(path.join(stage, "BepInEx", "config"), { recursive: true });
  fs.writeFileSync(path.join(stage, "BepInEx", "config", "AutoTranslatorConfig.ini"), "[Texture]\nEnableTextureTranslation=True\n");
  const rec = applyTree(game, stage, { meta: { kind: "unity-runtime", target: "uk", textures: 1 } });
  assert.ok(rec.created.some((r) => r.startsWith("BepInEx/Translation/uk/Texture/UI_Title [")));
  fs.writeFileSync(path.join(game, "BepInEx", "Translation", "uk", "Texture", "dumped [A-B].png"), "XUnity wrote this at runtime");
  removeRecorded(game);
  assert.deepEqual(fs.readdirSync(game, { recursive: true }).sort(), before);
});

// ---- the [Texture] keys the Unity installer writes ----
t("install_runtime.py: our config gets the [Texture] keys; a user's config gets them set, everything else kept", () => {
  const out = py(`import install_runtime as r, tempfile, os
d = tempfile.mkdtemp(); g = tempfile.mkdtemp()
r.write_config(d, None, "en", "uk", None, textures=True)
ours = open(os.path.join(d, "BepInEx", "config", "AutoTranslatorConfig.ini"), encoding="utf-8").read()
r.write_config(d + "x", None, "en", "uk", None)
plain = open(os.path.join(d + "x", "BepInEx", "config", "AutoTranslatorConfig.ini"), encoding="utf-8").read()
os.makedirs(os.path.join(g, "BepInEx", "config"))
open(os.path.join(g, "BepInEx", "config", "AutoTranslatorConfig.ini"), "w", encoding="utf-8").write("[General]\\nLanguage=uk\\nFromLanguage=en\\n\\n[Texture]\\nEnableTextureTranslation=False\\nCacheTexturesInMemory=True\\n")
kept = r.write_config(d + "y", g, "en", "uk", None)
r.write_config(d + "z", g, "en", "uk", None, textures=True)
theirs = open(os.path.join(d + "z", "BepInEx", "config", "AutoTranslatorConfig.ini"), encoding="utf-8").read()
print(json.dumps([ours, "[Texture]" in plain, kept, os.path.exists(os.path.join(d + "y", "BepInEx")), theirs, r.ini_set("a=1", "Texture", "X", "1")]))`);
  const [ours, plainHas, kept, keptWritten, theirs, added] = out;
  for (const [k, v] of Object.entries(TEXTURE_SETTINGS)) {
    assert.ok(ours.includes(`\n${k}=${v}\n`), `ours: ${k}`);
    assert.ok(theirs.includes(`\n${k}=${v}`), `theirs: ${k}`);
  }
  assert.equal(plainHas, false, "no textures → no [Texture] section");
  assert.deepEqual([kept, keptWritten], [{}, false], "without textures a user's config (its language ours) is left alone");
  assert.ok(!theirs.includes("EnableTextureTranslation=False") && theirs.includes("CacheTexturesInMemory=True") && theirs.includes("Language=uk"));
  assert.equal(theirs.match(/\[Texture\]/g).length, 1);
  assert.equal(added, "a=1\n\n[Texture]\nX=1\n");
});

// ---- the scan tool's pure parts ----
t("textures_unity.py: which textures are candidates, the order they are drawn in, Sprites counted per texture", () => {
  const out = py(`import textures_unity as x
class T:
  def __init__(s, n): s.name = n
class D: pass
class O:
  def __init__(s, tn, pid, d): s.type = T(tn); s.path_id = pid; s._d = d
  def read(s): return s._d
def tx(name, w, h, mips):
  d = D(); d.m_Name = name; d.m_Width = w; d.m_Height = h; d.m_MipCount = mips; d.m_TextureFormat = 4; return d
spr = D(); spr.m_RD = D(); spr.m_RD.texture = D(); spr.m_RD.texture.path_id = 5
objs = [O("Texture2D", 5, tx("UI_Atlas", 1024, 1024, 1)), O("Sprite", 9, spr), O("Sprite", 10, spr),
        O("Texture2D", 6, tx("Rock_Normal", 512, 512, 10)), O("Texture2D", 7, tx("", 64, 64, 1)), O("MonoBehaviour", 8, None)]
rows = x.list_objects(objs, {"file": "sharedassets0.assets", "inner": None})
c = [x.classify(*a) for a in [("MainMenuTitle", 512, 256, 8), ("StoneSign", 256, 256, 9), ("Stone_Wall", 256, 256, 1),
     ("Hero_Run", 1024, 1024, 1), ("Lightmap-0_comp_light", 1024, 1024, 1), ("LiberationSans SDF Atlas", 512, 512, 1),
     ("ChelaOne Atlas", 512, 512, 1, "Alpha8"), ("tiny", 8, 8, 1), ("Wall_n", 512, 512, 1), ("huge", 16384, 64, 1)]]
order = sorted([{"ui": False, "mips": 1, "w": 10, "h": 10}, {"ui": True, "mips": 9, "w": 1, "h": 1}, {"ui": False, "mips": 1, "w": 99, "h": 99}], key=x.priority)
print(json.dumps([[(r["name"], r["kind"], r["sprites"]) for r in rows], c, [o["w"] for o in order], x.name_tokens("UIMainMenu_TitleLogo2"),
  x.tex_id({"file": "a", "inner": None}, 5) == x.tex_id({"file": "a", "inner": None}, 5), len(x.tex_id({"file": "a", "inner": "b"}, 5))]))`);
  const [rows, kinds, order, toks, stable, idLen] = out;
  assert.deepEqual(rows, [["UI_Atlas", "candidate", 2], ["Rock_Normal", "notext", 0], ["", "noname", 0]]);
  assert.deepEqual(kinds.map((k) => k[0]), ["candidate", "candidate", "notext", "candidate", "notext", "font", "font", "small", "notext", "big"]);
  assert.equal(kinds[1][1], true, "StoneSign: a sign — the interface word wins over 'stone'");
  assert.deepEqual(order, [1, 99, 10], "a UI name first, then no mipmaps, then the bigger");
  assert.deepEqual(toks, ["ui", "main", "menu", "title", "logo", "2"]);
  assert.deepEqual([stable, idLen], [true, 12]);
});

tu("textures_unity.py: the picture for text recognition — flattened on a contrasting background, small ones enlarged", () => {
  const out = py(`import textures_unity as x
from PIL import Image, ImageDraw
def pic(color):
  im = Image.new("RGBA", (100, 40), (0, 0, 0, 0)); ImageDraw.Draw(im).rectangle([10, 10, 60, 30], fill=color); return im
dark, light = x.ocr_image(pic((20, 20, 20, 255))), x.ocr_image(pic((240, 240, 240, 255)))
big = x.ocr_image(Image.new("RGB", (4800, 100), (9, 9, 9)))
th = x.thumb_image(Image.new("RGBA", (1000, 500)))
print(json.dumps([dark.size, dark.getpixel((0, 0)), light.getpixel((0, 0)), light.getpixel((100, 80)), x.ocr_image(Image.new("RGBA", (50, 50), (0, 0, 0, 0))), big.size, th.size]))`);
  const [size, darkBg, lightBg, lightInk, empty, big, thumb] = out;
  assert.deepEqual(size, [400, 160], "×4 for a small picture");
  assert.equal(darkBg, 255, "dark letters → a white background (grey)");
  assert.equal(lightBg, 0, "light letters → a black one");
  assert.ok(lightInk > 200);
  assert.equal(empty, null, "all transparent → nothing to read");
  assert.deepEqual(big, [2400, 50]);
  assert.deepEqual(thumb, [192, 96]);
});

test("the words OCR read off a texture: Latin words with a vowel; 'English text' = a word of 4+ letters or two words", () => {
  assert.deepEqual(textWords([{ text: "ICat Quest" }, { text: "|| — Il" }]), { words: ["ICat", "Quest"], english: true });
  assert.deepEqual(textWords([{ text: "Ok" }]), { words: [], english: false });
  assert.deepEqual(textWords([{ text: "ttMDnSltq6 0/0" }]), { words: [], english: false }, "no vowel: noise");
  assert.deepEqual(textWords([{ text: "The end" }]), { words: ["The", "end"], english: true });
  assert.deepEqual(textWords([]), { words: [], english: false });
});

// ---- the routes ----
let server, base;
before(async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  await loadPlugins({ dir: path.join(tmp, "no-plugins") });                          // the built-ins only
  const { handleRequest } = await import("../src/server/routes.mjs");
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const get = async (p) => (await fetch(base + p)).json();

test("routes: Unity can scan textures, Unreal not yet; mark, open (an exported original → the copy), reset, the picture", async () => {
  seed();
  assert.equal((await get("/api/textures?engine=Unity")).supported, true);
  assert.equal((await get("/api/textures?engine=Unreal")).supported, false);
  assert.equal((await post("/api/textures-scan", { appid: APP, analysis: { engine: { name: "Unreal" } } })).body.supported, false);
  const l = await get(`/api/textures?appid=${APP}&engine=Unity`);
  assert.deepEqual([l.scanned, l.items.length, l.counts.withText], [true, 2, 1]);
  assert.equal((await post("/api/textures/mark", { appid: APP, id: "aaaaaaaaaaaa", translate: true })).body.translate, true);
  assert.equal((await post("/api/textures/mark", { appid: APP, id: "zzz", translate: true })).status, 404);
  const o = await post("/api/textures/open", { appid: APP, id: "bbbbbbbbbbbb", how: "none", analysis: { engine: { name: "Unity" } } });
  assert.equal(o.status, 200);
  assert.deepEqual([o.body.translate, o.body.hasEdit, o.body.edited], [true, true, false], "opening marks it and makes the copy");
  assert.ok(fs.existsSync(o.body.file));
  const img = await fetch(`${base}/api/textures/image?appid=${APP}&id=bbbbbbbbbbbb&kind=edit`);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal((await fetch(`${base}/api/textures/image?appid=${APP}&id=bbbbbbbbbbbb&kind=thumbs`)).status, 404, "no thumbnail in this fixture");
  assert.equal((await post("/api/textures/reset", { appid: APP, id: "bbbbbbbbbbbb" })).body.hasEdit, false);
  assert.equal((await post("/api/textures/open", { appid: APP, id: "000000000000", how: "none" })).status, 404);
});

// ---- Windows' text recognition of several pictures in one run ----
test("ocr.ps1 -Batch reads every picture of a list in one PowerShell", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  const langs = await runPsScript("ocr.ps1", ["-List"], { timeout: 30000 });
  if (!(langs.langs || []).some((l) => /^en/i.test(l))) return;                       // no English recognizer here
  const pics = ["START GAME", "Options"].map((s, i) => {
    const png = path.join(tmp, `ocr${i}.png`);
    const ps = `Add-Type -AssemblyName System.Drawing
$b = New-Object System.Drawing.Bitmap 600, 120
$g = [System.Drawing.Graphics]::FromImage($b)
$g.Clear([System.Drawing.Color]::White)
$f = New-Object System.Drawing.Font("Arial", 36)
$g.DrawString("${s}", $f, [System.Drawing.Brushes]::Black, 20, 30)
$b.Save("${png.replace(/\\/g, "\\\\")}", [System.Drawing.Imaging.ImageFormat]::Png)`;
    assert.equal(spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }).status, 0);
    return png;
  });
  const list = path.join(tmp, "list.txt");
  fs.writeFileSync(list, [...pics, path.join(tmp, "missing.png")].join("\n"), "utf8");
  const r = await runPsScript("ocr.ps1", ["-Batch", list, "-Lang", "en"], { timeout: 60000 });
  assert.equal(r.error, undefined);
  assert.equal(r.results.length, 3);
  assert.deepEqual(r.results.slice(0, 2).map((x) => x.lines.map((l) => l.text).join(" ")), ["START GAME", "Options"]);
  assert.ok(r.results[2].error, "a missing picture is its own error, the rest are read");
});
