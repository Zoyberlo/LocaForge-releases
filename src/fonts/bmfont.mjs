// Bitmap fonts (AngelCode's BMFont, the text `.fnt` that libGDX and many engines read) and the Ukrainian letters they
// lack (docs/PLAN-GAME-FORMATS-2026-12.md step 3). A game with Russian in its fonts has every shape Ukrainian needs but
// one: і І ї Ї are the Latin letters, є Є the mirrored э Э, ’ – … „ “ come from ' — . " — only the upturn of ґ Ґ and the
// corners of « » are drawn, as thick as the font's own bars. So the new characters are in the game's own style, and nothing
// else in the font changes: they go into free, fully transparent room of the font's picture, and into the `.fnt` as new lines.
// A font may NAME a character and draw nothing (Pathway's « is 0 × 0, no advance): that is a character it lacks.
import { UK_LETTERS } from "./sfnt.mjs";

const cp = (ch) => ch.codePointAt(0);
// letter → where its shape comes from: "same" = that letter's own picture ("low" = moved down to where a comma stands);
// "mirror" / "upturn" / "dots" / "corners" = a new one
const RECIPES = [["і", "same", ["i"]], ["І", "same", ["I"]], ["ї", "same", ["ï"]], ["Ї", "same", ["Ï"]], ["’", "same", ["'"]], ["ʼ", "same", ["’", "'"]], ["–", "same", ["—", "-"]],
  ["є", "mirror", ["э"]], ["Є", "mirror", ["Э"]], ["ґ", "upturn", ["г"]], ["Ґ", "upturn", ["Г"]], ["…", "dots", ["."]],
  ["«", "corners", ["н"]], ["»", "corners", ["н"]], ["“", "same", ["\""]], ["„", "low", ["\""]]];
/** The characters this module can add, letters first. */
export const ADDABLE = RECIPES.map(([ch]) => ch);

const FIELDS = ["x", "y", "width", "height", "xoffset", "yoffset", "xadvance", "page", "chnl"];
const attrs = (line) => Object.fromEntries([...line.matchAll(/(\w+)=("[^"]*"|\S+)/g)].map(([, k, v]) => [k, v.startsWith("\"") ? v.slice(1, -1) : v]));

/** A text `.fnt` → { face, size, lineHeight, base, pages: [file], chars: Map(code point → { id, x, y, … }), blank:
 *  Map(code point → its line) — the characters named but not drawn, not in `chars` —, lines, nl }. Throws on a binary or XML one. */
export function parseFnt(text) {
  const s = String(text);
  if (!/^\uFEFF?info\s/.test(s)) throw new Error("not a text BMFont (.fnt)");
  const nl = s.includes("\r\n") ? "\r\n" : "\n", lines = s.split(nl), chars = new Map(), blank = new Map(), pages = [];
  let info = {}, common = {};
  for (const [n, l] of lines.entries()) {
    if (/^\uFEFF?info\s/.test(l)) info = attrs(l);
    else if (l.startsWith("common ")) common = attrs(l);
    else if (l.startsWith("page ")) { const p = attrs(l); pages[Number(p.id) || 0] = p.file; }
    else if (/^char\s/.test(l)) {
      const a = attrs(l), c = { id: Number(a.id) };
      for (const f of FIELDS) c[f] = Number(a[f]) || 0;
      if (!Number.isInteger(c.id) || c.id < 0) continue;
      if ((c.width && c.height) || c.xadvance) chars.set(c.id, c); else blank.set(c.id, n);   // a space has an advance
    }
  }
  if (!chars.size) throw new Error("a BMFont without characters");
  return { face: info.face || "", size: Number(info.size) || 0, lineHeight: Number(common.lineHeight) || 0, base: Number(common.base) || 0, pages, chars, blank, lines, nl };
}

