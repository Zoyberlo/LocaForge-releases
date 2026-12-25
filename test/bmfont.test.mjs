// Bitmap fonts (src/fonts/bmfont.mjs) and the PNG reader / writer under them (src/fonts/png.mjs): the Ukrainian letters a
// font with Cyrillic lacks, added from its own shapes — on fonts drawn in the test. The real ones: described.test.mjs (Pathway).
import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { readPng, writePng } from "../src/fonts/png.mjs";
import { ADDABLE, addLetters, atlasPages, atlasRegion, drawText, fntCoverage, parseFnt } from "../src/fonts/bmfont.mjs";

const image = (width, height, channels = 4) => ({ width, height, channels, data: Buffer.alloc(width * height * channels) });
/** Draw `rows` ("#" = white, "o" = black, "." = clear) at x, y. */
function draw(img, x, y, rows) {
  rows.forEach((r, j) => [...r].forEach((ch, i) => { if (ch !== ".") img.data.writeUInt32LE(ch === "#" ? 0xffffffff : 0xff000000, ((y + j) * img.width + x + i) * 4); }));
}
const look = (img, r, c) => Array.from({ length: c.height }, (_, j) => Array.from({ length: c.width }, (_, i) => {
  const v = img.data.readUInt32LE(((r.y + c.y + j) * img.width + r.x + c.x + i) * 4);
  return v >>> 24 === 0 ? "." : v === 0xffffffff ? "#" : "o";
}).join(""));
const GLYPHS = { "Г": [".#####", ".#....", ".#....", ".#....", ".#...."], "г": ["......", ".####.", ".#....", ".#....", "......"], "э": ["......", ".###..", "...##.", ".###..", "......"], "ï": [".#.#..", "..#...", "..#..."], "'": [".#.", ".#."], "—": ["####"], ".": ["#."], "\"": ["#.#", "#.#"], ",": [".#", "#."], "н": ["......", ".#..#.", ".####.", ".#..#.", "......"] };
/** A font with the Russian alphabet and Latin i I ï Ï; `shapes` = the drawn letters, the rest are 2 × 2 dots. */
function font({ nl = "\r\n", shapes = GLYPHS, W = 120, H = 60, skip = "" } = {}) {
  const img = image(W + 10, H + 10), region = { x: 7, y: 5, w: W, h: H }, chars = [];
  const list = [...Array.from({ length: 64 }, (_, i) => String.fromCodePoint(0x410 + i)), "i", "I", "ï", "Ï", "'", "—", ".", "\"", ","].filter((ch) => !skip.includes(ch));
  list.forEach((ch, n) => {
    const g = shapes[ch] || ["##", "##"], x = (n % 15) * 8, y = Math.floor(n / 15) * 8;
    draw(img, region.x + x, region.y + y, g);
    chars.push(`char id=${ch.codePointAt(0)} x=${x} y=${y} width=${g[0].length} height=${g.length} xoffset=-1 yoffset=${ch === "," ? 9 : 4} xadvance=${g[0].length + 1} page=0 chnl=0`);
  });
  chars.splice(3, 0, "char id=171 x=0 y=0 width=0 height=0 xoffset=-1 yoffset=-1 xadvance=0 page=0 chnl=0", "char id=32 x=0 y=0 width=0 height=0 xoffset=0 yoffset=0 xadvance=3 page=0 chnl=0");
  const text = [`info face="Test Font" size=8 bold=0`, `common lineHeight=10 base=8 scaleW=${W} scaleH=${H} pages=1 packed=0`, `page id=0 file="test.png"`, `chars count=${chars.length}`, ...chars, "kernings count=0", ""].join(nl);
  return { img, region, text };
}

