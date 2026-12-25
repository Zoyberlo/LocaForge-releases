// A small PNG reader and writer over node:zlib (core has no dependencies) — for bitmap fonts, whose letters live in a
// game's texture atlas (bmfont.mjs). 8 bits a channel, not interlaced: grey, grey + alpha, RGB, RGBA; anything else is
// refused by name. A picture is written back with every row's own filter and every other chunk as it was, so a game's
// 4096 × 4096 atlas with a few letters added keeps its size and its other pixels exactly.
import zlib from "node:zlib";
import { crc32 } from "../package/zip.mjs";

const SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
const MAX_PIXELS = 1 << 28;                                        // 16384 × 16384: more than any game's texture

/** The Paeth predictor of the PNG specification. */
function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** A PNG file → { width, height, channels, data (rows of 8-bit samples), filters (each row's), before, after (the other
 *  chunks, in their places) }. Throws on what it doesn't read. */
export function readPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIGN)) throw new Error("not a PNG");
  let head = null, pos = 8;
  const idat = [], before = [], after = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("latin1", pos + 4, pos + 8), end = pos + 12 + len;
    if (end > buf.length) throw new Error("a PNG cut short");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (crc32(buf.subarray(pos + 4, pos + 8 + len)) !== buf.readUInt32BE(pos + 8 + len)) throw new Error(`a damaged PNG (${type})`);
    if (type === "IHDR") head = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    else (idat.length ? after : before).push({ type, data });
    pos = end;
  }
  if (!head || head.length < 13 || !idat.length) throw new Error("a PNG without its picture");
  const width = head.readUInt32BE(0), height = head.readUInt32BE(4), [bits, color, , , interlace] = head.subarray(8, 13), channels = CHANNELS[color];
  if (bits !== 8 || !channels || interlace) throw new Error(`a PNG of a kind LocaForge doesn't read (${bits} bits, colour type ${color}${interlace ? ", interlaced" : ""})`);
  if (!width || !height || width * height > MAX_PIXELS) throw new Error(`a PNG of ${width} × ${height}`);
  const row = width * channels, raw = zlib.inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat), { maxOutputLength: (row + 1) * height });
  if (raw.length !== (row + 1) * height) throw new Error("a PNG cut short");
  const data = Buffer.allocUnsafe(row * height), filters = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    const from = y * (row + 1), to = y * row, up = to - row, f = filters[y] = raw[from];
    if (f > 4) throw new Error("a damaged PNG (a row's filter)");
    if (f === 0) { raw.copy(data, to, from + 1, from + 1 + row); continue; }
    for (let i = 0; i < row; i++) {
      const a = i >= channels ? data[to + i - channels] : 0, b = y ? data[up + i] : 0;
      const add = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, y && i >= channels ? data[up + i - channels] : 0);
      data[to + i] = raw[from + 1 + i] + add;
    }
  }
  return { width, height, channels, data, filters, before, after };
}

const chunk = (type, data) => {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, "latin1"); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

/** The picture `readPng` gave (or { width, height, channels, data } made here) → the PNG file. */
export function writePng({ width, height, channels, data, filters = new Uint8Array(height), before = [], after = [] }) {
  const row = width * channels, raw = Buffer.allocUnsafe((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const to = y * (row + 1), from = y * row, up = from - row, f = raw[to] = filters[y];
    if (f === 0) { data.copy(raw, to + 1, from, from + row); continue; }
    for (let i = 0; i < row; i++) {
      const a = i >= channels ? data[from + i - channels] : 0, b = y ? data[up + i] : 0;
      const sub = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, y && i >= channels ? data[up + i - channels] : 0);
      raw[to + 1 + i] = data[from + i] - sub;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4);
  head[8] = 8; head[9] = Number(Object.keys(CHANNELS).find((k) => CHANNELS[k] === channels));
  const other = (list) => list.map((c) => chunk(c.type, c.data));
  return Buffer.concat([SIGN, chunk("IHDR", head), ...other(before), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), ...other(after), chunk("IEND", Buffer.alloc(0))]);
}
