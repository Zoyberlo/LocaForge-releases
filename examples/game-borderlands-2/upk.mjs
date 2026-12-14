// Unreal Engine 3 packages as Borderlands 2 cooks them (file version 832, licensee 46) — read-only, for the English text
// the game keeps only inside them (weapon and item names, some missions). A package is either fully compressed (one LZO
// chunk from byte 0; Startup.upk, WillowGame.upk …) or keeps its summary plain and its tables and objects in LZO chunks
// (the maps); either way it is read as one uncompressed address space, and a chunk is read from the disk and
// decompressed only when something in it is needed (the folder holds 4 GB). An object's data is a NetIndex and then
// tagged properties (name, type, size, array index, value) up to "None".
import fs from "node:fs";
import { lzo1xDecompress } from "./lzo.mjs";

const TAG = 0x9e2a83c1;

function readAt(fd, off, len) { const b = Buffer.allocUnsafe(len); const n = fs.readSync(fd, b, 0, len, off); return n === len ? b : b.subarray(0, n); }

/** Decompress one compressed chunk whose header starts at `at` in the file. */
function chunkAt(fd, at) {
  const h = readAt(fd, at, 16);
  if (h.readUInt32LE(0) !== TAG) throw new Error(`upk: no compressed chunk at ${at}`);
  const block = h.readInt32LE(4), csize = h.readInt32LE(8), usize = h.readInt32LE(12);
  const n = Math.ceil(usize / block);
  const sizes = readAt(fd, at + 16, n * 8), comp = readAt(fd, at + 16 + n * 8, csize), data = Buffer.allocUnsafe(usize);
  let p = 0, o = 0;
  for (let i = 0; i < n; i++) {
    const c = sizes.readInt32LE(i * 8), u = sizes.readInt32LE(i * 8 + 4);
    lzo1xDecompress(comp.subarray(p, p + c), u).copy(data, o);
    p += c; o += u;
  }
  return data;
}

/** The plain summary at the start of a package: its tables' places and its compressed chunks. */
function summary(b) {
  let p = 8;
  const i32 = () => { const v = b.readInt32LE(p); p += 4; return v; };
  i32();                                                          // TotalHeaderSize
  const n = i32(); p += n > 0 ? n : -n * 2;                       // FolderName
  p += 4;                                                         // PackageFlags
  const s = { nameCount: i32(), nameOffset: i32(), exportCount: i32(), exportOffset: i32(), importCount: i32(), importOffset: i32(), dependsOffset: i32() };
  i32(); i32(); i32(); i32();                                     // import/export guids, thumbnails
  p += 16;                                                        // Guid
  const gens = i32(); p += gens * 12;
  i32(); i32(); i32();                                            // engine and cooker versions, CompressionFlags
  const nch = i32();
  s.chunks = [];
  for (let i = 0; i < nch; i++) s.chunks.push({ uOff: i32(), uSize: i32(), cOff: i32(), cSize: i32() });
  return s;
}

/**
 * Open a package → { file, names, imports, exports: [{ cls, outer, arch, name, size, off }], pathOf(i), classOf(i),
 * bytes(off, len), close() }. The file stays open until close().
 */
export function openPackage(file) {
  const fd = fs.openSync(file, "r");
  try {
    const top = readAt(fd, 0, 16 * 1024);
    let view, s;
    if (top.readUInt32LE(0) === TAG && top.readInt32LE(4) === 0x20000) {
      const all = chunkAt(fd, 0);                                 // fully compressed: one chunk, the whole package
      s = summary(all);
      view = (off, len) => all.subarray(off, off + len);
    } else {
      s = summary(top);
      if (!s.chunks.length) view = (off, len) => readAt(fd, off, len);
      else {
        const cache = new Map();
        const data = (c) => { let d = cache.get(c); if (!d) { d = chunkAt(fd, c.cOff); cache.set(c, d); } return d; };
        const find = (o) => s.chunks.find((x) => o >= x.uOff && o < x.uOff + x.uSize);
        view = (off, len) => {
          if (off + len <= s.chunks[0].uOff) return readAt(fd, off, len);   // the plain summary
          const parts = [];
          for (let o = off, left = len; left > 0;) {
            const k = find(o);
            if (!k) throw new Error(`upk: offset ${o} is in no chunk of ${file}`);
            const take = Math.min(left, k.uOff + k.uSize - o);
            parts.push(data(k).subarray(o - k.uOff, o - k.uOff + take));
            o += take; left -= take;
          }
          return parts.length === 1 ? parts[0] : Buffer.concat(parts);
        };
      }
    }
    return { ...tables(file, s, view), close: () => { try { fs.closeSync(fd); } catch { /* closed */ } } };
  } catch (e) { fs.closeSync(fd); throw e; }
}

