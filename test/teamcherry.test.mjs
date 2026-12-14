// Team Cherry's localization (src/teamcherry/sheets.mjs + tools/extract_unity.py scan_teamcherry): a sheet decrypted
// and read, its escapes and markup, the handover read into groups — and the real Hollow Knight: Silksong, only read.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decryptSheet, encryptSheet, unescapeXml, parseSheet, teamCherryFiles, optionalPiece } from "../src/teamcherry/sheets.mjs";
import { shownEntries } from "../src/translate/order.mjs";
import { detectLocalization } from "../src/detect/unity-localization.mjs";
import { PY, UNITYPY, py } from "./_python.mjs";

const SHEET = "<entries>\r\n<entry name=\"HORNET_NAME\">Hornet</entry>\r\n" +
  "<entry name=\"SAVE_WARNING\">Saves data automatically.&lt;br&gt;Please do not turn off the software.</entry>\r\n" +
  "<entry name=\"EMPTY\"/>\r\n<entry name=\"QUOTE\">From &#8216;Pharloom&#8217;s Folly&#8217; &amp; more</entry>\r\n" +
  "<entry name=\"TALK\">Ah... stranger.&lt;page&gt;We have met.&lt;hpage&gt;I know.</entry>\r\n" +
  "<entry name=\"BLANK\">  </entry>\r\n<entry name=\"HORNET_NAME\">Hornet!</entry>\r\n</entries>";

