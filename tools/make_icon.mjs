// Generate LocaForge app icons (no deps): a dark rounded square with a yellow ring + dot ("locale" mark).
// Writes a multi-size icon.ico + PNGs into gui/src-tauri/icons/. Run: node tools/make_icon.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "gui", "src-tauri", "icons");
fs.mkdirSync(OUT, { recursive: true });

// ---- CRC32 (for PNG chunks) ----
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

// ---- draw one RGBA image ----
function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const c = size / 2, r = size * 0.20;            // corner radius
  const bg = [0x23, 0x27, 0x2e], ring = [0xff, 0xd1, 0x66], dot = [0x6a, 0xd2, 0x8a];
  const set = (x, y, col, a) => { const i = (y * size + x) * 4; px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = a; };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // rounded-square mask
    const qx = Math.max(r - x, x - (size - r), 0), qy = Math.max(r - y, y - (size - r), 0);
    if (qx > 0 && qy > 0 && Math.hypot(qx, qy) > r) { set(x, y, bg, 0); continue; }
    const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
    if (d > size * 0.34 && d < size * 0.40) set(x, y, ring, 255);        // yellow ring
    else if (d < size * 0.16) set(x, y, dot, 255);                       // green centre dot
    else set(x, y, bg, 255);                                             // dark field
  }
  return px;
}

function png(size) {
  const raw = render(size);
  const stride = size * 4;
  const lines = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) { lines[y * (stride + 1)] = 0; raw.copy(lines, y * (stride + 1) + 1, y * stride, y * stride + stride); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;  // 8-bit RGBA
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(lines, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// ---- pack PNGs into a single .ico ----
function ico(sizes) {
  const imgs = sizes.map((s) => ({ s, buf: png(s) }));
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(imgs.length, 4);
  let offset = 6 + imgs.length * 16;
  const dir = [], data = [];
  for (const { s, buf } of imgs) {
    const e = Buffer.alloc(16);
    e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(buf.length, 8); e.writeUInt32LE(offset, 12);
    dir.push(e); data.push(buf); offset += buf.length;
  }
  return Buffer.concat([head, ...dir, ...data]);
}

fs.writeFileSync(path.join(OUT, "icon.ico"), ico([16, 32, 48, 64, 128, 256]));
for (const s of [32, 128, 256]) fs.writeFileSync(path.join(OUT, `${s}x${s}.png`), png(s));
fs.writeFileSync(path.join(OUT, "icon.png"), png(512));
fs.writeFileSync(path.join(OUT, "128x128@2x.png"), png(256));
console.log("icons written to", OUT);
