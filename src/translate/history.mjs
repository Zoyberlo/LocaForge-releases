// A line's history (roadmap B6): every change of a translation with its time and origin, appended to
// projects/<appid>/history-<locale>.jsonl — one JSON object per line: { t, f, k, v, o, b? } (time, file, key, the new value,
// "" = cleared, where it came from, and `b: 1` = left blank on purpose — v "" that is a translation, not a clear).
// Appending never rewrites the file, so a game of 20 000 lines stays cheap to
// save; reading builds an index per file once and keeps it until the file grows. A line's versions are read in the
// order of their time: a teammate's older wording (B9) is appended later than it was written.
// Origins (`isOrigin`): own · mt (machine, the engine not said) · mt:<engine> (google, gemini, deepl, claude, openai,
// ollama, a plugin's) · tm · repeat · ai · fix · copy · restore — what an editor's save may say (`isSaveOrigin`) — and the
// server's own import · replace · clear · team:<member>. Anything else is stored, and read, as own. Not part of the
// project's copies: a journal of what happened, a restore included.
import fs from "node:fs";
import path from "node:path";

export const ORIGIN = /^[a-z][\w.:-]{0,39}$/;
const SAVED = new Set(["own", "mt", "tm", "repeat", "ai", "fix", "copy", "restore"]), WRITTEN = new Set(["import", "replace", "clear"]);
const MT = /^mt:[a-z0-9][\w.-]{0,35}$/, TEAM = /^team:[0-9a-f]{8,16}$/, AGENT = /^agent:[a-z0-9][a-z0-9._-]{0,31}$/;
/** An origin an editor's save may carry (`/api/save`, `/api/save-many`): own, mt, mt:<engine>, tm, repeat, ai, fix,
 *  copy, restore. */
export const isSaveOrigin = (o) => typeof o === "string" && (SAVED.has(o) || MT.test(o));
/** Any origin LocaForge writes: a save's, the server's own (import, replace, clear), a teammate's (team:<member>) and
 *  an outside agent's (agent:<name> — roadmap G, ../agent/lines.mjs; only the agent routes write it, a save can't say it). */
export const isOrigin = (o) => isSaveOrigin(o) || (typeof o === "string" && (WRITTEN.has(o) || TEAM.test(o) || AGENT.test(o)));
const fileOf = (dir, locale) => path.join(dir, `history-${String(locale).replace(/[^\w-]/g, "")}.jsonl`);

// A journal whose last line a crash cut off ends without a new line: the next record would be glued to it and lost with
// it (`index` skips the torn line) — it starts on a line of its own (DEF-205).
function tornEnd(p) {
  let fd;
  try {
    fd = fs.openSync(p, "r");
    const { size } = fs.fstatSync(fd);
    if (!size) return false;
    const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}
/** Append changes: [{ f, k, v, o, t?, b? }] — `t` = when a change made elsewhere was made (a teammate's older wording); none,
 *  or not a past time, = now; `b` = the line was left blank on purpose (only with v ""). */
export function appendHistory(dir, locale, records) {
  if (!records?.length) return;
  const now = Date.now();
  const lines = records.map((r) => JSON.stringify({ t: r.t > 0 && r.t <= now ? r.t : now, f: r.f, k: r.k, v: r.v ?? "", o: isOrigin(r.o) ? r.o : "own",
    ...(r.b && !r.v ? { b: 1 } : {}) })).join("\n") + "\n";
  try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(fileOf(dir, locale), (tornEnd(fileOf(dir, locale)) ? "\n" : "") + lines, "utf8"); }
  catch { /* a journal that can't be written must never stop a save */ }
}

const cache = new Map();   // file path → { size, mtimeMs, index: Map("f\0k" → [{t, v, o}]) }
function index(dir, locale) {
  const p = fileOf(dir, locale);
  let st;
  try { st = fs.statSync(p); } catch { cache.delete(p); return new Map(); }
  const hit = cache.get(p);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.index;
  const ix = new Map();
  let text;
  try { text = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""); } catch { return ix; }   // a BOM hid the first version (inventory 36)
  for (const line of text.split("\n")) {
    if (!line) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }       // a torn last line (a crash mid-append) is skipped
    const id = `${r.f}\u0000${r.k}`;
    const list = ix.get(id);
    const v = { t: Number(r.t) || 0, v: r.v ?? "", o: isOrigin(r.o) ? r.o : "own", ...(r.b && !r.v ? { b: 1 } : {}) };
    if (list) list.push(v); else ix.set(id, [v]);
  }
  for (const list of ix.values()) if (list.length > 1) list.sort((a, b) => a.t - b.t);   // stable: one time keeps the file's order
  cache.set(p, { size: st.size, mtimeMs: st.mtimeMs, index: ix });
  return ix;
}

/** A line's versions, newest first: [{ t, v, o, b? }] (`b: 1` = blank on purpose). */
export function lineHistory(dir, locale, file, key, limit = 50) {
  const list = index(dir, locale).get(`${file}\u0000${key}`) || [];
  return list.slice(-limit).reverse();
}

/** The origin of every line's latest version: Map("f\0k" → { o, t }) — the editor's "where it came from". */
export function latestOrigins(dir, locale) {
  const out = new Map();
  for (const [id, list] of index(dir, locale)) { const last = list[list.length - 1]; out.set(id, { o: last.o, t: last.t }); }
  return out;
}
