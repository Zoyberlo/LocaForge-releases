// Team Cherry's fonts — the separate locale's Ukrainian letters for Hollow Knight: Silksong (plan step 2, 2026-12-11):
// the OFL letters tools/bake_sdf.py baked (tools/localeplugin/fonts/), the plugin's own twin of the baker (Sdf, LfFont —
// compiled with csc and held to the baker's bytes: the plugin draws the game's own letters with it at run time), the
// plugin's hooks (its source: Unity and Harmony can't run here), the files' staging and licences. No game's font is in
// the repo or in a test: the real compile and the look are checked on the game (decisions.md → "The separate locale:
// Team Cherry's fonts").
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { findCsc } from "../src/unreal/csc.mjs";
import { PY, py } from "./_python.mjs";
import {
  LOCALE_SOURCE, LOCALE_SYSTEMS, LOCALE_FONTS, LOCALE_FONTS_SOURCE, LOCALE_DLL, LOCALE_DATA, localeCompileArgs, localeDataText, readBackLocale,
} from "../src/install/locale.mjs";
import { FONT_DATA, render } from "../scripts/notices.mjs";

const temps = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const put = (dir, rel, data = "") => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const readSrc = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const PIL = !!PY && spawnSync(PY, ["-c", "import PIL"], { windowsHide: true }).status === 0;

const SOURCES = JSON.parse(fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, "sources.json"), "utf8"));
const LETTERS = [0x456, 0x457, 0x406, 0x407, 0x454, 0x404, 0x491, 0x490];      // і ї І Ї є Є ґ Ґ

function unrle(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0 || b[i] === 255) { for (let k = 0; k < b[i + 1]; k++) out.push(b[i]); i++; } else out.push(b[i]);
  }
  return Buffer.from(out);
}

/** A .lffont read the way the plugin reads it (LfFont.Parse). */
function parseLf(text) {
  const rows = text.replace(/\r\n/g, "\n").split("\n").filter(Boolean);       // a CRLF checkout (core.autocrlf) reads as LF
  assert.deepEqual(rows[0].split("\t"), ["LocaForge.Font", "1"]);
  const f = { glyphs: [] };
  let count = -1;
  for (const r of rows.slice(1)) {
    const c = r.split("\t");
    if (c[0] === "G") f.glyphs.push({ id: +c[1], x: +c[2], y: +c[3], width: +c[4], height: +c[5], xOffset: +c[6], yOffset: +c[7], xAdvance: +c[8] });
    else if (c[0] === "atlas") { f.width = +c[1]; f.height = +c[2]; }
    else if (c[0] === "pixels") f.pixels = unrle(Buffer.from(c[1], "base64"));
    else if (c[0] === "count") count = +c[1];
    else if (c[0] === "source") { f.source = c[1]; f.sha256 = c[2]; }
    else f[c[0]] = c[0] === "name" ? c[1] : +c[1];
  }
  assert.equal(count, f.glyphs.length, "count last: a file cut short is refused");
  assert.equal(f.pixels.length, f.width * f.height, "the pixels are the atlas's size");
  return f;
}

test("the shipped letters: only OFL fonts' (pinned by SHA-256), every Ukrainian letter, sized and licensed as sources.json says", () => {
  // nothing but these in the folder: glyph pixels of the GAME's fonts never ship (the author's rule, 2026-12-11)
  assert.deepEqual(fs.readdirSync(LOCALE_FONTS_SOURCE).sort(), ["OFL-EBGaramond.txt", "OFL-Forum.txt", "body.lffont", "sources.json", "title.lffont"]);
  assert.deepEqual(SOURCES.fonts.map((e) => e.out), ["title.lffont", "body.lffont"]);
  for (const e of SOURCES.fonts) {
    const f = parseLf(fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, e.out), "utf8"));
    assert.equal(f.source, e.font, `${e.out}: made from ${e.font}`);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    assert.equal(f.sha256, e.sha256, `${e.out}: from the pinned bytes`);
    assert.match(e.url, /^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/[^/]+\/ofl\//, "an OFL font of google/fonts");
    assert.equal(f.pointSize, e.pointSize);
    assert.equal(f.padding, e.padding);
    assert.deepEqual([...e.chars].map((c) => c.codePointAt(0)).sort(), [...LETTERS].sort(), `${e.out}: all eight letters`);
    assert.deepEqual(f.glyphs.map((g) => g.id), [...e.chars].map((c) => c.codePointAt(0)), "in sources.json's order");
    for (const g of f.glyphs) {
      assert.ok(g.x >= 0 && g.y >= 0 && g.x + g.width <= f.width && g.y + g.height <= f.height, `U+${g.id.toString(16)} inside the atlas`);
      assert.ok(g.width > 0 && g.height > 0 && g.xAdvance > g.width * 0.5, `U+${g.id.toString(16)} has a body`);
      // the distance field: the middle of the ink box's middle row crosses the outline somewhere (a texel above 0.5 in it)
      const row = Math.round(g.y + g.height / 2), xs = [...Array(Math.ceil(g.width)).keys()].map((i) => f.pixels[row * f.width + g.x + i]);
      assert.ok(Math.max(...xs) > 128 && Math.min(...xs) < 255, `U+${g.id.toString(16)}: ink in its rect`);
      assert.equal(f.pixels[(g.y - 8) * f.width + g.x - 8], 0, "the margin is empty");
    }
    // sized to the game font it stands next to: a capital's top at the game's cap height (± its upturn / grown stem)
    const cap = f.glyphs.find((g) => g.id === 0x404), low = f.glyphs.find((g) => g.id === 0x454);
    assert.ok(Math.abs(cap.yOffset / e.pointSize - e.match.capHeight) < 0.04, `${e.out}: Є at the cap height (${cap.yOffset / e.pointSize})`);
    assert.ok(Math.abs(low.yOffset / e.pointSize - e.match.xHeight) < 0.04, `${e.out}: є at the x-height (${low.yOffset / e.pointSize})`);
    const ofl = fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, e.license), "utf8");
    assert.match(ofl, /^Copyright /);
    assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.ok(LOCALE_SYSTEMS.tc.fonts.includes(e.out) && LOCALE_SYSTEMS.tc.fonts.includes(e.license), "staged with the plugin, licence too");
  }
  // THIRD-PARTY-NOTICES lists both with their OFL texts
  assert.deepEqual(FONT_DATA.map((x) => [x.license, x.texts.length]), [["OFL-1.1", 1], ["OFL-1.1", 1]]);
  const notices = render({ node: null, npm: [], crates: null });
  assert.match(notices, /Font data made from others' fonts \(tools\/localeplugin\/fonts\)/);
  assert.match(notices, /Denis Masharov/);
  assert.match(notices, /The EB Garamond Project Authors/);
});

