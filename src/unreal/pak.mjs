// Unreal `.pak` reader/writer (zero-dep; handles uncompressed + Zlib entries — NOT Oodle). Enough to
// pull `.locres` out of classic UE4 paks (the flat index: pak v≤9, UE ≤ 4.25) and to build a `_P` patch pak with a
// translated `.locres`. Format per UE FPakFile/FPakInfo. An AES-encrypted index / entry is read when the game's key is
// given (AES-256-ECB, 16-byte aligned). Oodle-compressed entries and the v10+ index (PathHashIndex) are pakextract.mjs's.
import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";

const PAK_MAGIC = 0x5a6f12e1;
const sha1 = (b) => crypto.createHash("sha1").update(b).digest();
const align16 = (n) => Math.ceil(n / 16) * 16;

/** The AES key as 32 bytes: a Buffer, or hex with or without 0x (as the store keeps it) → Buffer | null. */
export function aesKey(key) {
  if (!key) return null;
  if (Buffer.isBuffer(key)) return key.length === 32 ? key : null;
  const hex = String(key).trim().replace(/^0x/i, "");
  return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, "hex") : null;
}
/** AES-256-ECB decryption of the whole 16-byte blocks of `buf` (a short read keeps its whole blocks). */
export function decryptAes(buf, key) {
  const d = crypto.createDecipheriv("aes-256-ecb", key, null); d.setAutoPadding(false);
  return Buffer.concat([d.update(buf.subarray(0, buf.length - (buf.length % 16))), d.final()]);
}

/** A record's path as the engine sees it ("/Project/Content/…"): the pak's mount point with its leading `../../../`
 *  taken off, joined to the record's path. UnrealPak mounts a pak at the common root of its files, so a chunk holding
 *  only game content is mounted deeper (Far Far West's font pak: `../../../FarFarWest/Content/Materials/Fonts/`; Styx's
 *  and Witchfire's chunks) and its records are relative to that. A mount of `/` (empty v12 chunks) is the root. */
