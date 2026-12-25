// A minimal sfnt reader (TrueType / OpenType / TrueType Collection): which characters a font has (cmap formats 4 and
// 12), its family and style names, weight and italic flag — enough to tell whether a game's font can show Ukrainian,
// and to pick a donor of the same weight. Zero dependencies; reads only the tables it needs.
export const UK_LETTERS = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];   // І і Ї ї Є є Ґ ґ
const RU_BASE = Array.from({ length: 64 }, (_, i) => 0x0410 + i);                          // А … я

const tag = (b, o) => b.toString("latin1", o, o + 4);

/** A buffer that starts like a font: TrueType 1.0, 'OTTO' (CFF), 'true' (old Apple), 'ttcf' (a collection). */
export function isFont(buf) {
  if (!buf || buf.length < 12) return false;
  const v = buf.readUInt32BE(0);
  return v === 0x00010000 || v === 0x4f54544f || v === 0x74727565 || v === 0x74746366;
}

/** Table offsets of one face: { tag: { offset, length } }. */
export function tables(buf, base) {
  const n = buf.readUInt16BE(base + 4), out = {};
  for (let i = 0; i < n; i++) {
    const r = base + 12 + i * 16;
    if (r + 16 > buf.length) break;
    out[tag(buf, r)] = { offset: buf.readUInt32BE(r + 8), length: buf.readUInt32BE(r + 12) };
  }
  return out;
}

/** The faces of a font file: one for TTF / OTF, several for a TTC. */
export function faceOffsets(buf) {
  if (tag(buf, 0) !== "ttcf") return [0];
  const n = buf.readUInt32BE(8);
  return Array.from({ length: Math.min(n, 64) }, (_, i) => buf.readUInt32BE(12 + i * 4));
}

/** A cmap lookup: codepoint → has a glyph (glyph id ≠ 0). Prefers the Unicode full-repertoire subtable (format 12). */
function cmapLookup(buf, t) {
  const glyph = cmapGlyph(buf, t);
  return (cp) => glyph(cp) !== 0;
}

/** A cmap lookup: codepoint → its glyph id (0 = none). Prefers the Unicode full-repertoire subtable (format 12). */
export function cmapGlyph(buf, t) {
  if (!t) return () => 0;
  const base = t.offset, n = buf.readUInt16BE(base + 2);
  let best = null, bestRank = -1;
  for (let i = 0; i < n; i++) {
    const r = base + 4 + i * 8;
    const pid = buf.readUInt16BE(r), eid = buf.readUInt16BE(r + 2), sub = base + buf.readUInt32BE(r + 4);
    if (sub + 2 > buf.length) continue;
    const fmt = buf.readUInt16BE(sub);
    const unicode = pid === 0 || (pid === 3 && (eid === 1 || eid === 10));
    if (!unicode || (fmt !== 4 && fmt !== 12)) continue;
    const rank = fmt === 12 ? 2 : 1;
    if (rank > bestRank) { best = { sub, fmt }; bestRank = rank; }
  }
  if (!best) return () => 0;
  const { sub, fmt } = best;
  if (fmt === 12) {
    const groups = buf.readUInt32BE(sub + 12), g0 = sub + 16;
    return (cp) => {
      let lo = 0, hi = groups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, o = g0 + mid * 12;
        const start = buf.readUInt32BE(o), end = buf.readUInt32BE(o + 4);
        if (cp < start) hi = mid - 1; else if (cp > end) lo = mid + 1;
        else return buf.readUInt32BE(o + 8) + (cp - start);
      }
      return 0;
    };
  }
  const segX2 = buf.readUInt16BE(sub + 6), seg = segX2 / 2;
  const endC = sub + 14, startC = endC + segX2 + 2, delta = startC + segX2, rangeO = delta + segX2;
  return (cp) => {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < seg; i++) {
      if (cp > buf.readUInt16BE(endC + i * 2)) continue;
      const start = buf.readUInt16BE(startC + i * 2);
      if (cp < start) return 0;
      const d = buf.readInt16BE(delta + i * 2), ro = buf.readUInt16BE(rangeO + i * 2);
      if (ro === 0) return (cp + d) & 0xffff;
      const gAt = rangeO + i * 2 + ro + (cp - start) * 2;
      if (gAt + 2 > buf.length) return 0;
      const g = buf.readUInt16BE(gAt);
      return g === 0 ? 0 : (g + d) & 0xffff;
    }
    return 0;
  };
}

/** A name from the 'name' table: the English Windows one (0x0409), else any Unicode one, else Mac Roman. The records
 *  are sorted by language, so the first Windows name of a CJK font can be its Chinese one — Microsoft JhengHei read as
 *  «微軟正黑體» / «Normal» (0x0404 comes before 0x0409; 2026-12-11). */