test("a sheet: encrypted and decrypted with the game's key; anything else is no sheet", () => {
  const b64 = encryptSheet(SHEET);
  assert.match(b64, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(decryptSheet(b64), SHEET);
  assert.equal(decryptSheet(b64.slice(0, 64) + "\n" + b64.slice(64)), SHEET, "line breaks in the base64 are no matter");
  assert.equal(decryptSheet(""), null);
  assert.equal(decryptSheet("not base64 at all!"), null);
  assert.equal(decryptSheet(Buffer.from("x".repeat(32)).toString("base64")), null, "whole blocks, but the key doesn't open them");
  assert.equal(decryptSheet(encryptSheet("<root>not a sheet</root>")), null);
  assert.equal(decryptSheet(encryptSheet("\uFEFF<?xml version=\"1.0\"?>\n<entries></entries>")), "<?xml version=\"1.0\"?>\n<entries></entries>");
});

test("XML escapes: the named five and numeric ones; an unknown or invalid one stays", () => {
  assert.equal(unescapeXml("&lt;page&gt; &amp; &quot;a&quot; &apos;b&apos;"), "<page> & \"a\" 'b'");
  assert.equal(unescapeXml("&#8217;&#x2019;&#X2019;"), "’’’");
  assert.equal(unescapeXml("&nbsp; &#0; &#xD800; &#99999999;"), "&nbsp; &#0; &#xD800; &#99999999;");
});

test("a sheet's entries: in order, unescaped; a self-closing entry runs into nothing", () => {
  const e = parseSheet(SHEET);
  assert.deepEqual(e.map((x) => x.key), ["HORNET_NAME", "SAVE_WARNING", "QUOTE", "TALK", "BLANK", "HORNET_NAME"]);
  assert.equal(e[1].text, "Saves data automatically.<br>Please do not turn off the software.");
  assert.equal(e[2].text, "From ‘Pharloom’s Folly’ & more");
  assert.equal(e[3].text, "Ah... stranger.<page>We have met.<hpage>I know.");
  assert.deepEqual(parseSheet("<entries><entry name='A'>x</entry></entries>"), [{ key: "A", text: "x" }]);
  assert.deepEqual(parseSheet(null), []);
});

test("the extractor's handover → one group a sheet (system tc): a key twice keeps its last text, blanks out, a bad sheet counted", () => {
  const r = teamCherryFiles({ lang: "EN", sheets: [{ sheet: "General", data: encryptSheet(SHEET) }, { sheet: "Broken", data: "AAAA" },
    { sheet: "Empty", data: encryptSheet("<entries></entries>") }] });
  assert.equal(r.bad, 1);
  assert.equal(r.dup, 1);
  assert.equal(r.files.length, 1);
  assert.equal(r.files[0].file, "General");
  assert.equal(r.files[0].system, "tc");
  assert.deepEqual(r.files[0].entries.map((x) => [x.key, x.source]), [   // the sheet's own order (the view sorts — DEF-266)
    ["HORNET_NAME", "Hornet!"], ["SAVE_WARNING", "Saves data automatically.<br>Please do not turn off the software."],
    ["QUOTE", "From ‘Pharloom’s Folly’ & more"], ["TALK", "Ah... stranger.<page>We have met.<hpage>I know."]]);
  assert.deepEqual(teamCherryFiles(null), { files: [], bad: 0, dup: 0, optional: 0 });
});

test("a title card's empty pieces (Titles <KEY>_SUPER / _SUB) are kept as optional lines; any other empty line is not", () => {
  const titles = `<entries><entry name="LOST_LACE_SUPER"></entry><entry name="LOST_LACE_MAIN">Lost Lace</entry>
<entry name="LOST_LACE_SUB"> </entry><entry name="LOST_LACE_EXTRA"></entry><entry name="GROVE_SUPER">Lost</entry></entries>`;
  const other = `<entries><entry name="A_SUPER"></entry><entry name="B">Bee</entry></entries>`;
  const r = teamCherryFiles({ lang: "EN", sheets: [{ sheet: "Titles", data: encryptSheet(titles) }, { sheet: "Journal", data: encryptSheet(other) },
    { sheet: "Only", data: encryptSheet(`<entries><entry name="X_SUPER"></entry></entries>`) }] });
  assert.equal(r.optional, 2);
  const t = r.files.find((f) => f.file === "Titles").entries;
  assert.deepEqual(t.map((x) => [x.key, x.source, !!x.optional]), [["LOST_LACE_SUPER", "", true], ["LOST_LACE_MAIN", "Lost Lace", false],
    ["LOST_LACE_SUB", "", true], ["GROVE_SUPER", "Lost", false]]);
  assert.deepEqual(r.files.find((f) => f.file === "Journal").entries.map((x) => x.key), ["B"], "only the title cards' pieces");
  assert.ok(!r.files.some((f) => f.file === "Only"), "a sheet of nothing but optional pieces is no group");
  assert.ok(optionalPiece("Titles", "A_SUB", "") && !optionalPiece("Titles", "A_MAIN", "") && !optionalPiece("Titles", "A_SUB", "x"));
});

test("the detector names the system by the game's own DLL", () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP || "/tmp"), "lf-tc-"));
  try {
    const data = path.join(dir, "Game", "Game_Data");   // the language scan walks the game's root: not all of TEMP
    fs.mkdirSync(path.join(data, "Managed"), { recursive: true });
    fs.writeFileSync(path.join(data, "Managed", "TeamCherry.Localization.dll"), "");
    const r = detectLocalization({ dataDir: data, scriptingBackend: "Mono" });
    assert.equal(r.system, "Team Cherry Localization");
    assert.ok(r.evidence.includes("TeamCherry.Localization.dll"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

(PY ? test : test.skip)("a sheet's TextAsset name → the game's LanguageCode and the sheet; the code → a locale", () => {
  const r = py(`import extract_unity as e
print(json.dumps([e.tc_sheet_name(n) for n in ["EN_Map Zones", "ZH_TW_Caravan", "EN_UI", "PT_BR_Song", "EN_UI_Extra", "en_UI", "EN", "char_list_RU"]]
  + [e.tc_locale(c) for c in ["EN", "ZH_TW"]]))`);
  assert.deepEqual(r, [["EN", "Map Zones"], ["ZH_TW", "Caravan"], ["EN", "UI"], ["PT_BR", "Song"], ["EN", "UI_Extra"], null, null,
    null, "en", "zh-TW"]);
});

// The real game, only read (nothing is written to it). Measured 2026-12-11 (Steam build of that day): 11 languages,
// 37 English sheets, 7 079 lines.
const SILK = path.join(process.env.LOCAFORGE_SILKSONG || "A:/games/steam/steamapps/common/Hollow Knight Silksong", "Hollow Knight Silksong_Data");
(UNITYPY && fs.existsSync(SILK) ? test : test.skip)("Hollow Knight: Silksong (only read): its English sheets, never the Russian ones", () => {
  const out = path.join(fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP || "/tmp"), "lf-tc-")), "scan.json");
  py(`import extract_unity as e
a = e.scan_teamcherry(${JSON.stringify(SILK)}, "en")
b = e.scan_teamcherry(${JSON.stringify(SILK)}, "ru")
open(${JSON.stringify(out)}, "w", encoding="utf-8").write(json.dumps({"a": a, "b": b and b["lang"]}))
print("1")`);   // the sheets are ~1.6 MB: more than spawnSync's buffer
  const r = JSON.parse(fs.readFileSync(out, "utf8"));
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
  assert.equal(r.a.lang, "EN");
  assert.equal(r.b, "EN", "asked for Russian, it reads English");
  assert.ok(r.a.locales.includes("en") && r.a.locales.includes("zh-TW") && !r.a.locales.includes("uk"), r.a.locales.join());
  const tc = teamCherryFiles(r.a);
  assert.equal(tc.bad, 0);
  assert.ok(tc.files.length >= 30, `${tc.files.length} sheets`);
  const all = tc.files.flatMap((f) => f.entries.map((e) => ({ file: f.file, ...e }))).filter((e) => !e.optional);
  assert.ok(all.length >= 6500, `${all.length} lines`);
  // the title cards' empty pieces (measured 2026-12-13: 103 above, 200 below), Lost Lace's among them
  assert.ok(tc.optional >= 250, `${tc.optional} optional pieces`);
  assert.ok(tc.files.find((f) => f.file === "Titles").entries.some((e) => e.key === "LOST_LACE_SUPER" && e.optional && e.source === ""));
  assert.equal(all.find((e) => e.file === "General" && e.key === "GAME_TITLE")?.source, "Hollow Knight: Silksong");
  const gen = shownEntries(tc.files.find((f) => f.file === "General")).map((e) => e.key);   // shown: the verse in order, its signature after it
  assert.deepEqual(gen.filter((k) => k.startsWith("PROLOGUE_")), ["PROLOGUE_EXCERPT_01", "PROLOGUE_EXCERPT_02", "PROLOGUE_EXCERPT_03",
    "PROLOGUE_EXCERPT_04", "PROLOGUE_EXCERPT_05", "PROLOGUE_EXCERPT_AUTHOR"]);
  assert.equal(gen.indexOf("PROLOGUE_EXCERPT_AUTHOR") - gen.indexOf("PROLOGUE_EXCERPT_01"), 5);
  assert.ok(all.some((e) => e.source.includes("<page>")) && all.some((e) => e.source.includes("<hpage>")));
  assert.ok(!all.some((e) => /&(lt|gt|amp|#\d+);/.test(e.source)), "no escapes left");
});
