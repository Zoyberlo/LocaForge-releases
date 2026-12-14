// Inventory 20 (2026-12-05): the Unity Python tools — each test failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PY, UNITYPY, py } from "./_python.mjs";

const tpy = PY ? test : test.skip;
const T = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv20-"));

tpy("inventory 20 #1: the Unity version of a game that ships data.unity3d (no globalgamemanagers)", () => {
  const game = path.join(T, "Nine"), data = path.join(game, "Nine_Data");
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "data.unity3d"), Buffer.concat([Buffer.from("UnityFS\0\0\0\0\x08" + "5.x.x\0" + "2022.3.62f1\0", "latin1"), Buffer.alloc(64)]));
  assert.equal(py(`import install_runtime as r
print(json.dumps(r.detect_unity_version(${JSON.stringify(game)})))`), 2022);
});

tpy("inventory 20 #2: a player's own XUnity config gets our Language / FromLanguage, the rest kept; a matching one is left alone", () => {
  const ini = (game, text) => { const d = path.join(T, game, "BepInEx", "config"); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "AutoTranslatorConfig.ini"), text); return path.join(T, game); };
  const ru = ini("XRu", "[Service]\nEndpoint=GoogleTranslate\n\n[General]\nLanguage=ru\nFromLanguage=en\n\n[Behaviour]\nMaxCharactersPerTranslation=200\n");
  const bare = ini("XBare", "[Service]\nEndpoint=\n");                       // no [General]: XUnity's defaults en / ja
  const ok = ini("XOk", "[General]\nLanguage=UK\nFromLanguage=en\n");
  const r = py(`import install_runtime as r, os
out = []
for g in ${JSON.stringify([ru, bare, ok])}:
    st = g + "-stage"
    was = r.write_config(st, g, "en", "uk", None)
    f = os.path.join(st, "BepInEx", "config", "AutoTranslatorConfig.ini")
    out.append([was, open(f, encoding="utf-8").read() if os.path.exists(f) else None])
print(json.dumps(out))`);
  assert.deepEqual(r[0][0], { Language: "ru" });
  assert.match(r[0][1], /\[General\]\nLanguage=uk\nFromLanguage=en\n/);
  assert.match(r[0][1], /Endpoint=GoogleTranslate/);                       // the player's other settings stay
  assert.match(r[0][1], /MaxCharactersPerTranslation=200/);
  assert.deepEqual(r[1][0], { Language: "", FromLanguage: "" });
  assert.match(r[1][1], /\[General\]\n(Language=uk\nFromLanguage=en|FromLanguage=en\nLanguage=uk)\n/);
  assert.deepEqual(r[2], [{}, null], "a config that already matches is not staged (nothing to put back)");
  // runtime capture has no project (its source "en" is a guess): the player's FromLanguage stays
  const cap = py(`import install_runtime as r, os
g = ${JSON.stringify(ini("XCap", "[General]\nLanguage=en\nFromLanguage=ja\n"))}
was = r.write_config(g + "-stage", g, "en", "uk", None, known_source=False)
print(json.dumps([was, open(os.path.join(g + "-stage", "BepInEx", "config", "AutoTranslatorConfig.ini"), encoding="utf-8").read()]))`);
  assert.deepEqual(cap, [{ Language: "en" }, "[General]\nLanguage=uk\nFromLanguage=ja\n"]);
  // the game's own config is never written — only the staged copy
  assert.match(fs.readFileSync(path.join(ru, "BepInEx", "config", "AutoTranslatorConfig.ini"), "utf8"), /Language=ru/);
});

