// Zero-dep Godot .pck reader + in-place patcher. A .pck is Godot's resource pack: a header ('GDPC') + a
// directory of file entries (path, offset, size, md5, flags) + the concatenated file data. We read ONLY the
// directory + the few localization files we need — never the multi-GB payload. Detection
// (detect/godot-localization.mjs) scans the directory as text; here we parse entries precisely so we can
// extract a file and, for install, REPLACE one file cheaply: append the new bytes at EOF and patch that
// entry's offset/size fields in place (no multi-GB rewrite). Godot then loads our file from EOF.
// The entry's MD5 is rewritten too, to the new bytes' MD5: Godot 4.1 stores it without checking it, but tools that verify
// a pck (gdsdecomp) refuse a stale one ("MD5 checksum failed" — DEF-01, docs/HISTORY.md 2026-12-04). The old MD5 goes into
// the backup, so uninstall puts the directory back byte for byte.
//
// Header layout (little-endian), by pack-format version:
//   all: magic 'GDPC'(u32) · version(u32) · verMajor · verMinor · verPatch
//   v1 (Godot 3):       then 16×u32 reserved → fileCount@84; entry offsets are ABSOLUTE; entries have NO flags.
//   v2 (Godot 4.0–4.3): packFlags(u32) · fileBase(u64@24) · 16×u32 reserved → fileCount@96;
//                       entry offsets are RELATIVE to fileBase; entries end with a flags(u32).
//   v3 (Godot 4.4+):    packFlags(u32) · fileBase(u64@24) · dirOffset(u64@32) · 14×u32 reserved;
//                       directory lives at dirOffset; offsets RELATIVE to fileBase; flags per entry.
// Directory entry: pathLen(u32, padded to ×4) · path(pathLen bytes, null-padded) · offset(u64) · size(u64) ·
//   md5(16) · [flags(u32) — v2+ only].
import fs from "node:fs";
import crypto from "node:crypto";

const GDPC = 0x43504447;                        // 'G''D''P''C'
export const PACK_DIR_ENCRYPTED = 1 << 0;       // packFlags bit
export const PACK_FILE_ENCRYPTED = 1 << 0;      // per-entry flags bit

function readAt(fd, off, len) {
  if (len <= 0) return Buffer.alloc(0);
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, off);
  return n < len ? b.subarray(0, n) : b;
}

/**
 * Parse a standalone .pck's header + full directory. Returns
 * { version, godotVersion, fileBase, dirEncrypted, size, entries:[{ path, rawPath, offset, size, md5, encrypted, dirPos }] }
 * where `offset` is ABSOLUTE within the file, `rawPath` is the exact stored path (keeps `res://`), `md5` the stored MD5
 * (hex), and `dirPos` the absolute byte position of the entry's offset field (offset@dirPos, size@dirPos+8,
 * md5@dirPos+16) for in-place patch.
 * Returns null if it isn't a readable pck. (Embedded-in-exe pcks aren't handled here.)
 */
export function readPck(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 32) return null;
    const h = readAt(fd, 0, 96);
    if (h.length < 32 || h.readUInt32LE(0) !== GDPC) return null;
    const version = h.readUInt32LE(4);
    const godotVersion = `${h.readUInt32LE(8)}.${h.readUInt32LE(12)}.${h.readUInt32LE(16)}`;

    let fileBase = 0, dirStart, packFlags = 0;
    if (version >= 2) {
      packFlags = h.readUInt32LE(20);
      fileBase = Number(h.readBigUInt64LE(24));
      if (version >= 3) {
        const dirOffset = Number(h.readBigUInt64LE(32));
        dirStart = dirOffset > 0 && dirOffset < size ? dirOffset : 96;
      } else {
        dirStart = 96;
      }
    } else {
      dirStart = 84;                             // v1: 5×u32 header + 16×u32 reserved
    }
    const dirEncrypted = (packFlags & PACK_DIR_ENCRYPTED) !== 0;
    // v3: the directory comes AFTER every file's data — an entry whose data lies past it was appended by someone else
    const dirOffset = version >= 3 ? dirStart : null;
    if (dirEncrypted) return { version, godotVersion, fileBase, dirEncrypted, size, dirOffset, entries: [] };

    const fileCount = readAt(fd, dirStart, 4).readUInt32LE(0);
    if (fileCount < 0 || fileCount > 2_000_000) return null;   // sanity guard against a mis-parsed header
    const regionBase = dirStart + 4;
    const regionEnd = version >= 2 && version < 3 ? fileBase : size;   // v2 dir ends at fileBase; v1/v3 → to EOF
    // the directory only: a v1 / v3 pack's has no stated end (to EOF), so the window grows until every entry is in it —
    // read to EOF, a big Godot 3 pack pulled 256 MB of its payload on every read (inventory 24)
    const maxLen = Math.min(regionEnd - regionBase, 256 * 1024 * 1024);
    let want = Math.min(maxLen, fileCount * 320 + 65536), region, entries, short;
    for (;;) {
      region = readAt(fd, regionBase, want);
      ({ entries, short } = parseDir(region));
      if (!short || want >= maxLen) break;
      want = Math.min(maxLen, want * 4);
    }
    return { version, godotVersion, fileBase, dirEncrypted, size, dirOffset, entries };

    /** The directory entries in `region` → { entries, short: the region ended before the last entry }. */
    function parseDir(region) {
      const entries = [];
      let p = 0;
      for (let i = 0; i < fileCount; i++) {
        if (p + 4 > region.length) return { entries, short: true };
        const pathLen = region.readUInt32LE(p); p += 4;
        if (pathLen <= 0) break;
        if (p + pathLen > region.length) return { entries, short: true };
        const rawPath = region.toString("utf8", p, p + pathLen).replace(/\0+$/, "");
        p += pathLen;
        const entryTail = version >= 2 ? 8 + 8 + 16 + 4 : 8 + 8 + 16;
        if (p + entryTail > region.length) return { entries, short: true };
        const dirPos = regionBase + p;               // absolute position of the offset field
        const relOff = Number(region.readBigUInt64LE(p)); p += 8;
        const sz = Number(region.readBigUInt64LE(p)); p += 8;
        const md5 = region.toString("hex", p, p + 16); p += 16;
        let flags = 0;
        if (version >= 2) { flags = region.readUInt32LE(p); p += 4; }
        entries.push({
          path: rawPath.replace(/^res:\/\//, ""),    // bare, for matching
          rawPath,                                    // exact stored path, for rewriting
          offset: version >= 2 ? fileBase + relOff : relOff,
          size: sz,
          md5,
          encrypted: (flags & PACK_FILE_ENCRYPTED) !== 0,
          dirPos,
        });
      }
      return { entries, short: false };
    }
  } catch { return null; } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