test("the baker's encoding: 0.5 - d / (2 GS) at a texel's centre, the outline where the coverage crosses 127.5, grown by a constant", { skip: !PY && "no Python" }, () => {
  const r = py(`
import bake_sdf as B
w = h = 64
def square(a, b):
    cov = bytearray(w * h)
    for y in range(a, b):
        for x in range(a, b): cov[y * w + x] = 255
    return bytes(cov)
c = square(20, 44)
ink = B.ink_box(c, w, h)
t, tw, th = B.sdf_tile(c, w, h, 4.0, 3, 2, 0.0, ink)
g, gw, gh = B.sdf_tile(c, w, h, 4.0, 3, 2, 4.0, ink)
big = square(16, 48)
s, sw, sh = B.sdf_tile(big, w, h, 4.0, 3, 2, 0.0, B.ink_box(big, w, h))
data = bytes(range(256)) + bytes(600) + bytes([255] * 300) + bytes([7, 0, 0, 255])
print(json.dumps({"ink": ink, "tw": tw, "th": th, "mid": list(t[5 * tw:6 * tw]), "grown": [gw, gh, list(g[6 * gw:7 * gw])],
  "square": [sw, sh, list(s[6 * sw:7 * sw])], "rle": B.unrle(B.rle(data)) == data, "nums": [B.num(1.0), B.num(-0.00001), B.num(2.34567)]}))`);
  assert.deepEqual(r.ink, [20, 20, 44, 44]);
  assert.equal(r.tw, 24 / 4 + 4);                                     // the ink box in texels + the margin on both sides
  // the middle row: 1.5 texels out (64), 0.5 out (106), 0.5 in (149), 1.5 in (191), 2.5 in (234), then back (GS 3: 0.5 ∓ d / 6)
  assert.deepEqual(r.mid, [64, 106, 149, 191, 234, 234, 191, 149, 106, 64]);
  // grown by 1 texel a side ≈ the 1-texel-bigger square: the same tile, each texel within one level (the outline's points
  // sit at pixel centres along an edge, so a distance is √(dx² + ¼) and a constant shift of it is not quite the bigger one)
  assert.deepEqual(r.grown.slice(0, 2), r.square.slice(0, 2));
  r.grown[2].forEach((v, i) => assert.ok(Math.abs(v - r.square[2][i]) <= 1, `texel ${i}: ${v} vs ${r.square[2][i]}`));
  assert.equal(r.rle, true);
  assert.deepEqual(r.nums, ["1", "0", "2.3457"]);
});

test("the baker on a real font: the rect's left edge is the ink's, the growth widens it by 2 × grow", { skip: (!PY || !PIL) && "no Python with Pillow" }, () => {
  const r = py(`
import bake_sdf as B, os, tempfile
from PIL import ImageFont
f = ImageFont.load_default(20)
path = os.path.join(tempfile.mkdtemp(), "default.ttf")
open(path, "wb").write(f.font_bytes)
a = B.bake_glyph(path, "H", 40, 1.0, 4, 3, 4, 0.0)
b = B.bake_glyph(path, "H", 40, 1.0, 4, 3, 4, 0.05)
mid = a["th"] // 2
row = list(a["tile"][mid * a["tw"]:(mid + 1) * a["tw"]])
cov, w, h, ox, oy, adv = B.render(path, "H", 40, 4)
ink = B.ink_box(cov, w, h)
print(json.dumps({"a": {k: a[k] for k in ("width", "height", "xOffset", "yOffset", "xAdvance", "margin")}, "b": {k: b[k] for k in ("width", "xOffset", "yOffset", "xAdvance")},
  "row": row, "ink": [ink[2] - ink[0], oy - ink[1], ink[0] - ox, adv]}))`);
  const { a, b, row, ink } = r;
  assert.ok(Math.abs(a.width - ink[0]) <= 1 && Math.abs(a.yOffset - ink[1]) <= 1 && Math.abs(a.xOffset - ink[2]) <= 1 && Math.abs(a.xAdvance - ink[3]) <= 0.5,
    `the metrics are the ink box at the point size: ${JSON.stringify(a)} vs ${ink}`);
  assert.ok(row[a.margin] >= 128 && row[a.margin - 1] < 128, `the stem starts at the rect's left edge: ${row.slice(0, a.margin + 2)}`);
  const g = 0.05 * 40;
  assert.ok(Math.abs(b.width - a.width - 2 * g) < 1e-6 && Math.abs(b.xAdvance - a.xAdvance - 2 * g) < 1e-6);
  assert.ok(Math.abs(a.xOffset - b.xOffset - g) < 1e-6 && Math.abs(b.yOffset - a.yOffset - g) < 1e-6);
});

// The plugin draws Trajan's own є Є from the game's font with the C# twin of the baker: the two must give the same bytes.
test("the plugin's Sdf / LfFont / Pack give the baker's bytes (compiled + run)", { skip: (!findCsc() && "no .NET Framework csc here") || (!PY && "no Python") }, () => {
  const r = py(`
import bake_sdf as B, base64
def shape(w, h, inside, k=4):
    cov = bytearray(w * h)
    for y in range(h):
        for x in range(w):
            n = sum(1 for sy in range(k) for sx in range(k) if inside(x + (sx + 0.5) / k, y + (sy + 0.5) / k))
            cov[y * w + x] = (n * 255 + (k * k) // 2) // (k * k)
    return bytes(cov)
disk = lambda x, y: (x - 40) ** 2 + (y - 40) ** 2 <= 22.3 ** 2
ring = lambda x, y: 14 ** 2 <= (x - 40) ** 2 + (y - 40) ** 2 <= 26 ** 2
ell = lambda x, y: (12 <= x <= 22.5 and 10.25 <= y <= 60) or (12 <= x <= 52 and 50 <= y <= 60.6)
cases = []
for w, h, f in ((80, 80, disk), (80, 80, ring), (70, 72, ell)):
    cov = shape(w, h, f)
    for ss, gs, margin, grow in ((4.0, 6, 3, 0.0), (3.5, 6, 2, 2.75), (2.25, 11, 4, -1.5)):
        t, tw, th = B.sdf_tile(cov, w, h, ss, gs, margin, grow, B.ink_box(cov, w, h))
        cases.append(["case", w, h, repr(ss), gs, margin, repr(grow), base64.b64encode(cov).decode(), tw, th, base64.b64encode(t).decode()])
sizes = [[30, 40], [50, 20], [200, 64], [100, 10], [90, 90]]
gl = [{"tw": a, "th": b} for a, b in sizes]
height = B.pack(gl, 256)
print(json.dumps({"cases": cases, "pack": [sizes, height, [g["tx"] for g in gl], [g["ty"] for g in gl]]}))`);
  const cs = readSrc(LOCALE_SOURCE);
  const from = cs.indexOf("    // ---- the pure font classes"), to = cs.indexOf("    // ---- end of the pure font classes ----");
  assert.ok(from > 0 && to > from, "the pure classes are marked in the plugin");
  const dir = tmp("lf-tcfonts-"), file = (n) => path.join(dir, n);
  fs.writeFileSync(file("t.cs"), `using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
namespace T
{
${cs.slice(from, to)}
    static class Program
    {
        static int Main(string[] args)
        {
            var o = new StringBuilder();
            CultureInfo inv = CultureInfo.InvariantCulture;
            foreach (string line in File.ReadAllLines(args[0]))
            {
                string[] c = line.Split('\\t');
                if (c[0] == "case")
                {
                    int w = int.Parse(c[1], inv), h = int.Parse(c[2], inv), tw, th;
                    byte[] cov = Convert.FromBase64String(c[7]);
                    byte[] t = Sdf.Tile(cov, w, h, double.Parse(c[3], inv), int.Parse(c[4], inv), int.Parse(c[5], inv), double.Parse(c[6], inv), Sdf.InkBox(cov, w, h), out tw, out th);
                    o.Append("tile\\t" + tw + "\\t" + th + "\\t" + Convert.ToBase64String(t) + "\\n");
                }
                else if (c[0] == "font")
                {
                    string err;
                    LfFont f = LfFont.Parse(File.ReadAllText(c[1], Encoding.UTF8), out err);
                    if (f == null) { o.Append("font\\terror\\t" + err + "\\n"); continue; }
                    long sum = 0;
                    foreach (byte b in f.Pixels) sum += b;
                    var g = new List<string>();
                    foreach (LfGlyph x in f.Glyphs) g.Add(x.Id + ":" + x.X + "," + x.Y);
                    o.Append("font\\t" + f.Width + "\\t" + f.Height + "\\t" + f.PointSize.ToString(inv) + "\\t" + f.Padding + "\\t" + sum + "\\t" + string.Join(" ", g.ToArray()) + "\\n");
                }
                else if (c[0] == "pack")
                {
                    var sizes = new List<int[]>();
                    foreach (string p in c[1].Split(';')) { string[] wh = p.Split(','); sizes.Add(new int[] { int.Parse(wh[0], inv), int.Parse(wh[1], inv) }); }
                    int[] xs, ys;
                    int height = Sdf.Pack(sizes, 256, out xs, out ys);
                    var at = new List<string>();
                    for (int i = 0; i < xs.Length; i++) at.Add(xs[i] + "," + ys[i]);
                    o.Append("pack\\t" + height + "\\t" + string.Join(";", at.ToArray()) + "\\n");
                }
            }
            Console.Out.Write(o.ToString());
            return 0;
        }
    }
}
`);
  const c = spawnSync(findCsc(), ["/nologo", "/target:exe", `/out:${file("t.exe")}`, file("t.cs")], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stdout + c.stderr);
  // a font file cut short (no "count") is refused, not half-used
  const title = fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, "title.lffont"), "utf8");
  fs.writeFileSync(file("cut.lffont"), title.slice(0, title.lastIndexOf("count\t")));
  const input = [...r.cases.map((k) => k.slice(0, 8).join("\t")),
    ...["title.lffont", "body.lffont"].map((n) => `font\t${path.join(LOCALE_FONTS_SOURCE, n)}`), `font\t${file("cut.lffont")}`,
    `pack\t${r.pack[0].map((s) => s.join(",")).join(";")}`];
  fs.writeFileSync(file("in.txt"), input.join("\n") + "\n");
  const run = spawnSync(file("t.exe"), [file("in.txt")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const out = run.stdout.trim().split(/\r?\n/).map((l) => l.split("\t"));
  r.cases.forEach((k, i) => assert.deepEqual(out[i], ["tile", String(k[8]), String(k[9]), k[10]], `case ${i}: the same tile, byte for byte`));
  ["title.lffont", "body.lffont"].forEach((n, j) => {
    const f = parseLf(fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, n), "utf8"));
    const sum = f.pixels.reduce((a, b) => a + b, 0);
    assert.deepEqual(out[r.cases.length + j], ["font", String(f.width), String(f.height), String(f.pointSize), String(f.padding), String(sum),
      f.glyphs.map((g) => `${g.id}:${g.x},${g.y}`).join(" ")], `${n} read as the plugin reads it`);
  });
  assert.equal(out[r.cases.length + 2][1], "error");
  assert.match(out[r.cases.length + 2][2], /incomplete/);
  const [, height, xs, ys] = r.pack;
  assert.deepEqual(out[r.cases.length + 3], ["pack", String(height), xs.map((x, i) => `${x},${ys[i]}`).join(";")]);
});

