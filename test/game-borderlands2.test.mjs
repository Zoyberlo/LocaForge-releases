// The Borderlands 2 plugin (roadmap D2's first pilot, examples/game-borderlands-2): its .int parser on the shapes the
// game uses (plain / quoted / struct values, "\n", "\"", arrays with a trailing comment, keys given twice, settings),
// the install over a slot through the core (the slot's font settings kept, a file INT lacks laid out as the reference
// language without the lines no package gives, an untouched line written back byte for byte, removal byte for byte), and — when the game is installed — the one-click check on a COPY
// of its real Localization files. Never the game's own folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { register, parseIni, structStrings, decode, encode } from "../examples/game-borderlands-2/index.mjs";
import { codeAdapter, encodeText, decodeText } from "../src/described/code.mjs";
import { installSlot, removeSlot } from "../src/described/install.mjs";
import { checkDescribed } from "../src/described/check.mjs";

const SEP = "\u0000";
const LOC = "WillowGame/Localization";
const REAL = "A:/games/steam/steamapps/common/Borderlands 2";
const spec = () => { let s; register({ registerGame: (x) => { s = x; } }); return s; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-bl2-"));
const game = path.join(tmp, "game");
const put = (rel, text) => { const p = path.join(game, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, encodeText(text, "utf16le", { bom: true })); };
const sha = (p) => crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
const tree = (root) => {
  const out = {};
  const walk = (d, rel = "") => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out[r] = sha(path.join(d, e.name)); } };
  walk(root);
  return out;
};

const INT_GAME = [
  "[vo_ep1_marcus]",
  "bManualWordWrap=False",
  "Subtitles[0]=(Text=\"So, you want a story?\\nToo bad.\",Time=0)",
  "",
  "[WillowGame]",
  "SystemOptions[1]=(ValueStrings=(\"On\",\"Off\")) ; Ambient Occlusion",
  "Presence=Level %EXP_LEVEL%\\nPreparing",
  "Quote=\"Say \\\"yes\\\"\"",
  "Count=42",
  "Empty=\"\"",
  "Xenon_LeftStickButton=L",
  "Xenon_LeftStickButton=R",
  "",
].join("\r\n");
const INT_GFX = "[FontLib]\r\nFontLib=UI_FontsEn.FontsEn\r\n\r\n[Fonts]\r\nBodyFont=Compacta Bd BT,normal\r\n\r\n[GFxGameViewportClient]\r\nLoadingMessage=\"LOADING\"\r\n";
const JPN_GFX = "[FontLib]\r\nFontLib=UI_FontsEn.FontsEn\r\n\r\n[Fonts]\r\nBodyFont=DFGGothicP-W5,normal\r\n\r\n[GFxGameViewportClient]\r\nLoadingMessage=\"読み込み中\"\r\n";

