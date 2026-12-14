// Screenshots of a game (roadmap B7): Steam's own of it, the one being read (a temp copy), and the ones attached to the
// game's lines as context — projects/<appid>/shots/<id>.<ext> + shots.json
//   { version: 1, shots: { <id>: { at, w, h, ext } }, lines: { "<file>\u0000<key>": [<id>…] } }
// `id` = the first 12 hex of the image's SHA-1 (the same picture is kept once). A screenshot belongs to the line's
// SOURCE, so it is the same for every target language. Not in the project's copies: big files, and context rather than
// the translation work (decisions.md).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "../translate/store.mjs";
import { findSteamRoots } from "../detect/steam.mjs";

export const SHOT_ID = /^[0-9a-f]{12}$/;
const IMAGE = /\.(jpe?g|png)$/i;
const TMP = () => path.join(os.tmpdir(), "locaforge-shots");
const extOf = (buf) => (buf[0] === 0x89 && buf[1] === 0x50 ? "png" : buf[0] === 0xff && buf[1] === 0xd8 ? "jpg" : null);
const dir = (appid) => path.join(store.paths(appid).dir, "shots");
const indexFile = (appid) => path.join(store.paths(appid).dir, "shots.json");
const lineId = (file, key) => `${file}\u0000${key}`;

// ── Steam's screenshots of the game: <Steam>/userdata/<user>/760/remote/<appid>/screenshots ──
function steamDirs(appid) {
  if (!/^\d+$/.test(String(appid))) return [];
  const out = [];
  for (const root of findSteamRoots()) {
    let users;
    try { users = fs.readdirSync(path.join(root, "userdata")); } catch { continue; }
    for (const u of users) {
      const d = path.join(root, "userdata", u, "760", "remote", String(appid), "screenshots");
      if (fs.existsSync(d)) out.push(d);
    }
  }
  return out;
}
/** The game's Steam screenshots, newest first: [{ name, at, size }] (at most `limit`). */
export function steamShots(appid, { limit = 60 } = {}) {
  const out = [];
  for (const d of steamDirs(appid)) {
    let names;
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const name of names) {
      if (!IMAGE.test(name)) continue;
      try { const st = fs.statSync(path.join(d, name)); if (st.isFile()) out.push({ name, at: st.mtimeMs, size: st.size }); } catch { /* gone */ }
    }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}
/** A Steam screenshot's path (`thumb` = Steam's own small copy when there is one); null when it isn't one of the game's. */
export function steamShotPath(appid, name, { thumb = false } = {}) {
  if (!IMAGE.test(String(name)) || /[\\/]/.test(String(name)) || String(name).startsWith(".")) return null;
  for (const d of steamDirs(appid)) {
    const full = path.join(d, name);
    if (!fs.existsSync(full)) continue;
    const small = path.join(d, "thumbnails", name);
    return thumb && fs.existsSync(small) ? small : full;
  }
  return null;
}

// ── the picture being read: a temp copy under its id (files older than a day are swept) ──
/** Keep `buf` (a PNG / JPEG) for reading → { id, ext, file }; null when it isn't one. */
export function saveTemp(buf) {
  const ext = extOf(buf);
  if (!ext) return null;
  const id = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12), t = TMP();
  fs.mkdirSync(t, { recursive: true });
  try { for (const n of fs.readdirSync(t)) { const f = path.join(t, n); if (Date.now() - fs.statSync(f).mtimeMs > 864e5) fs.rmSync(f, { force: true }); } } catch { /* sweeping is best effort */ }
  const file = path.join(t, `${id}.${ext}`);
  if (!fs.existsSync(file)) writeWhole(file, buf);
  return { id, ext, file };
}
// through a temporary name: a half-written picture under the id was kept for good — the next save found it there (inventory 32)
function writeWhole(file, buf) { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, file); }
/** A temp picture's path by id, or null. */
export function tempShot(id) {
  if (!SHOT_ID.test(String(id))) return null;
  for (const ext of ["png", "jpg"]) { const f = path.join(TMP(), `${id}.${ext}`); if (fs.existsSync(f)) return f; }
  return null;
}

