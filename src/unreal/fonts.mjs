// The game's fonts. A cooked FontFace with LazyLoad / Stream is a `.ufont` next to its asset: the raw TTF / OTF, or —
// from UE 5.6 — the serialized FFontFaceData (u32 length, the font, 4 zero bytes). Here: which of them can show
// Ukrainian, and the replacement our _P.pak carries for those that can't — the donor font (Noto Sans of the same weight
// and slant) in the original's wrapping at the original's path. UE opens a face by path, so no .uasset changes. The path
// is the engine's: findPakFiles joins each pak's mount point (a font chunk is often mounted below the root — Far Far
// West's at `../../../FarFarWest/Content/Materials/Fonts/`), and our _P.pak is mounted at the root.
import { findPakFiles, findIoFiles, readIoFiles } from "./pakextract.mjs";
import { fontCoverage, isFont } from "../fonts/sfnt.mjs";
import { donorFor, donorBytes } from "../fonts/donors.mjs";

const isGameFont = (full) => /\.ufont$/i.test(full) && !/(^|\/)Engine\//i.test(full);   // the engine's own: Roboto etc.

/** UE 5.6+ wraps a font: u32 size, the font, 4 zero bytes → { font, wrapped }. */
export function unwrapUfont(buf) {
  if (buf.length > 16) {
    const n = buf.readUInt32LE(0);
    if (n === buf.length - 8 && isFont(buf.subarray(4, 16))) return { font: buf.subarray(4, 4 + n), wrapped: true };
  }
  return { font: buf, wrapped: false };
}
export function wrapUfont(font, wrapped) {
  if (!wrapped) return font;
  const h = Buffer.alloc(4); h.writeUInt32LE(font.length);
  return Buffer.concat([h, font, Buffer.alloc(4)]);
}

/** The verdict for one font: ok (all of І і Ї ї Є є Ґ ґ) · missing (Cyrillic for Russian, not all Ukrainian letters —
 *  the text font a new `uk` culture gets, so we replace it) · none (no Cyrillic: Latin display or icon fonts — never
 *  replaced on our own, an icon font would lose its icons). */
const verdictOf = (c) => (!c.missingUk.length ? "ok" : c.cyrillic ? "missing" : "none");

/** Every game font in the paks: [{ path, size, family, style, weight, italic, cyrillic, missingUk, apostrophe, cjk,
 *  wrapped, verdict }] ("unreadable" when it couldn't be read — Oodle without a DLL, a broken entry). A font only a mod
 *  ships is skipped. `onP(done, total)` reports progress (big CJK fonts take seconds to decompress). */
export function scanUnrealFonts(gameDir, keyHex, { onP, keep } = {}) {
  const found = findPakFiles(gameDir, keyHex, isGameFont).filter((f) => !f.mod);
  const rows = new Map();
  found.forEach((f, i) => {
    onP?.(i, found.length);
    const key = f.full.toLowerCase();
    if (rows.has(key)) return;
    let row;
    try {
      const raw = f.read();
      const { font, wrapped } = unwrapUfont(raw);
      const c = fontCoverage(font);
      const id = c && keep ? keep(font) : null;                       // the Fonts tab's preview (src/fonts/game.mjs)
      row = c ? { ...c, ...(id ? { id } : {}), wrapped, size: raw.length, verdict: verdictOf(c) } : { size: raw.length, verdict: "unreadable" };
    } catch (e) { row = { verdict: "unreadable", error: String(e.message || e) }; }
    rows.set(key, { path: f.full.replace(/^\/+/, ""), ...row });
  });
  onP?.(found.length, found.length);
  return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
}

const KEEP_INLINE = 5 * 1024 * 1024;                             // a bigger one is a pan-CJK family of its own cultures: no copy for the preview
const HEAD = 65536;                                              // a font face's package: a short header, then the font
/** Where a font file starts inside a package's first bytes (a FontFace with Inline loading keeps it there): its offset,
 *  or -1. The table directory must read as one (known `cmap`, printable tags), so a texture's bytes don't pass. */
export function fontOffset(buf) {
  for (let i = 0; i + 28 <= buf.length; i++) {
    const v = buf.readUInt32BE(i);
    if (v === 0x74746366) { const n = buf.readUInt32BE(i + 8); if (buf.readUInt16BE(i + 4) <= 2 && n > 0 && n < 256) return i; continue; }
    if (v !== 0x00010000 && v !== 0x4f54544f) continue;
    const n = buf.readUInt16BE(i + 4);
    if (n < 4 || n > 64 || i + 12 + n * 16 > buf.length) continue;
    const tags = Array.from({ length: n }, (_, k) => buf.toString("latin1", i + 12 + k * 16, i + 16 + k * 16));
    if (tags.includes("cmap") && tags.every((t) => /^[\x20-\x7e]{4}$/.test(t))) return i;
  }
  return -1;
}
/** The font file at `at`, cut to its own length (a collection: to the package's end). */
function cutFont(buf, at) {
  if (buf.readUInt32BE(at) === 0x74746366) return buf.subarray(at);
  let end = 0;
  for (let k = 0, n = buf.readUInt16BE(at + 4); k < n; k++) { const e = at + 12 + k * 16; end = Math.max(end, buf.readUInt32BE(e + 8) + buf.readUInt32BE(e + 12)); }
  return buf.subarray(at, Math.min(at + end, buf.length));
}

