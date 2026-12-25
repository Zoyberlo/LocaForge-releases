// IoStore companions for our patch pak. UE 5.6+ mounts a `.pak` only together with a `.utoc` of the same name
// (FPakPlatformFile::bMountFailOnMissingUtoc; the pak is dropped when the container is missing or fails to mount), so
// on those games our `_P.pak` needs an EMPTY container beside it: a 144-byte TOC header with no chunks and no
// partitions — what the engine's own FIoStoreTocResource::Write produces for 0 entries (PartitionCount 0,
// PartitionSize MAX: the `.ucas` is never opened; an empty one is written anyway, as mods ship it).
// And reading the game's own containers (DEF-282): which packages a `.utoc` lists and where each one's blocks lie in the
// `.ucas` — FIoStoreTocResource::Read. Nothing here writes a container with content.
import crypto from "node:crypto";

export const TOC_MAGIC = "-==--==--==--==-";
export const TOC_HEADER_SIZE = 144;
const MIN_TOC_VERSION = 2;          // EIoStoreTocVersion::DirectoryIndex — older ones are refused by the engine

/** The fields of a `.utoc` header we copy into ours, or null when `buf` is not one. */
export function readUtocHeader(buf) {
  if (!buf || buf.length < TOC_HEADER_SIZE || buf.toString("latin1", 0, 16) !== TOC_MAGIC) return null;
  if (buf.readUInt32LE(20) !== TOC_HEADER_SIZE) return null;
  return {
    version: buf[16], entries: buf.readUInt32LE(24), compressionBlockSize: buf.readUInt32LE(44),
    partitions: buf.readUInt32LE(52), flags: buf[80], partitionSize: buf.readBigUInt64LE(88),
  };
}

/** An empty container TOC. `version` / `compressionBlockSize` come from the game's own `.utoc` (an engine refuses a
 *  newer version than it knows); the container id only names it in the engine log. */
export function emptyUtoc({ version, compressionBlockSize = 65536, name = "LocaForge" } = {}) {
  if (!(version >= MIN_TOC_VERSION)) throw new Error("no usable .utoc version to copy");
  const h = Buffer.alloc(TOC_HEADER_SIZE);
  h.write(TOC_MAGIC, 0, "latin1");
  h[16] = version;
  h.writeUInt32LE(TOC_HEADER_SIZE, 20);
  h.writeUInt32LE(0, 24);                         // TocEntryCount
  h.writeUInt32LE(0, 28);                         // TocCompressedBlockEntryCount
  h.writeUInt32LE(12, 32);                        // sizeof(FIoStoreTocCompressedBlockEntry) — checked by the reader
  h.writeUInt32LE(0, 36);                         // CompressionMethodNameCount
  h.writeUInt32LE(32, 40);                        // CompressionMethodNameLength
  h.writeUInt32LE(compressionBlockSize, 44);
  h.writeUInt32LE(0, 48);                         // DirectoryIndexSize
  h.writeUInt32LE(0, 52);                         // PartitionCount: nothing to open
  crypto.createHash("sha1").update(String(name).toLowerCase()).digest().copy(h, 56, 0, 8);   // ContainerId
  // 64..79 EncryptionKeyGuid = 0, 80 ContainerFlags = 0 (not compressed / encrypted / signed / indexed)
  h.writeBigUInt64LE(0xffffffffffffffffn, 88);    // PartitionSize = MAX_uint64
  return h;
}

const F_ENCRYPTED = 2, F_SIGNED = 4, F_INDEXED = 8, NONE = 0xffffffff;

/** A game container's table of contents → { files: [{ path (engine-relative, "/Game/Content/…"), index }], blockSize,
 *  encrypted, partitions, partitionSize, methods, at(index) → {offset, length}, block(i) → {offset, csize, usize, method} }.
 *  null when `buf` is no TOC; throws when it is damaged, or when its file list is encrypted and `decrypt` is missing or
 *  has the wrong key. A container without a file list (global.utoc) has no `files`. */
