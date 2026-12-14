// Unreal source culture (audit bug #3): the game's native culture comes from its .locmeta; English wins, a culture only a
// fan mod carries comes last (taken only when there is nothing else, as a flagged guess), and a pure guess is flagged so
// the game page can ask the user. A mod in the OLD pak format must not hide the game's own text in its newer paks.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseLocmeta, chooseSource, extractGameLocres, resolveSourceLocres } from "../src/unreal/pakextract.mjs";
import { writePak } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";

const fstr = (s, wide = false) => {
  if (wide) { const b = Buffer.from(s + "\0", "utf16le"); const n = Buffer.alloc(4); n.writeInt32LE(-(s.length + 1)); return Buffer.concat([n, b]); }
  const b = Buffer.from(s + "\0", "utf8"); const n = Buffer.alloc(4); n.writeInt32LE(b.length); return Buffer.concat([n, b]);
};
const MAGIC = Buffer.from("4fee4ca1684855836c4c46bd70da507c", "hex");
const locmeta = (version, native, compiled = [], wide = false) => {
  const parts = [MAGIC, Buffer.from([version]), fstr(native, wide), fstr(`Game/${native}/Game.locres`, wide)];
  if (version >= 1) { const n = Buffer.alloc(4); n.writeInt32LE(compiled.length); parts.push(n, ...compiled.map((c) => fstr(c, wide))); }
  return Buffer.concat(parts);
};

test("parseLocmeta reads the native culture and the compiled cultures (UTF-8 and UTF-16 FStrings)", () => {
  assert.deepEqual(parseLocmeta(locmeta(1, "en", ["en", "fr", "uk"])), { nativeCulture: "en", compiledCultures: ["en", "fr", "uk"] });
  assert.deepEqual(parseLocmeta(locmeta(0, "zh-Hant-TW")), { nativeCulture: "zh-Hant-TW", compiledCultures: [] });
  assert.equal(parseLocmeta(locmeta(1, "ko", ["ko"], true)).nativeCulture, "ko");
  assert.equal(parseLocmeta(Buffer.from("not a locmeta file at all")), null);
  assert.equal(parseLocmeta(Buffer.concat([MAGIC, Buffer.from([1, 0xff, 0xff])])), null);   // truncated
});

test("chooseSource: the user's choice → English (en, then en-US) → native → a flagged guess, a mod's culture last", () => {
  const cases = [
    [["de", "en"], { sourceCulture: "de" }, "de", false],
    [["de", "en"], { sourceCulture: "xx" }, "en", false],                     // a choice the game doesn't have is ignored
    [["en-GB", "en", "ko"], { nativeCulture: "ko" }, "en", false],             // Stellar Blade: written in Korean, English wins
    [["fr", "en-US", "en-GB"], {}, "en-US", false],
    [["zh", "ko"], { nativeCulture: "zh" }, "zh", false],                     // no English: the native culture, no guess
    [["zh-Hant", "ja"], { modOnly: new Set(["zh-Hant"]) }, "ja", true],        // the mod's culture is skipped
    [["zh-Hant"], {}, "zh-Hant", true],                                       // Sifu: the only one there is — flagged
  ];
  for (const [cultures, opts, source, guessed] of cases) assert.deepEqual(chooseSource(cultures, opts), { source, guessed }, JSON.stringify(cultures));
});