test("png: every filter and colour type reads back; written with its own filters and other chunks; anything else is refused", () => {
  for (const channels of [1, 2, 3, 4]) {
    const img = image(17, 9, channels);
    for (let i = 0; i < img.data.length; i++) img.data[i] = (i * 37 + (i >> 3)) & 255;
    img.filters = Uint8Array.from({ length: 9 }, (_, y) => y % 5);
    img.before = [{ type: "gAMA", data: Buffer.from([0, 0, 177, 143]) }];
    img.after = [{ type: "tEXt", data: Buffer.from("a\0b", "latin1") }];
    const file = writePng(img), back = readPng(file);
    assert.ok(back.data.equals(img.data), `${channels} channels`);
    assert.deepEqual([[...back.filters], back.before[0].type, back.after[0].data.toString("latin1")], [[...img.filters], "gAMA", "a\0b"]);
    assert.ok(writePng(back).equals(file));
  }
  const good = writePng(image(4, 4)), at = good.indexOf("IHDR");
  assert.throws(() => readPng(Buffer.from("no picture here, only text, long enough")), /not a PNG/);
  assert.throws(() => readPng(good.subarray(0, 50)), /cut short|without its picture/);
  const hurt = Buffer.from(good); hurt[at + 6] ^= 1;
  assert.throws(() => readPng(hurt), /damaged PNG/);
  const deep = Buffer.from(good); deep[at + 12] = 16; deep.writeUInt32BE(zlib.crc32 ? zlib.crc32(deep.subarray(at, at + 17)) : 0, at + 17);
  if (zlib.crc32) assert.throws(() => readPng(deep), /16 bits/);
});

test("the letters come from the font's own: the same picture, mirrored, with an upturn; other lines and pixels stay", () => {
  const { img, region, text } = font(), before = Buffer.from(img.data), f = parseFnt(text);
  assert.deepEqual([f.face, f.lineHeight, f.base, f.pages, f.chars.size], ["Test Font", 10, 8, ["test.png"], 74]);
  assert.deepEqual([[...f.blank.keys()], f.chars.has(32)], [[171], true]);        // « is named and never drawn: not there; a space is
  assert.deepEqual([fntCoverage(f).cyrillic, fntCoverage(f).missingUk.join("")], [true, "ІіЇїЄєҐґ"]);
  const r = addLetters(f, img, region), g = parseFnt(r.text), c = (ch) => g.chars.get(ch.codePointAt(0));
  assert.deepEqual([r.added, r.left], [ADDABLE, []]);
  assert.deepEqual([fntCoverage(g).missingUk, g.chars.size], [[], 74 + ADDABLE.length]);
  assert.match(r.text, new RegExp(`\r\nchars count=${75 + ADDABLE.length - 1}\r\n`));   // 75 lines before, the empty « filled in where it stood
  const was = text.split("\r\n"), now = r.text.split("\r\n"), at = was.findIndex((l) => l.startsWith("char id=171 "));
  assert.match(now[at], /^char id=171 .*width=[1-9]/);
  assert.deepEqual(was.filter((l, i) => i !== at && !/^chars /.test(l) && now[i] !== l && !(i >= was.length - 2 && now.includes(l))), []);     // every other line kept
  assert.equal(r.text.split("\r\n").at(-2), "kernings count=0");
  for (const [a, b] of [["і", "i"], ["Ї", "Ï"], ["’", "'"], ["–", "—"]]) assert.deepEqual({ ...c(a), id: 0 }, { ...c(b), id: 0 }, a);
  assert.deepEqual(look(img, region, c("є")), GLYPHS["э"].map((x) => [...x].reverse().join("")));
  // ґ: the bar's end raised by the bar's thickness (1); the letter stands where г does, a row taller
  assert.deepEqual(look(img, region, c("ґ")), ["......", "....#.", ".####.", ".#....", ".#....", "......"]);
  assert.deepEqual([c("ґ").yoffset, c("ґ").xadvance, c("г").yoffset], [3, 7, 4]);
  assert.deepEqual(look(img, region, c("…")), ["#..#..#."]);
  assert.deepEqual(look(img, region, c("«")), [".......", "..#..#.", ".#..#..", "..#..#.", "......."]);      // as thick as the bar, н's margin round it
  assert.deepEqual(look(img, region, c("»")), [".......", ".#..#..", "..#..#.", ".#..#..", "......."]);
  assert.deepEqual([c("«").yoffset, c("«").xadvance], [4, 8]);                          // in the middle of н's height
  assert.deepEqual([c("„").yoffset, c("„").x, c("“").yoffset], [9, c("\"").x, 4]);       // low where a comma stands
  // only clear pixels changed, inside the font's own region
  for (let i = 0; i < before.length; i += 4) if (before.readUInt32LE(i) !== img.data.readUInt32LE(i)) {
    const x = (i / 4) % img.width, y = Math.floor(i / 4 / img.width);
    assert.ok(before[i + 3] === 0 && x >= region.x && x < region.x + region.w && y >= region.y && y < region.y + region.h, `${x},${y}`);
  }
  assert.equal(addLetters(g, img, region).added.length, 0);                    // a second time: nothing to add
});

