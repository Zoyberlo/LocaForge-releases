// The game's fonts. A cooked FontFace with LazyLoad / Stream is a `.ufont` next to its asset: the raw TTF / OTF, or —
// from UE 5.6 — the serialized FFontFaceData (u32 length, the font, 4 zero bytes). Here: which of them can show
// Ukrainian, and the replacement our _P.pak carries for those that can't — the donor font (Noto Sans of the same weight
// and slant) in the original's wrapping at the original's path. UE opens a face by path, so no .uasset changes. The path
// is the engine's: findPakFiles joins each pak's mount point (a font chunk is often mounted below the root — Far Far
// West's at `../../../FarFarWest/Content/Materials/Fonts/`), and our _P.pak is mounted at the root.
import { findPakFiles } from "./pakextract.mjs";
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

/** The fonts replaced by default: those with Cyrillic that miss Ukrainian letters — but a Chinese / Japanese / Korean
 *  font only when the game has no font of its own with every Ukrainian letter. CJK fonts serve their cultures (a new
 *  `uk` culture never gets them) unless the game writes everything with them (Thymesia, The Leviathan's Fantasy);
 *  replacing them for nothing would break those languages and add megabytes. */
export function defaultReplacements(rows) {
  const ownCyrillic = rows.some((r) => r.verdict === "ok" && !r.cjk);
  return rows.filter((r) => r.verdict === "missing" && (!r.cjk || !ownCyrillic)).map((r) => r.path);
}