(UNITYPY ? test : test.skip)("inventory 20 #4: a UTF-16 TextAsset is read as text; a binary or cp1252 one as before", () => {
  const r = py(`from unity_common import textasset_text
class D:
    def __init__(s, b): s.m_Name, s.m_Script = "t", b
class O:
    def __init__(s, b): s.b = b
    def read(s): return D(s.b)
csv = "Key,English,French\\nhi,Hello,Bonjour\\n"
cases = [b"\\xff\\xfe" + csv.encode("utf-16-le"), b"\\xfe\\xff" + csv.encode("utf-16-be"), csv.encode("utf-16-le"),
         csv.encode("utf-16-le").decode("utf-8", "surrogateescape"),            # UnityPy's own str of those bytes
         "Caf\\u00e9 cr\\u00e8me".encode("cp1252"), "Caf\\u00e9 cr\\u00e8me".encode("cp1252").decode("utf-8", "surrogateescape"),
         "Привіт".encode("utf-8")]
blob = bytes(range(256)) * 4
out = [textasset_text(O(c))[1] for c in cases] + [textasset_text(O(blob))[1] == blob.decode("utf-8", "replace")]
print(json.dumps(out))`);
  const csv = "Key,English,French\nhi,Hello,Bonjour\n";
  // cp1252 stays as it was read (no guess — GTFO's obfuscated data blocks would read as Latin-1 letters)
  assert.deepEqual(r, [csv, csv, csv, csv, "Caf� cr�me", "Caf\udce9 cr\udce8me", "Привіт", true]);
});

tpy("inventory 20: Russian by its other names (ruRU, Russia, Russisch…) — the same rule as src/translate/russian.mjs", async () => {
  const { isRussian } = await import("../src/translate/russian.mjs");
  const yes = ["ruRU", "Russia", "Russe", "Russo", "Ruso", "Russisch", "Russkij", "Russkiy", "Rusia", "Rosyjski", "Російська", "Russe (Russie)", "ru-RU", "Русский"];
  const no = ["rumu", "RUNS", "Rust", "Rumantsch", "Rundi", "enUS", "Prussian", "uk", "Українська"];
  const r = py(`from raw_lang import is_russian as r, pick_language as p
print(json.dumps([[r(c) for c in ${JSON.stringify(yes)}], [r(c) for c in ${JSON.stringify(no)}], p(["Russisch", "Deutsch"], "en"), p(["ruRU", "enUS"], "en")]))`);
  assert.deepEqual(r[0], yes.map(() => true));
  assert.deepEqual(r[1], no.map(() => false));
  assert.deepEqual([r[2], r[3]], ["Deutsch", "enUS"]);
  assert.deepEqual(yes.map((c) => isRussian(c)), r[0], "the JS rule says the same");
  assert.deepEqual(no.map((c) => isRussian(c)), r[1]);
});

tpy("inventory 20 #5: with a Japanese / Chinese / Korean source a Russian line is no source line (never Russian)", () => {
  const r = py(`import raw_lang as l
print(json.dumps([l.is_source_language(s, src) for s, src in [
  ("Привет, мир! Как у тебя дела?", "ja"), ("Привет, мир! Как у тебя дела?", "zh-Hans"), ("Привет, мир!", "ko"),
  ("こんにちは、世界！", "ja"), ("Привіт, світе!", "uk"), ("Press Start", "ja")]]))`);
  assert.deepEqual(r, [false, false, false, true, true, true]);
});

(UNITYPY ? test : test.skip)("inventory 20 #7: a ; or tab loc table is read; a field over 128 KB doesn't drop the table", () => {
  const r = py(`import extract_unity as e
long = "x" * 200_000
tabs = ["Key;English;French\\nhi;Hello;Bonjour\\nbye;Bye;Salut\\n", "Key\\tEnglish\\tFrench\\nhi\\tHello\\tBonjour\\n",
        "Key,English,French\\nhi,Hello,Bonjour\\nlong,\\"" + long + "\\",x\\n", "Key,English,French\\nhi,\\"Hello; you\\",Bonjour\\n"]
out = [e.parse_csv("t", t, "en", {}) for t in tabs]
print(json.dumps([out[0], out[1], len(out[2][0]["long"]) if out[2] else None, out[3]]))`);
  assert.deepEqual(r[0], [{ hi: "Hello", bye: "Bye" }, ["English", "French"]]);
  assert.deepEqual(r[1], [{ hi: "Hello" }, ["English", "French"]]);
  assert.equal(r[2], 200000);
  assert.deepEqual(r[3], [{ hi: "Hello; you" }, ["English", "French"]], "a comma table reads as it did");
});