/** A Godot 3 (or older) pack: format v1 (v0), or a 3.x header. Its compiled translations are Godot 3's (`PHashTranslation`,
 *  a plain `Translation` with a PoolStringArray) — not read or written yet (engines/godot.md → "Godot 3"). */
export function isGodot3(pck) {
  if (!pck) return false;
  const major = Number(String(pck.godotVersion || "").split(".")[0]);
  return pck.version < 2 || (major > 0 && major < 4);
}

/** The .pck as the game shipped it while our install is in: each entry `backup` (appendFiles' undo data) patched points
 *  back at its ORIGINAL bytes — still in the file at the old offset, the install only appends. Only while the .pck is
 *  still the one we patched (its size, the entry's new offset / size); otherwise (a game update, another backup) `pck`
 *  as it is. An `unfinished` backup (a run cut off, DEF-42): whichever entries it got to. */
export function asShipped(pck, backup) {
  if (!pck || !backup?.patches?.length) return pck;
  if (!backup.unfinished && backup.newTotal != null && pck.size !== backup.newTotal) return pck;
  const byPos = new Map(backup.patches.map((p) => [p.dirPos, p]));
  let any = false;
  const entries = pck.entries.map((e) => {
    const p = byPos.get(e.dirPos);
    if (!p || p.newOffset == null || entryRelOffset(pck, e) !== p.newOffset || e.size !== p.newSize) return e;
    any = true;
    return { ...e, offset: pck.version >= 2 ? pck.fileBase + p.offset : p.offset, size: p.size, ...(p.md5 ? { md5: p.md5 } : {}) };
  });
  return any ? { ...pck, entries } : pck;
}

/** Read one entry's raw bytes (small localization files only — we never slurp big assets blindly). */
export function extractEntry(file, entry) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try { return readAt(fd, entry.offset, entry.size); }
  catch { return null; } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

/** Convenience: find a directory entry whose bare path matches (case-insensitive endsWith). */
export function findEntry(pck, suffix) {
  const s = suffix.toLowerCase();
  return pck.entries.find((e) => e.path.toLowerCase().endsWith(s)) || null;
}

/**
 * Replace files in place by appending their new bytes at EOF and patching each entry's offset, size and MD5.
 * `pck` is a readPck() result (for fileBase/version). `repl` = [{ entry, buffer }]. Returns a backup
 * { origSize, newTotal, patches:[{dirPos, offset, size, md5, newOffset, newSize, newMd5}] } (MD5s in hex) so uninstall
 * can restore the directory + truncate — and can tell that the .pck is no longer the one it patched (newTotal /
 * newOffset / newSize / newMd5).
 * The whole plan (that backup) is made BEFORE the first write and handed to `beforeWrite(backup)`: the caller keeps it
 * (the installer writes its undo data there, marked unfinished — 6b #2, as DEF-42 for the player installer), so a run
 * cut off between two writes can still be undone. `beforeWrite` throwing = no undo data → nothing is written.
 */
