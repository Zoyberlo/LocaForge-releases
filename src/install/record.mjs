// The install record: what a translation install ADDED to a game folder, so removing it takes away exactly that. Used
// by LocaForge's own Unity install and (same format) by the player package's installer. In the game folder:
//   .locaforge/install.json   { format, version, by, at, meta, created[], replaced[], dirs[], owned[], keepIfForeign[], partial? }
//   .locaforge/backup/<path>  the game's own file that an install replaced (put back on removal)
// `created` = files we added, `replaced` = files that were there (originals in backup/; `ours` = the SHA-1 of what we
// put in their place — an original goes back only over that; with `checkCreated` a created file's too — removed only
// while it is still ours, DEF-40), `dirs` = folders we made,
// `owned` = top-level folders we made (BepInEx, dotnet): removal deletes them whole — with what the game wrote there at
// runtime (logs, caches, BepInEx's interop) — except foreign files under a `keepIfForeign` prefix (another mod's plugin).
// `partial` = written before an install's first change and dropped by its last step: a run cut off (the process killed,
// the PC switched off, the player installer's window closed) is still taken out whole — the hash checks are off then, a
// file may be ours only half-way (DEF-42).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { restoreEntries } from "../godot/pck.mjs";

export const RECORD_DIR = ".locaforge";
const RECORD = "install.json";
const FORMAT = "locaforge-install";

const rel = (base, p) => path.relative(base, p).split(path.sep).join("/");
const abs = (base, r) => path.join(base, ...r.split("/"));
const sha1 = (file) => crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");

function listFiles(dir, base = dir, out = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out); else if (e.isFile()) out.push(rel(base, p));
  }
  return out;
}

/** The record of the install in `gameDir`, or null (none, or not ours). */
export function readRecord(gameDir) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(gameDir, RECORD_DIR, RECORD), "utf8"));
    return r?.format === FORMAT && Array.isArray(r.created) ? r : null;
  } catch { return null; }
}

/**
 * Copy every file of `stageDir` into `gameDir`. A file that is already there is first copied to the backup; folders
 * that didn't exist are recorded. Every copied file is read back (size + SHA-1) before the record is written; on a
 * mismatch the install is undone and this throws. `meta` goes into the record as is; `keepIfForeign` = path prefixes
 * whose files we did NOT add must survive the removal of an owned folder. `checkCreated` = the game never rewrites the
 * files we add (a described game's slot files — not Unity's: BepInEx, XUnity and our plugin rewrite their configs): a
 * created file outside our own folders gets its SHA-1 in `ours`, so a removal leaves it once something else wrote it — a
 * game update that brought that very file, its official Ukrainian (DEF-40). `rewrites` = files the installed mod rewrites
 * itself as the game runs (XUnity's config, a BepInEx plugin's): a replaced one comes back from its backup at the
 * removal whatever its hash — it says nothing about the game (DEF-124). `runtimeOutput` = exact paths under a
 * `keepIfForeign` prefix that are the mod's / BepInEx's own runtime output, not another mod's (BepInEx's `BepInEx.cfg`):
 * the removal deletes them with the folder (DEF-134). With `checkCreated` a folder we made is not deleted whole: a file
 * in it that we did not create (the game put it there since) stays and is listed, DEF-132.
 */