// ── the screenshots attached to lines ──
/** { shots: { id: { at, w, h, ext } }, lines: { "file\0key": [id…] } } — empty when there is none. */
export function getShots(appid) {
  const o = store.readJSON(indexFile(appid));      // unreadable → moved aside first, never written over by the next attach (DEF-52)
  return { shots: o?.shots && typeof o.shots === "object" ? o.shots : {}, lines: o?.lines && typeof o.lines === "object" ? o.lines : {} };
}
function putShots(appid, idx) {
  const f = indexFile(appid), tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...idx }, null, 1), "utf8");
  fs.renameSync(tmp, f);
}
/** An attached screenshot's path, or null. */
export function shotPath(appid, id) {
  if (!SHOT_ID.test(String(id))) return null;
  const s = getShots(appid).shots[id];
  const f = s ? path.join(dir(appid), `${id}.${s.ext}`) : null;
  return f && fs.existsSync(f) ? f : null;
}
/** Attach the picture at `from` (the temp copy or a Steam screenshot) to `lines` ([{ file, key }]) → the index. */
export function attachShot(appid, from, lines, { w = 0, h = 0 } = {}) {
  const buf = fs.readFileSync(from), ext = extOf(buf);
  if (!ext) throw new Error("not a PNG or JPEG picture");
  const id = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
  fs.mkdirSync(dir(appid), { recursive: true });
  const file = path.join(dir(appid), `${id}.${ext}`);
  if (!fs.existsSync(file)) writeWhole(file, buf);
  const idx = getShots(appid);
  idx.shots[id] = { ...(idx.shots[id] || {}), at: idx.shots[id]?.at || Date.now(), w: Number(w) || idx.shots[id]?.w || 0, h: Number(h) || idx.shots[id]?.h || 0, ext };
  for (const l of lines || []) {
    if (!l?.file || l.key == null) continue;
    const k = lineId(l.file, l.key), list = idx.lines[k] || (idx.lines[k] = []);
    if (!list.includes(id)) list.push(id);
  }
  putShots(appid, idx);
  return { id, ...idx };
}
/** A re-extraction gave lines new keys (store.onRekey; DEF-10, 2026-12-04): their screenshots follow them — `moves` =
 *  Map("file\0old key" → [{ file, key }…]), each new line gets the old one's pictures besides its own. → moved any */
export function remapShotLines(appid, moves) {
  if (!fs.existsSync(indexFile(appid))) return false;
  const idx = getShots(appid), taken = [];
  for (const [id, targets] of moves) {
    if (!Array.isArray(idx.lines[id])) continue;
    taken.push([idx.lines[id], targets]);
    delete idx.lines[id];
  }
  for (const [ids, targets] of taken) for (const to of targets) {
    const k = lineId(to.file, to.key);
    idx.lines[k] = [...new Set([...(Array.isArray(idx.lines[k]) ? idx.lines[k] : []), ...ids])];
  }
  if (taken.length) putShots(appid, idx);
  return taken.length > 0;
}
store.onRekey(remapShotLines);

/** Take screenshot `id` off one line (`file` + `key`) or off every line; a picture no line has left is deleted. */
export function detachShot(appid, id, line = null) {
  const idx = getShots(appid);
  for (const k of Object.keys(idx.lines)) {
    if (line && k !== lineId(line.file, line.key)) continue;
    idx.lines[k] = idx.lines[k].filter((x) => x !== id);
    if (!idx.lines[k].length) delete idx.lines[k];
  }
  if (!Object.values(idx.lines).some((l) => l.includes(id)) && idx.shots[id]) {
    try { fs.rmSync(path.join(dir(appid), `${id}.${idx.shots[id].ext}`), { force: true }); } catch { /* locked */ }
    delete idx.shots[id];
  }
  putShots(appid, idx);
  return idx;
}