before(() => {
  fs.mkdirSync(path.join(game, "Binaries", "Win32"), { recursive: true });
  fs.writeFileSync(path.join(game, "Binaries", "Win32", "Borderlands2.exe"), "MZ");
  put(`${LOC}/INT/WillowGame.int`, INT_GAME);
  put(`${LOC}/INT/GFxUI.INT`, INT_GFX);
  put(`${LOC}/JPN/WillowGame.jpn`, INT_GAME.replace("So, you want a story?", "物語を聞きたい？"));
  put(`${LOC}/JPN/gfxui.JPN`, JPN_GFX);
  put(`${LOC}/JPN/GD_Weap_Pistol.jpn`, "[Pistol]\r\nPartName=ピストル\r\n");
  put(`${LOC}/ITA/WillowGame.ita`, INT_GAME);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("the parser: text spans, not settings; line breaks and quotes decoded and written back the same", () => {
  const l = parseIni(INT_GAME).filter((x) => x.kind === "kv");
  const texts = (x) => x.entries.map((e) => decode(x.raw.slice(e.start, e.end), e.quoted));
  assert.deepEqual(l.map((x) => x.id), ["vo_ep1_marcus.bManualWordWrap", "vo_ep1_marcus.Subtitles[0]", "WillowGame.SystemOptions[1]",
    "WillowGame.Presence", "WillowGame.Quote", "WillowGame.Count", "WillowGame.Empty", "WillowGame.Xenon_LeftStickButton", "WillowGame.Xenon_LeftStickButton#2"]);
  assert.deepEqual(texts(l[0]), [], "a flag is not text");
  assert.deepEqual(texts(l[1]), ["So, you want a story?\nToo bad."]);
  assert.deepEqual(l[2].entries.map((e) => e.name), ["ValueStrings[0]", "ValueStrings[1]"]);
  assert.deepEqual(texts(l[3]), ["Level %EXP_LEVEL%\nPreparing"]);
  assert.deepEqual(texts(l[4]), ["Say \"yes\""]);
  assert.deepEqual(texts(l[5]), [], "a number is not text");
  assert.deepEqual(texts(l[6]), [""]);
  for (const x of l) for (const e of x.entries) assert.equal(encode(decode(x.raw.slice(e.start, e.end), e.quoted), e.quoted), x.raw.slice(e.start, e.end));
  assert.deepEqual(parseIni(INT_GFX).filter((x) => x.kind === "kv" && x.config).map((x) => x.key), ["FontLib", "BodyFont"]);
  assert.deepEqual(structStrings("(Text=\"a ; b\",Time=0) ; note").map((s) => s.name), ["Text"]);
});

test("extract: INT's text only, grouped by file", () => {
  const g = codeAdapter(spec());
  assert.equal(g.matches(game), true);
  assert.deepEqual(g.slots, ["JPN", "ITA", "ESN", "FRA", "DEU"]);
  const ex = g.extract(game);
  assert.equal(ex.source, "en");
  const all = Object.fromEntries(ex.files.flatMap((f) => f.entries.map((e) => [`${f.file}${SEP}${e.key}`, e.source])));
  assert.deepEqual(Object.keys(all).sort(), [
    `GFxUI${SEP}GFxGameViewportClient.LoadingMessage`,
    `WillowGame${SEP}WillowGame.Presence`, `WillowGame${SEP}WillowGame.Quote`,
    `WillowGame${SEP}WillowGame.SystemOptions[1].ValueStrings[0]`, `WillowGame${SEP}WillowGame.SystemOptions[1].ValueStrings[1]`,
    `WillowGame${SEP}WillowGame.Xenon_LeftStickButton`, `WillowGame${SEP}WillowGame.Xenon_LeftStickButton#2`,
    `WillowGame${SEP}vo_ep1_marcus.Subtitles[0].Text`,
  ].sort());
});

test("install over JPN: translated, the fonts kept, a file INT lacks without the lines no package gives, removal byte for byte", () => {
  const g = codeAdapter(spec());
  const before = tree(game);
  const tr = new Map([
    [`WillowGame${SEP}vo_ep1_marcus.Subtitles[0].Text`, "То що, хочеш історію?\nШкода."],
    [`WillowGame${SEP}WillowGame.Quote`, "Скажи \"так\""],
    [`GFxUI${SEP}GFxGameViewportClient.LoadingMessage`, "ЗАВАНТАЖЕННЯ"],
  ]);
  const r = installSlot(g, game, "JPN", tr, { by: "plugin:game-borderlands-2" });
  assert.equal(r.count, 3);
  const jpn = (name) => decodeText(fs.readFileSync(path.join(game, LOC, "JPN", name)));
  assert.match(jpn("WillowGame.jpn"), /Subtitles\[0\]=\(Text="То що, хочеш історію\?\\nШкода\.",Time=0\)/);
  assert.match(jpn("WillowGame.jpn"), /Quote="Скажи \\"так\\""/);
  assert.match(jpn("WillowGame.jpn"), /SystemOptions\[1\]=\(ValueStrings=\("On","Off"\)\) ; Ambient Occlusion/, "untranslated lines stay English");
  assert.match(jpn("gfxui.JPN"), /BodyFont=DFGGothicP-W5,normal/, "the slot keeps its font");
  assert.match(jpn("gfxui.JPN"), /LoadingMessage="ЗАВАНТАЖЕННЯ"/);
  assert.equal(jpn("GD_Weap_Pistol.jpn"), "[Pistol]\r\n", "no package here gives its English: the line is left out, the game shows its own");
  assert.deepEqual(g.lines(game, "JPN").filter((l) => l.group === "GD_Weap_Pistol"), []);
  // INT's own lines in the slot file, untouched where nothing was translated: the same characters as INT
  const intLines = decodeText(fs.readFileSync(path.join(game, LOC, "INT", "WillowGame.int"))).split("\r\n");
  const slotLines = jpn("WillowGame.jpn").split("\r\n");
  assert.equal(slotLines.length, intLines.length);
  assert.deepEqual(slotLines.filter((x, i) => x !== intLines[i]).length, 2, "only the two translated lines differ");
  assert.equal(removeSlot(game, "plugin:game-borderlands-2").uninstalled, true);
  assert.deepEqual(tree(game), before);
});

const hasGame = fs.existsSync(path.join(REAL, LOC, "INT", "WillowGame.int"));
test("the real game's files (a copy): extract, then the one-click check in JPN — every line read back, the files as before",
  { skip: !hasGame && "Borderlands 2 is not installed here" }, () => {
    const copy = path.join(tmp, "real");
    for (const lang of ["INT", "JPN"]) fs.cpSync(path.join(REAL, LOC, lang), path.join(copy, LOC, lang), { recursive: true });
    // the DLCs' INT and JPN too (0.3.0): each DLC is its own unit, its groups "DLC/<folder>/<file>"
    let dlcs = 0;
    for (const d of fs.readdirSync(path.join(REAL, "DLC"), { withFileTypes: true })) {
      for (const lang of ["INT", "JPN"]) {
        const from = path.join(REAL, "DLC", d.name, "Compat", "Localization", lang);
        if (d.isDirectory() && fs.existsSync(from)) { fs.cpSync(from, path.join(copy, "DLC", d.name, "Compat", "Localization", lang), { recursive: true }); if (lang === "INT") dlcs++; }
      }
    }
    fs.mkdirSync(path.join(copy, "Binaries", "Win32"), { recursive: true });
    fs.writeFileSync(path.join(copy, "Binaries", "Win32", "Borderlands2.exe"), "MZ");   // a marker, not the game's exe
    const g = codeAdapter(spec());
    const ex = g.extract(copy);
    const lines = ex.files.reduce((n, f) => n + f.entries.length, 0);
    assert.ok(ex.files.length > 150 && lines > 10000, `${ex.files.length} files, ${lines} lines`);
    const dlcGroups = new Set(ex.files.filter((f) => f.file.startsWith("DLC/")).map((f) => f.file.split("/")[1]));
    assert.ok(dlcs > 10 && dlcGroups.size > 10, `${dlcs} DLC folders copied, ${dlcGroups.size} with lines`);
    const before = tree(copy);
    const c = checkDescribed(g, copy, { slot: "JPN", by: "plugin:game-borderlands-2" });
    assert.equal(c.ok, true, JSON.stringify(c.steps.filter((s) => !s.ok)));
    const rb = c.steps.find((s) => s.id === "readBack");
    assert.equal(rb.equal, rb.total);
    assert.deepEqual(tree(copy), before);
  });