function tables(file, s, view) {
  const tab = view(s.nameOffset, s.dependsOffset - s.nameOffset);  // names, imports, exports (the depends table follows)
  const base = s.nameOffset;
  let q = 0;
  const i32 = () => { const v = tab.readInt32LE(q); q += 4; return v; };
  const fstr = () => { const n = i32(); if (n === 0) return ""; if (n > 0) { const x = tab.toString("latin1", q, q + n - 1); q += n; return x; } const x = tab.toString("utf16le", q, q + (-n - 1) * 2); q += -n * 2; return x; };
  const names = [];
  q = s.nameOffset - base;
  for (let i = 0; i < s.nameCount; i++) { names.push(fstr()); q += 8; }
  const fname = () => { const i = i32(), n = i32(); return names[i] + (n ? `_${n - 1}` : ""); };
  const imports = [];
  q = s.importOffset - base;
  for (let i = 0; i < s.importCount; i++) { const pkg = fname(), cls = fname(), outer = i32(), name = fname(); imports.push({ pkg, cls, outer, name }); }
  const exports = [];
  q = s.exportOffset - base;
  for (let i = 0; i < s.exportCount; i++) {
    const cls = i32(); i32(); const outer = i32(); const name = fname(); const arch = i32(); q += 8;
    const size = i32(), off = i32(); q += 4; const nn = i32(); q += nn * 4 + 16 + 4;
    exports.push({ cls, outer, arch, name, size, off });
  }
  const ref = (r) => (r > 0 ? exports[r - 1]?.name : r < 0 ? imports[-r - 1]?.name : "Class");
  const paths = new Array(exports.length);
  const pathOf = (i) => {
    if (paths[i] !== undefined) return paths[i];
    const e = exports[i];
    return (paths[i] = e.outer > 0 ? `${pathOf(e.outer - 1)}.${e.name}` : e.name);
  };
  return { file, names, imports, exports, pathOf, classOf: (i) => ref(exports[i].cls), bytes: view };
}

// ---- tagged properties ----
/** The tagged properties in `buf` from `from` (an object's data: after its 4-byte NetIndex) to "None": [{ name, type,
 *  size, index, struct?, start }] — `start` = where the value begins; null when the bytes aren't tagged properties. */
export function tagsOf(pkg, buf, from = 4, end = buf.length) {
  const out = [];
  let p = from;
  const nameRef = () => { const i = buf.readInt32LE(p), n = buf.readInt32LE(p + 4); p += 8; const s = pkg.names[i]; return s === undefined ? null : s + (n ? `_${n - 1}` : ""); };
  while (p + 8 <= end) {
    const name = nameRef();
    if (name === null) return null;
    if (name === "None") { out.end = p; return out; }
    if (p + 16 > end) return null;
    const type = nameRef();
    const size = buf.readInt32LE(p), index = buf.readInt32LE(p + 4); p += 8;
    if (type === null || size < 0 || index < 0 || index > 4096) return null;
    const tag = { name, type, size, index };
    if (type === "StructProperty") { if (p + 8 > end) return null; tag.struct = nameRef(); }
    else if (type === "BoolProperty") { tag.bool = buf[p]; p += 1; }
    else if (type === "ByteProperty") { if (p + 8 > end) return null; tag.enum = nameRef(); }
    tag.start = p;
    if (p + size > end) return null;
    out.push(tag);
    p += size;
  }
  return null;
}

/** An FString at `p` → { s, end } or null. A negative length = UTF-16; the terminating NUL is part of it. */
export function fstringAt(buf, p, end = buf.length) {
  if (p + 4 > end) return null;
  const n = buf.readInt32LE(p);
  if (n === 0) return { s: "", end: p + 4 };
  if (n > 0) {
    if (n > 65536 || p + 4 + n > end || buf[p + 4 + n - 1] !== 0) return null;
    return { s: buf.toString("latin1", p + 4, p + 4 + n - 1), end: p + 4 + n };
  }
  const m = -n;
  if (m > 65536 || p + 4 + m * 2 > end || buf.readUInt16LE(p + 4 + (m - 1) * 2) !== 0) return null;
  return { s: buf.toString("utf16le", p + 4, p + 4 + (m - 1) * 2), end: p + 4 + m * 2 };
}

/** An ArrayProperty's value read as strings → [s] or null when it isn't. */
export function stringArray(buf, start, size) {
  if (size < 4) return null;
  const count = buf.readInt32LE(start), out = [], end = start + size;
  let p = start + 4;
  if (count < 0 || count > 100000) return null;
  for (let i = 0; i < count; i++) { const f = fstringAt(buf, p, end); if (!f) return null; out.push(f.s); p = f.end; }
  return p === end ? out : null;
}

/** An ArrayProperty's value read as tagged structs → [[tags]] or null when it isn't. */
export function structArray(pkg, buf, start, size) {
  if (size < 4) return null;
  const count = buf.readInt32LE(start), out = [], end = start + size;
  let p = start + 4;
  if (count < 0 || count > 100000) return null;
  for (let i = 0; i < count; i++) {
    const tags = tagsOf(pkg, buf, p, end);
    if (!tags) return null;
    out.push(tags);
    p = tags.end;
  }
  return p === end ? out : null;
}
