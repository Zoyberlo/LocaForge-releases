// The game's fonts in a Godot 4 .pck (beta item 7): an imported font is `.godot/imported/<file>-<md5>.fontdata`, a
// binary resource (a FontFile whose `data` holds the TTF / OTF) wrapped in Godot's compressed file — "RSCC", zstd by
// default (Until Then: 53 fonts, all zstd). Here: which of them can show Ukrainian, with the same rows as Unreal
// (../unreal/fonts.mjs). Nothing is replaced: Godot 4 draws a letter its font lacks with a system font (readable, another
// style). zstd is in Node's zlib from 22.15 / 23.8 — on an older Node a zstd font is "unreadable" (why: "zstd").
import zlib from "node:zlib";
import { readPck, extractEntry } from "./pck.mjs";
import { fontCoverage } from "../fonts/sfnt.mjs";

export const hasZstd = typeof zlib.zstdDecompressSync === "function";
// Godot's Compression::Mode: 0 FastLZ (not read), 1 Deflate (zlib), 2 Zstd, 3 Gzip, 4 Brotli (not read)
const INFLATE = { 1: (b) => zlib.inflateSync(b), 2: (b) => zlib.zstdDecompressSync(b), 3: (b) => zlib.gunzipSync(b) };

/** Godot's compressed file — "RSCC", u32 mode, u32 block size, u32 total, a u32 compressed size per block (total / block
 *  + 1 of them), the blocks — → its bytes. null when it isn't one or its mode can't be read here. */
export function decompressGodot(buf) {
  if (!buf || buf.length < 16 || buf.toString("latin1", 0, 4) !== "RSCC") return null;
  const mode = buf.readUInt32LE(4), block = buf.readUInt32LE(8), total = buf.readUInt32LE(12);
  if (!block || (mode === 2 && !hasZstd) || !INFLATE[mode]) return null;
  const count = Math.floor(total / block) + 1, out = Buffer.alloc(total);
  let pos = 16 + count * 4, at = 0;
  for (let i = 0; i < count && at < total; i++) {
    const size = buf.readUInt32LE(16 + i * 4);
    const data = INFLATE[mode](buf.subarray(pos, pos + size));
    pos += size;
    const n = Math.min(data.length, total - at);
    data.copy(out, at, 0, n);
    at += n;
  }
  return at === total ? out : null;
}

const SFNT = [Buffer.from([0, 1, 0, 0]), Buffer.from("OTTO"), Buffer.from("true"), Buffer.from("ttcf")];
/** The font a FontFile resource carries: the first place in it where a TrueType / OpenType font reads — at any byte (the
 *  resource's strings before the `data` array aren't padded). → fontCoverage's result, or null. */
export function fontInResource(res) { return fontAt(res)?.c || null; }
/** The font file itself, for the Fonts tab's preview (src/fonts/game.mjs): the `data` array's bytes — its length is the
 *  uint32 before it when that fits, else the rest of the resource. → Buffer or null. */
export function fontBytesInResource(res) {
  const f = fontAt(res);
  if (!f) return null;
  const n = f.at >= 4 ? res.readUInt32LE(f.at - 4) : 0;
  return n >= 12 && f.at + n <= res.length ? res.subarray(f.at, f.at + n) : res.subarray(f.at);
}
function fontAt(res) {
  const at = SFNT.map((sig) => res.indexOf(sig));
  while (at.some((x) => x >= 0)) {
    const i = at.reduce((best, x, k) => (x >= 0 && (best < 0 || x < at[best]) ? k : best), -1);
    const c = fontCoverage(res.subarray(at[i]));
    if (c) return { c, at: at[i] };
    at[i] = res.indexOf(SFNT[i], at[i] + 1);
  }
  return null;
}

/** As Unreal's: ok (all of І і Ї ї Є є Ґ ґ) · missing (Cyrillic, not every Ukrainian letter) · none (no Cyrillic). */
const verdictOf = (c) => (!c.missingUk.length ? "ok" : c.cyrillic ? "missing" : "none");

/** Every imported font in the game's .pck: [{ path (the font file's own name, "DejaVuSans.ttf"), size, family, style,
 *  weight, italic, cyrillic, missingUk, apostrophe, cjk, verdict }] — "unreadable" with `why: "zstd"` when this Node
 *  has no zstd. `onP(done, total)` reports progress (a CJK font is tens of MB). */
export function scanGodotFonts(godot, { onP, keep } = {}) {
  const pck = godot?.pck ? readPck(godot.pck) : null;
  if (!pck) return [];
  const found = pck.entries.filter((e) => /\.fontdata$/i.test(e.path) && !e.encrypted);
  const rows = found.map((e, i) => {
    onP?.(i, found.length);
    const path = e.path.replace(/^.*\//, "").replace(/-[0-9a-f]{32}\.fontdata$/i, "");
    let row;
    try {
      const raw = extractEntry(godot.pck, e);
      const zstd = raw?.length >= 8 && raw.toString("latin1", 0, 4) === "RSCC" && raw.readUInt32LE(4) === 2;
      const res = decompressGodot(raw);
      const c = res && fontInResource(res);
      const id = c && keep ? keep(fontBytesInResource(res)) : null;   // the Fonts tab's preview (src/fonts/game.mjs)
      row = c ? { ...c, ...(id ? { id } : {}), verdict: verdictOf(c) } : { verdict: "unreadable", ...(zstd && !hasZstd ? { why: "zstd" } : {}) };
    } catch (err) { row = { verdict: "unreadable", error: String(err.message || err) }; }
    return { path, size: e.size, ...row };
  });
  onP?.(found.length, found.length);
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}
