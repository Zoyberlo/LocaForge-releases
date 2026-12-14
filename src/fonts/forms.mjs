// A language's letter forms in a font (DEF-269, 2026-12-14): some fonts draw a script's letters in one language's
// forms by default and keep the others' behind OpenType's `locl` feature — Sofia Sans (Windblown's text font) draws
// Cyrillic in Bulgarian forms (д like g, т like m, в like ϐ) and keeps the standard ones, which Ukrainian uses, as
// `uniXXXX.loclRUS` glyphs that `locl` picks for its one other language system, RUS (it has no UKR). TextMesh Pro
// applies no `locl`, so a game shows the default forms whatever the language. This reads, from the font file, which
// glyph Ukrainian should get for each Cyrillic character: GSUB → script `cyrl` → the first language system of
// `UK_FORM_LANGS` the font has → its `locl` features → their single-substitution lookups (type 1, or an extension,
// type 7, of one). The plugin then points TextMesh Pro's characters at those glyphs while
// Ukrainian is selected (tools/localeplugin/il2cpp, `GlyphForms`). Zero dependencies; a damaged table → no forms,
// never a throw.
import { tables, faceOffsets, cmapGlyph, readFace, isFont } from "./sfnt.mjs";
import { fontFile } from "./game.mjs";
import fs from "node:fs";

const tagAt = (b, o) => b.toString("latin1", o, o + 4);
/** The language systems whose forms Ukrainian takes, the first the font HAS (even with no `locl`: then Ukrainian gets
 *  the default forms by the font's own word). Ukrainian's own first; then the standard East Slavic forms a font may file
 *  only under Belarusian or Russian (Sofia Sans: RUS alone) — a glyph's shape, not a word of Russian. Never Serbian /
 *  Macedonian or Bulgarian: their forms are the ones that differ (б, д, т…). */
export const UK_FORM_LANGS = Object.freeze(["UKR ", "BEL ", "RUS "]);
/** The characters looked at: the Ukrainian alphabet only. The plugin draws each one into the game's atlas at runtime
 *  (about 0.1 s a glyph in an SDF32 atlas — DEF-269's freeze), so a letter Ukrainian never writes (Љ ѓ ќ ы ъ…) isn't
 *  worth drawing. */
export const FORM_LETTERS = Object.freeze([..."АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯабвгґдеєжзиіїйклмнопрстуфхцчшщьюя"].map((c) => c.codePointAt(0)));

/** A coverage table → its glyph ids, in coverage order. */
function coverage(b, o) {
  const fmt = b.readUInt16BE(o), out = [];
  if (fmt === 1) { const n = b.readUInt16BE(o + 2); for (let i = 0; i < n; i++) out.push(b.readUInt16BE(o + 4 + i * 2)); }
  else if (fmt === 2) {
    const n = b.readUInt16BE(o + 2);
    for (let i = 0; i < n; i++) {
      const r = o + 4 + i * 6, start = b.readUInt16BE(r), end = b.readUInt16BE(r + 2), at = b.readUInt16BE(r + 4);
      for (let g = start; g <= end; g++) out[at + g - start] = g;
    }
  }
  return out;
}

/** One single-substitution subtable into `map` (glyph → glyph). */
function single(b, o, map) {
  const fmt = b.readUInt16BE(o), cov = coverage(b, o + b.readUInt16BE(o + 2));
  if (fmt === 1) { const d = b.readInt16BE(o + 4); cov.forEach((g) => map.set(g, (g + d) & 0xffff)); }
  else if (fmt === 2) cov.forEach((g, i) => { if (g != null) map.set(g, b.readUInt16BE(o + 6 + i * 2)); });
}

/** The `locl` substitutions of a script's language system in a face's GSUB → Map(glyph → glyph), applied in the
 *  lookup list's order (a later lookup acting on an earlier one's result); `map.lang` = the language system read. `lang`
 *  = a tag or a list of them, the first the script has is read. No GSUB / script / language → empty. */