/** What the font has: { cyrillic (the Russian base alphabet), missingUk (of І і Ї ї Є є Ґ ґ), cjk } — as sfnt.mjs. */
export function fntCoverage(font) {
  const has = (c) => font.chars.has(c);
  let ru = 0;
  for (let c = 0x410; c <= 0x44f; c++) if (has(c)) ru++;
  return { cyrillic: ru >= 60, missingUk: UK_LETTERS.filter((c) => !has(c)).map((c) => String.fromCodePoint(c)), cjk: has(0x4e00) && has(0x3042) };
}

// ---- pictures: { w, h, px: RGBA bytes } cut from and put into a region of an RGBA image ----
const blank = (w, h) => ({ w, h, px: Buffer.alloc(w * h * 4) });
const at = (p, x, y) => (y * p.w + x) * 4;
function cut(img, X, Y, w, h) {
  const p = blank(w, h);
  for (let y = 0; y < h; y++) img.data.copy(p.px, y * w * 4, ((Y + y) * img.width + X) * 4, ((Y + y) * img.width + X + w) * 4);
  return p;
}
function paste(img, X, Y, p) {
  for (let y = 0; y < p.h; y++) p.px.copy(img.data, ((Y + y) * img.width + X) * 4, y * p.w * 4, (y + 1) * p.w * 4);
}
function mirrored(p) {
  const out = blank(p.w, p.h);
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) p.px.copy(out.px, at(out, p.w - 1 - x, y), at(p, x, y), at(p, x, y) + 4);
  return out;
}

/** The letter's body and its outline told apart: a font drawn with a dark outline (or shadow) round a light body has both
 *  kinds of opaque pixels; any other has a body only. → { ink(x, y), dark: the outline's colour or null } */
function layers(p) {
  let light = 0, dark = 0, darkAt = -1;
  const lum = (o) => (p.px[o] * 3 + p.px[o + 1] * 6 + p.px[o + 2]) / 10, solid = (o) => p.px[o + 3] > 127;
  for (let o = 0; o < p.px.length; o += 4) if (solid(o)) { if (lum(o) >= 128) light++; else { dark++; darkAt = o; } }
  const two = light > 0 && dark > 0;
  return { ink: (x, y) => { const o = at(p, x, y); return x >= 0 && y >= 0 && x < p.w && y < p.h && solid(o) && (!two || lum(o) >= 128); }, dark: two ? Buffer.from(p.px.subarray(darkAt, darkAt + 4)) : null };
}

/** ґ from г: its bar's right end raised by the bar's own thickness, with the outline carried round it → { pic, up } (`up` =
 *  the rows added on top), or null when the shape isn't a г (no bar to raise). */
function upturned(p) {
  const bar = barOf(p);
  if (!bar) return null;
  const { dark, top, right, thick } = bar, out = blank(p.w, p.h + thick), colour = p.px.subarray(at(p, right, top), at(p, right, top) + 4);
  p.px.copy(out.px, thick * p.w * 4);
  const x0 = right - thick + 1, y1 = top + thick;                   // the block: columns x0…right, rows top…y1-1 of the taller picture
  for (let y = top; y < y1; y++) for (let x = x0; x <= right; x++) colour.copy(out.px, at(out, x, y));
  if (dark) outlined(out, dark, top, { x0, x1: right, y0: top, y1: y1 - 1 });      // the outline's width = the rows it has above the bar
  return { pic: out, up: thick };
}
/** The outline carried round a block just drawn: the clear pixels within `width` of it. */
function outlined(p, dark, width, { x0, x1, y0, y1 }) {
  for (let y = Math.max(0, y0 - width); y <= Math.min(p.h - 1, y1); y++) for (let x = Math.max(0, x0 - width); x <= Math.min(p.w - 1, x1 + width); x++) {
    const o = at(p, x, y);
    if (p.px[o + 3] <= 127) dark.copy(p.px, o);
  }
}
/** The bar of a г: { dark (the outline's colour or null), top, right, thick }, or null when the shape has none. */
function barOf(p) {
  const { ink, dark } = layers(p);
  let top = 0;
  const row = (y) => { for (let x = 0; x < p.w; x++) if (ink(x, y)) return true; return false; };
  while (top < p.h && !row(top)) top++;
  if (top === p.h) return null;
  let left = 0, right = p.w - 1;
  while (!ink(left, top)) left++;
  while (!ink(right, top)) right--;
  let thick = p.h;                                                 // the bar's: its thinnest column (the stem runs down)
  for (let x = left; x <= right; x++) { let n = 0; while (ink(x, top + n)) n++; if (n) thick = Math.min(thick, n); }
  return thick >= p.h - top || right - left + 1 <= thick ? null : { dark, top, right, thick };
}