/** The fonts kept INSIDE the game's packages (DEF-282: a FontFace with Inline loading has no `.ufont`): read out of the
 *  `.pak`s and the IoStore containers, listed apart from `scanUnrealFonts` because nothing here replaces them — that
 *  needs the package rebuilt. Only packages with "font" in their path are opened: a game has tens of thousands. →
 *  { fonts: [rows as scanUnrealFonts, `inline: true`], unread: packages that couldn't be read, locked: containers whose
 *  file list needs a key }. */
export function scanInlineFonts(gameDir, keyHex, { onP, keep } = {}) {
  const named = (full) => /font/i.test(full) && /\.(uasset|uexp)$/i.test(full) && !/(^|\/)Engine\//i.test(full);
  const rows = new Map(), out = { fonts: [], unread: 0, locked: 0 };
  const add = (full, raw, at) => {
    const font = at < 0 ? null : cutFont(raw, at), c = font && fontCoverage(font);
    if (!c) return;
    const p = full.replace(/^\/+/, "").replace(/\.uexp$/i, ".uasset"), k = p.toLowerCase(), id = keep && font.length <= KEEP_INLINE ? keep(font) : null;
    if (!rows.has(k)) rows.set(k, { path: p, ...c, ...(id ? { id } : {}), inline: true, size: font.length, verdict: verdictOf(c) });
  };
  const paks = findPakFiles(gameDir, keyHex, named).filter((f) => !f.mod), io = findIoFiles(gameDir, keyHex, named);
  const packages = io.files.filter((f) => !f.mod), total = paks.length + packages.length;
  out.locked = io.locked;
  paks.forEach((f, i) => { onP?.(i, total); try { const raw = f.read(); add(f.full, raw, fontOffset(raw.subarray(0, HEAD))); } catch { out.unread++; } });
  // the containers: the first bytes of every package at once, then whole only the ones a font starts in
  for (let i = 0; i < packages.length; i += 256) {
    onP?.(paks.length + i, total);
    const part = packages.slice(i, i + 256), heads = readIoFiles(gameDir, keyHex, part, HEAD), hits = [];
    heads.forEach((b, k) => { if (b instanceof Error) out.unread++; else { const at = fontOffset(b); if (at >= 0) hits.push([part[k], at]); } });
    for (const [f, at] of hits) { const [raw] = readIoFiles(gameDir, keyHex, [f]); if (raw instanceof Error) out.unread++; else add(f.full, raw, at); }
  }
  onP?.(total, total);
  out.fonts = [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

/** The files that replace `rows` in our _P.pak: [{ path, data, donor, was }] — the donor of the same weight / slant in
 *  the original's wrapping. `rows` come from scanUnrealFonts (only the fonts chosen to be replaced). `donor(row)` →
 *  [name, bytes] is for tests (no download). */
export async function fontReplacementFiles(rows, { donor } = {}) {
  const out = [];
  for (const r of rows) {
    if (r.verdict === "unreadable") continue;
    const [name, bytes] = donor ? await donor(r) : await (async () => { const [n, h] = donorFor(r); return [n, await donorBytes(n, h)]; })();
    out.push({ path: r.path, data: wrapUfont(bytes, r.wrapped), donor: name, was: r.family });
  }
  return out;
}

/** The person's own fonts (src/fonts/own.mjs) as files for our _P.pak, in the original's wrapping: [{ path, data, donor (the
 *  file's name), was, own: true }]. `own` = [{ row (the game's font, of scanUnrealFonts), font (its own.json row), bytes }]. */
export const ownReplacementFiles = (own) => own.map(({ row, font, bytes }) => (
  { path: row.path, data: wrapUfont(bytes, row.wrapped), donor: font.name, was: row.family || row.path.split("/").pop(), own: true }));

/** The fonts replaced by default: those with Cyrillic that miss Ukrainian letters — but a Chinese / Japanese / Korean
 *  font only when the game has no font of its own with every Ukrainian letter. CJK fonts serve their cultures (a new
 *  `uk` culture never gets them) unless the game writes everything with them (Thymesia, The Leviathan's Fantasy);
 *  replacing them for nothing would break those languages and add megabytes. */
export function defaultReplacements(rows) {
  const ownCyrillic = rows.some((r) => r.verdict === "ok" && !r.cjk);
  return rows.filter((r) => r.verdict === "missing" && (!r.cjk || !ownCyrillic)).map((r) => r.path);
}
