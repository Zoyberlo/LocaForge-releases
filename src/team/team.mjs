// Team work through a shared folder (roadmap B9 — the author's call, 2026-10-09: a cloud folder — Google Drive, Dropbox,
// OneDrive, Syncthing —, no server, no accounts, works offline). The folder holds
//   locaforge-team.json   { format: "locaforge-team", version: 1, appid, game, source, target, created, by }
//   members/<id>.json     { id, name, joined, seen }       written only by that member
//   log/<id>.jsonl        that member's changes, one JSON per line, only appended, only by that member
// One writer per file: a cloud sync never has two versions of a file to reconcile. Each LocaForge appends its own
// changes as they happen (store.onChange) and reads the others' logs from where it stopped (`offsets`); a change is
// applied when it is newer than what the line has — the last change wins, per line and per field (a value, a stage tick,
// "not for translation", an assignment…), a tie going to the larger member id; the older wording of a line goes into its
// history. A change that can't be written (the folder is offline) waits in `pending` and goes with the next sync; one that
// can't be applied here (a line my extraction lacks, a tick of a stage not here yet) waits in `waiting` and is tried
// again when it may fit. The stages each member brought when starting or joining are merged — the longest list, the
// creator's names first — so no one's ticks are cut (`first`). The project's link and team state live in
// projects/<appid>/team.json — not in the project's copies.
// Log lines: { t, by, op: "v", f, k, v, mt? } a value (the same text again = only its machine mark changed: a table import
// confirmed a Machine line — applied too, DEF-11) · "p" { f, k, r, x } a stage tick · "s" { f, k, x } not for
// translation · "c" { f, k, act, c? | id, x?, at? } a comment · "a" { ls: [[f, k]…], to } lines assigned · "o" { r, to }
// a stage's owner · "g" { names, lead? } the stages (lead: the team creator's starting list).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "../translate/store.mjs";
import { latestOrigins } from "../translate/history.mjs";
import { isRussian, NO_RUSSIAN } from "../translate/russian.mjs";

export const TEAM_FILE = "locaforge-team.json";
const FORMAT = "locaforge-team", MEMBER = /^[0-9a-f]{8,16}$/, LOG = /^([0-9a-f]{8,16})\.jsonl$/, SEEN_EVERY = 60000;
// A time below FIRST is a member's starting state (time 1: their project as it was when they started or joined), not a
// change — a change's time is milliseconds since 1970, far above.
const FIRST = 1e9;
const sid = (f, k) => `${f}\u0000${k}`;
const stateFile = (appid) => path.join(store.paths(appid).dir, "team.json");
const states = new Map();                       // appid → the team state, read once

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
function writeJsonAtomic(p, o, pretty = false) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(o, null, pretty ? 1 : 0), "utf8");
  fs.renameSync(tmp, p);
}
const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);

/** The team state of a project, or null when it isn't in a team. */
export function teamState(appid) {
  if (!appid) return null;
  if (states.has(appid)) return states.get(appid);
  const s = store.readJSON(stateFile(appid));      // unreadable → moved aside, as the project's files are (DEF-52)
  const ok = s && s.version === 1 && s.folder && MEMBER.test(s.me?.id || "") ? s : null;
  if (ok && !ok.first) { ok.first = {}; ok.legacy = true; }   // linked before the starting stages were merged: read once (legacyFirst)
  if (ok) for (const k of ["offsets", "clock", "removed", "assign", "stageOwners", "authors", "ticks"]) ok[k] ||= {};
  if (ok) { ok.pending ||= []; ok.waiting ||= []; }
  states.set(appid, ok);
  return ok;
}
function saveState(appid, s) { states.set(appid, s); writeJsonAtomic(stateFile(appid), s); }

let last = 0;
const now = () => (last = Math.max(Date.now(), last + 1));

/** The folder's team file, or null. */
export function readTeam(folder) {
  const t = readJson(path.join(folder, TEAM_FILE));
  return t?.format === FORMAT && t.version === 1 && t.appid ? t : null;
}

