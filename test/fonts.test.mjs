// Fonts (stage C2): reading which letters a font has (src/fonts/sfnt.mjs), the game's .ufont files and their UE 5.6+
// wrapping (src/unreal/fonts.mjs), which fonts are replaced by default, and the replacement inside our _P.pak.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fontCoverage, isFont } from "../src/fonts/sfnt.mjs";
import { unwrapUfont, wrapUfont, scanUnrealFonts, fontReplacementFiles, defaultReplacements } from "../src/unreal/fonts.mjs";
import { encodedEntryOffset } from "../src/unreal/pakextract.mjs";
import { donorFor, donorBytes } from "../src/fonts/donors.mjs";
import { writePak, readPakFlatLite, readRecordFile } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { buildUnrealPatch } from "../src/unreal/pakinstall.mjs";
import { forGame } from "../src/plugins/builtin/services.mjs";

import { ttf } from "./_ttf.mjs";
const LATIN = Array.from({ length: 95 }, (_, i) => 0x20 + i);
const RU = Array.from({ length: 64 }, (_, i) => 0x0410 + i);
const UK = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];

test("font coverage: Ukrainian letters, the Russian base, apostrophes, weight and slant", () => {
  const full = fontCoverage(ttf([...LATIN, ...RU, ...UK, 0x02bc, 0x2019], { weight: 700, italic: true, family: "Full", style: "Bold Italic" }));
  assert.deepEqual([full.family, full.style, full.weight, full.italic, full.cyrillic, full.missingUk, full.apostrophe], ["Full", "Bold Italic", 700, true, true, [], { modifier: true, right: true }]);
  const ruOnly = fontCoverage(ttf([...LATIN, ...RU, 0x0456]));                  // і shared with Belarusian
  assert.equal(ruOnly.cyrillic, true);
  assert.deepEqual(ruOnly.missingUk, ["І", "Ї", "ї", "Є", "є", "Ґ", "ґ"]);
  const latin = fontCoverage(ttf(LATIN));
  assert.equal(latin.cyrillic, false);
  assert.equal(fontCoverage(Buffer.from("not a font at all")), null);
});

test(".ufont: UE 5.6+ wraps the font (u32 size, the font, 4 zero bytes) — unwrapped to read, the donor wrapped the same way", () => {
  const font = ttf(LATIN);
  assert.deepEqual(unwrapUfont(font), { font, wrapped: false });
  const wrapped = wrapUfont(font, true);
  assert.equal(wrapped.length, font.length + 8);
  const back = unwrapUfont(wrapped);
  assert.ok(back.wrapped && back.font.equals(font) && isFont(back.font));
});

test("default replacements: Cyrillic without Ukrainian letters — a CJK font only when the game has no font of its own with them", () => {
  const row = (path, verdict, cjk = false) => ({ path, verdict, cjk });
  const stray = [row("a/Noto.ufont", "ok"), row("a/Bebas.ufont", "missing"), row("a/NotoSC.ufont", "missing", true), row("a/Icons.ufont", "none")];
  assert.deepEqual(defaultReplacements(stray), ["a/Bebas.ufont"], "CJK fonts serve their own cultures; icons are never touched");
  const thymesia = [row("t/NotoJP.ufont", "missing", true), row("t/NotoKR.ufont", "missing", true)];
  assert.deepEqual(defaultReplacements(thymesia), ["t/NotoJP.ufont", "t/NotoKR.ufont"], "everything is written with CJK fonts");
  assert.deepEqual(donorFor({ weight: 700, italic: true })[0], "NotoSans-BoldItalic.ttf");
  assert.deepEqual(donorFor({ weight: 350 })[0], "NotoSans-Light.ttf");
});