// ── a mod in the old pak format beside a game in the new one ──
// A minimal pak v11 (UE 4.26+ / 5): uncompressed entries + a full directory index — what extractV11SourceLocres reads.
function writePakV11(files, { mount = "../../../" } = {}) {
  const parts = []; let pos = 0;
  const push = (b) => { parts.push(b); pos += b.length; };
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
  const fstr = (s) => { const b = Buffer.from(s + "\0", "utf8"); return Buffer.concat([i32(b.length), b]); };
  const at = files.map((f) => {
    const h = Buffer.alloc(53);                              // the entry header before the data: offset 0, size, size, method 0, hash, flags, block size
    h.writeBigInt64LE(BigInt(f.data.length), 8); h.writeBigInt64LE(BigInt(f.data.length), 16);
    const start = pos; push(h); push(f.data); return start;
  });
  // encoded entries: flags (bits 31 / 30 / 29 = offset, uncompressed size, size fit 32 bits) + offset + size
  const encoded = Buffer.concat(files.map((f, i) => {
    const b = Buffer.alloc(12); b.writeUInt32LE(((1 << 31) | (1 << 30) | (1 << 29)) >>> 0, 0); b.writeUInt32LE(at[i], 4); b.writeUInt32LE(f.data.length, 8); return b;
  }));
  const dirs = new Map();                                    // the full directory index: directory → [file name, encoded offset]
  files.forEach((f, i) => { const p = "/" + f.path, d = p.slice(0, p.lastIndexOf("/") + 1); if (!dirs.has(d)) dirs.set(d, []); dirs.get(d).push([p.slice(d.length), i * 12]); });
  const fdi = Buffer.concat([i32(dirs.size), ...[...dirs].flatMap(([d, list]) => [fstr(d), i32(list.length), ...list.flatMap(([n, off]) => [fstr(n), i32(off)])])]);
  const fdiAt = pos; push(fdi);
  const index = Buffer.concat([fstr(mount), i32(files.length), i64(0), i32(0), i32(1), i64(fdiAt), i64(fdi.length), Buffer.alloc(20), i32(encoded.length), encoded, i32(0)]);
  const indexAt = pos; push(index);
  const footer = Buffer.alloc(16 + 1 + 4 + 4 + 8 + 8 + 20 + 5 * 32);   // key GUID, encrypted, magic, version, index offset + size, hash, 5 method names
  footer.writeUInt32LE(0x5a6f12e1, 17); footer.writeInt32LE(11, 21); footer.writeBigInt64LE(BigInt(indexAt), 25); footer.writeBigInt64LE(BigInt(index.length), 33);
  push(footer);
  return Buffer.concat(parts);
}
const locres = (text) => serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
  { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 0x1111, value: text }] }] });
const loc = (culture, text) => ({ path: `RGame/Content/Localization/Game/${culture}/Game.locres`, data: locres(text) });
/** A game whose own paks are v11 (`own`), with a fan mod in ~mods/ built as an old v3 pak (`mod`, null = none). Its own folder
 *  under a fresh parent: an Oodle DLL lookup walks the game's siblings. */
function gameWith(own, mod) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-modsrc-")), game = path.join(root, "Game");
  const paks = path.join(game, "RGame", "Content", "Paks");
  fs.mkdirSync(path.join(paks, "~mods"), { recursive: true });
  if (own) fs.writeFileSync(path.join(paks, "pakchunk0-WindowsClient.pak"), writePakV11(own));
  if (mod) fs.writeFileSync(path.join(paks, "~mods", "UkrainianMod.pak"), writePak(mod));
  return { game, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const firstText = (r) => r.files.flatMap((f) => f.entries).map((e) => e.source)[0];

test("a fan mod's old-format pak doesn't hide the game's English in its v11 paks — extraction and install agree", () => {
  const { game, done } = gameWith([loc("en", "Play"), loc("de", "Spielen")], [loc("zh-Hant", "Грати")]);   // Sifu: Ukrainian in a zh-Hant slot
  try {
    const r = extractGameLocres(game, "");
    assert.deepEqual([r.source, r.sourceGuessed, firstText(r)], ["en", false, "Play"], "the game's own English, not the mod's text");
    assert.deepEqual(r.cultures.sort(), ["de", "en"]);
    const inst = resolveSourceLocres(game, "", { sourceCulture: r.source });   // the install passes the culture extraction chose
    assert.equal(inst.source, "en");
    assert.equal(inst.fromMod, false);
  } finally { done(); }
});

test("a mod's English in the old format gives way to the game's own English; a better pick is never given up", () => {
  let g = gameWith([loc("en", "Play")], [loc("en", "Play (fan edit)")]);
  try { assert.equal(firstText(extractGameLocres(g.game, "")), "Play", "the same rank: the game's own wins"); } finally { g.done(); }
  // the game itself has no English: the mod's English stays the source, as within one format (English first)
  g = gameWith([loc("ja", "プレイ")], [loc("en", "Play (fan translation)")]);
  try {
    const r = extractGameLocres(g.game, "");
    assert.deepEqual([r.source, firstText(r)], ["en", "Play (fan translation)"]);
    assert.equal(extractGameLocres(g.game, "", { sourceCulture: "ja" }).source, "ja", "the user's pick of the game's own culture is honoured");
  } finally { g.done(); }
  // only the mod has text (Sifu): it is taken, as a flagged guess
  g = gameWith(null, [loc("zh-Hant", "Грати")]);
  try { const r = extractGameLocres(g.game, ""); assert.deepEqual([r.source, r.sourceGuessed], ["zh-Hant", true]); } finally { g.done(); }
});