// ── writing my changes ──
// the file's last byte is not a line end (missing or empty → false)
function endsOpen(p) {
  let fd;
  try {
    fd = fs.openSync(p, "r");
    const { size } = fs.fstatSync(fd), b = Buffer.alloc(1);
    return size > 0 && fs.readSync(fd, b, 0, 1, size - 1) === 1 && b[0] !== 0x0a;
  } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function append(s, ops) {
  if (!ops.length) return;
  s.pending.push(...ops);
  flush(s);
}
/** My log gets what waits; an offline folder keeps it waiting (`error`). The folder is never created here: one that
 *  isn't there (a cloud drive not mounted, a folder moved) is offline, not new. A log that doesn't end with a line end
 *  (a write cut off by a full disk — its ops are still waiting) gets one first: the next op would be glued to the torn
 *  line, and a reader skips a line that isn't JSON (DEF-53). */
function flush(s) {
  if (!s.pending.length) return true;
  if (!fs.existsSync(path.join(s.folder, TEAM_FILE))) { s.error = "folder"; return false; }
  try {
    fs.mkdirSync(path.join(s.folder, "log"), { recursive: true });
    const log = path.join(s.folder, "log", `${s.me.id}.jsonl`);
    fs.appendFileSync(log, (endsOpen(log) ? "\n" : "") + s.pending.map((o) => JSON.stringify(o)).join("\n") + "\n", "utf8");
    s.pending = []; s.error = "";
    return true;
  } catch (e) { s.error = e.code === "ENOENT" ? "folder" : e.message; return false; }
}
const tick = (s, field, t, by) => { s.clock[field] = [t, by]; };
/** What a change does to the team's own view of the project (authors, stage ticks, assignments, owners). */
function note(s, op) {
  if (op.op === "v") { if (op.v || op.blank) s.authors[sid(op.f, op.k)] = op.by; else delete s.authors[sid(op.f, op.k)]; }
  else if (op.op === "p") { const k = `${sid(op.f, op.k)}\u0000${op.r}`; if (op.x) s.ticks[k] = op.by; else delete s.ticks[k]; }
  else if (op.op === "o") { if (op.to) s.stageOwners[op.r] = op.to; else delete s.stageOwners[op.r]; }
  else if (op.op === "c" && op.act === "remove") s.removed[op.id] = 1;
}
const fieldOf = (op) => (op.op === "v" ? `v\u0000${sid(op.f, op.k)}` : op.op === "p" ? `p\u0000${sid(op.f, op.k)}\u0000${op.r}`
  : op.op === "s" ? `s\u0000${sid(op.f, op.k)}` : op.op === "o" ? `o\u0000${op.r}` : op.op === "g" ? "g"
    : op.op === "c" && op.act === "resolve" ? `c\u0000${op.id}` : null);

/** store.onChange → my log: the changes of the team's language, made here. */
function record(appid, locale, changes) {
  const s = teamState(appid);
  if (!s || s.locale !== locale) return;
  const ops = [];
  for (const c of changes) {
    const t = now(), base = { t, by: s.me.id };
    let op = null;
    if (c.kind === "value") op = { ...base, op: "v", f: c.f, k: c.k, v: c.v || "", ...(c.mt ? { mt: true } : {}), ...(c.blank && !c.v ? { blank: true } : {}) };
    else if (c.kind === "proof") op = { ...base, op: "p", f: c.f, k: c.k, r: c.round, x: !!c.value };
    else if (c.kind === "skip") op = { ...base, op: "s", f: c.f, k: c.k, x: !!c.value };
    else if (c.kind === "stages") { op = { ...base, op: "g", names: c.names }; s.restage = true; }   // a waiting tick may fit now
    else if (c.kind === "comment") op = { ...base, op: "c", f: c.f, k: c.k, act: c.act, ...(c.c ? { c: c.c } : {}), ...(c.id ? { id: c.id } : {}), ...(c.act === "resolve" ? { x: c.value !== false, at: c.at } : {}) };
    if (!op) continue;
    const field = fieldOf(op);
    if (field) tick(s, field, t, s.me.id);
    note(s, op);
    ops.push(op);
  }
  append(s, ops);
  saveState(appid, s);
}
store.onChange(record);

// ── the snapshot a member brings in: their project as it is (values with their history's time, the rest older than
// anything said in the team; the stages marked `lead` when they start the team) ──
function snapshotOps(appid, locale, me, { lead = false } = {}) {
  const loc = store.getLocale(appid, locale), times = latestOrigins(store.paths(appid).dir, locale), ops = [];
  const at = (f, k) => times.get(sid(f, k))?.t || 1;
  for (const f in loc.entries || {}) for (const k in loc.entries[f]) {
    const v = loc.entries[f][k];
    if (v) ops.push({ t: at(f, k), by: me, op: "v", f, k, v, ...(loc.mt?.[f]?.[k] ? { mt: true } : {}) });
  }
  // lines left blank on purpose are translations too (an empty one)
  for (const f in loc.blank || {}) for (const k in loc.blank[f]) {
    if (loc.blank[f][k] && !loc.entries?.[f]?.[k]) ops.push({ t: at(f, k), by: me, op: "v", f, k, v: "", blank: true, ...(loc.mt?.[f]?.[k] ? { mt: true } : {}) });
  }
  for (const f in loc.proof || {}) for (const k in loc.proof[f]) (loc.proof[f][k] || []).forEach((x, r) => { if (x) ops.push({ t: 1, by: me, op: "p", f, k, r, x: true }); });
  for (const f in loc.skip || {}) for (const k in loc.skip[f]) if (loc.skip[f][k]) ops.push({ t: 1, by: me, op: "s", f, k, x: true });
  const rounds = loc.meta?.proofRounds || 0;
  if (rounds) { const names = [...(loc.meta?.stageNames || [])].slice(0, rounds); while (names.length < rounds) names.push(""); ops.push({ t: 1, by: me, op: "g", names, ...(lead ? { lead: true } : {}) }); }
  const comments = store.getComments(appid, locale);
  for (const id in comments) {
    const [f, k] = id.split("\u0000");
    for (const c of comments[id]) ops.push({ t: Number(c.t) || 1, by: me, op: "c", f, k, act: "add", c });
  }
  return ops;
}

function writeMember(s, { joined = false } = {}) {
  if (!fs.existsSync(path.join(s.folder, TEAM_FILE))) { if (joined) throw new Error("folder"); return; }   // offline: not now
  const p = path.join(s.folder, "members", `${s.me.id}.json`);
  const cur = readJson(p) || {};
  try { writeJsonAtomic(p, { id: s.me.id, name: s.me.name, joined: cur.joined || Date.now(), seen: Date.now() }, true); s.seenAt = Date.now(); }
  catch (e) { if (joined) throw e; }
}
// `id` = the member id (tests only; a new one otherwise)
function link(appid, folder, team, name, { lead = false, id = "" } = {}) {
  const s = { version: 1, folder, locale: team.target, game: team.game || "", me: { id: MEMBER.test(id) ? id : crypto.randomBytes(4).toString("hex"), name },
    joined: Date.now(), offsets: {}, clock: {}, removed: {}, assign: {}, stageOwners: {}, authors: {}, ticks: {}, pending: [], first: {}, waiting: [] };
  writeMember(s, { joined: true });
  const ops = snapshotOps(appid, s.locale, s.me.id, { lead });
  for (const op of ops) {
    if (op.op === "g") { s.first[op.by] = firstOf(op); continue; }   // my starting stages: merged with the others' (syncTeam)
    const field = fieldOf(op);
    if (field) tick(s, field, op.t, op.by);
    note(s, op);
  }
  append(s, ops);
  saveState(appid, s);
  return s;
}

// ── the stages each member brought: the longer list ranks first, the creator's (`lead`) on equal length, then the larger
// member id; the stages = the longest list, each name from the first list that has one (applyRemote "first-stages") ──
const firstOf = (op) => ({ names: op.names.slice(0, 20).map((n) => String(n ?? "")), ...(op.lead ? { lead: true } : {}) });
const rankOf = (x) => 2 * x.names.length + (x.lead ? 1 : 0);
const firstLists = (s) => Object.entries(s.first)
  .sort(([ia, a], [ib, b]) => rankOf(b) - rankOf(a) || (ia < ib ? 1 : ia > ib ? -1 : 0)).map(([, x]) => x.names);

/** A team state linked before the starting stages were merged (2026-10-11): every member's starting stages and starting
 *  ticks, read from the logs once (mine included) — the stages a clash of lists cut come back, and their ticks with
 *  them. null = the folder is away (next time). */
function legacyFirst(s, files) {
  const ops = [];
  for (const name of files) {
    const m = LOG.exec(name);
    if (!m) continue;
    let text;
    try { text = fs.readFileSync(path.join(s.folder, "log", name), "utf8"); } catch { return null; }
    for (const line of text.split("\n")) {
      let op; try { op = JSON.parse(line); } catch { continue; }
      if (op?.by === m[1] && op.t < FIRST && ((op.op === "g" && Array.isArray(op.names)) || (op.op === "p" && op.x))) ops.push(op);
    }
  }
  return ops;
}

/** The source's size and time: a re-extraction changes it (a line that waited may be there now). */
function sourceSig(appid) {
  try { const st = fs.statSync(store.paths(appid).source); return `${st.size}:${st.mtimeMs}`; } catch { return ""; }
}
const waitKey = (op) => fieldOf(op) || `c\u0000${op.act}\u0000${op.act === "add" ? op.c?.id : op.id}`;

/** Start a team for this project in `folder` (empty of another team) → its view. `id` = tests only. */
export function createTeam(appid, folder, { name, locale = "uk", id } = {}) {
  const who = cleanName(name);
  if (!who) throw new Error("name");
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error("folder");
  if (fs.existsSync(path.join(folder, TEAM_FILE))) throw new Error("taken");
  if (isRussian(locale)) throw new Error(NO_RUSSIAN);
  const g = store.getGame(appid);
  if (!g) throw new Error("project");
  const team = { format: FORMAT, version: 1, appid: String(appid), game: g.name || String(appid), source: g.source || "en", target: locale, created: Date.now(), by: who };
  writeJsonAtomic(path.join(folder, TEAM_FILE), team, true);
  link(appid, folder, team, who, { lead: true, id });
  return teamView(appid);
}

/** Join the team whose folder this is → its view (after the first sync). `checkGame: false` and `id` = tests only. */
export function joinTeam(appid, folder, { name, checkGame = true, id } = {}) {
  const who = cleanName(name);
  if (!who) throw new Error("name");
  const team = readTeam(folder);
  if (!team) throw new Error("no-team");
  if (checkGame && team.appid !== String(appid)) { const e = new Error("other-game"); e.game = team.game; throw e; }
  if (isRussian(team.target)) throw new Error(NO_RUSSIAN);     // a team folder's language is the folder's say (DEF-32)
  if (!store.getGame(appid)) throw new Error("project");
  link(appid, folder, team, who, { id });
  syncTeam(appid);
  return teamView(appid);
}

/** Leave the team: the link goes, the project stays as it is (and my log stays in the folder). */
export function leaveTeam(appid) {
  try { fs.rmSync(stateFile(appid), { force: true }); } catch { /* */ }
  states.set(appid, null);
}

/** Read the others' changes from where this LocaForge stopped, apply what is newer, send what waits → { applied,
 *  lines: [{ file, key }], comments, stages, error }. `name` = my name now (a change goes into my member file).
 *  `again` (resyncTeam): every log is read from the start and everything waiting is tried. */
export function syncTeam(appid, { name, again = false } = {}) {
  const s = teamState(appid);
  if (!s) return null;
  const who = cleanName(name);
  if (who && who !== s.me.name) { s.me.name = who; writeMember(s); }
  else if (!s.seenAt || Date.now() - s.seenAt > SEEN_EVERY) writeMember(s);
  flush(s);
  // no extraction to apply to (missing, being written again, moved aside as damaged): the logs aren't read — read and not
  // applied, the others' changes were lost until "Read everything again" (inventory 33)
  if (!sourceSig(appid)) return { applied: 0, lines: [] };
  const backup = structuredClone(s);                      // what a failed write puts back (DEF-142)
  let files;
  try { files = fs.readdirSync(path.join(s.folder, "log")); }
  catch { s.error = "folder"; saveState(appid, s); return { applied: 0, lines: [], error: s.error }; }
  const incoming = [];
  if (s.legacy) { const old = legacyFirst(s, files); if (old) { incoming.push(...old); delete s.legacy; } }
  for (const name of files) {
    const m = LOG.exec(name);
    if (!m || m[1] === s.me.id) continue;
    const p = path.join(s.folder, "log", name);
    let size;
    try { size = fs.statSync(p).size; } catch { continue; }
    let from = s.offsets[m[1]] || 0;
    if (size < from) from = 0;                           // the file was replaced: read it again (applying is idempotent)
    if (size === from) continue;
    const buf = Buffer.alloc(size - from);
    try { const fd = fs.openSync(p, "r"); try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); } } catch { continue; }
    const end = buf.lastIndexOf(0x0a);                  // a line still being written waits for the next sync
    if (end < 0) continue;
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      let op; try { op = JSON.parse(line); } catch { continue; }
      if (op && typeof op === "object" && op.by === m[1] && Number.isFinite(op.t)) incoming.push(op);
    }
    s.offsets[m[1]] = from + end + 1;
  }
  // what waited — a line my extraction lacked, a tick of a stage not here yet — is tried again when it may fit now: the
  // source was extracted again, the stages changed (here or in what came), every log is read again
  const sig = sourceSig(appid), restaged = s.restage || incoming.some((o) => o.op === "g");
  const keep = [];
  for (const w of s.waiting) { if (again || (w.why === "line" ? sig !== s.waitSrc : w.why === "comment" ? incoming.some((o) => o.op === "c") : restaged)) incoming.push(w.op); else keep.push(w); }
  delete s.restage;
  incoming.sort((a, b) => a.t - b.t || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
  const times = incoming.some((o) => o.op === "v") ? latestOrigins(store.paths(appid).dir, s.locale) : null;
  // newer than what the field has — or the very change it has, read again: applied again, which changes nothing when
  // the line already says it (and brings it back when it was lost)
  const newer = (cur, op) => !cur || cur[0] < op.t || (cur[0] === op.t && cur[1] <= op.by);
  const apply = [], from = new Map(), before = new Map();   // an apply op → the log's op and its field · a field's clock before
  // A member's starting state: its ticks and "not for translation" (time 1) come before its values (their history's
  // time) but belong to them — so that member's first value of the line, applied after them, is no new translation over
  // a tick ("changed after a tick", DEF-20) or over a skip (un-skipped, DEF-21). Its later values are.
  const started = new Set(), valued = new Set();       // "p|s\0member\0line" applied from a starting state · "member\0line"
  let changes = 0, firstStages = false;
  for (const op of incoming) {
    if (op.op === "a") {
      // a line that isn't [group, key] (a broken or newer log) is passed over: it threw past the restore, and every later
      // change of the batch was lost (inventory 33)
      for (const pair of Array.isArray(op.ls) ? op.ls : []) {
        if (!Array.isArray(pair)) continue;
        const [f, k] = pair;
        const field = `a\u0000${sid(f, k)}`;
        if (!newer(s.clock[field], op)) continue;
        tick(s, field, op.t, op.by);
        const was = s.assign[sid(f, k)];
        if (op.to) s.assign[sid(f, k)] = op.to; else delete s.assign[sid(f, k)];
        if (was !== s.assign[sid(f, k)]) changes++;
      }
      continue;
    }
    if (op.op === "g" && op.t < FIRST) {                 // a member's stages when they started or joined: merged below
      if (Array.isArray(op.names)) { s.first[op.by] = firstOf(op); firstStages = true; }
      continue;
    }
    if (op.op === "c" && op.act !== "resolve") {         // a comment is added once and removed for good
      if (op.act === "add" && (!op.c?.id || s.removed[op.c.id])) continue;
      if (op.act === "remove") s.removed[op.id] = 1;
      const a = { kind: "comment", f: op.f, k: op.k, act: op.act, c: op.c, id: op.id };
      apply.push(a); from.set(a, { op, field: null });
      continue;
    }
    const field = fieldOf(op);
    if (!field || (op.op === "v" && typeof op.v !== "string") || (op.op === "g" && !Array.isArray(op.names))) continue;
    const who = `${op.by}\u0000${sid(op.f, op.k)}`, firstValue = op.op === "v" && !valued.has(who);
    if (op.op === "v") valued.add(who);
    let cur = s.clock[field];
    if (!cur && op.op === "v") { const h = times?.get(sid(op.f, op.k)); if (h && !String(h.o).startsWith("team:")) cur = [h.t, s.me.id]; }
    if (!newer(cur, op)) {                               // older: the line keeps the newer change; an older wording goes into its history
      if (op.op === "v" && op.v) apply.push({ kind: "past", f: op.f, k: op.k, v: op.v, by: op.by, t: op.t < FIRST ? 0 : op.t });
      continue;
    }
    if (!before.has(field)) before.set(field, s.clock[field]);
    tick(s, field, op.t, op.by);
    if (op.op === "o") { const was = s.stageOwners[op.r]; note(s, op); if (was !== s.stageOwners[op.r]) changes++; continue; }
    let a = null;
    if (op.op === "v") {
      a = { kind: "value", f: op.f, k: op.k, v: op.v, mt: !!op.mt, ...(op.blank === true && !op.v ? { blank: true } : {}), by: op.by };
      if (firstValue && started.has(`s\u0000${who}`)) a.keepSkip = true;
      if (firstValue && started.has(`p\u0000${who}`)) a.tickedWith = true;
    }
    else if (op.op === "p") a = { kind: "proof", f: op.f, k: op.k, round: op.r, value: !!op.x };
    else if (op.op === "s") a = { kind: "skip", f: op.f, k: op.k, value: !!op.x };
    else if (op.op === "g") a = { kind: "stages", names: op.names };
    else if (op.op === "c") a = { kind: "comment", f: op.f, k: op.k, act: "resolve", id: op.id, value: op.x !== false, at: op.at };
    if (a) { apply.push(a); from.set(a, { op, field }); }
    if (op.t < FIRST && op.x && (op.op === "p" || op.op === "s")) started.add(`${op.op}\u0000${who}`);
  }
  // no one has changed the stages since they started: the stages are every member's starting lists merged
  if (firstStages && !(s.clock.g?.[0] >= FIRST)) apply.unshift({ kind: "first-stages", lists: firstLists(s) });
  let done;
  try { done = store.applyRemote(appid, s.locale, apply); }
  catch (e) {                                            // the write failed: the offsets and the clock stay, the next sync reads and applies it all again (applying is idempotent)
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s, backup);
    throw e;
  }
  // what couldn't be applied waits — its field keeps the time it had, so the change is still newer when it fits
  const missed = new Map(done.skipped.map((x) => [x.op, x.why]));
  const waiting = new Map(keep.map((w) => [waitKey(w.op), w]));
  for (const a of apply) {
    const src = from.get(a);
    if (!src) continue;
    const why = missed.get(a);
    if (!why) { if (src.op.op === "v" || src.op.op === "p") note(s, src.op); continue; }
    if (src.field) { const b = before.get(src.field); if (b) s.clock[src.field] = b; else delete s.clock[src.field]; }
    if (why === "stage" && !(src.op.t > (s.clock.g?.[0] || 0))) continue;   // the stages changed after this tick: its stage is gone
    if (why === "comment" && s.removed[src.op.id]) continue;   // its comment was removed for good: nothing to wait for
    const k = waitKey(src.op), w = waiting.get(k);
    if (!w || w.op.t < src.op.t || (w.op.t === src.op.t && w.op.by <= src.op.by)) waiting.set(k, { why, op: src.op });
  }
  s.waiting = [...waiting.values()];
  s.waitSrc = sig;
  s.lastSync = Date.now();
  if (!s.pending.length) s.error = "";
  saveState(appid, s);
  // the changed lines as the editor holds them, to update in place (a big batch: reload instead)
  const loc = done.lines.length && done.lines.length <= 2000 ? store.getLocale(appid, s.locale) : null;
  const lines = loc ? done.lines.map(({ file: f, key: k }) => ({ file: f, key: k, target: loc.entries?.[f]?.[k] || "", mt: !!loc.mt?.[f]?.[k],
    ...(!loc.entries?.[f]?.[k] && loc.blank?.[f]?.[k] ? { blank: true } : {}),
    proof: loc.proof?.[f]?.[k] || [], skip: !!loc.skip?.[f]?.[k], changed: !!loc.changed?.[f]?.[k], by: s.authors[sid(f, k)] || "" })) : [];
  return { applied: changes + done.count, lines, reload: done.lines.length > 2000, comments: done.comments, stages: done.stages, error: s.error || "" };
}