test("an outlined letter keeps its outline round the upturn", () => {
  const { img, region, text } = font({ shapes: { ...GLYPHS, "г": ["oooooo", "o####o", "o#oooo", "o#o...", "ooo..."] } });
  const g = parseFnt(addLetters(parseFnt(text), img, region).text), c = g.chars.get("ґ".codePointAt(0));
  assert.deepEqual(look(img, region, c), ["...ooo", "oooo#o", "o####o", "o#oooo", "o#o...", "ooo..."]);
});

test("what can't be added is said: no Cyrillic, no shape to take, no room", () => {
  const latin = parseFnt(`info face="L" size=8\ncommon lineHeight=8 base=6 scaleW=8 scaleH=8 pages=1\npage id=0 file="l.png"\nchars count=1\nchar id=105 x=0 y=0 width=2 height=2 xoffset=0 yoffset=0 xadvance=3 page=0 chnl=0\n`);
  const r = addLetters(latin, image(8, 8), { x: 0, y: 0, w: 8, h: 8 });
  assert.deepEqual([r.added, r.left.length, r.text], [[], ADDABLE.length, latin.lines.join("\n")]);
  const a = font({ skip: "ïÏ" }), noI = addLetters(parseFnt(a.text), a.img, a.region);
  assert.deepEqual([noI.left, noI.added.includes("і")], [["ї", "Ї"], true]);
  const b = font({ H: 38 });                                                 // five rows of letters: the picture is full
  b.img.data.fill(255);
  const full = addLetters(parseFnt(b.text), b.img, b.region);
  assert.deepEqual([full.left, full.added.includes("і")], [["є", "Є", "ґ", "Ґ", "…", "«", "»"], true]);
  assert.throws(() => addLetters(parseFnt(a.text), image(9, 9, 3), a.region), /no transparency/);
  assert.throws(() => parseFnt("BMF\u0003"), /not a text BMFont/);
});

test("a libGDX atlas: a font's region in both layouts; a turned one is refused", () => {
  const old = "\nui.png\nsize: 64,64\nformat: RGBA8888\nicon\n  rotate: false\n  xy: 1, 2\n  size: 3, 4\n  index: -1\nfontA\n  rotate: false\n  xy: 10, 20\n  size: 30, 40\nui2.png\nsize: 8,8\nfontB\n  rotate: true\n  xy: 0, 0\n  size: 8, 8\n";
  assert.deepEqual(atlasRegion(old, "fontA"), { page: "ui.png", x: 10, y: 20, w: 30, h: 40 });
  assert.equal(atlasRegion(old, "font"), null);
  assert.throws(() => atlasRegion(old, "fontB"), /keeps fontB turned/);
  assert.deepEqual(atlasRegion("ui.png\nsize:64,64\nfontA\nbounds:5,6,7,8\nfontC\nbounds:1,1,2,2\n", "fontC"), { page: "ui.png", x: 1, y: 1, w: 2, h: 2 });
  assert.deepEqual(atlasPages(old), ["ui.png", "ui2.png"]);
});

test("a text drawn in the font: wrapped, scaled, the added letters tinted, a missing one an empty box", () => {
  const { img, region, text } = font(), r = addLetters(parseFnt(text), img, region), f = parseFnt(r.text);
  const own = { width: region.w, height: region.h, channels: 4, data: Buffer.alloc(region.w * region.h * 4) };
  for (let y = 0; y < region.h; y++) img.data.copy(own.data, y * region.w * 4, ((region.y + y) * img.width + region.x) * 4, ((region.y + y) * img.width + region.x + region.w) * 4);
  const colours = (t, o) => { const p = drawText(f, own, t, o), set = new Set(); for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) set.add(p.data.readUInt32LE(i).toString(16)); return { ...p, set }; };
  assert.deepEqual([...colours("гав", {}).set], ["ffffffff"]);
  assert.equal(colours("ґ", { mark: new Set("ґ") }).set.has("ffffffff"), false);
  assert.equal(colours("世", {}).set.has("ff5050e6"), true);
  const one = drawText(f, own, "гав гав гав"), big = drawText(f, own, "гав гав гав", { scale: 3 }), two = drawText(f, own, "гав гав гав", { max: 30 });
  assert.deepEqual([big.width, big.height], [one.width * 3, one.height * 3]);
  assert.ok(two.height > one.height && two.width < one.width);
});
