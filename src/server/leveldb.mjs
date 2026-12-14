// Read-only reader for a Chromium "Local Storage" LevelDB directory (Edge/Chrome/WebView2 profiles).
// Used ONCE, to migrate the app's own UI preferences out of its own browser profiles (see prefs.mjs) — the
// page's localStorage is per origin, and the origin changes with the server port. Zero-dep; supports the
// write-ahead log (*.log), sorted tables (*.ldb / *.sst) and Snappy-compressed blocks. Never throws:
// unreadable/locked/corrupt files are skipped.
//
// Chromium key layout: "_" + origin + "\x00" + encodedKey → encodedValue, where an encoded string starts
// with 0x00 (UTF-16LE) or 0x01 (Latin-1). Other keys ("VERSION", "META:…") are ignored.
import fs from "node:fs";
import path from "node:path";

const BLOCK = 32768;                       // log block size
const TABLE_MAGIC = 0xdb4775248b80fb57n;   // sorted-table footer magic

function varint(b, p) {
  let r = 0, shift = 0, x;
  do { x = b[p++]; r += (x & 0x7f) * 2 ** shift; shift += 7; } while (x & 0x80 && p < b.length);
  return [r, p];
}

/** Snappy (raw, no framing) decompression — as used for LevelDB table blocks. */
export function snappyDecompress(src) {
  let [n, p] = varint(src, 0);
  const out = Buffer.alloc(n);
  let o = 0;
  while (p < src.length) {
    const tag = src[p++];
    const kind = tag & 3;
    if (kind === 0) {                                          // literal
      let len = tag >> 2;
      if (len >= 60) { const extra = len - 59; len = 0; for (let i = 0; i < extra; i++) len |= src[p++] << (8 * i); }
      len += 1;
      src.copy(out, o, p, p + len); o += len; p += len;
      continue;
    }
    let len, off;
    if (kind === 1) { len = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[p++]; }
    else if (kind === 2) { len = (tag >> 2) + 1; off = src.readUInt16LE(p); p += 2; }
    else { len = (tag >> 2) + 1; off = src.readUInt32LE(p); p += 4; }
    if (!off || off > o) throw new Error("snappy: bad copy offset");
    for (let i = 0; i < len; i++, o++) out[o] = out[o - off];  // byte-wise: copies may overlap
  }
  return out.subarray(0, o);
}

/** Decode a Chromium localStorage string (0x00 → UTF-16LE, 0x01 → Latin-1). */
function decodeStr(buf) {
  if (!buf.length) return "";
  return buf[0] === 0 ? buf.subarray(1).toString("utf16le") : buf.subarray(1).toString("latin1");
}

/** "_<origin>\0<key>" → { origin, key } — or null for non-localStorage keys. */
function splitKey(userKey) {
  if (userKey[0] !== 0x5f) return null;                        // "_"
  const z = userKey.indexOf(0, 1);
  if (z < 0) return null;
  return { origin: userKey.subarray(1, z).toString("latin1"), key: decodeStr(userKey.subarray(z + 1)) };
}

/** Write-ahead log → [{ userKey, value|null, seq }] in write order (value null = deletion). */
export function parseLog(b) {
  const records = [];
  let parts = null;
  for (let blk = 0; blk < b.length; blk += BLOCK) {
    const end = Math.min(blk + BLOCK, b.length);
    let p = blk;
    while (p + 7 <= end) {
      const len = b.readUInt16LE(p + 4), type = b[p + 6];
      if (type === 0 && len === 0) break;                      // zero-filled block tail
      const data = b.subarray(p + 7, p + 7 + len);
      p += 7 + len;
      if (type === 1) records.push(data);                      // FULL
      else if (type === 2) parts = [data];                     // FIRST
      else if (type === 3 && parts) parts.push(data);          // MIDDLE
      else if (type === 4 && parts) { parts.push(data); records.push(Buffer.concat(parts)); parts = null; }  // LAST
    }
  }
  const out = [];
  for (const r of records) {                                   // each record = one WriteBatch
    if (r.length < 12) continue;
    const seq0 = Number(r.readBigUInt64LE(0)), count = r.readUInt32LE(8);
    let p = 12;
    for (let i = 0; i < count && p < r.length; i++) {
      const tag = r[p++];
      let kl, vl;
      [kl, p] = varint(r, p);
      const userKey = r.subarray(p, p + kl); p += kl;
      let value = null;
      if (tag === 1) { [vl, p] = varint(r, p); value = r.subarray(p, p + vl); p += vl; }
      out.push({ userKey, value, seq: seq0 + i });
    }
  }
  return out;
}

