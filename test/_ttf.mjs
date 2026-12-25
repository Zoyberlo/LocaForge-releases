// A minimal TrueType font for tests (shared by test/fonts.test.mjs and test/godot-fonts.test.mjs).
/** A minimal TrueType font: cmap format 4 for `cps`, name (family, style), OS/2 (weight, italic), head. */
// `local` = {lang, family, style}: Windows names in another language, stored BEFORE the English ones (sorted by language id,
// as a real font has them); `english: false` leaves the English ones out.
// `names` = more English names, [[id, text]] (0 = copyright, 13 = licence).
// `extra` = more tables, [[tag, Buffer]] (a GSUB — test/fontforms.test.mjs). Glyph ids: 1, 2, … in codepoint order.
export function ttf(cps, { family = "Test Sans", style = "Regular", weight = 400, italic = false, local = null, english = true, names = [], extra = [] } = {}) {
  const codes = [...new Set(cps)].filter((c) => c <= 0xffff).sort((a, b) => a - b);
  const segs = [];
  for (const c of codes) { const s = segs[segs.length - 1]; if (s && c === s.end + 1) s.end = c; else segs.push({ start: c, end: c }); }
  let glyph = 1;
  for (const s of segs) { s.delta = (glyph - s.start + 0x10000) & 0xffff; glyph += s.end - s.start + 1; }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const n = segs.length, f4 = Buffer.alloc(16 + n * 8);
  f4.writeUInt16BE(4, 0); f4.writeUInt16BE(f4.length, 2); f4.writeUInt16BE(n * 2, 6);
  segs.forEach((s, i) => {
    f4.writeUInt16BE(s.end, 14 + i * 2); f4.writeUInt16BE(s.start, 16 + n * 2 + i * 2);
    f4.writeUInt16BE(s.delta, 16 + n * 4 + i * 2); f4.writeUInt16BE(0, 16 + n * 6 + i * 2);
  });
  const cmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12]), f4]);
  const strs = [...(local ? [[1, local.family, local.lang], [2, local.style, local.lang]] : []), ...(english ? [[1, family, 0x409], [2, style, 0x409]] : []), ...names.map(([id, text]) => [id, text, 0x409])]
    .map(([id, t, lang]) => ({ id, lang, b: Buffer.from(t, "utf16le").swap16() }));
  const name = Buffer.alloc(6 + strs.length * 12); name.writeUInt16BE(strs.length, 2); name.writeUInt16BE(name.length, 4);
  let off = 0;
  strs.forEach((s, i) => { const r = 6 + i * 12; name.writeUInt16BE(3, r); name.writeUInt16BE(1, r + 2); name.writeUInt16BE(s.lang, r + 4);
    name.writeUInt16BE(s.id, r + 6); name.writeUInt16BE(s.b.length, r + 8); name.writeUInt16BE(off, r + 10); off += s.b.length; });
  const os2 = Buffer.alloc(96); os2.writeUInt16BE(weight, 4); os2.writeUInt16BE(italic ? 1 : 0, 62);
  const head = Buffer.alloc(54); head.writeUInt16BE(1000, 18);
  const tables = [["OS/2", os2], ["cmap", cmap], ["head", head], ["name", Buffer.concat([name, ...strs.map((s) => s.b)])], ...extra];
  const dir = Buffer.alloc(12 + tables.length * 16); dir.writeUInt32BE(0x00010000, 0); dir.writeUInt16BE(tables.length, 4);
  let at = dir.length; const bodies = [];
  tables.forEach(([tag, data], i) => {
    const r = 12 + i * 16; dir.write(tag, r, "latin1"); dir.writeUInt32BE(at, r + 8); dir.writeUInt32BE(data.length, r + 12);
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]); bodies.push(padded); at += padded.length;
  });
  return Buffer.concat([dir, ...bodies]);
}