(UNITYPY ? test : test.skip)("inventory 20 #6: loose loc files — en_US.json is English, items.json no language, en.csv (key,text) read", () => {
  const data = path.join(T, "Loose_Data"), loc = path.join(data, "StreamingAssets", "Localization");
  fs.mkdirSync(loc, { recursive: true });
  const lines = Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((k) => [k, `Line ${k} here`]));
  fs.writeFileSync(path.join(loc, "en_US.json"), JSON.stringify(lines));
  fs.writeFileSync(path.join(loc, "items.json"), JSON.stringify({ sword: "A sword", shield: "A shield" }));
  const csvDir = path.join(T, "Csv_Data", "StreamingAssets", "Lang");
  fs.mkdirSync(csvDir, { recursive: true });
  fs.writeFileSync(path.join(csvDir, "en.csv"), "key,text\n" + Object.entries(lines).map(([k, v]) => `${k},${v}`).join("\n") + "\n");
  const r = py(`import extract_unity as e
a = e.scan_loose_loc(${JSON.stringify(data)}, "en")
b = e.scan_loose_loc(${JSON.stringify(path.join(T, "Csv_Data"))}, "en")
print(json.dumps([a and a["locales"], a and len(a["files"][0]["entries"]), b and len(b["files"][0]["entries"])]))`);
  assert.deepEqual(r, [["en-us"], 6, 6]);                                  // lower case, as pt-br always was
});

(UNITYPY ? test : test.skip)("inventory 20: a JSON string nested past the recursion limit is a plain string; a config of the wrong shape runs", () => {
  const cfgs = path.join(T, "cfgs"); fs.mkdirSync(cfgs, { recursive: true });
  const w = (n, v) => { const f = path.join(cfgs, n); fs.writeFileSync(f, v); return f; };
  const list = w("list.json", "[1, 2]"), typeless = w("typeless.json", JSON.stringify({ strategies: [{ names: ["x"] }, { type: "i2" }] }));
  const none = w("none.json", JSON.stringify({ strategies: [{ mode: "flat" }] }));
  const r = py(`import extract_unity as e
deep = "[" * 3000 + "]" * 3000
out = []; e.walk_strings({"a": deep, "b": '{"k": "' + "x" * 30 + '"}'}, "", out)
cfgs = [e.read_config(p) for p in ${JSON.stringify([list, typeless, none])}]
print(json.dumps([[o[0] for o in out], out[0][1] == deep, [[c, [s["type"] for s in st]] for c, st in cfgs]]))`);
  assert.deepEqual(r[0], [".a", ".b@json.k"]);
  assert.equal(r[1], true, "the deep JSON kept as the string it is");
  assert.deepEqual(r[2][0], [{}, ["unity-localization", "i2", "dialogue-system", "text-table", "fungus", "yarn-spinner", "playmaker", "textasset-csv"]]);
  assert.deepEqual(r[2][1][1], ["i2"]);
  assert.equal(r[2][2][1].length, 8, "no strategy with a type left → the defaults");
});

(UNITYPY ? test : test.skip)("inventory 20 #3: a CSV's ID / No columns are no languages (an item table is no loc table)", () => {
  const r = py(`import extract_unity as e
print(json.dumps([e.csv_lang(h) for h in ["ID", "No", "id", "English", "en_US", "fr"]]))`);
  assert.deepEqual(r, [false, false, false, true, true, true]);
});