/** « or »: two corners as thick as the bar of г, in the middle of the small letters' height, with н's margins and outline.
 *  Five rows high in a font whose letters are wide enough for it, else three. → { pic, xoffset, yoffset, xadvance } */
function corners(n, glyph, bar, right) {
  const { ink, dark } = layers(n), u = bar.thick;
  let x0 = n.w, x1 = -1, y0 = n.h, y1 = -1;
  for (let y = 0; y < n.h; y++) for (let x = 0; x < n.w; x++) if (ink(x, y)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return null;
  const wide = x1 - x0 + 1, high = y1 - y0 + 1, r = wide >= 5 * u && high >= 5 * u ? 5 : 3, half = (r - 1) / 2, step = half + 2;
  const W = (half + 1 + step) * u, H = r * u, pic = blank(W + 2 * x0, H + 2 * x0), colour = bar.colour, cells = [];
  for (let i = 0; i < r; i++) for (const c of [0, step]) {
    const col = c + (right ? half - Math.abs(i - half) : Math.abs(i - half));
    cells.push({ x0: x0 + col * u, x1: x0 + (col + 1) * u - 1, y0: x0 + i * u, y1: x0 + (i + 1) * u - 1 });
  }
  for (const c of cells) for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) colour.copy(pic.px, at(pic, x, y));
  if (dark) for (const c of cells) outlined(pic, dark, bar.top, { ...c, y1: c.y1 + bar.top });
  return { pic, xoffset: glyph.xoffset, yoffset: glyph.yoffset + Math.round(y0 + (high - H) / 2) - x0, xadvance: glyph.xadvance - wide + W };
}

/** … from three full stops, a stop's advance apart. */
function dots(p, step) {
  const out = blank(p.w + 2 * step, p.h);
  for (let n = 0; n < 3; n++) for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
    const o = at(p, x, y);
    if (p.px[o + 3]) p.px.copy(out.px, at(out, x + n * step, y), o, o + 4);
  }
  return out;
}

/** Free room for a w × h picture in the font's region: no character's box there, every pixel fully transparent, a pixel
 *  to spare on each side (a neighbour must not bleed in when the game scales the font). `used` = the region's taken
 *  pixels, marked as rooms are given out. → { x, y } or null */
function freeRoom(img, region, used, w, h) {
  const W = region.w, H = region.h, bw = w + 2, bh = h + 2;
  for (let y = 0; y + bh <= H; y += 2) {
    next: for (let x = 0; x + bw <= W; x += 2) {
      for (let j = bh - 1; j >= 0; j--) for (let i = bw - 1; i >= 0; i--) {
        if (used[(y + j) * W + x + i] || img.data[((region.y + y + j) * img.width + region.x + x + i) * 4 + 3]) { x += i & ~1; continue next; }
      }
      for (let j = 0; j < bh; j++) used.fill(1, (y + j) * W + x, (y + j) * W + x + bw);
      return { x: x + 1, y: y + 1 };
    }
  }
  return null;
}

/** Add the characters of `ADDABLE` a font with Cyrillic lacks. `img` = the picture (readPng's, RGBA — changed in place),
 *  `region` = the font's part of it ({ x, y, w, h }; the characters' places count from its corner). A font without
 *  Cyrillic is left alone: eight letters don't make it readable. → { added: [ch], left: [ch] (no shape to take, or no
 *  room), text (the new `.fnt`) } */