export function applyTree(gameDir, stageDir, { by = "LocaForge", meta = {}, keepIfForeign = [], checkCreated = false, rewrites = [], runtimeOutput = [] } = {}) {
  gameDir = path.resolve(gameDir);
  if (readRecord(gameDir)) throw new Error("a translation is already installed here — remove it first");
  const files = listFiles(stageDir).filter((r) => r.split("/")[0] !== RECORD_DIR);
  const record = { format: FORMAT, version: 1, by, at: new Date().toISOString(), meta, created: [], replaced: [], ours: {}, dirs: [], owned: [], keepIfForeign,
    ...(rewrites.length ? { rewrites } : {}), ...(runtimeOutput.length ? { runtimeOutput } : {}), ...(checkCreated ? { checkCreated: true } : {}), partial: true };
  // the plan first, nothing touched: which files replace the game's, the folders to make. It is the record (`partial`)
  // BEFORE the first change, so a run cut off after that is still taken out (DEF-42)
  const dirs = new Set();
  for (const r of files) {
    const dst = abs(gameDir, r);
    for (let cur = path.dirname(dst); cur.startsWith(gameDir) && cur !== gameDir && !fs.existsSync(cur); cur = path.dirname(cur)) dirs.add(rel(gameDir, cur));
    if (fs.existsSync(dst)) { record.replaced.push(r); record.ours[r] = sha1(abs(stageDir, r)); }
    else { record.created.push(r); if (checkCreated) record.ours[r] = sha1(abs(stageDir, r)); }
  }
  record.dirs = [...dirs].sort();
  record.owned = record.dirs.filter((d) => !d.includes("/"));
  // our folder goes whole (BepInEx, dotnet: runtime output in it) — unless the game never writes there (checkCreated: a
  // described game's slot files): then the folder is ours only while it holds nothing but our files (DEF-132)
  if (!checkCreated) for (const r of record.created) if (record.owned.includes(r.split("/")[0])) delete record.ours[r];
  const backedUp = new Set();
  try {
    writeRecord(gameDir, record);
    for (const r of record.replaced) {
      const bak = abs(path.join(gameDir, RECORD_DIR, "backup"), r);
      fs.mkdirSync(path.dirname(bak), { recursive: true });
      fs.copyFileSync(abs(gameDir, r), bak + ".tmp");   // whole or not at all: a half backup would go back over the original
      fs.renameSync(bak + ".tmp", bak);
      backedUp.add(r);
    }
    for (const r of files) {
      const dst = abs(gameDir, r);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      writable(dst);                                   // a player's read-only file we replace (its backup keeps the bit, DEF-131)
      fs.copyFileSync(abs(stageDir, r), dst);
    }
    for (const r of files) {
      const a = abs(stageDir, r), b = abs(gameDir, r);
      if (fs.statSync(a).size !== fs.statSync(b).size || sha1(a) !== sha1(b)) throw new Error(`the installed file does not read back: ${r}`);
    }
    delete record.partial;
    writeRecord(gameDir, record);
    return record;
  } catch (e) {
    // an original goes back only from a backup this run made
    undo(gameDir, { ...record, partial: true, replaced: record.replaced.filter((r) => backedUp.has(r)) });
    throw e;
  }
}

/** Clear the read-only bit of `p` if it is there and set (a copy over it would fail EPERM); false when it isn't there. */
function writable(p) {
  try { const mode = fs.statSync(p).mode; if (!(mode & 0o200)) fs.chmodSync(p, mode | 0o200); return true; } catch { return false; }
}

/** A file under a `keepIfForeign` prefix that is another mod's — not the mod's / BepInEx's own runtime output. */
const isForeign = (record, r) => (record.keepIfForeign || []).some((pre) => r.startsWith(pre)) && !(record.runtimeOutput || []).includes(r);

/** The record, whole or not at all (a run cut off mid-write must not leave half a record — it would read as none). */
function writeRecord(gameDir, record) {
  const f = path.join(gameDir, RECORD_DIR, RECORD);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + ".tmp", JSON.stringify(record, null, 2));
  fs.renameSync(f + ".tmp", f);
}

/** The files a removal would delete or write that can't be opened for writing now — a running game holds its loaded
 *  DLLs (winhttp.dll, BepInEx's) and its open data files so. [] = free. A file that only has the read-only attribute
 *  (a player made XUnity's config read-only; a copy keeps the attribute) is not "in use": it is made writable here —
 *  the removal deletes or overwrites it anyway — or the removal would be refused for good with "close the game". */
export function filesInUse(gameDir, record) {
  gameDir = path.resolve(gameDir);
  const created = new Set(record.created), busy = [];
  const open = (p) => fs.closeSync(fs.openSync(p, "r+"));
  const check = (r) => {
    const p = abs(gameDir, r);
    try { open(p); } catch (e) {
      if (e.code === "ENOENT") return;
      if (e.code === "EPERM" || e.code === "EACCES") {
        let mode = null;
        try { mode = fs.statSync(p).mode; } catch { /* */ }
        if (mode != null && !(mode & 0o200)) {                // read-only: writable, then the real check
          try { fs.chmodSync(p, mode | 0o200); open(p); return; } catch { try { fs.chmodSync(p, mode); } catch { /* */ } }
        }
      }
      busy.push(r);
    }
  };
  for (const u of record.patches || []) if (u.kind === "godot-pck-entry") check(u.pck);
  for (const top of record.owned || []) for (const r of listFiles(abs(gameDir, top), gameDir)) {
    if (!created.has(r) && !isForeign(record, r) && !record.checkCreated) check(r);
  }
  for (const r of record.created) check(r);
  for (const r of record.replaced) check(r);
  return [...new Set(busy)];
}

