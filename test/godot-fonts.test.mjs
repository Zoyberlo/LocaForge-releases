// Godot 4 fonts (beta item 7, src/godot/fonts.mjs): Godot's compressed file ("RSCC": deflate / zstd blocks), the font
// inside a FontFile resource, and the scan of a .pck — on a synthetic pck, then on Until Then's (skipped without it).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { decompressGodot, fontInResource, scanGodotFonts, hasZstd } from "../src/godot/fonts.mjs";
import { buildPck } from "./_godot-fixture.mjs";
import { ttf } from "./_ttf.mjs";

const LATIN = Array.from({ length: 95 }, (_, i) => 0x20 + i);
const RU = Array.from({ length: 64 }, (_, i) => 0x0410 + i);
const UK = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];

/** Godot's FileAccessCompressed: "RSCC", mode, block size, total, the blocks' compressed sizes, the blocks, "RSCC". */
function rscc(data, mode, block = 64) {
  const pack = mode === 2 ? (b) => zlib.zstdCompressSync(b) : (b) => zlib.deflateSync(b);
  const count = Math.floor(data.length / block) + 1;
  const parts = Array.from({ length: count }, (_, i) => pack(data.subarray(i * block, Math.min(data.length, (i + 1) * block))));
  const head = Buffer.alloc(16 + count * 4);
  head.write("RSCC", 0, "latin1"); head.writeUInt32LE(mode, 4); head.writeUInt32LE(block, 8); head.writeUInt32LE(data.length, 12);
  parts.forEach((p, i) => head.writeUInt32LE(p.length, 16 + i * 4));
  return Buffer.concat([head, ...parts, Buffer.from("RSCC")]);
}
/** A FontFile resource as Godot saves it compressed: a header without "RSRC", strings (not padded), then the font. */
const resource = (font) => Buffer.concat([Buffer.alloc(8), Buffer.from([4, 0, 0, 0, 1, 0, 0, 0]), Buffer.from("\u0007\u0000\u0000\u0000FontFile"),
  Buffer.from([0, 1, 0, 0, 9, 9, 9]), font]);   // 00 01 00 00 that isn't a font comes first: the reader moves past it

test("Godot's compressed file: blocks of deflate and zstd, the exact total, anything else refused", { skip: !hasZstd && "no zstd in this Node" }, () => {
  const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7) % 251));
  for (const mode of [1, 2]) {
    for (const block of [64, 100, 1000, 4096]) assert.deepEqual(decompressGodot(rscc(data, mode, block)), data, `mode ${mode}, block ${block}`);
  }
  assert.deepEqual(decompressGodot(rscc(Buffer.alloc(128, 5), 1, 64)), Buffer.alloc(128, 5));   // a total that is a whole number of blocks
  assert.equal(decompressGodot(Buffer.from("RSRCxxxxxxxxxxxxxxxx")), null);
  const fastlz = rscc(data, 1); fastlz.writeUInt32LE(0, 4);
  assert.equal(decompressGodot(fastlz), null);
});

test("the font inside a resource is found at any byte, past a false start", () => {
  const font = ttf([...LATIN, ...RU, ...UK], { family: "Res Sans", style: "Bold", weight: 700 });
  const c = fontInResource(resource(font));
  assert.equal(c.family, "Res Sans");
  assert.deepEqual(c.missingUk, []);
  assert.equal(fontInResource(Buffer.from("no font here at all")), null);
});

test("scanGodotFonts: every .fontdata of a pck with its verdict (zstd)", { skip: !hasZstd && "no zstd in this Node" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-godot-fonts-"));
  try {
    const pck = path.join(dir, "Game.pck");
    const fd = (name, font) => ({ path: `.godot/imported/${name}-0123456789abcdef0123456789abcdef.fontdata`, data: rscc(resource(font), 2, 4096) });
    fs.writeFileSync(pck, buildPck([
      fd("Full.ttf", ttf([...LATIN, ...RU, ...UK], { family: "Full Sans" })),
      fd("Russian.ttf", ttf([...LATIN, ...RU], { family: "Russian Sans" })),
      fd("Latin.ttf", ttf(LATIN, { family: "Latin Sans" })),
      { path: ".godot/imported/hud.txt.fnt-0123456789abcdef0123456789abcdef.fontdata", data: rscc(Buffer.from("bitmap glyphs, no sfnt"), 2) },
      { path: "scenes/menu.scn", data: Buffer.from("scene") },
    ]));
    const rows = scanGodotFonts({ pck });
    assert.deepEqual(rows.map((r) => [r.path, r.verdict, r.family || null]), [
      ["Full.ttf", "ok", "Full Sans"], ["hud.txt.fnt", "unreadable", null], ["Latin.ttf", "none", "Latin Sans"], ["Russian.ttf", "missing", "Russian Sans"]]);
    assert.deepEqual(rows.find((r) => r.path === "Russian.ttf").missingUk, ["І", "і", "Ї", "ї", "Є", "є", "Ґ", "ґ"]);
    assert.deepEqual(scanGodotFonts({ pck: path.join(dir, "missing.pck") }), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const UNTIL_THEN = "a:/games/steam/steamapps/common/Until Then/UntilThen.pck";
test("Until Then (Godot 4.1, 53 imported fonts): read without error, DejaVu Sans has every letter", { skip: (!fs.existsSync(UNTIL_THEN) && "no Until Then") || (!hasZstd && "no zstd") }, () => {
  const rows = scanGodotFonts({ pck: UNTIL_THEN });
  assert.ok(rows.length >= 50, `fonts: ${rows.length}`);
  assert.ok(rows.filter((r) => r.verdict === "unreadable").every((r) => /\.fnt$/.test(r.path)), "only bitmap fonts are unreadable");
  assert.equal(rows.find((r) => r.path === "DejaVuSans.ttf")?.verdict, "ok");
  assert.equal(rows.find((r) => r.path === "LibreBaskerville-Regular.ttf")?.verdict, "none");
});