export function readUtoc(buf, decrypt = null) {
  const h = readUtocHeader(buf);
  if (!h) return null;
  const u = (o) => buf.readUInt32LE(o), blocks = u(28), methodCount = u(36), methodLen = u(40), dirSize = u(48);
  if (u(32) !== 12) throw new Error("an unknown .utoc block entry");
  let p = TOC_HEADER_SIZE + h.entries * 12;                                    // the chunk ids
  const offs = p;
  p += h.entries * 10 + (h.version >= 4 ? u(84) * 4 : 0) + (h.version >= 5 ? u(96) * 4 : 0);   // + the perfect hash's tables
  const blk = p;
  p += blocks * 12;
  const methods = Array.from({ length: methodCount }, (_, i) => buf.toString("latin1", p + i * methodLen, p + (i + 1) * methodLen).replace(/\0.*$/s, ""));
  p += methodCount * methodLen;
  if (h.flags & F_SIGNED) p += 4 + buf.readInt32LE(p) * 2 + blocks * 20;
  if (p + dirSize > buf.length) throw new Error("a cut .utoc");
  const toc = {
    files: [], blockSize: h.compressionBlockSize, encrypted: !!(h.flags & F_ENCRYPTED), methods,
    partitions: h.version >= 3 ? h.partitions : 1, partitionSize: h.version >= 3 ? h.partitionSize : 0xffffffffffffffffn,
    at(i) { const o = offs + i * 10; return { offset: buf.readUIntBE(o, 5), length: buf.readUIntBE(o + 5, 5) }; },
    block(i) {
      if (!(i >= 0 && i < blocks)) throw new Error("a .utoc entry past its blocks");
      const o = blk + i * 12; return { offset: buf.readUIntLE(o, 5), csize: buf.readUIntLE(o + 5, 3), usize: buf.readUIntLE(o + 8, 3), method: buf[o + 11] };
    },
  };
  if (!(h.flags & F_INDEXED) || !dirSize) return toc;
  let d = buf.subarray(p, p + dirSize);
  if (toc.encrypted) { if (!decrypt) throw new Error("the container's file list is encrypted: it needs the game's key"); d = decrypt(d); }
  let q = 0;
  const i32 = () => { const v = d.readInt32LE(q); q += 4; return v; };
  const count = (size) => { const n = i32(); if (n < 0 || n * size > d.length - q) throw new Error("the container's file list can't be read (a wrong key?)"); return n; };
  const str = () => {
    const n = i32(), len = n < 0 ? -n * 2 : n;
    if (len > d.length - q) throw new Error("the container's file list can't be read (a wrong key?)");
    const s = n < 0 ? d.toString("utf16le", q, q + len - 2) : d.toString("utf8", q, q + Math.max(0, len - 1));
    q += len; return s;
  };
  const row = (n) => Array.from({ length: n }, () => i32() >>> 0);
  const mount = str().replace(/^(\.\.\/)+/, "").replace(/^\/+/, "");
  const dirs = Array.from({ length: count(16) }, () => row(4)), files = Array.from({ length: count(12) }, () => row(3)), names = Array.from({ length: count(4) }, str);
  const stack = dirs.length ? [[0, "/" + mount]] : [];
  let left = dirs.length + files.length;                                         // a damaged list can't loop
  while (stack.length) {
    const [i, pre] = stack.pop(), e = dirs[i];
    if (!e || left-- < 0) throw new Error("a damaged container file list");
    const me = e[0] === NONE ? pre : `${pre}${names[e[0]]}/`;
    for (let f = e[3]; f !== NONE; f = files[f][1]) { if (!files[f] || left-- < 0) throw new Error("a damaged container file list"); toc.files.push({ path: me + names[files[f][0]], index: files[f][2] }); }
    for (let c = e[1]; c !== NONE; c = dirs[c][2]) { if (!dirs[c]) throw new Error("a damaged container file list"); stack.push([c, me]); }
  }
  return toc;
}
