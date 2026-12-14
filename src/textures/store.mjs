// Stage E (textures with text): a game's pictures in the project — what a scan found, the ones marked "translate", the
// user's edited copies — and the files that go into the game (XUnity's Texture folder) or into a player package.
//   projects/<appid>/textures/textures.json  the last scan: { version, at, engine, counts, ocr, items: [{ id, name, w, h,
//                                            format, mips, ui, sprites, dupes, src, pathId, error?, ocr? }] }
//   projects/<appid>/textures/marks.json     { <id>: { translate: true, at } } — kept across scans
//   projects/<appid>/textures/thumbs/<id>.png   the gallery's picture (≤ 192 px) — a scan's
//   projects/<appid>/textures/orig/<id>.png     the full picture as the game has it — exported when marked
//   projects/<appid>/textures/edit/<name>_<id>.png  the copy the user edits in an outside editor
//   projects/<appid>/textures/orig.json      { <id>: { buildid, at } } — the game build each original was read from
//   projects/<appid>/textures/newer/<id>.png    a newer build's original that differs — waits for the user's choice
// "Edited" = the copy's bytes differ from the original's (read when asked — a save in GIMP is picked up by itself).
// Not part of the project's copies (.lfproject): pictures, not lines — "Reset game data" removes them with the project.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "../translate/store.mjs";
import { writeFileAtomic } from "../server/util.mjs";
import { safeFileName, xunityFileName, xunityKey } from "./xunity.mjs";

export const TEX_ID = /^[0-9a-f]{12}$/;
const KINDS = new Set(["thumbs", "orig", "edit", "newer"]);

export function texPaths(appid) {
  const dir = path.join(store.paths(appid).dir, "textures");
  return { dir, index: path.join(dir, "textures.json"), marks: path.join(dir, "marks.json"), thumbs: path.join(dir, "thumbs"),
    orig: path.join(dir, "orig"), edit: path.join(dir, "edit"), ocr: path.join(dir, "ocr"), builds: path.join(dir, "orig.json"),
    newer: path.join(dir, "newer"), recheck: path.join(dir, "recheck") };
}