function nameOf(buf, t, ids) {
  if (!t) return null;
  const base = t.offset, n = buf.readUInt16BE(base + 2), strs = base + buf.readUInt16BE(base + 4);
  const utf16 = (off, len) => {
    const be = buf.subarray(off, off + len), le = Buffer.alloc(len);
    for (let k = 0; k + 1 < len; k += 2) { le[k] = be[k + 1]; le[k + 1] = be[k]; }
    return le.toString("utf16le");
  };
  for (const want of ids) {
    let uni = null, mac = null;
    for (let i = 0; i < n; i++) {
      const r = base + 6 + i * 12;
      const pid = buf.readUInt16BE(r), lang = buf.readUInt16BE(r + 4), id = buf.readUInt16BE(r + 6), len = buf.readUInt16BE(r + 8), off = strs + buf.readUInt16BE(r + 10);
      if (id !== want || off + len > buf.length) continue;
      if (pid === 3 && lang === 0x0409) return utf16(off, len);
      if ((pid === 3 || pid === 0) && uni == null) uni = utf16(off, len);
      if (pid === 1 && mac == null) mac = buf.toString("latin1", off, off + len);
    }
    if (uni != null) return uni;
    if (mac != null) return mac;
  }
  return null;
}

/** One text of a font's 'name' table by its id (0 = copyright, 13 = licence, 14 = its address), or null. */
export function fontText(buf, id) {
  try { return isFont(buf) ? nameOf(buf, tables(buf, faceOffsets(buf)[0]).name, [id]) : null; } catch { return null; }
}

/** One face: { family, style, weight, italic, has(cp) } or null when it isn't a readable font. */
export function readFace(buf, base = 0) {
  try {
    const t = tables(buf, base);
    if (!t.cmap) return null;
    const os2 = t["OS/2"], head = t.head;
    const weight = os2 && os2.length >= 6 ? buf.readUInt16BE(os2.offset + 4) : 400;
    const fsSel = os2 && os2.length >= 64 ? buf.readUInt16BE(os2.offset + 62) : 0;
    const macStyle = head && head.length >= 46 ? buf.readUInt16BE(head.offset + 44) : 0;
    return {
      family: nameOf(buf, t.name, [16, 1]) || "", style: nameOf(buf, t.name, [17, 2]) || "",
      weight, italic: !!(fsSel & 1) || !!(macStyle & 2), has: cmapLookup(buf, t.cmap),
    };
  } catch { return null; }
}

/** Everything about a font file: its faces, and whether it can show Ukrainian — `cyrillic` (the Russian base alphabet,
 *  which game fonts for Russian have), `missingUk` (of І і Ї ї Є є Ґ ґ), `apostrophe` (U+02BC ʼ / U+2019 ’), `cjk`. */
export function fontCoverage(buf) {
  if (!isFont(buf)) return null;
  // a damaged file is no font, never a throw: a TTC header cut at 12 bytes, a cmap whose group count runs past the end
  // (each lookup reads its table lazily) — inventory 19 #3; Godot's `fontInResource` calls this on every candidate
  let faces;
  try { faces = faceOffsets(buf).map((o) => readFace(buf, o)).filter(Boolean); } catch { return null; }
  if (!faces.length) return null;
  const has = (cp) => faces.some((f) => { try { return f.has(cp); } catch { return false; } });
  const ru = RU_BASE.filter(has).length;
  return {
    family: faces[0].family, style: faces[0].style, weight: faces[0].weight, italic: faces[0].italic, faces: faces.length,
    cyrillic: ru >= 60, missingUk: UK_LETTERS.filter((cp) => !has(cp)).map((cp) => String.fromCodePoint(cp)),
    apostrophe: { modifier: has(0x02bc), right: has(0x2019) }, cjk: has(0x4e00) && has(0x3042),
  };
}

/** The characters of `text` that no face of the font has (each once, in their first order) — the Fonts tab's and the
 *  `locaforge fonts` command's "letters the translation uses that this font lacks". Spaces and control characters are
 *  never asked (a font draws a space without a glyph of it). → [] for a font that can't be read too: nothing claimed. */
export function missingChars(buf, text) {
  if (!isFont(buf)) return [];
  let faces;
  try { faces = faceOffsets(buf).map((o) => readFace(buf, o)).filter(Boolean); } catch { return []; }
  if (!faces.length) return [];
  const has = (cp) => faces.some((f) => { try { return f.has(cp); } catch { return false; } });
  const out = [], seen = new Set();
  for (const ch of String(text || "")) {
    if (seen.has(ch)) continue;
    seen.add(ch);
    if (/[\s\p{Cc}\p{Cf}]/u.test(ch)) continue;
    if (!has(ch.codePointAt(0))) out.push(ch);
  }
  return out;
}