export function addLetters(font, img, region) {
  const lacks = RECIPES.filter(([ch]) => !font.chars.has(cp(ch)));
  if (!fntCoverage(font).cyrillic) return { added: [], left: lacks.map(([ch]) => ch), text: font.lines.join(font.nl) };
  if (img.channels !== 4) throw new Error("the font's picture has no transparency of its own (not RGBA)");
  const used = new Uint8Array(region.w * region.h), added = [], left = [], fresh = [];
  for (const c of font.chars.values()) {
    for (let y = Math.max(0, c.y); y < Math.min(region.h, c.y + c.height); y++) used.fill(1, y * region.w + Math.max(0, c.x), y * region.w + Math.min(region.w, c.x + c.width));
  }
  const g = font.chars.get(cp("г")), gp = g && g.page === 0 && g.width && g.height ? cut(img, region.x + g.x, region.y + g.y, g.width, g.height) : null, bar = gp && barOf(gp);
  if (bar) bar.colour = Buffer.from(gp.px.subarray(at(gp, bar.right, bar.top), at(gp, bar.right, bar.top) + 4));
  const comma = font.chars.get(cp(","));
  const of = (list) => { for (const ch of list) { const c = font.chars.get(cp(ch)) || fresh.find((f) => f.id === cp(ch)); if (c && c.page === 0) return c; } return null; };
  for (const [ch, how, from] of lacks) {
    const src = of(from);
    let c = null;
    if (src && how === "same") c = { ...src, id: cp(ch) };
    else if (src && how === "low") c = comma ? { ...src, id: cp(ch), yoffset: comma.yoffset } : null;
    else if (src && src.width && src.height) {
      const p = cut(img, region.x + src.x, region.y + src.y, src.width, src.height), up = how === "upturn" ? upturned(p) : null;
      const own = how === "corners" && bar ? corners(p, src, bar, ch === "»") : null;
      const pic = how === "mirror" ? mirrored(p) : how === "dots" ? dots(p, src.xadvance) : (up || own)?.pic;
      const room = pic && freeRoom(img, region, used, pic.w, pic.h);
      if (room) {
        paste(img, region.x + room.x, region.y + room.y, pic);
        c = { ...src, id: cp(ch), x: room.x, y: room.y, width: pic.w, height: pic.h, yoffset: src.yoffset - (up?.up || 0), xadvance: how === "dots" ? src.xadvance * 3 : src.xadvance,
          ...(own ? { xoffset: own.xoffset, yoffset: own.yoffset, xadvance: own.xadvance } : {}) };
      }
    }
    if (c) { fresh.push(c); added.push(ch); } else left.push(ch);
  }
  return { added, left, text: withChars(font, fresh) };
}

/** The `.fnt` with more characters: a named but empty one's line filled in, the others as new lines after the last one, the
 *  count put right; every other line as it was. */
function withChars(font, fresh) {
  if (!fresh.length) return font.lines.join(font.nl);
  const line = (c) => `char id=${c.id} ${FIELDS.map((f) => `${f}=${c[f]}`).join(" ")}`, more = fresh.filter((c) => !font.blank.has(c.id));
  const lines = font.lines.map((l) => (/^chars\s+count=/.test(l) ? l.replace(/count=(\d+)/, (m, n) => `count=${Number(n) + more.length}`) : l));
  for (const c of fresh) if (font.blank.has(c.id)) lines[font.blank.get(c.id)] = line(c);
  let last = lines.length - 1;
  while (!/^char\s/.test(lines[last])) last--;
  lines.splice(last + 1, 0, ...more.map(line));
  return lines.join(font.nl);
}

/** A text drawn in the font, as the game would: { width, height, channels: 4, data }, each pixel `scale` × `scale`. Words
 *  wrap at `max` pixels (before scaling). A character the font lacks is an empty box; one of `mark` (a Set) is tinted, so
 *  a person sees which letters LocaForge drew. */
