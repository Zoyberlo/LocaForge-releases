// A minimal ZIP writer and reader, no dependencies: deflate (zlib) or stored, UTF-8 names (general-purpose flag bit 11 —
// Explorer, 7-Zip and LBK's extractor read Cyrillic names right), CRC-32. No ZIP64: a translation package is megabytes,
// so an entry or an archive over 4 GB is refused. The reader is for tests and for checking what was written.
import fs from "node:fs";
import zlib from "node:zlib";

const LIMIT = 0xffffffff;
let table;
export function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;                 // Node ≥ 20.15
  table ||= Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

/** Write `entries` ([{ name, data: Buffer }], names with "/") to `file`. Returns the archive size. */
export function writeZip(file, entries, opts) {
  const b = zipBuffer(entries, opts);
  fs.writeFileSync(file, b);
  return b.length;
}

/** The zip of `entries` in memory (an .xlsx is one — src/exchange/xlsx.mjs). */
export function zipBuffer(entries, { mtime = new Date() } = {}) {
  const parts = [], central = [];
  let pos = 0;
  const push = (b) => { parts.push(b); pos += b.length; };
  const { time, date } = dosTime(mtime);
  for (const e of entries) {
    const name = Buffer.from(String(e.name).replace(/\\/g, "/"), "utf8");
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    if (data.length >= LIMIT) throw new Error(`too big for a zip without ZIP64: ${e.name}`);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const deflate = packed.length < data.length;
    const body = deflate ? packed : data;
    const crc = crc32(data), offset = pos;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(deflate ? 8 : 0, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
    push(h); push(name); push(body);
    central.push({ name, crc, csize: body.length, usize: data.length, deflate, offset });
  }
  const cdStart = pos;
  for (const c of central) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8);
    h.writeUInt16LE(c.deflate ? 8 : 0, 10); h.writeUInt16LE(time, 12); h.writeUInt16LE(date, 14); h.writeUInt32LE(c.crc, 16);
    h.writeUInt32LE(c.csize, 20); h.writeUInt32LE(c.usize, 24); h.writeUInt16LE(c.name.length, 28);
    h.writeUInt32LE(c.offset, 42);
    push(h); push(c.name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(pos - cdStart, 12); end.writeUInt32LE(cdStart, 16);
  push(end);
  if (pos >= LIMIT || central.length > 0xffff) throw new Error("the package is too big for a zip without ZIP64");
  return Buffer.concat(parts, pos);
}

/** Read a zip (a path or a Buffer) written by writeZip or any plain zip → [{ name, data }]; every entry's CRC and size are
 *  checked. An entry inflates to at most the size the central directory gives it — a deflate stream that would grow past
 *  it (a zip bomb) is cut off there and refused. `maxFiles` / `maxBytes` (a zip from someone else: a .lfplugin,
 *  src/plugins/pack.mjs) are checked against the central directory BEFORE anything is inflated; over one → an Error with
 *  `code: "ZIP_LIMIT"`, `what: "files" | "bytes"`, `n`. A folder entry ("…/") is not a file. A name's "\" is a "/":
 *  Windows PowerShell 5.1's Compress-Archive (.NET Framework) writes its folders so, against the zip spec, and 7-Zip and
 *  Explorer read them as folders — a .lfplugin zipped with it was refused as "a file outside its folder" (DEF-43).
 *  `only(name)` = the entries to read (a game's .jar holds thousands); without it, all. */
export function readZip(file, { maxFiles = Infinity, maxBytes = Infinity, only = null } = {}) {
  const b = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("not a zip");
  const n = b.readUInt16LE(e + 10);
  let p = b.readUInt32LE(e + 16);
  const list = [];
  for (let i = 0; i < n; i++) {                                         // the central directory first: nothing inflated yet
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory");
    const nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32);
    list.push({ name: b.toString("utf8", p + 46, p + 46 + nlen).replace(/\\/g, "/"), method: b.readUInt16LE(p + 10), crc: b.readUInt32LE(p + 16),
      csize: b.readUInt32LE(p + 20), usize: b.readUInt32LE(p + 24), off: b.readUInt32LE(p + 42) });
    p += 46 + nlen + xlen + clen;
  }
  const over = (what, num, max) => Object.assign(new Error(`the zip ${what === "files" ? `holds ${num} files` : `unpacks to ${num} bytes`} (at most ${max})`),
    { code: "ZIP_LIMIT", what, n: num });
  const files = list.filter((x) => !x.name.endsWith("/")).length;
  if (files > maxFiles) throw over("files", files, maxFiles);
  const total = list.reduce((s, x) => s + x.usize, 0);
  if (total > maxBytes) throw over("bytes", total, maxBytes);
  return (only ? list.filter((x) => only(x.name)) : list).map(({ name, method, crc, csize, usize, off }) => {
    const lstart = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28);
    const raw = b.subarray(lstart, lstart + csize);
    let data;
    try { data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) }) : Buffer.from(raw); }
    catch (err) { throw err?.code === "ERR_BUFFER_TOO_LARGE" ? new Error(`bigger than the zip says: ${name}`) : err; }
    if (crc32(data) !== crc) throw new Error(`CRC mismatch: ${name}`);
    if (data.length !== usize) throw new Error(`not the size the zip says: ${name}`);
    return { name, data };
  });
}