tpy("install_runtime: a redirect only to https (urlopen followed one to http); a damaged cached font archive is fetched again once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inst-"));
  try {
    const r = py(`import os, urllib.request, install_runtime as r
h = r._HttpsOnlyRedirect()
req = urllib.request.Request("https://example.invalid/a")
out = {}
try: h.redirect_request(req, None, 302, "Found", {}, "http://example.invalid/b"); out["http"] = "followed"
except ValueError as e: out["http"] = "refused"
out["https"] = h.redirect_request(req, None, 302, "Found", {}, "https://example.invalid/b").full_url
# the font cache: a cut-off archive at hand, the download stubbed — it is replaced once, then read
import types, sys
D = ${JSON.stringify(dir)}
cache = os.path.join(D, "_fontcache"); os.makedirs(cache)
open(os.path.join(cache, "TMP_Font_AssetBundles.7z"), "wb").write(b"not a 7z")
calls = []
class FakeZ:
    def __init__(self, p, m):
        if open(p, "rb").read() != b"good": raise ValueError("damaged archive")
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def extractall(self, path): open(os.path.join(path, "arialuni_sdf_u2019"), "wb").write(b"x")
sys.modules["py7zr"] = types.SimpleNamespace(SevenZipFile=FakeZ)
import hashlib
r.PINNED[r.TMP_FONTS_URL] = (4, hashlib.sha256(b"good").hexdigest())   # the pin, as for the real archive (DEF-250)
r.fetch = lambda url: calls.append(url) or b"good"
r.__file__ = os.path.join(D, "tools", "install_runtime.py")
got = r.find_or_fetch_font("arialuni_sdf_u2019", False)
out["font"] = os.path.basename(got) if got else None
out["downloads"] = len(calls)
out["part"] = os.path.exists(os.path.join(cache, "TMP_Font_AssetBundles.7z.part"))
# a download that is not the pinned file is refused: nothing kept under the archive's name, no font (DEF-250)
os.remove(os.path.join(cache, "TMP_Font_AssetBundles.7z")); os.remove(os.path.join(cache, "arialuni_sdf_u2019"))
r.fetch = lambda url: calls.append(url) or b"evil"
got = r.find_or_fetch_font("arialuni_sdf_u2019", False)
out["evil"] = [got, os.path.exists(os.path.join(cache, "TMP_Font_AssetBundles.7z"))]
for k in ("bepinex_mono", "xuat_mono", "xuat_il2cpp"):
    try: r.download_zip(r.FALLBACK[k]); out[k] = "taken"
    except ValueError: out[k] = "refused"
out["latest"] = r.resolve_urls(False) == (r.FALLBACK["bepinex_mono"], r.FALLBACK["xuat_mono"])
print(json.dumps(out))`);
    assert.deepEqual(r, { http: "refused", https: "https://example.invalid/b", font: "arialuni_sdf_u2019", downloads: 1, part: false,
      evil: [null, false], bepinex_mono: "refused", xuat_mono: "refused", xuat_il2cpp: "refused", latest: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy("install_runtime: a Thunderstore pack's icon.png / manifest.json / README.md stay out of the game (only BepInExPack/ is BepInEx)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-ts-"));
  try {
    const r = py(`import io, os, zipfile, install_runtime as r
D = ${JSON.stringify(dir)}
b = io.BytesIO()
with zipfile.ZipFile(b, "w") as z:
    for n in ("icon.png", "manifest.json", "README.md", "BepInExPack/winhttp.dll", "BepInExPack/BepInEx/core/BepInEx.Core.dll", "BepInExPack/changelog.txt"):
        z.writestr(n, "x")
data = b.getvalue()
r.extract_zip(data, D, strip_top=r.bepinex_strip(data), skip=("changelog.txt",))
print(json.dumps(sorted(os.path.relpath(os.path.join(p, f), D).replace(os.sep, "/") for p, _d, fs in os.walk(D) for f in fs)))`);
    assert.deepEqual(r, ["BepInEx/core/BepInEx.Core.dll", "winhttp.dll"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