export function drawText(font, img, text, { scale = 1, max = 700, mark = new Set() } = {}) {
  const line = Math.max(font.lineHeight, 1) + 2, box = { missing: true, width: Math.max(3, Math.round(font.base / 2)), height: Math.max(5, Math.round(font.base * 0.6)) };
  const glyph = (ch) => font.chars.get(cp(ch)) || (/\s/.test(ch) ? { width: 0, height: 0, xadvance: Math.max(2, Math.round(font.base / 3)) } : { ...box, xoffset: 1, yoffset: font.base - box.height, xadvance: box.width + 3 });
  const rows = [[]];
  let x = 0;
  for (const word of String(text).slice(0, 2000).split(/(\s+)/)) {
    const w = [...word].reduce((n, ch) => n + glyph(ch).xadvance, 0);
    if (x && x + w > max && word.trim()) { rows.push([]); x = 0; }
    if (!word.trim() && !x) continue;
    for (const ch of word) { const g = glyph(ch); rows.at(-1).push({ ch, g, x }); x += g.xadvance; }
  }
  const pad = 6, W = Math.min(max + 40, Math.max(20, ...rows.flat().map((c) => c.x + (c.g.xoffset || 0) + c.g.width)) + 2 * pad), H = rows.length * line + 2 * pad;
  const out = Buffer.alloc(W * scale * H * scale * 4);
  const dot = (px, py, r, g, b, a) => {
    if (px < 0 || py < 0 || px >= W || py >= H || !a) return;
    for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) { const o = ((py * scale + j) * W * scale + px * scale + i) * 4; out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = Math.max(out[o + 3], a); }
  };
  rows.forEach((row, n) => row.forEach(({ ch, g, x: gx }) => {
    const X = pad + gx + (g.xoffset || 0), Y = pad + n * line + (g.yoffset || 0), tint = mark.has(ch);
    for (let y = 0; y < g.height; y++) for (let i = 0; i < g.width; i++) {
      if (g.missing) { if (!y || !i || y === g.height - 1 || i === g.width - 1) dot(X + i, Y + y, 230, 80, 80, 255); continue; }
      const o = ((g.y + y) * img.width + g.x + i) * 4, [r, gr, b, a] = img.data.subarray(o, o + 4);
      if (a) dot(X + i, Y + y, r, tint ? Math.round(gr * 0.82) : gr, tint ? Math.round(b * 0.35) : b, a);
    }
  }));
  return { width: W * scale, height: H * scale, channels: 4, data: out };
}
/** The font's own part of its picture as a picture of its own — what the preview keeps (./game.mjs), not the whole atlas. */
export function cutRegion(img, region) {
  const p = cut(img, region.x, region.y, region.w, region.h);
  return { width: p.w, height: p.h, channels: 4, data: p.px };
}

/** The pictures a libGDX `.atlas` names. */
export const atlasPages = (text) => String(text).split(/\r?\n/).filter((l) => /^\S.*\.(png|jpe?g)\s*$/i.test(l)).map((l) => l.trim());

/** The named region of a libGDX `.atlas` → { page (its picture's file), x, y, w, h }, or null. Both layouts: `xy:` + `size:`,
 *  and the newer `bounds:`. A rotated region is refused: its characters' places would be turned too. */
export function atlasRegion(text, name) {
  let page = null, found = null;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length && !found; i++) {
    const l = lines[i];
    if (/^\S.*\.(png|jpe?g)\s*$/i.test(l)) page = l.trim();
    if (l.trim() !== name || /^\s/.test(l)) continue;
    const a = {};
    for (let j = i + 1; j < lines.length && /^\s+\w+\s*:|^\w+\s*:/.test(lines[j]) && !/^\S+\.(png|jpe?g)\s*$/i.test(lines[j]); j++) {
      const [k, v] = lines[j].split(":").map((x) => x.trim());
      a[k] = v;
    }
    const nums = (v) => String(v || "").split(",").map(Number), [x, y, w, h] = a.bounds ? nums(a.bounds) : [...nums(a.xy), ...nums(a.size)];
    if (![x, y, w, h].every(Number.isInteger)) return null;
    if (a.rotate && !["false", "0"].includes(a.rotate)) throw new Error(`the atlas keeps ${name} turned`);
    found = { page, x, y, w, h };
  }
  return found;
}