// The adapter's font part can't run here (Unity, TMProOld, Harmony): its source is held to what the game's IL showed.
test("the plugin's source: Ukrainian gets RU's font lists, fonts and sizes plus our letters; Russian is never selected", () => {
  const cs = readSrc(LOCALE_SOURCE);
  assert.ok(![...cs].some((ch) => ch.charCodeAt(0) > 127), "the plugin's source stays ASCII (letters built from code points)");
  const fonts = cs.slice(cs.indexOf("    internal static class TcFonts"), cs.indexOf("    // ---- the pure font classes"));
  assert.ok(fonts.length > 5000, "TcFonts is there");
  const body = (name) => { const i = fonts.indexOf(name); assert.ok(i > -1, name); return fonts.slice(i, fonts.indexOf("\n        }\n", i)); };
  // hooked from the adapter's Early, after its own hooks, its failure costing only letters
  assert.match(cs, /if \(!row\) Plugin\.Log\.LogInfo[^\n]*\n\s*\/\/[^\n]*\n\s*try \{ TcFonts\.Hook\(h, uk, Host\.Dir, delegate \{ return !Failed && !ownUk; \}\); \}\s*catch/);
  const hook = body("public static void Hook(");
  for (const s of ["\"TextMeshProFontFallback, Assembly-CSharp\"", "\"UnityFontFallback, Assembly-CSharp\"", "\"ChangeFontByLanguage, Assembly-CSharp\"",
    "\"FontManager, Assembly-CSharp\"", "GetMethod(\"SwitchLanguage\"", "\"fontRU\"", "\"copyMaterialSettingsRU\"", "\"GetFontScale\"", "\"changeTextFontScaleOnHandHeld\""]) assert.ok(hook.includes(s), s);
  assert.match(body("static void BeforeFallbacks("), /if \(__0 != uk \|\| !On\) return;\s*__0 = ru;\s*__state = true;/, "UK given RU's entry, nothing else");
  assert.match(body("static void AfterSetFont("), /try \{ if \(TcLang\.CurrentLanguage\(\) == uk\) RussianFont\(__instance\); \}\s*catch/, "only under UK, TMProOld's members in a helper inside the try");
  assert.match(body("static void RussianFont("), /text\.fontSize = \(float\)cfScale\.Invoke\(self, new object\[\] \{ ru \}\);\s*cfSetFont\.Invoke\(self, new object\[\] \{ font, cfCopyRu\.GetValue\(self\) \}\);/,
    "under UK: RU's size, then SetFont(fontRU, copyMaterialSettingsRU) - as the game's RU branch");
  assert.match(body("static void AfterUiFallbacks("), /foreach \(string s in Serifs\) if \(!names\.Contains\(s\)\) names\.Add\(s\);/);
  assert.ok(!/TcLang\.SwitchLanguage\(|SwitchLanguage\(ru/.test(fonts), "the fonts part never switches the language (never to Russian)");
  // which letters, from where: the author's choice
  assert.match(fonts, /Letters = \{ 0x456, 0x457, 0x406, 0x407, 0x454, 0x404, 0x491, 0x490 \}/);
  assert.match(fonts, /LatinMap = \{ \{ 0x456, 0x69 \}, \{ 0x457, 0xEF \}, \{ 0x406, 0x49 \}, \{ 0x407, 0xCF \}, \{ 0x2BC, 0x2019 \} \}/, "і ї І Ї ʼ = the game's i ï I Ï ’");
  assert.match(fonts, /new Family\("titles", "Trajan", "title", "title\.lffont", new string\[\] \{ "TrajanPro-Bold SDF" \}, "TrajanPro-Bold_ru"\)/, "titles: Trajan's є Є from the game's font");
  assert.match(fonts, /new Family\("body text", "Perpetua", "body", "body\.lffont", new string\[\] \{ "perpetua_tmpro", "Perpetua-SDF" \}, null\)/, "body: nothing drawn from the game");
  const make = body("void Make(");
  const order = ["FindLatin()", "Draw(want", "FromFile(file, need)"].map((s) => make.indexOf(s));
  assert.ok(order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1])), `the game's letters first, the OFL file for what is left: ${order}`);
  assert.match(body("TmpFont Draw("), /if \(ss < nominal \* 0\.8 \|\| ss > nominal \* 1\.25\) \{ why = /, "a drawn letter whose size doesn't match the atlas is refused");
  // nothing of the game is written anywhere: the drawn atlas lives in memory only
  assert.ok(!/File\.Write|WriteAllBytes|EncodeToPNG/.test(fonts), "no file is written");
});