export function loclMap(buf, base = 0, { script = "cyrl", lang = UK_FORM_LANGS } = {}) {
  const out = new Map();
  try {
    const t = tables(buf, base).GSUB;
    if (!t) return out;
    const g = t.offset, sl = g + buf.readUInt16BE(g + 4), fl = g + buf.readUInt16BE(g + 6), ll = g + buf.readUInt16BE(g + 8);
    let sc = -1;
    for (let i = 0, n = buf.readUInt16BE(sl); i < n; i++) if (tagAt(buf, sl + 2 + i * 6) === script) sc = sl + buf.readUInt16BE(sl + 2 + i * 6 + 4);
    if (sc < 0) return out;
    let ls = -1;
    const has = new Map();
    for (let i = 0, n = buf.readUInt16BE(sc + 2); i < n; i++) has.set(tagAt(buf, sc + 4 + i * 6), sc + buf.readUInt16BE(sc + 4 + i * 6 + 4));
    for (const l of [lang].flat()) if (has.has(l)) { ls = has.get(l); out.lang = l; break; }
    if (ls < 0) return out;
    const feats = [];
    const req = buf.readUInt16BE(ls + 2);
    if (req !== 0xffff) feats.push(req);
    for (let i = 0, n = buf.readUInt16BE(ls + 4); i < n; i++) feats.push(buf.readUInt16BE(ls + 6 + i * 2));
    const lookups = new Set();
    for (const f of feats) {
      const r = fl + 2 + f * 6;
      if (tagAt(buf, r) !== "locl") continue;
      const ft = fl + buf.readUInt16BE(r + 4);
      for (let i = 0, n = buf.readUInt16BE(ft + 2); i < n; i++) lookups.add(buf.readUInt16BE(ft + 4 + i * 2));
    }
    for (const li of [...lookups].sort((a, b) => a - b)) {
      const lk = ll + buf.readUInt16BE(ll + 2 + li * 2), type = buf.readUInt16BE(lk), subs = buf.readUInt16BE(lk + 4);
      const step = new Map();
      for (let i = 0; i < subs; i++) {
        let o = lk + buf.readUInt16BE(lk + 6 + i * 2), ty = type;
        if (ty === 7) { ty = buf.readUInt16BE(o + 2); o += buf.readUInt32BE(o + 4); }
        if (ty === 1) single(buf, o, step);
      }
      for (const [from, to] of out) if (step.has(to)) out.set(from, step.get(to));     // compose with what came before
      for (const [from, to] of step) if (!out.has(from) && ![...out.values()].includes(from)) out.set(from, to);
    }
  } catch { return new Map(); }
  return out;
}

/** A font file's Ukrainian letter forms → { family, style, lang, forms: [[codepoint, default glyph, Ukrainian glyph]] }
 *  for its first face (`lang` = the language system read, null for none; forms empty when Ukrainian gets the default
 *  glyphs), or null when it isn't a readable font. */
export function fontForms(buf, { lang = UK_FORM_LANGS } = {}) {
  if (!isFont(buf)) return null;
  let base, face;
  try { base = faceOffsets(buf)[0]; face = readFace(buf, base); } catch { return null; }
  if (!face) return null;
  const map = loclMap(buf, base, { script: "cyrl", lang });
  const forms = [];
  if (map.size) {
    const glyph = cmapGlyph(buf, tables(buf, base).cmap);
    for (const cp of FORM_LETTERS) {
      const g = glyph(cp);
      if (g && map.has(g) && map.get(g) !== g) forms.push([cp, g, map.get(g)]);
    }
  }
  return { family: face.family, style: face.style, lang: map.lang ? map.lang.trim() : null, forms };
}

/** The game's scanned fonts (a fonts scan's rows with a kept file — `game.mjs`) whose Ukrainian forms differ from their
 *  default → [{ family, style, forms }], each family + style once. A row without a kept file is skipped. */
/** The family a game font with no Ukrainian letters falls back to while Ukrainian is selected (DEF-271, the IL2CPP
 *  plugin — forms.tsv's `B`): the family of the game's own fonts that got Ukrainian forms, the one with the most faces
 *  (Windblown: Sofia Sans Semi Condensed, the author's choice of 2026-12-14 over XUnity's Arial). null = none (no font
 *  has forms: every font as the game made it, XUnity's fallback for what lacks Ukrainian). */
export function fallbackFamily(faces = []) {
  const n = new Map();
  for (const f of faces) if (f?.family) n.set(f.family, (n.get(f.family) || 0) + 1);
  let best = null;
  for (const [family, k] of n) if (!best || k > n.get(best)) best = family;
  return best;
}

export function gameFontForms(appid, rows = []) {
  const out = [], seen = new Set();
  for (const r of rows) {
    const f = r?.id ? fontFile(appid, r.id) : null;
    if (!f) continue;
    let buf;
    try { buf = fs.readFileSync(f); } catch { continue; }
    const ff = fontForms(buf);
    if (!ff?.forms.length) continue;
    const k = `${ff.family}\0${ff.style}`.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(ff);
  }
  return out;
}