/** Remove what `record` added: owned folders whole (minus foreign files under `keepIfForeign`), created files, then
 *  the replaced originals back, then the folders we made if empty. Returns { removed, restored, kept, failed, changed, noBackup? } (noBackup: replaced files whose backup was lost — ours stays).
 *  `changed` (within `kept`) = what the game changed since the install (an update) and so stays as it is — a created or
 *  replaced file, a `.pck` — not another mod's files (DEF-44: the page and the player installer said "as it was").
 *  `failed` = what couldn't be removed or put back (a locked file): then the record stays, cut down to what is left —
 *  with the backups of the originals not yet back —, so removing again finishes it (DEF-39; it used to be deleted all the
 *  same, and the next install backed our leftover file up as the game's "original"). */
function undo(gameDir, record) {
  gameDir = path.resolve(gameDir);
  // only paths inside the game: a record's "../victim.txt" (a shared or edited install.json) deleted a file outside it
  // (inventory 35)
  const inside = (r) => typeof r === "string" && r !== "" && !path.isAbsolute(r) && !/^[a-z]:/i.test(r) && !r.split(/[\\/]/).includes("..");
  record = { ...record };
  for (const k of ["created", "replaced", "dirs", "owned", "runtimeOutput"]) if (Array.isArray(record[k])) record[k] = record[k].filter(inside);
  const created = new Set(record.created);
  const loose = !!record.partial;                     // a run that did not finish: no hash checks (DEF-42)
  // files the installed mod rewrites itself as the game runs (XUnity its config): their hash says nothing about the
  // game, the original goes back over them (DEF-124)
  const rewrites = new Set(record.rewrites || []), checked = (r) => !loose && !!record.ours?.[r] && !rewrites.has(r);
  let removed = 0, restored = 0; const kept = [], failed = [], changed = [], noBackup = [];
  const left = { created: [], replaced: [], patches: [] };
  // .pck entries the player package's installer patched (lfsetup.cs) — undone only while the .pck is still ours
  for (const u of [...(record.patches || [])].reverse()) {
    if (u.kind !== "godot-pck-entry") continue;
    const r = restoreEntries(abs(gameDir, u.pck), { origSize: u.origSize, newTotal: u.newTotal,
      patches: [{ dirPos: u.dirPos, offset: u.offset, size: u.size, newOffset: u.newOffset, newSize: u.newSize, ...(u.md5 ? { md5: u.md5 } : {}) }] },   // the old MD5 too (DEF-41)
      { unfinished: loose });
    if (r.untouched) continue;                        // a patch the cut-off run never got to
    if (r.code === "ENOENT") continue;                // the .pck is gone (the game uninstalled): nothing of ours left in it — as lfsetup.cs
    if (r.changed) { kept.push(u.pck); changed.push(u.pck); }
    else if (r.error) { failed.push(u.pck); left.patches.unshift(u); }
    else restored++;
  }
  for (const top of record.owned || []) {
    for (const r of listFiles(abs(gameDir, top), gameDir)) {
      if (created.has(r)) continue;                   // ours — removed below
      if (isForeign(record, r) || record.checkCreated) { kept.push(r); continue; }   // another mod's; or the game's own in a folder we made (DEF-132)
      try { fs.rmSync(abs(gameDir, r), { force: true }); removed++; } catch { failed.push(r); }   // locked: left behind
    }
  }
  for (const r of record.created) {
    try {
      if (!fs.existsSync(abs(gameDir, r))) continue;
      if (checked(r) && sha1(abs(gameDir, r)) !== record.ours[r]) { kept.push(r); changed.push(r); continue; }   // the game's own now (DEF-40)
      fs.rmSync(abs(gameDir, r), { force: true }); removed++;
    } catch { failed.push(r); left.created.push(r); }
  }
  // the mod's runtime output in a folder we made but don't own whole (a BepInEx the player had: our Translation/uk/Text) —
  // a folder we own whole takes it above; here XUnity's _AutoGeneratedTranslations.txt stayed, and its folders (inventory 25)
  const made = new Set(record.dirs || []);
  for (const r of record.runtimeOutput || []) {
    if (created.has(r) || !made.has(path.posix.dirname(r)) || (record.owned || []).includes(r.split("/")[0])) continue;
    try { if (fs.existsSync(abs(gameDir, r))) { fs.rmSync(abs(gameDir, r), { force: true }); removed++; } } catch { failed.push(r); }
  }
  // an original goes back only over OUR file: if the game (an update, "verify files") or the user changed it since,
  // the backup is older than what is there now and stays out
  for (const r of record.replaced) {
    const bak = abs(path.join(gameDir, RECORD_DIR, "backup"), r), cur = abs(gameDir, r);
    try {
      // no backup: a run cut off before it made one has nothing to put back; a finished one lost it — our file stays,
      // and it is said (it was skipped without a word and the record deleted; inventory 35)
      if (!fs.existsSync(bak)) { if (!loose) { kept.push(r); noBackup.push(r); } continue; }
      if (checked(r) && !fs.existsSync(cur)) { kept.push(r); changed.push(r); continue; }   // the game's update deleted it: the old one stays out (DEF-135)
      // its folder is gone (the player deleted BepInEx/): nothing to put it back into — the restore threw ENOENT, and the
      // record could never be removed (inventory 35)
      if (!fs.existsSync(path.dirname(cur))) { kept.push(r); changed.push(r); continue; }
      // already the original (an undo cut off after this file, run again): restored, not "changed by the game"
      if (fs.existsSync(cur) && sha1(cur) === sha1(bak)) { restored++; continue; }
      if (checked(r) && sha1(cur) !== record.ours[r]) { kept.push(r); changed.push(r); continue; }
      writable(cur);                                  // our copy of a read-only original may itself be read-only by now
      // through a file beside it: a copy that fails midway (a read error, a full disk) truncates and deletes its target
      // on Linux, and a retry then took the missing file for the game's own deletion and never put the original back
      const tmp = cur + ".lf-restore";
      try { fs.copyFileSync(bak, tmp); fs.renameSync(tmp, cur); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
      restored++;
    } catch { failed.push(r); left.replaced.push(r); }
  }
  // folders: ours, deepest first, only when empty; then every now-empty folder inside an owned one (runtime output)
  const dirs = new Set(record.dirs || []);
  for (const top of record.owned || []) for (const d of listDirs(abs(gameDir, top), gameDir)) dirs.add(d);
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(abs(gameDir, d)); } catch { /* not empty / gone */ } }
  if (!failed.length) fs.rmSync(path.join(gameDir, RECORD_DIR), { recursive: true, force: true });
  else {
    const ours = Object.fromEntries(Object.entries(record.ours || {}).filter(([r]) => left.replaced.includes(r) || left.created.includes(r)));
    const rest = { ...record, created: left.created, replaced: left.replaced, ours, patches: left.patches,
      owned: (record.owned || []).filter((d) => fs.existsSync(abs(gameDir, d))), dirs: (record.dirs || []).filter((d) => fs.existsSync(abs(gameDir, d))) };
    try { writeRecord(gameDir, rest); } catch { /* the old record stays: a retry still works */ }
  }
  return { removed, restored, kept, failed, changed: [...new Set(changed)], ...(noBackup.length ? { noBackup } : {}) };
}

function listDirs(dir, base, out = []) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  out.push(rel(base, dir));
  for (const e of entries) if (e.isDirectory()) listDirs(path.join(dir, e.name), base, out);
  return out;
}

/** Take the recorded install out of `gameDir`. null when there is no record. A file it would delete or write that is in
 *  use (the game running) → nothing touched, `{removed: 0, restored: 0, kept: [], failed, inUse: true}` (DEF-39). */
export function removeRecorded(gameDir) {
  const record = readRecord(gameDir);
  if (!record) return null;
  const busy = filesInUse(gameDir, record);
  if (busy.length) return { removed: 0, restored: 0, kept: [], failed: busy, changed: [], inUse: true };
  return undo(gameDir, record);
}

/** The refusal a removal that left files gives the user (the route's `error` + `code: "in-use"`, worded by the page). */
export const inUseError = (r) => ({ error: `the game is using ${r.failed.length} of the translation's files (${r.failed.slice(0, 3).join(", ")}${r.failed.length > 3 ? ", …" : ""}): close the game and try again${r.inUse ? " — nothing was changed" : ""}`, code: "in-use", failed: r.failed });