function readBlock(file, offset, size) {
  const raw = file.subarray(offset, offset + size);
  const type = file[offset + size];                            // trailer: 1 byte type + 4 byte crc
  if (type === 0) return raw;
  if (type === 1) return snappyDecompress(raw);
  return null;                                                 // unknown compression → skip the block
}

function blockEntries(block) {
  const restarts = block.readUInt32LE(block.length - 4);
  const limit = block.length - 4 * (restarts + 1);
  const out = [];
  let p = 0, key = Buffer.alloc(0);
  while (p < limit) {
    let shared, nonShared, vlen;
    [shared, p] = varint(block, p);
    [nonShared, p] = varint(block, p);
    [vlen, p] = varint(block, p);
    key = Buffer.concat([key.subarray(0, shared), block.subarray(p, p + nonShared)]); p += nonShared;
    out.push({ key, value: block.subarray(p, p + vlen) }); p += vlen;
  }
  return out;
}

/** Sorted table → [{ userKey, value|null, seq }]. */
export function parseTable(file) {
  if (file.length < 48) return [];
  const footer = file.subarray(file.length - 48);
  if (footer.readBigUInt64LE(40) !== TABLE_MAGIC) return [];
  let p = 0, idxOff, idxSize;
  [, p] = varint(footer, p); [, p] = varint(footer, p);        // metaindex handle (unused)
  [idxOff, p] = varint(footer, p); [idxSize] = varint(footer, p);
  const index = readBlock(file, idxOff, idxSize);
  if (!index) return [];
  const out = [];
  for (const { value: handle } of blockEntries(index)) {
    const [off, q] = varint(handle, 0);
    const [size] = varint(handle, q);
    const data = readBlock(file, off, size);
    if (!data) continue;
    for (const { key, value } of blockEntries(data)) {
      if (key.length < 8) continue;
      const trailer = key.readBigUInt64LE(key.length - 8);   // (seq << 8) | type
      out.push({ userKey: key.subarray(0, key.length - 8), value: (trailer & 0xffn) === 1n ? value : null, seq: Number(trailer >> 8n) });
    }
  }
  return out;
}

/**
 * Current localStorage contents of one LevelDB dir → [{ origin, key, value, seq }] (deleted keys removed).
 * `seq` orders writes within this dir. Also returns the dir's newest file time, to compare dirs.
 */
export function readLocalStorage(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return { entries: [], mtime: 0 }; }
  const all = [];
  let mtime = 0;
  for (const n of names) {
    const isLog = /\.log$/i.test(n) && n !== "LOG";
    const isTable = /\.(ldb|sst)$/i.test(n);
    if (!isLog && !isTable) continue;
    try {
      const full = path.join(dir, n);
      mtime = Math.max(mtime, fs.statSync(full).mtimeMs);
      const buf = fs.readFileSync(full);
      all.push(...(isLog ? parseLog(buf) : parseTable(buf)));
    } catch { /* locked by a running browser, or corrupt — skip this file */ }
  }
  const latest = new Map();                                    // userKey → newest version
  for (const e of all) {
    const k = e.userKey.toString("latin1");
    const prev = latest.get(k);
    if (!prev || e.seq >= prev.seq) latest.set(k, e);
  }
  const entries = [];
  for (const e of latest.values()) {
    if (!e.value) continue;
    const id = splitKey(e.userKey);
    if (id) entries.push({ ...id, value: decodeStr(e.value), seq: e.seq });
  }
  return { entries, mtime };
}