/** Assign lines ([{ file, key }]) to a member (`to` = their id; null = nobody). */
export function assignLines(appid, lines, to) {
  const s = teamState(appid);
  if (!s) return null;
  const ls = (lines || []).filter((l) => typeof l?.file === "string" && l.key != null).map((l) => [l.file, String(l.key)]);
  if (!ls.length) return teamView(appid);
  const t = now();
  for (const [f, k] of ls) { tick(s, `a\u0000${sid(f, k)}`, t, s.me.id); if (to) s.assign[sid(f, k)] = to; else delete s.assign[sid(f, k)]; }
  append(s, [{ t, by: s.me.id, op: "a", ls, to: to || null }]);
  saveState(appid, s);
  return teamView(appid);
}

/** A stage's owner — who does that stage (`to` = a member id; null = anyone). */
export function setStageOwner(appid, round, to) {
  const s = teamState(appid);
  if (!s || !(Number(round) >= 0)) return null;
  const op = { t: now(), by: s.me.id, op: "o", r: Number(round), to: to || null };
  tick(s, fieldOf(op), op.t, op.by);
  note(s, op);
  append(s, [op]);
  saveState(appid, s);
  return teamView(appid);
}

/** Read every log again from the start and try everything that waits: each field's newest change is applied again, so
 *  whatever this PC lost of the team's work comes back (and what it has stays as it is). */
