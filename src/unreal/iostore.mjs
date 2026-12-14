// IoStore companions for our patch pak. UE 5.6+ mounts a `.pak` only together with a `.utoc` of the same name
// (FPakPlatformFile::bMountFailOnMissingUtoc; the pak is dropped when the container is missing or fails to mount), so
// on those games our `_P.pak` needs an EMPTY container beside it: a 144-byte TOC header with no chunks and no
// partitions — what the engine's own FIoStoreTocResource::Write produces for 0 entries (PartitionCount 0,
// PartitionSize MAX: the `.ucas` is never opened; an empty one is written anyway, as mods ship it).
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