test("staged with the plugin for a Team Cherry game: the letters and their licences under fonts/, read back", () => {
  assert.equal(LOCALE_FONTS, "BepInEx/plugins/LocaForge.Locale/fonts");
  assert.deepEqual(LOCALE_SYSTEMS.tc.types, ["TeamCherry.Localization.Language", "TeamCherry.SharedUtils.Encryption", "TMProOld.TMP_FontAsset"],
    "compiled against the game's TMProOld (Assembly-CSharp): the compiler checks every member the fonts touch");
  assert.equal(LOCALE_SYSTEMS.ul.fonts, undefined, "other systems: no fonts");
  // the compile: Unity's TextRenderingModule (Font) when the game has it, only for the systems that need it
  const managed = tmp("lf-tcf-managed-"), core = tmp("lf-tcf-core-");
  for (const n of ["UnityEngine.dll", "UnityEngine.CoreModule.dll", "UnityEngine.TextRenderingModule.dll", "TeamCherry.Localization.dll", "Unity.Localization.dll",
    "Unity.ResourceManager.dll", "Unity.Addressables.dll"]) put(managed, n, "x");
  put(core, "BepInEx.dll", "x");
  const found = { tc: { define: "LF_TC", dlls: [path.join(managed, "TeamCherry.Localization.dll")] }, ul: { define: "LF_UL", dlls: [] } };
  const refs = (systems) => localeCompileArgs({ out: "X.dll", src: "S.cs", core, managed, systems, found }).args.filter((a) => a.startsWith("/reference:")).map((a) => path.basename(a));
  assert.ok(refs(["tc"]).includes("UnityEngine.TextRenderingModule.dll"));
  assert.ok(!refs(["ul"]).includes("UnityEngine.TextRenderingModule.dll"));
  // the fit (TcFit): UGUI's Text and Canvas, referenced when the game has them (optional: a game without them compiles as before)
  assert.ok(!refs(["tc"]).includes("UnityEngine.UI.dll"), "not in this Managed folder: left out, not missing");
  put(managed, "UnityEngine.UI.dll", "x"); put(managed, "UnityEngine.UIModule.dll", "x");
  assert.ok(["UnityEngine.UI.dll", "UnityEngine.UIModule.dll"].every((n) => refs(["tc"]).includes(n)));
  assert.ok(!refs(["ul"]).includes("UnityEngine.UIModule.dll"), "only for the system that needs them");
  // the read-back: each staged font file there, a .lffont one beginning as one
  const game = tmp("lf-tcf-game-");
  put(game, LOCALE_DLL, Buffer.concat([Buffer.from("MZ"), Buffer.alloc(126)]));
  put(game, LOCALE_DATA, localeDataText({ lines: [{ system: "tc", group: "MainMenu", key: "A", text: "Ґанок" }] }));
  const fonts = LOCALE_SYSTEMS.tc.fonts.map((n) => `${LOCALE_FONTS}/${n}`);
  for (const rel of fonts) put(game, rel, fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, path.basename(rel))));
  assert.deepEqual(readBackLocale(game, { lines: 1, fonts }), { ok: true, lines: 1, dllBytes: 128, fonts: 4 });
  put(game, fonts[1], fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, "body.lffont"), "utf8").replace(/\r?\n/g, "\r\n"));
  assert.equal(readBackLocale(game, { lines: 1, fonts }).ok, true, "a CRLF checkout's copy reads back too (the plugin drops the CRs)");
  put(game, fonts[0], "not a font");
  assert.match(readBackLocale(game, { lines: 1, fonts }).error, /title\.lffont is not a LocaForge font file/);
  fs.rmSync(path.join(game, ...fonts[3].split("/")));
  put(game, fonts[0], fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, "title.lffont")));
  assert.match(readBackLocale(game, { lines: 1, fonts }).error, /OFL-EBGaramond\.txt is not in the game/);
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, "title.lffont"))).digest("hex").length, 64);
});