export function resyncTeam(appid) {
  const s = teamState(appid);
  if (!s) return null;
  s.offsets = {};
  saveState(appid, s);
  return syncTeam(appid, { again: true });
}

/** What the editor shows: the members with their progress, the assignments, the stages' owners. */
export function teamView(appid) {
  const s = teamState(appid);
  if (!s) return { linked: false };
  const members = new Map(), blank = (id, name, seen) => ({ id, name, seen, translated: 0, assigned: 0, assignedDone: 0, ticked: 0 });
  try {
    for (const n of fs.readdirSync(path.join(s.folder, "members"))) {
      const m = /^([0-9a-f]{8,16})\.json$/.exec(n);
      const o = m ? readJson(path.join(s.folder, "members", n)) : null;
      if (o && o.id === m[1]) members.set(o.id, blank(o.id, cleanName(o.name) || o.id, Number(o.seen) || 0));
    }
  } catch { /* the folder is away: what this PC knows */ }
  if (!members.has(s.me.id)) members.set(s.me.id, blank(s.me.id, s.me.name, Date.now()));
  // a line translated: a text, or left blank on purpose
  const loc = store.getLocale(appid, s.locale), has = (id) => { const [f, k] = id.split("\u0000"); return !!loc.entries?.[f]?.[k] || !!loc.blank?.[f]?.[k]; };
  const stat = (id) => members.get(id) || members.set(id, blank(id, id, 0)).get(id);
  for (const [line, id] of Object.entries(s.authors)) if (has(line)) stat(id).translated++;
  for (const [line, id] of Object.entries(s.assign)) { const m = stat(id); m.assigned++; if (has(line)) m.assignedDone++; }
  for (const id of Object.values(s.ticks)) stat(id).ticked++;
  return { linked: true, folder: s.folder, locale: s.locale, game: s.game, me: s.me, members: [...members.values()].sort((a, b) => (b.id === s.me.id) - (a.id === s.me.id) || a.name.localeCompare(b.name)),
    assign: s.assign, stageOwners: s.stageOwners, pending: s.pending.length, lastSync: s.lastSync || 0, error: s.error || "" };
}