export function appendFiles(file, pck, repl, { beforeWrite } = {}) {
  let fd, start;
  try { fd = fs.openSync(file, "r+"); } catch (e) { return { error: "cannot open pck for writing", code: e?.code }; }
  const backup = { origSize: pck.size, patches: [] }, plan = [];
  try {
    start = fs.fstatSync(fd).size;
    backup.origSize = start;
    // the plan: where each file goes, and what its entry holds now (the MD5 as the file has it)
    let writePos = start;
    for (const { entry, buffer } of repl) {
      const rel = pck.version >= 2 ? writePos - pck.fileBase : writePos;
      const md5 = Buffer.alloc(16); fs.readSync(fd, md5, 0, 16, entry.dirPos + 16);
      const newMd5 = crypto.createHash("md5").update(buffer).digest();
      backup.patches.push({ dirPos: entry.dirPos, offset: entryRelOffset(pck, entry), size: entry.size, md5: md5.toString("hex"),
        newOffset: rel, newSize: buffer.length, newMd5: newMd5.toString("hex") });
      plan.push({ entry, buffer, rel, newMd5, at: writePos });
      writePos += buffer.length;
    }
    backup.newTotal = writePos;
  } catch (e) { try { fs.closeSync(fd); } catch { /* */ } return { error: String(e?.message || e), code: e?.code }; }
  if (beforeWrite) {
    try { beforeWrite(backup); }
    catch (e) { try { fs.closeSync(fd); } catch { /* */ } return { error: `the undo data could not be written (${e?.message || e}) — the .pck was not touched`, code: e?.code, untouched: true }; }
  }
  try {
    for (const { entry, buffer, rel, newMd5, at } of plan) {
      fs.writeSync(fd, buffer, 0, buffer.length, at);                // append the new file bytes at EOF
      fs.writeSync(fd, dirFields(rel, buffer.length, newMd5), 0, 32, entry.dirPos);   // point the entry at them
    }
    return { ok: true, backup };
  } catch (e) {
    // a write stopped half-way: the entries pointed back (whatever they hold now), the file cut to the size it had
    let rolledBack = false;
    try {
      for (const p of [...backup.patches].reverse()) { const b = dirFields(p.offset, p.size, p.md5); fs.writeSync(fd, b, 0, b.length, p.dirPos); }
      fs.ftruncateSync(fd, start);
      rolledBack = true;
    } catch { /* the error below says what went wrong; the caller's undo data finishes it */ }
    return { error: String(e?.message || e), code: e?.code, rolledBack };
  }
  finally { try { fs.closeSync(fd); } catch { /* */ } }
}

/** The stored (relative) offset for an entry (inverse of readPck's absolute offset). */
function entryRelOffset(pck, entry) { return pck.version >= 2 ? entry.offset - pck.fileBase : entry.offset; }

/** An entry's offset · size · MD5 fields as stored (32 bytes), or offset · size alone (16) when no MD5 is given: backups
 *  from before 2026-12-04 kept none, and those installs never changed it. `md5` = a Buffer or hex. */
function dirFields(offset, size, md5) {
  const b = Buffer.alloc(md5 ? 32 : 16);
  b.writeBigUInt64LE(BigInt(offset), 0);
  b.writeBigUInt64LE(BigInt(size), 8);
  if (md5) (Buffer.isBuffer(md5) ? md5 : Buffer.from(md5, "hex")).copy(b, 16);
  return b;
}

/** Undo appendFiles: rewrite each entry's original offset/size/MD5 and truncate the appended tail — only while the .pck
 *  is still the one we patched. After a game update (or Steam's "verify files") it is the game's NEW file: truncating it
 *  at the old size would break the game, so nothing is written → { ok: true, changed: true }.
 *  `unfinished` = the patch of a run that was cut off (an install record left `partial`, DEF-42): the .pck may hold it,
 *  half of it or none of it yet — put back whatever the entries hold while its size is within the patch's; smaller = never
 *  applied → { ok: true, untouched: true }; larger = not ours → `changed`. */
export function restoreEntries(file, backup, { unfinished = false } = {}) {
  let fd;
  // `code` = why it can't be opened: EBUSY / EPERM / EACCES — the game (or a scan, Steam) holds it; ENOENT — it's gone
  try { fd = fs.openSync(file, "r+"); } catch (e) { return { error: "cannot open pck", code: e?.code }; }
  try {
    if (unfinished && backup.newTotal != null) {
      const size = fs.fstatSync(fd).size;
      if (size < backup.origSize) return { ok: true, untouched: true };
      if (size > backup.newTotal) return { ok: true, changed: true };
    } else if (backup.newTotal != null) {                           // backups from before 2026-10-05 lack these fields
      if (fs.fstatSync(fd).size !== backup.newTotal) return { ok: true, changed: true };
      for (const p of backup.patches) {
        const cur = Buffer.alloc(32); fs.readSync(fd, cur, 0, 32, p.dirPos);
        if (Number(cur.readBigUInt64LE(0)) !== p.newOffset || Number(cur.readBigUInt64LE(8)) !== p.newSize) return { ok: true, changed: true };
        if (p.newMd5 && cur.toString("hex", 16, 32) !== p.newMd5) return { ok: true, changed: true };
      }
    }
    for (const p of backup.patches) { const b = dirFields(p.offset, p.size, p.md5); fs.writeSync(fd, b, 0, b.length, p.dirPos); }
    fs.ftruncateSync(fd, backup.origSize);
    return { ok: true };
  } catch (e) { return { error: String(e?.message || e), code: e?.code, partial: true }; }   // stopped after it began writing
  finally { try { fs.closeSync(fd); } catch { /* */ } }
}