// ── a Ukrainian text too wide for the screen gets a smaller font (TcFit — the author approved it 2026-12-11) ──
// The game check of 2026-12-11: a boss's title card ran off both screen edges, a controller label off the right one.
// The arithmetic is pure C# (FitMath), compiled here and run; the hooks can't run here (Unity, TMProOld, Harmony).
test("the fit's arithmetic: the size that keeps a line on the screen, about its alignment point, only smaller, never below 55% (compiled + run)", { skip: !findCsc() && "no .NET Framework csc here" }, () => {
  const cs = readSrc(LOCALE_SOURCE);
  const from = cs.indexOf("    // ---- the pure fit math"), to = cs.indexOf("    // ---- end of the pure fit math ----");
  assert.ok(from > 0 && to > from, "the pure fit math is marked in the plugin");
  assert.ok(!/UnityEngine|Plugin\.|TcLang|TmpText/.test(cs.slice(from, to)), "no Unity, no plugin");
  const dir = tmp("lf-tcfit-"), file = (n) => path.join(dir, n);
  fs.writeFileSync(file("t.cs"), `using System;
using System.Globalization;
using System.IO;
using System.Text;
namespace T
{
${cs.slice(from, to)}
    static class Program
    {
        static CultureInfo inv = CultureInfo.InvariantCulture;
        static double D(string s) { return double.Parse(s, inv); }
        static string N(double d) { return d.ToString("R", inv); }
        static int Main(string[] args)
        {
            var o = new StringBuilder();
            foreach (string line in File.ReadAllLines(args[0], Encoding.UTF8))
            {
                string[] c = line.Split('\\t');
                string r;
                bool floored;
                switch (c[0])
                {
                    case "side": r = FitMath.Side(c[1]).ToString(inv); break;
                    case "room": r = N(FitMath.Room(D(c[1]), D(c[2]), D(c[3]), D(c[4]), D(c[5]))); break;
                    case "target": { double t = FitMath.Target(D(c[1]), D(c[2]), D(c[3]), out floored); r = N(t) + " " + floored; break; }
                    case "whole": r = FitMath.Whole(D(c[1]), int.Parse(c[2], inv)).ToString(inv); break;
                    case "changes": r = FitMath.Changes(D(c[1]), D(c[2]), D(c[3])).ToString(); break;
                    case "wraps": r = FitMath.Wraps(int.Parse(c[1], inv), c[2].Replace("\\\\n", "\\n")).ToString(); break;
                    case "span": { double a, b; FitMath.Span(int.Parse(c[1], inv), D(c[2]), D(c[3]), D(c[4]), out a, out b); r = N(a) + " " + N(b); break; }
                    case "edges": r = "[" + FitMath.Edges(D(c[1]), D(c[2]), D(c[3]), D(c[4])) + "]"; break;
                    case "shown": r = "[" + FitMath.Shown(c[1].Replace("\\\\r", "\\r").Replace("\\\\n", "\\n")) + "]"; break;
                    case "same": r = FitMath.Same(D(c[1]), D(c[2]), D(c[3]), D(c[4]), D(c[5]), D(c[6]), D(c[7]), D(c[8]), D(c[9]), D(c[10])).ToString(); break;
                    case "measuring": r = FitMath.Measuring(D(c[1]), D(c[2]), D(c[3])).ToString(); break;
                    case "keep": r = FitMath.Keep(c[1] == "1", c[2] == "1", D(c[3]), D(c[4]), D(c[5]), c[6] == "1").ToString(); break;
                    case "confirm": r = FitMath.Confirm(c[1] == "1", c[2] == "1", c[3] == "1").ToString(); break;
                    case "centres": r = FitMath.Centres(int.Parse(c[1], inv), D(c[2]), D(c[3]), D(c[4]), D(c[5]), D(c[6]), D(c[7]), D(c[8])).ToString(); break;
                    case "follows": r = FitMath.Follows(int.Parse(c[1], inv), D(c[2]), D(c[3]), D(c[4]), D(c[5])).ToString(); break;
                    case "centredRoom": r = N(FitMath.CentredRoom(D(c[1]), D(c[2]), D(c[3]), D(c[4]))); break;
                    case "centreShift": r = N(FitMath.CentreShift(D(c[1]), D(c[2]), D(c[3]), D(c[4]))); break;
                    case "moves": r = FitMath.Moves(D(c[1]), D(c[2]), D(c[3])).ToString(); break;
                    case "centre":
                    {
                        // TcFit's loop for a centred line (DEF-253): where the game puts it at each size (it scales about its
                        // box's middle), our move on top; measured, set on the next frame, until no change - the size, the
                        // steps, the span on the screen and the move (pixels)
                        double l = D(c[1]), rr = D(c[2]), lo = D(c[3]), hi = D(c[4]), orig = D(c[5]), cur = orig, at = (l + rr) / 2, shift = 0;
                        int steps = 0;
                        for (; steps < 10; steps++)
                        {
                            double k = cur / orig, gl = at + (l - at) * k, gr = at + (rr - at) * k;
                            double room = FitMath.Room(gl, gr, FitMath.Anchor(0, gl, gr), lo, hi), want = 0;
                            bool centre = FitMath.Centres(0, orig, cur, room, gl, gr, lo, hi);
                            if (centre) { want = FitMath.CentreShift(gl, gr, lo, hi); room = FitMath.CentredRoom(gl, gr, lo, hi); }
                            double t = FitMath.Target(orig, cur, room, out floored);
                            bool resizes = FitMath.Changes(t, cur, orig), moves = centre ? FitMath.Moves(want - shift, lo, hi) : shift != 0;
                            if (!resizes && !moves) break;
                            if (resizes) cur = t;
                            if (moves) shift = want;
                        }
                        double f = cur / orig;
                        r = N(cur) + " " + steps + " " + N(at + (l - at) * f + shift) + " " + N(at + (rr - at) * f + shift) + " " + N(shift);
                        break;
                    }
                    case "settle":
                    {
                        // TcFit's loop: the span measured at the text's own size, laid out again at each size set (a line
                        // scales about its alignment point), until no change - the steps and the size it settles at
                        int side = int.Parse(c[1], inv), steps = 0;
                        double l = D(c[2]), rr = D(c[3]), lo = D(c[4]), hi = D(c[5]), orig = D(c[6]), cur = orig, at = FitMath.Anchor(side, l, rr);
                        bool whole = c[7] == "whole";
                        for (; steps < 10; steps++)
                        {
                            double k = cur / orig, room = FitMath.Room(at + (l - at) * k, at + (rr - at) * k, at, lo, hi);
                            double t = FitMath.Target(orig, cur, room, out floored), next = whole ? FitMath.Whole(t, (int)orig) : t;
                            if (whole ? next == cur : !FitMath.Changes(next, cur, orig)) break;
                            cur = next;
                        }
                        double f = cur / orig;
                        r = N(cur) + " " + steps + " " + N(at + (l - at) * f) + " " + N(at + (rr - at) * f);
                        break;
                    }
                    default: r = "?"; break;
                }
                o.Append(r + "\\n");
            }
            File.WriteAllText(args[1], o.ToString(), new UTF8Encoding(false));
            return 0;
        }
    }
}
`);
  const c = spawnSync(findCsc(), ["/nologo", "/target:exe", `/out:${file("t.exe")}`, file("t.cs")], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stdout + c.stderr);
  const cases = [];
  const ask = (...args) => { cases.push(args.join("\t")); return cases.length - 1; };
  // the alignments by their names: TMProOld's TextAlignmentOptions (read from the game's IL), UGUI's TextAnchor
  const sides = { TopLeft: -1, Top: 0, TopRight: 1, TopJustified: -1, Left: -1, Center: 0, Right: 1, Justified: -1, Bottom: 0, BaselineRight: 1,
    Midline: 0, CaplineLeft: -1, MiddleLeft: -1, MiddleCenter: 0, LowerRight: 1, UpperCenter: 0, Flush: -1, "": 0 };
  const side = Object.keys(sides).map((n) => [n, ask("side", n)]);
  // a 2048-pixel-wide screen, kept 2% inside each edge: 40.96 … 2007.04
  const W = 2048, LO = 0.02 * W, HI = W - 0.02 * W;
  const room = {
    title: ask("room", -100, 2148, 1024, 0, W),              // a centred title card running off both edges
    label: ask("room", 1722, 2100, 1722, 0, W),              // a left-aligned label running off the right edge
    fits: ask("room", 500, 1500, 1000, 0, W),                // room to spare
    offscreen: ask("room", -500, -100, -300, 0, W),          // its alignment point off the screen: not ours to fit
    band: ask("room", 20, 400, 20, 0, W),                    // … or inside the 2% band: placed at the edge on purpose
    noView: ask("room", 0, 10, 5, 0, 0),
    point: ask("room", 100, 100, 100, 0, W),
  };
  const target = {
    shrink: ask("target", 40, 40, 983.04 / 1124), never: ask("target", 40, 40, 2), back: ask("target", 40, 30, 1.2), backAll: ask("target", 40, 30, 2),
    floor: ask("target", 40, 40, 0.3), notOurs: ask("target", 40, 40, -1), nan: ask("target", 40, 31, "NaN"),
  };
  const whole = [[29.3, 38, 29], [10, 38, 21], [40, 38, 38], [20.9, 38, 21], [38, 38, 38]].map(([t, o, want]) => [ask("whole", t, o), want]);
  const changes = [[39.7, 40, 40, "False"], [39.5, 40, 40, "True"], [34.98, 40, 40, "True"], [40, 40, 40, "False"]].map(([t, cur, o, want]) => [ask("changes", t, cur, o), want]);
  const wraps = [[1, "Skill", "False"], [2, "Skill\\nTool", "False"], [2, "one long line", "True"], [1, "", "False"], [3, "a\\nb", "True"]].map(([n, s, want]) => [ask("wraps", n, s), want]);
  const span = [-1, 0, 1].map((s) => ask("span", s, -255, 255, 300));
  const edges = [[-100, 2148, "edges"], [1722, 2100, "right edge"], [-10, 500, "left edge"], [100, 200, ""], [30, 2010, "edges"]].map(([l, r, want]) => [ask("edges", l, r, 0, W), want]);
  const shown = [ask("shown", "  ЗАГУБЛЕНА\\r\\nЛЕЙС  "), ask("shown", "ї".repeat(70))];
  // DEF-251: a measurement is acted on only when it stands still (the same span on a later look, 0.2% of the view), never
  // from TMP's layout measuring pass (margins of 32768), a fitted text is kept small only while it doesn't wrap
  const same = [
    [[40, 100, 900, 0, W, 40, 100, 900, 0, W], "True", "the same"],
    [[40, 100, 900, 0, W, 40, 104, 896, 0, W], "True", "4 px of 2048: still"],
    [[40, 100, 900, 0, W, 40, 105, 900, 0, W], "False", "5 px: moving (a pane sliding in)"],
    [[40, 100, 900, 0, W, 36, 100, 900, 0, W], "False", "another size"],
    [[40, 100, 900, 0, W, 40, 100, 900, 0, 1920], "False", "another view"],
    [[40, 100, 900, 0, 0, 40, 100, 900, 0, 0], "False", "no view"],
    [[40, "NaN", 900, 0, W, 40, "NaN", 900, 0, W], "False", "nothing measured"],
  ].map(([a, want, why]) => [ask("same", ...a), want, why]);
  const measuring = [[[32768, 32768, 32768], "True"], [[32768, 4.5, 32768], "True"], [[19, 32768, 32768], "True"], [[19, 4, 32768], "False"], [[19, 4, 0], "False"]]
    .map(([a, want]) => [ask("measuring", ...a), want]);
  const keep = [
    [[1, 1, 22, 40, 40, 0], "True", "fitted, not wrapping: kept while not measurable"],
    [[1, 1, 22, 40, 40, 1], "False", "wrapping now: back at the look's size (the stuck description)"],
    [[0, 1, 22, 40, 40, 0], "False", "the fit off"],
    [[1, 0, 22, 40, 40, 0], "False", "not ours"],
    [[1, 1, 40, 40, 40, 0], "False", "at the look's size: nothing to keep"],
    [[1, 1, 22, 40, 36, 0], "False", "the look's size changed"],
  ].map(([a, want, why]) => [ask("keep", ...a), want, why]);
  const confirm = [[[0, 0, 0], "False"], [[1, 1, 0], "False"], [[1, 0, 0], "True"], [[0, 1, 0], "True"], [[0, 0, 1], "True"]].map(([a, want]) => [ask("confirm", ...a), want]);
  const settle = {
    title: ask("settle", 0, -100, 2148, 0, W, 40, "float"), label: ask("settle", -1, 1722, 2100, 0, W, 38, "whole"),
    floor: ask("settle", 0, -3000, 5096, 0, W, 40, "float"), fits: ask("settle", 0, 500, 1500, 0, W, 40, "float"),
    right: ask("settle", 1, -100, 1900, 0, W, 30, "whole"),
  };
  // DEF-253 (the author's «Так, центруй», 2026-12-13): a fitted centred line the game put near the middle is centred on
  // the screen and sized for there; a line of its card follows; a text in a side pane, or one that fits, stays put
  const centres = [
    [[0, 40, 40, 983.04 / 1124, -128, 2120, 0, W], "True", "the title 28 px left of the middle, past both edges"],
    [[0, 40, 40, 1.3, 400, 1600, 0, W], "False", "it fits where the game put it"],
    [[1, 40, 40, 0.8, 400, 2100, 0, W], "False", "not centred"],
    [[0, 40, 40, 0.5, -500, 1100, 0, W], "False", "its middle 724 px off the screen's: a side pane's"],
    [[0, 40, 40, -1, -128, 2120, 0, W], "False", "not ours to fit"],
    [[0, 40, 40, 0.8, -128, 2120, 0, 0], "False", "no view"],
  ].map(([a, want, why]) => [ask("centres", ...a), want, why]);
  const follows = [[[0, 900, 1100, 0, W], "True"], [[0, 100, 300, 0, W], "False"], [[-1, 900, 1100, 0, W], "False"], [[0, 900, 1100, 0, 0], "False"]]
    .map(([a, want]) => [ask("follows", ...a), want]);
  const centredRoom = ask("centredRoom", -128, 2120, 0, W), centreShift = ask("centreShift", -128, 2120, 0, W);
  const moves = [[[4, 0, W], "False"], [[5, 0, W], "True"], [[-5, 0, W], "True"], [[0, 0, W], "False"]].map(([a, want]) => [ask("moves", ...a), want]);
  const centre = {
    title: ask("centre", -128, 2120, 0, W, 40),               // the boss title: 28 px left, past both edges
    moveOnly: ask("centre", 21, 1971, 0, W, 40),              // past the left edge where the game put it, fits once centred
    pane: ask("centre", -50, 650, 0, W, 40),                  // a side pane's centred text: fitted about its own middle
    fits: ask("centre", 500, 1500, 0, W, 40),
  };
  fs.writeFileSync(file("in.txt"), cases.join("\n") + "\n");
  const run = spawnSync(file("t.exe"), [file("in.txt"), file("out.txt")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const out = fs.readFileSync(file("out.txt"), "utf8").replace(/\n$/, "").split("\n");
  assert.equal(out.length, cases.length);
  const num = (i) => Number(out[i].split(" ")[0]);
  for (const [n, i] of side) assert.equal(Number(out[i]), sides[n], `side of '${n}'`);
  // the room: the side that runs out first decides; the title's both sides equally (it is centred on the screen)
  assert.ok(Math.abs(num(room.title) - 983.04 / 1124) < 1e-12, out[room.title]);
  assert.ok(Math.abs(num(room.label) - (HI - 1722) / 378) < 1e-12, out[room.label]);
  assert.ok(Math.abs(num(room.fits) - (1000 - LO) / 500) < 1e-12, "room to spare: more than 1 (Target never grows past the own size)");
  assert.equal(out[room.offscreen], "-1");
  assert.equal(out[room.band], "-1");
  assert.equal(out[room.noView], "-1");
  assert.equal(out[room.point], "Infinity");
  // the target size: only smaller than the text's own, back towards it when there is room, the floor at 55%
  assert.match(out[target.shrink], /^34\.98\d* False$/);
  assert.equal(out[target.never], "40 False", "never above its own size");
  assert.equal(out[target.back], "36 False", "a text made smaller grows back as far as it fits");
  assert.equal(out[target.backAll], "40 False");
  assert.equal(out[target.floor], "22 True", "55% of 40, and said to be still too wide");
  assert.equal(out[target.notOurs], "40 False");
  assert.equal(out[target.nan], "31 False", "nothing measured: the size now kept");
  for (const [i, want] of whole) assert.equal(Number(out[i]), want, `whole: ${cases[i]}`);
  for (const [i, want] of changes) assert.equal(out[i], want, `changes: ${cases[i]}`);
  for (const [i, want] of wraps) assert.equal(out[i], want, `wraps: ${cases[i]}`);
  assert.deepEqual(span.map((i) => out[i]), ["-255 45", "-150 150", "-45 255"], "UGUI: the line from the box's left / middle / right");
  for (const [i, want] of edges) assert.equal(out[i], `[${want}]`, `edges: ${cases[i]}`);
  assert.equal(out[shown[0]], "[ЗАГУБЛЕНА | ЛЕЙС]");
  assert.equal(out[shown[1]], `[${"ї".repeat(57)}...]`);
  for (const [i, want, why] of same) assert.equal(out[i], want, `same: ${why}`);
  for (const [i, want] of measuring) assert.equal(out[i], want, `measuring: ${cases[i]}`);
  for (const [i, want, why] of keep) assert.equal(out[i], want, `keep: ${why}`);
  for (const [i, want] of confirm) assert.equal(out[i], want, `confirm: ${cases[i]}`);
  // the loop TcFit runs (measure → set on the next frame → laid out again → measured): one change, then it holds
  const settled = (i) => out[i].split(" ").map(Number);
  const [tSize, tSteps, tL, tR] = settled(settle.title);
  assert.equal(tSteps, 1, "one change, no churn after it");
  assert.ok(Math.abs(tSize - 40 * 983.04 / 1124) < 1e-9 && Math.abs(tL - LO) < 1e-6 && Math.abs(tR - HI) < 1e-6, `the title fills the screen less 2% a side: ${out[settle.title]}`);
  const [lSize, lSteps, lL, lR] = settled(settle.label);
  assert.deepEqual([lSize, lSteps, lL], [28, 1, 1722], "the label: a whole size, its left end kept");
  assert.ok(lR <= HI, `inside the screen: ${lR}`);
  assert.deepEqual(settled(settle.floor).slice(0, 2), [22, 1], "too wide even at 55%: 55%, once");
  assert.deepEqual(settled(settle.fits).slice(0, 2), [40, 0], "a text that fits is never touched");
  const [rSize, , rL, rR] = settled(settle.right);
  assert.equal(rR, 1900, "right-aligned: its right end kept");
  assert.ok(rSize < 30 && rL >= LO, out[settle.right]);
  // DEF-253: centred on the screen
  for (const [i, want, why] of centres) assert.equal(out[i], want, `centres: ${why}`);
  for (const [i, want] of follows) assert.equal(out[i], want, `follows: ${cases[i]}`);
  assert.ok(Math.abs(num(centredRoom) - 983.04 / 1124) < 1e-12, `the room once in the middle: ${out[centredRoom]}`);
  assert.equal(num(centreShift), 28, "28 px right");
  for (const [i, want] of moves) assert.equal(out[i], want, `moves: ${cases[i]}`);
  const [cSize, cSteps, cL, cR, cShift] = settled(centre.title);
  assert.equal(cSteps, 1, "one change (the size and the move together), no churn after it");
  assert.ok(Math.abs(cSize - 40 * 983.04 / 1124) < 1e-9, `sized for the middle - bigger than about the game's place: ${out[centre.title]}`);
  assert.ok(Math.abs(cL - LO) < 1e-6 && Math.abs(cR - HI) < 1e-6 && Math.abs(cShift - 28) < 1e-9, `2% inside both edges: ${out[centre.title]}`);
  assert.deepEqual(settled(centre.moveOnly).slice(0, 2), [40, 1], "fits once centred: its size kept, moved only");
  assert.ok(Math.abs(settled(centre.moveOnly)[2] - 49) < 1e-9 && Math.abs(settled(centre.moveOnly)[4] - 28) < 1e-9, out[centre.moveOnly]);
  const [pSize, , pL, , pShift] = settled(centre.pane);
  assert.ok(pShift === 0 && pSize < 40 && Math.abs(pL - LO) < 1e-6, `a side pane's text: fitted where it is, never moved: ${out[centre.pane]}`);
  assert.deepEqual(settled(centre.fits), [40, 0, 500, 1500, 0], "a text that fits: untouched");
});

// TcFit's hooks can't run here: its source is held to what the game's IL showed and to the brief (only under UK, the fit
// only smaller than the look's size, back at the own size when Ukrainian goes, a size set on the next frame - never inside
// the game's layout). The look in the game (2026-12-11) sizes every Ukrainian text through the same hooks.
test("the plugin's source: the fit — after the game's layout, only under UK, the look's size, set on the next frame, undone when Ukrainian goes", () => {
  const cs = readSrc(LOCALE_SOURCE);
  const at = cs.indexOf("    internal static class TcFit"), fit = cs.slice(at, cs.indexOf("    // ---- the pure fit math"));
  assert.ok(at > 0 && fit.length > 5000, "TcFit is there");
  const body = (name) => { const i = fit.indexOf(name); assert.ok(i > -1, name); return fit.slice(i, fit.indexOf("\n        }\n", i)); };
  // hooked from the adapter's Early after the fonts, its failure costing only the fit
  assert.match(cs, /try \{ TcFonts\.Hook\([^\n]*\n[^\n]*catch[^\n]*\n\s*\/\/[^\n]*\n\s*try \{ TcFit\.Hook\(h, delegate \{ return !Failed && !ownUk; \}\); \}\s*catch/);
  const hook = body("public static void Hook(");
  for (const s of ["\"TMProOld.TextMeshPro\"", "\"TMProOld.TextMeshProUGUI\"", "\"GenerateTextMesh\"", "typeof(UnityEngine.UI.Text)", "\"OnPopulateMesh\"",
    "\"GameCameras, Assembly-CSharp\"", "\"_instance\"", "\"hudCamera\"", "\"m_renderMode\"", "\"m_marginWidth\"", "\"m_marginHeight\"", "\"k_LargePositiveFloat\""]) assert.ok(hook.includes(s), s);
  // the language: the fonts' switch hook and the adapter's poll tell it; the adapter's frame runs it, ready or not
  assert.match(cs, /bool isUk = now == uk;\s*TcFit\.Language\(isUk\);/);
  assert.match(cs, /public override void Tick\(\)\s*\{\s*string cur = Current;\s*if \(cur != null\) TcFit\.Language\(Plugin\.Same\(cur, Host\.Uk\)\);\s*TcFit\.Frame\(\);/);
  assert.match(cs, /public override bool Init\(\)\s*\{\s*TcFit\.Frame\(\);/);
  assert.match(fit, /static bool On \{ get \{ return uk && active != null && active\(\); \} \}/, "only while Ukrainian is selected");
  for (const p of ["static void AfterTmp(", "static void AfterUi("]) assert.match(body(p), /if \(busy \|\| __instance == null \|\| !On\) return;/, p);
  // left alone: the game's own auto-size, a text that wraps, GetTextInfo's measuring run, a layout group's measuring
  // pass (DEF-251), a world text; a HUD TextMeshPro with word wrap on at all; measured by its glyphs' edges (no trailing
  // letter spacing), and whether it is seen (a text that wraps is sized by the look but never measured - never fitted)
  assert.match(body("static void Tmp("), /t\.enableAutoSizing\) return;[\s\S]*== 0\) return;[\s\S]*if \(Measuring\(t\)\)\s*\{\s*stale\[id\] = t;[\s\S]*return;[\s\S]*else if \(stale\.ContainsKey\(id\)\) return;[\s\S]*bool wrapped = t\.enableWordWrapping && \(!ugui \|\| info == null \|\| FitMath\.Wraps\(info\.lineCount, s\)\);[\s\S]*!wrapped && [^\n]*Glyphs\(info, out a, out z, out y\) && View\([\s\S]*hidden = Hidden\(t, ugui\);[\s\S]*Decide\(t, t\.fontSize, false, seen, hidden, wrapped,/);
  assert.match(body("static bool Glyphs("), /if \(!ci\[i\]\.isVisible\) continue;[\s\S]*ci\[i\]\.bottomLeft\.x, ci\[i\]\.topLeft\.x[\s\S]*ci\[i\]\.topRight\.x, ci\[i\]\.bottomRight\.x/, "the glyphs' own edges, not the advance");
  assert.ok(!/xAdvance|textBounds/.test(body("static void Tmp(") + body("static bool Glyphs(")), "never the advance (it carries the last letter's spacing)");
  assert.match(body("static bool Hidden("), /g\.color\.a <= 0\.01f[\s\S]*if \(inCanvas\)[\s\S]*GetInheritedAlpha\(\)[\s\S]*tm\.renderer/, "a 3D TextMeshPro's canvasRenderer is never asked");
  assert.match(body("static void Ui("), /u\.resizeTextForBestFit[\s\S]*wraps = u\.horizontalOverflow == HorizontalWrapMode\.Wrap;[\s\S]*bool wrapped = wraps && FitMath\.Wraps\(u\.cachedTextGenerator\.lineCount, s\);[\s\S]*if \(!wrapped && View\([\s\S]*hidden = Hidden\(u, true\);[\s\S]*Decide\(u, u\.fontSize, true, seen, hidden, wrapped,/);
  assert.match(body("static bool View("), /RenderMode\.WorldSpace\) return false;[\s\S]*cam = Hud\(\);\s*if \(cam == null \|\| !cam\.isActiveAndEnabled \|\| \(cam\.cullingMask & \(1 << c\.gameObject\.layer\)\) == 0\) return false;/,
    "a canvas in the world, or a TextMeshPro the HUD camera doesn't render: never fitted");
  // the size: FitMath's, from the text's own size; a size the game set since is its own
  const decide = body("static void Decide(");
  assert.match(decide, /Math\.Abs\(e\.Ours - cur\) > 0\.001f\) \{ ownWrap = e\.OrigWrap; fitted\.Remove\(id\); e = null; \}/);
  // the look's size for it (the override's scale, else the global one), the fit down to the look's minimum, only when on
  assert.match(decide, /double top = FitMath\.Scaled\(orig, rule != null \? rule\.Scale : look\.Scale, whole\), low = FitMath\.Lowest\(orig, look\.Min\);/);
  assert.match(decide, /FitMath\.Fit\(top, low, cur, room, out floored\)/);
  assert.match(decide, /double goal = look\.Fit && fits < top - 0\.001 \? fits : top;/);
  assert.match(decide, /bool runs = FitMath\.Runs\(need, top, orig\);/);
  // DEF-251: acted on only once steady and seen; a fitted text kept small only while it doesn't wrap
  assert.match(decide, /else if \(!hidden && Steady\(text, id, cur, shown, l, r, lo, hi\)\)\s*\{\s*if \(runs\) Overflowed\([^;]*;\s*else Fits\(id, shown\);\s*target = goal;/,
    "on the overflow list while it runs past the screen at the look's size - once the measurement is steady");
  assert.match(decide, /double target = FitMath\.Keep\(look\.Fit, [^;]*wrapped\) \? cur : top;/);
  assert.match(decide, /if \(wrapped\) \{ Fits\(id, shown\); Unwatch\(id\); \}/, "a text that wraps: off the list, at the look's size");
  assert.match(body("static bool Steady("), /FitMath\.Same\(s\.Cur, s\.L, s\.R, s\.Lo, s\.Hi, cur, l, r, lo, hi\)[\s\S]*frame != s\.Frame && now - s\.At >= FitMath\.Settle[\s\S]*WatchIt\(text, id\);/);
  assert.match(body("public static void Frame("), /if \(w\.Value\.Text == null \|\| now > w\.Value\.Until\) \{ Unwatch\(w\.Key\); continue; \}[^\n]*\n\s*Look\(w\.Value\.Text\);/, "a watched text looked at again until it stands still, for at most WatchFor");
  assert.match(decide, /pending\.Add\(/);
  assert.ok(!/fitted\[/.test(decide), "a queued size isn't ours yet: remembered only once set");
  assert.match(body("static void Apply("), /if \(c\.Text == null\) continue;[\s\S]*!Set\(c\.Text, c\.From, c\.To\)\) continue;[\s\S]*fitted\[c\.Id\] = new Entry \{ Text = c\.Text, Orig = c\.Orig, Ours = c\.To, Base = c\.Base, OrigWrap = c\.OwnWrap, Shift = shift, OwnMargin = c\.OwnMargin, Leader = c\.Leader \};/,
    "remembered with the size really set — so Ukrainian unselected puts back what is there");
  // a size is set only on the next frame (Apply), only if nobody changed it since (Set), and put back when Ukrainian goes
  for (const p of ["static void AfterTmp(", "static void AfterUi(", "static void Tmp(", "static void Ui(", "static void Decide("])
    assert.ok(!/fontSize\s*=[^=]/.test(body(p)), `${p} sets no size: inside the canvas rebuild it would be refused`);
  assert.match(body("static bool Set("), /if \(Math\.Abs\(t\.fontSize - from\) > 0\.001f\) return false;\s*t\.fontSize = to;[\s\S]*u\.fontSize != Mathf\.RoundToInt\(from\)\) return false;\s*u\.fontSize = Mathf\.RoundToInt\(to\);/);
  assert.match(body("public static void Frame("), /if \(wasOn && !on\) Restore\(\);/);
  assert.match(body("static void Restore("), /Set\(e\.Text, e\.Ours, e\.Orig\)[\s\S]*if \(e\.OrigWrap >= 0\) SetWrap\(e\.Text, e\.OrigWrap == 1\);/, "each text we sized back at its own size and wrap");
  // the look reloaded while the game runs (LookRuntime.Version) or Ukrainian selected: every text laid out again
  assert.match(body("public static void Frame("), /bool relayout = on && \(\(!wasOn && !LookRuntime\.Current\.Plain\) \|\| \(wasOn && lookSeen != LookRuntime\.Version\)\);[\s\S]*if \(relayout\) Relayout\(\);/);
  assert.match(hook, /LookRuntime\.Sizing\(\);/, "the overflow list kept from the hook on");
  // DEF-253: a fitted centred line moved to the screen's middle through its own margins (never its transform, which the
  // game animates), sized for there; the card's other lines follow; the game's margins back when it fits or UK goes
  assert.match(body("static void Tmp("), /if \(side == 0 && \(ugui \|\| t\.GetComponent<TMProOld\.TextContainer>\(\) != null\)\) unit = Unit\(cam, tr, y\);[\s\S]*Decide\([^;]*, unit, t\.margin\);/,
    "only a centred TextMesh Pro line, a 3D one only with its TextContainer (its set_margin writes there)");
  assert.match(body("static void Ui("), /Decide\([^;]*, 0, Vector4\.zero\);/, "a UI text is never moved");
  assert.match(decide, /SameMargin\(margin, Shifted\(e\.OwnMargin, e\.Shift\)\)\) \{ shiftNow = e\.Shift; ownMargin = e\.OwnMargin; \}/, "margins the game set since are its own");
  assert.match(decide, /bool centre = unit > 0 && look\.Fit && \(card != 0 \? FitMath\.Follows\(side, l0, r0, lo, hi\) : FitMath\.Centres\(side, top, cur, room, l0, r0, lo, hi\)\);/);
  assert.match(decide, /if \(centre\) \{ shiftWant = \(float\)\(FitMath\.CentreShift\(l0, r0, lo, hi\) \/ unit\); room = FitMath\.CentredRoom\(l0, r0, lo, hi\); \}\s*double need = cur \* room, fits = FitMath\.Fit\(top, low, cur, room, out floored\);/,
    "the size for the middle");
  assert.match(decide, /double sp = shiftNow \* unit, l0 = l - sp, r0 = r - sp;/, "measured where the game puts it");
  assert.match(decide, /float shiftTo = shiftNow != 0f && look\.Fit && !wrapped \? shiftNow : 0f;/, "kept while not measured steadily; the fit off - back");
  assert.match(decide, /shiftTo = moves \? shiftWant : shiftNow;/);
  for (const p of ["static void Tmp(", "static void Decide("]) assert.ok(!/\.margin\s*=[^=]/.test(body(p)), `${p} moves nothing: on the next frame only`);
  assert.match(body("static void Apply("), /shift = SetMargin\(c\.Text, Shifted\(c\.OwnMargin, c\.ShiftFrom\), Shifted\(c\.OwnMargin, c\.ShiftTo\)\) \? c\.ShiftTo : 0f;\s*Card\(c\.Text, c\.Id, c\.Leader == 0 && shift != 0f\);/);
  assert.match(body("static Vector4 Shifted("), /new Vector4\(m\.x \+ d, m\.y, m\.z - d, m\.w\)/, "the box's width kept");
  assert.match(body("static bool SetMargin("), /!SameMargin\(t\.margin, from\)\) return false;\s*t\.margin = to;/);
  assert.match(body("static void Card("), /if \(leads\) cards\[pid\] = id; else cards\.Remove\(pid\);[\s\S]*WatchIt\(t, t\.GetInstanceID\(\)\)/, "the card's other lines looked at again");
  assert.match(body("static void Restore("), /cards\.Clear\(\);[\s\S]*if \(e\.Shift != 0f && SetMargin\(e\.Text, Shifted\(e\.OwnMargin, e\.Shift\), e\.OwnMargin\)\) moved\+\+;/, "the game's margins back when Ukrainian goes");
  assert.ok(!/SwitchLanguage|File\.Write/.test(fit), "it never switches the language, writes nothing");
});