test("an encoded pak entry with an explicit block size (flags & 0x3f = 0x3f): the offset comes after it", () => {
  const plain = Buffer.alloc(16); plain.writeUInt32LE(((1 << 31) | 0x20) >>> 0, 0); plain.writeUInt32LE(1234, 4);
  assert.equal(encodedEntryOffset(plain, 0), 1234);
  const explicit = Buffer.alloc(16); explicit.writeUInt32LE(((1 << 31) | 0x3f) >>> 0, 0); explicit.writeUInt32LE(262144, 4); explicit.writeUInt32LE(5678, 8);
  assert.equal(encodedEntryOffset(explicit, 0), 5678);
  const wide = Buffer.alloc(16); wide.writeUInt32LE(0x20, 0); wide.writeBigUInt64LE(5n * 2n ** 32n, 4);
  assert.equal(encodedEntryOffset(wide, 0), 5 * 2 ** 32);
});

test("a game's .ufont is found in its pak and replaced in our _P.pak at the same path, in the same wrapping", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-fonts-"));
  try {
    const paks = path.join(dir, "RGame", "Content", "Paks"); fs.mkdirSync(paks, { recursive: true });
    const loc = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [{ hash: Buffer.from([5, 6, 7, 8]), name: "K", srcHash: 1, value: "Play" }] }] });
    const ruFont = wrapUfont(ttf([...LATIN, ...RU], { family: "Bebas", weight: 700 }), true);
    fs.writeFileSync(path.join(paks, "pakchunk0-WindowsClient.pak"), writePak([
      { path: "RGame/Content/Localization/Game/en/Game.locres", data: loc },
      { path: "RGame/Content/UI/Fonts/Bebas.ufont", data: ruFont },
      { path: "Engine/Content/Slate/Fonts/Roboto.ufont", data: ttf(LATIN) },          // the engine's own: not ours to judge
    ]));
    const rows = scanUnrealFonts(dir, "");
    assert.deepEqual(rows.map((r) => [r.path, r.verdict, r.wrapped, r.weight]), [["RGame/Content/UI/Fonts/Bebas.ufont", "missing", true, 700]]);
    const donor = ttf([...LATIN, ...RU, ...UK], { family: "Donor" });
    const files = await fontReplacementFiles(rows, { donor: async () => ["Donor.ttf", donor] });
    const p = buildUnrealPatch(dir, "", { "NS::K": "Грати" }, { extraFiles: files });
    assert.equal(p.fonts, 1);
    const out = path.join(dir, "out.pak"); fs.writeFileSync(out, p.outputs[0].data);
    const rec = readPakFlatLite(out).records.find((r) => r.path === "RGame/Content/UI/Fonts/Bebas.ufont");
    const back = unwrapUfont(readRecordFile(out, rec));
    assert.ok(back.wrapped, "the replacement keeps the UE 5.6+ wrapping");
    assert.deepEqual(fontCoverage(back.font).missingUk, [], "and has every Ukrainian letter");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("text into the game: ʼ (U+02BC) becomes ’ (U+2019), nothing else changes", () => {
  assert.equal(forGame("Пʼять м’ячів і 'лапки'"), "П’ять м’ячів і 'лапки'");
});

test("a donor's download has a time limit: a stalled connection fails the job with the reason, never holds it", async () => {
  const real = globalThis.fetch;
  let signal;
  globalThis.fetch = async (url, opts = {}) => { signal = opts.signal; throw new DOMException("The operation timed out.", "TimeoutError"); };
  try {
    await assert.rejects(donorBytes("lf-test-not-a-donor.ttf", "0".repeat(64), "https://example.invalid/x.ttf"), /could not download the font lf-test-not-a-donor\.ttf \(no answer in 120 s\)/);
    assert.ok(signal instanceof AbortSignal, "the request carries a signal");
  } finally { globalThis.fetch = real; }
});

test("a font's name: the English one, though a Chinese one is stored first (Microsoft JhengHei read as «微軟正黑體»)", () => {
  const zh = { lang: 0x0404, family: "微軟正黑體", style: "標準" };
  const both = fontCoverage(ttf([0x41], { family: "Microsoft JhengHei", style: "Regular", local: zh }));
  assert.deepEqual([both.family, both.style], ["Microsoft JhengHei", "Regular"]);
  const only = fontCoverage(ttf([0x41], { local: zh, english: false }));
  assert.deepEqual([only.family, only.style], ["微軟正黑體", "標準"], "no English name: the one there is");
});