const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const sha1 = (p) => { try { return crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex"); } catch { return null; } };

export const readIndex = (appid) => readJSON(texPaths(appid).index);
export const writeIndex = (appid, idx) => writeFileAtomic(texPaths(appid).index, JSON.stringify(idx));
export const readMarks = (appid) => readJSON(texPaths(appid).marks) || {};
const writeMarks = (appid, m) => writeFileAtomic(texPaths(appid).marks, JSON.stringify(m, null, 1));

/** The item of a scanned texture, or null. */
export function getItem(appid, id) {
  if (!TEX_ID.test(String(id))) return null;
  return readIndex(appid)?.items?.find((x) => x.id === id) || null;
}

/** The copy the user edits: "<name>_<id>.png" — readable in an editor's title bar, unique per texture. */
// The copy's file name carries the texture's name, which a game update can rename (the id stays): a copy saved under the
// old name is still this texture's — looked up by the id, or the edit was lost from the gallery and the install
// (inventory 29). `own`: the edit folder's copies by id, read once for a whole list.
const editsById = (appid) => {
  const m = new Map();
  try { for (const n of fs.readdirSync(texPaths(appid).edit)) { const x = /_([0-9a-f]{12})\.png$/.exec(n); if (x) m.set(x[1], n); } } catch { /* no copies */ }
  return m;
};
export const editFile = (appid, item, own) => {
  const named = path.join(texPaths(appid).edit, `${safeFileName(item.name)}_${item.id}.png`);
  if (fs.existsSync(named)) return named;
  const n = (own || editsById(appid)).get(item.id);
  return n ? path.join(texPaths(appid).edit, n) : named;
};
// a copy that isn't a PNG (an editor's failed save: 0 bytes, a JPEG named .png) is never installed (inventory 29)
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (p) => { try { const fd = fs.openSync(p, "r"); try { const b = Buffer.alloc(8); return fs.readSync(fd, b, 0, 8, 0) === 8 && b.equals(PNG_SIG); } finally { fs.closeSync(fd); } } catch { return false; } };
// copy through a temporary file: a crash mid-copy leaves the old file, not half a picture (inventory 29)
const copyWhole = (from, to) => { const tmp = `${to}.${process.pid}.tmp`; fs.copyFileSync(from, tmp); fs.renameSync(tmp, to); };
export const origFile = (appid, id) => path.join(texPaths(appid).orig, `${id}.png`);
export const newerFile = (appid, id) => path.join(texPaths(appid).newer, `${id}.png`);

/** The game build each exported original was read from: { <id>: { buildid, at } }. */
export const origBuilds = (appid) => readJSON(texPaths(appid).builds) || {};
const writeBuilds = (appid, b) => writeFileAtomic(texPaths(appid).builds, JSON.stringify(b, null, 1));
/** Note the build these originals were read from (an export, a recheck that found them the same). */
export function recordOriginals(appid, ids, buildid) {
  if (!ids.length) return;
  const b = origBuilds(appid);
  for (const id of ids) b[id] = { buildid: buildid || null, at: Date.now() };
  writeBuilds(appid, b);
}

/** A picture of a texture: `kind` = thumbs | orig | edit → its path when it exists, else null. */
export function imagePath(appid, id, kind = "thumbs") {
  if (!KINDS.has(kind) || !TEX_ID.test(String(id))) return null;
  let p;
  if (kind === "edit") { const it = getItem(appid, id); if (!it) return null; p = editFile(appid, it); }
  else p = path.join(texPaths(appid)[kind], `${id}.png`);
  return fs.existsSync(p) ? p : null;
}

/** What the user did with one texture: marked, its original exported, its copy edited (and when). */
export function texState(appid, item, marks = readMarks(appid), own) {
  const orig = origFile(appid, item.id), edit = editFile(appid, item, own);
  const st = { translate: !!marks[item.id]?.translate, hasOrig: fs.existsSync(orig), hasEdit: false, edited: false, editedAt: null,
    changed: fs.existsSync(newerFile(appid, item.id)) };      // the updated game's picture differs from the original
  try {
    const s = fs.statSync(edit);
    st.hasEdit = true;
    if (st.hasOrig && sha1(edit) !== sha1(orig)) {
      if (isPng(edit)) { st.edited = true; st.editedAt = s.mtimeMs; } else st.invalid = true;
    }
  } catch { /* no copy yet */ }
  return st;
}

/** The gallery: the last scan with each texture's state. */
export function listTextures(appid) {
  const idx = readIndex(appid);
  if (!idx) return { scanned: false, items: [] };
  const marks = readMarks(appid), own = editsById(appid);
  const items = (idx.items || []).map((it) => ({ ...it, ...texState(appid, it, marks, own), key: xunityKey(it.name) }));
  const counts = { ...(idx.counts || {}), marked: items.filter((x) => x.translate).length, edited: items.filter((x) => x.edited).length,
    withText: items.filter((x) => x.ocr?.english).length, changed: items.filter((x) => x.changed).length };
  return { scanned: true, at: idx.at, buildid: idx.buildid || null, engine: idx.engine, ocr: idx.ocr || null, counts, items };
}

/** Mark / unmark a texture "translate". A mark is only a note: the install takes what was EDITED. */
export function markTexture(appid, id, translate) {
  const it = getItem(appid, id);
  if (!it) return null;
  const m = readMarks(appid);
  if (translate) m[id] = { translate: true, at: Date.now() }; else delete m[id];
  writeMarks(appid, m);
  return texState(appid, it, m);
}

/** The copy to edit, made from the exported original when there is none yet → its path (null: no original). */
export function prepareEdit(appid, id) {
  const it = getItem(appid, id);
  if (!it || !fs.existsSync(origFile(appid, id))) return null;
  const p = editFile(appid, it);
  if (!fs.existsSync(p)) { fs.mkdirSync(path.dirname(p), { recursive: true }); copyWhole(origFile(appid, id), p); }
  return p;
}

/** Put the copy back to the original (the user's "Undo my edit"). */
export function resetEdit(appid, id) {
  const it = getItem(appid, id);
  if (!it) return null;
  fs.rmSync(editFile(appid, it), { force: true });
  return texState(appid, it);
}

/** A changed original's choice — take the game's new picture: it becomes the original, and the user's copy (edited
 *  over the old picture) is kept aside as "<name>_<id>.old.png" (`oldEdit`) — the next "Open in editor" starts from the
 *  new picture. → the state, or null when nothing newer waits. */
export function takeNewOriginal(appid, id) {
  const it = getItem(appid, id), newer = newerFile(appid, id);
  if (!it || !fs.existsSync(newer)) return null;
  const edit = editFile(appid, it);
  let oldEdit = null;
  if (fs.existsSync(edit)) { oldEdit = edit.replace(/\.png$/, ".old.png"); fs.rmSync(oldEdit, { force: true }); fs.renameSync(edit, oldEdit); }
  copyWhole(newer, origFile(appid, id));
  fs.rmSync(newer, { force: true });
  recordOriginals(appid, [id], origBuilds(appid)[id]?.newer || readIndex(appid)?.buildid);
  return { ...texState(appid, it), oldEdit };
}

/** The other choice — keep the original the copy was edited over: the newer picture goes, the build is noted (the next
 *  scan of it doesn't ask again). → the state, or null when nothing newer waits. */
export function keepOldOriginal(appid, id) {
  const it = getItem(appid, id), newer = newerFile(appid, id);
  if (!it || !fs.existsSync(newer)) return null;
  fs.rmSync(newer, { force: true });
  recordOriginals(appid, [id], origBuilds(appid)[id]?.newer || readIndex(appid)?.buildid);
  return texState(appid, it);
}

/** The edited textures as XUnity loads them: [{ id, name, file (our copy), as: "<name> [<key>-<original's hash>].png" }].
 *  A texture without a name has no key — XUnity can't replace it (the scan doesn't offer those). */
export function editedTextures(appid) {
  const idx = readIndex(appid), marks = readMarks(appid), own = editsById(appid), out = [];
  for (const it of idx?.items || []) {
    if (!it.name) continue;
    const st = texState(appid, it, marks, own);
    if (!st.edited) continue;
    out.push({ id: it.id, name: it.name, dupes: it.dupes || 0, changed: st.changed, file: editFile(appid, it, own), as: xunityFileName(it.name, fs.readFileSync(origFile(appid, it.id))) });
  }
  return out;
}

/** XUnity's texture folder for a language, relative to the game folder. */
export const xunityTextureDir = (target) => `BepInEx/Translation/${target}/Texture`;

/** Copy the edited textures into a staging tree laid out like the game folder → { staged, shared: [names], changed:
 *  [names] — edited over an original the updated game has changed (they go in all the same: a warning) }. A texture
 *  whose name another texture of the game shares (`dupes`) stays out: XUnity keys by the name, so our picture would
 *  replace every one of them — telling them apart needs XUnity's own dump (deferred-work.md). */
export function stageTextures(appid, target, stageDir) {
  const list = editedTextures(appid), shared = list.filter((t) => t.dupes > 0).map((t) => t.name), ok = list.filter((t) => !t.dupes);
  if (ok.length) {
    const dir = path.join(stageDir, ...xunityTextureDir(target).split("/"));
    fs.mkdirSync(dir, { recursive: true });
    for (const t of ok) fs.copyFileSync(t.file, path.join(dir, t.as));
  }
  return { staged: ok.length, shared, changed: ok.filter((t) => t.changed).map((t) => t.name) };
}