export function enginePath(mount, recPath) {
  let m = String(mount || "").replace(/\\/g, "/").replace(/^(\.\.\/)+/, "").replace(/^\/+/, "");
  if (m && !m.endsWith("/")) m += "/";
  return "/" + m + String(recPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

class R {
  constructor(buf, p = 0) { this.b = buf; this.p = p; }
  u8() { return this.b[this.p++]; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i64() { const v = Number(this.b.readBigInt64LE(this.p)); this.p += 8; return v; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str() {
    const len = this.i32();
    if (len === 0) return "";
    if (len > 0) { const s = this.b.toString("utf8", this.p, this.p + len - 1); this.p += len; return s; }
    const u = -len; const s = this.b.toString("utf16le", this.p, this.p + (u - 1) * 2); this.p += u * 2; return s;
  }
}

/** Parse the pak footer (FPakInfo) → { version, indexOffset, indexSize, encryptedIndex, frozenIndex, methods, methodU8 }.
 *  What follows the magic tells the layouts apart (UE's FPakInfo::GetSerializedSize): v≤7 nothing (the magic sits 44
 *  bytes from the end), v8+ the compression method names, 32 bytes each, v9 a bIndexIsFrozen byte before them. Pak v8
 *  has two layouts: UE 4.22 ("8A": 4 names, magic 172 bytes from the end — and its FPakEntry keeps the compression
 *  method in a uint8) and 4.23-4.24 ("8B": 5 names, 204 bytes, a uint32), repak's V8A / V8B. 8A is taken from repak /
 *  CUE4Parse, not measured on a real 4.22 file (none installed); any other v8 footer reads as 8B, as before. */
export function readFooter(buf) {
  const size = buf.length;
  const tailLen = Math.min(256, size);
  const tail = buf.subarray(size - tailLen);
  let mp = -1;
  for (let i = tail.length - 4; i >= 0; i--) { if (tail.readUInt32LE(i) === PAK_MAGIC) { mp = i; break; } }
  if (mp < 0) throw new Error("not a pak (magic not found)");
  const version = tail.readInt32LE(mp + 4);
  const indexOffset = Number(tail.readBigInt64LE(mp + 8));
  const indexSize = Number(tail.readBigInt64LE(mp + 16));
  const encryptedIndex = version >= 4 ? (mp >= 1 ? tail[mp - 1] : 0) : 0;
  const frozenIndex = version === 9 && mp + 44 < tail.length ? tail[mp + 44] : 0;
  const methods = [];
  const namesAt = mp + 44 + (version === 9 ? 1 : 0);
  for (let i = 0; version >= 8 && i < 5; i++) {
    const off = namesAt + i * 32;
    if (off + 32 > tail.length) break;
    const name = tail.subarray(off, off + 32).toString("latin1").replace(/\0.*$/s, "").trim();
    if (name) methods.push(name);
  }
  const methodU8 = version === 8 && tail.length - mp === 172;
  return { version, indexOffset, indexSize, encryptedIndex, frozenIndex, methods, methodU8 };
}

// FPakEntry (the flat index's layout, pak version ≤ 9: the method an int32 index/enum — a uint8 in UE 4.22's v8, "8A").
// A compressed entry's block offsets are relative to the entry from pak version 5 on (UE's RelativeChunkOffsets);
// before it they are absolute in the file (Styx: Shards of Darkness, v3 — DEF-06). They are made relative here, so the
// rest of the code reads one layout. Flags: bit 0 = the payload is AES-encrypted, bit 1 = a delete record.
// The codec: v8+ names its methods in the footer (index 1 = the first name); before v8 the field is UE's legacy flags
// (1 Zlib, 2 Gzip, 4 Custom = Oodle — the bias bits 0x10 / 0x20 ignored, as UE masks them).
function codecOf(method, version, methods = []) {
  if (method === 0) return "";
  if (version < 8) return method & 1 ? "Zlib" : method & 2 ? "Gzip" : method & 4 ? "Oodle" : "";
  return methods[method - 1] || (method === 1 ? "Zlib" : "");
}
function readEntry(r, version, methodU8 = false, methods = []) {
  const offset = r.i64(), size = r.i64(), uncompressed = r.i64();
  const method = methodU8 ? r.u8() : r.i32();   // 0 = none; else the codec, `codecOf`
  const hash = r.bytes(20);
  let blocks = [];
  if (method !== 0) { const n = r.i32(); for (let i = 0; i < n; i++) blocks.push({ start: r.i64(), end: r.i64() }); }
  if (version < 5) blocks = blocks.map((b) => ({ start: b.start - offset, end: b.end - offset }));
  const flags = r.u8();
  const blockSize = r.u32();
  return { offset, size, uncompressed, method, codec: codecOf(method, version, methods), hash, blocks, flags, encrypted: flags & 1, blockSize, methodBytes: methodU8 ? 1 : 4 };
}
// Size (bytes) of an FPakEntry header as stored at the data offset — to skip to the payload. The header is never
// encrypted; the payload after it is.
function entryHeaderSize(e) { return 8 + 8 + 8 + (e.methodBytes || 4) + 20 + (e.method !== 0 ? 4 + e.blocks.length * 16 : 0) + 1 + 4; }

/** A flat index (decrypted) → { version, mountPoint, records }. Throws on a misparse (a wrong key reads as garbage). */
function parseFlatIndex(idx, f) {
  const r = new R(idx, 0);
  const mountPoint = r.str();
  const count = r.i32();
  if (count < 0 || count * 54 > idx.length) throw new Error("not a flat pak index (entry count " + count + ")");
  const records = [];
  // flags bit 1 = a delete record (a patch pak removing a file of a lower one): no file to read — offered as one, a
  // patch's delete record of a .locres would have been read as text (inventory 23)
  for (let i = 0; i < count; i++) { const path = r.str(); const entry = readEntry(r, f.version, f.methodU8, f.methods); if (!(entry.flags & 2)) records.push({ path, entry }); }
  return { version: f.version, mountPoint, records };
}

/** Read a classic (flat-index, version ≤ 9) pak held in memory → { version, mountPoint, records:[{path,entry}] }.
 *  `key` (hex or 32 bytes) opens an AES-encrypted index. */
export function readPakFlat(buf, key = null) {
  const f = readFooter(buf);
  if (f.version >= 10) throw new Error(`pak v${f.version} has no flat index (PathHashIndex)`);
  if (f.frozenIndex) throw new Error("a frozen pak index (v9) is not supported");
  let idx = buf.subarray(f.indexOffset, f.indexOffset + f.indexSize);
  if (f.encryptedIndex) {
    const k = aesKey(key);
    if (!k) throw new Error("index is AES-encrypted (need the game's key)");
    idx = decryptAes(idx, k);
  }
  return parseFlatIndex(idx, f);
}

/** Read ONLY a pak's footer + index (via a file handle — never loads the multi-GB payload) → the record
 *  list with full inline FPakEntry data. For scanning many big paks to find which one holds the `.locres`.
 *  Returns { version, mountPoint, records:[{path, entry}] }; { encrypted:true, records:[] } for an AES-encrypted index
 *  it can't open (no `key`, or `badKey: true` — the key given doesn't decrypt it); no records for a v10+ pak (another
 *  index: pakextract.mjs reads it) or a frozen v9 index (`frozen: true`, UE 4.25's experiment — refused). */
export function readPakFlatLite(pakPath, key = null) {
  let fd; try { fd = fs.openSync(pakPath, "r"); } catch { return { records: [] }; }
  try {
    const size = fs.fstatSync(fd).size;
    const tlen = Math.min(256, size);
    const tail = Buffer.alloc(tlen); fs.readSync(fd, tail, 0, tlen, size - tlen);
    const f = readFooter(tail);                          // indexOffset/indexSize are absolute file offsets
    if (f.version >= 10) return { version: f.version, records: [] };
    if (f.frozenIndex) return { version: f.version, frozen: true, records: [] };
    const k = f.encryptedIndex ? aesKey(key) : null;
    if (f.encryptedIndex && !k) return { version: f.version, encrypted: true, records: [] };
    if (f.indexSize <= 0 || f.indexOffset < 0 || f.indexOffset + f.indexSize > size) return { version: f.version, records: [] };
    let idx = Buffer.alloc(f.indexSize); fs.readSync(fd, idx, 0, f.indexSize, f.indexOffset);
    if (k) idx = decryptAes(idx, k);
    try { return parseFlatIndex(idx, f); }
    catch { return k ? { version: f.version, encrypted: true, badKey: true, records: [] } : { version: f.version, records: [] }; }
  } catch { return { records: [] }; } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

/** Extract one record's bytes (uncompressed, Zlib or Gzip) from the pak in `buf`. An encrypted entry needs `key` (its
 *  payload — each block apart — is padded to 16 bytes). Throws on another codec (Oodle, LZ4), or an encrypted entry
 *  without the key. */
export function extractRecord(buf, record, key = null) {
  const e = record.entry;
  const k = e.encrypted ? aesKey(key) : null;
  if (e.encrypted && !k) throw new Error("entry is encrypted (need the game's key)");
  const piece = (from, len) => (k ? decryptAes(buf.subarray(from, from + align16(len)), k).subarray(0, len) : buf.subarray(from, from + len));
  const dataStart = e.offset + entryHeaderSize(e);
  if (e.method === 0) return Buffer.from(piece(dataStart, e.uncompressed));
  const codec = e.codec ?? (e.method === 1 ? "Zlib" : "");
  if (/^(zlib|gzip)$/i.test(codec)) {      // block-compressed
    const out = [];
    const unpack = /^zlib$/i.test(codec) ? zlib.inflateSync : zlib.gunzipSync;
    // block offsets are relative to the entry start (readEntry makes a pre-v5 pak's absolute ones so)
    for (const b of e.blocks) out.push(unpack(piece(e.offset + b.start, b.end - b.start)));
    return Buffer.concat(out);
  }
  throw new Error(`unsupported compression ${codec || "method " + e.method}` + (!codec || /oodle/i.test(codec) ? " (Oodle? needs an external tool)" : ""));
}

/** extractRecord without loading the pak: reads only the entry's own bytes (classic paks run to several GB; Node
 *  refuses to read a file over 2 GiB whole). */
export function readRecordFile(pakPath, record, key = null) {
  const e = record.entry;
  const pad = (n) => (e.encrypted ? align16(n) : n);
  const head = entryHeaderSize(e);
  const end = e.method === 0 ? head + pad(e.uncompressed) : Math.max(head + e.size, ...e.blocks.map((b) => b.start + pad(b.end - b.start)));
  const fd = fs.openSync(pakPath, "r");
  try {
    const buf = Buffer.alloc(end);
    fs.readSync(fd, buf, 0, end, e.offset);
    return extractRecord(buf, { ...record, entry: { ...e, offset: 0 } }, key);
  } finally { fs.closeSync(fd); }
}

// ── writer ── build a classic (version 3, flat-index, UNCOMPRESSED) `.pak` for a `_P` patch. Files are
// stored uncompressed (loc data is small); mount point defaults to the standard chunk mount.
function fstr(s) {                                    // FString: ASCII (len+null) or UTF-16 for non-ASCII
  if (/^[\x00-\x7F]*$/.test(s)) { const body = Buffer.from(s, "latin1"); const h = Buffer.alloc(4); h.writeInt32LE(body.length + 1); return Buffer.concat([h, body, Buffer.from([0])]); }
  const body = Buffer.from(s, "utf16le"); const h = Buffer.alloc(4); h.writeInt32LE(-(s.length + 1)); return Buffer.concat([h, body, Buffer.from([0, 0])]);
}
function entryBuf(offset, size, hash) {              // FPakEntry v3, uncompressed (53 bytes)
  const b = Buffer.alloc(53);
  b.writeBigInt64LE(BigInt(offset), 0); b.writeBigInt64LE(BigInt(size), 8); b.writeBigInt64LE(BigInt(size), 16);
  b.writeInt32LE(0, 24); hash.copy(b, 28); b.writeUInt8(0, 48); b.writeUInt32LE(0, 49);
  return b;
}
export function writePak(files, { mountPoint = "../../../", version = 3 } = {}) {
  const parts = []; let pos = 0;
  const push = (b) => { parts.push(b); pos += b.length; };
  const records = [];
  for (const f of files) {
    const data = f.data, h = sha1(data), headerPos = pos;
    push(entryBuf(0, data.length, h));               // data-section header (Offset field = 0, as UE writes)
    push(data);
    records.push({ path: f.path, offset: headerPos, size: data.length, hash: h });
  }
  const indexOffset = pos;
  const idx = [fstr(mountPoint), (() => { const b = Buffer.alloc(4); b.writeInt32LE(records.length); return b; })()];
  for (const r of records) { idx.push(fstr(r.path)); idx.push(entryBuf(r.offset, r.size, r.hash)); }
  const indexBuf = Buffer.concat(idx);
  push(indexBuf);
  const footer = Buffer.alloc(44);
  footer.writeUInt32LE(PAK_MAGIC, 0); footer.writeInt32LE(version, 4);
  footer.writeBigInt64LE(BigInt(indexOffset), 8); footer.writeBigInt64LE(BigInt(indexBuf.length), 16);
  sha1(indexBuf).copy(footer, 24);
  push(footer);
  return Buffer.concat(parts, pos);
}
