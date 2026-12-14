// A game's history of changes (docs/PLAN-GAME-PAGE-2026-12.md step 5): what the game page's «Історія змін» shows and
// what prefills the installer's «Що нового для гравців». Two sources:
// - the LINES: projects/<appid>/history-<locale>.jsonl (./history.mjs) already holds every translation change with its
//   time and origin — summed here per day and origin group, as distinct lines;
// - the EVENTS: projects/<appid>/events.jsonl, appended here — what the line journal can't say: the text found again
//   (its diff), Steam's update seen, an install or a removal, a package built, a stage ticked, an import, a restore or a
//   reset of the project. One JSON object per line: { t, k, …fields } (time, kind). Appending never rewrites the file;
//   a torn last line (a crash) is skipped on read and the next record starts on a line of its own.
// Days are the server's local dates. Reads are soft: no file → nothing.
import fs from "node:fs";
import path from "node:path";

export const EVENTS_FILE = "events.jsonl";
export const EVENT_KINDS = new Set(["extract", "update", "install", "remove", "package", "stage", "import", "restore", "reset"]);
const journalOf = (dir, locale) => path.join(dir, `history-${String(locale).replace(/[^\w-]/g, "")}.jsonl`);

function readLines(p) {
  let text;
  try { text = fs.readFileSync(p, "utf8"); } catch { return []; }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === "object" && Number.isFinite(r.t)) out.push(r); } catch { /* a torn line */ }
  }
  return out;
}
function endsTorn(p) {
  try { const s = fs.readFileSync(p); return s.length > 0 && s[s.length - 1] !== 0x0a; } catch { return false; }
}

/** Append one event `{k, …}` (k one of EVENT_KINDS) to the game's events.jsonl, with `t` = now unless given. Never throws. */
export function appendEvent(dir, ev) {
  if (!dir || !ev || !EVENT_KINDS.has(ev.k)) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, EVENTS_FILE);
    const rec = { t: Number.isFinite(ev.t) ? ev.t : Date.now(), ...ev };
    fs.appendFileSync(p, (endsTorn(p) ? "\n" : "") + JSON.stringify(rec) + "\n");
    return true;
  } catch { return false; }
}
/** The game's events, oldest first (soft). */
export const readEvents = (dir) => (dir ? readLines(path.join(dir, EVENTS_FILE)) : []);

/** A journal origin's group for the summary: mt (any engine) · tm (memory, repeats) · own · ai · fix · copy · restore ·
 *  import · replace · clear · team · agent:<name> (each agent apart — their work is told by name). */
export function originGroup(o) {
  const s = typeof o === "string" ? o : "";
  if (s === "mt" || s.startsWith("mt:")) return "mt";
  if (s === "tm" || s === "repeat") return "tm";
  if (s.startsWith("team:")) return "team";
  if (/^agent:[a-z0-9][a-z0-9._-]{0,31}$/.test(s)) return s;
  return ["ai", "fix", "copy", "restore", "import", "replace", "clear"].includes(s) ? s : "own";
}
const pad = (n) => String(n).padStart(2, "0");
/** A time's local date, YYYY-MM-DD. */
export const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/**
 * The history by day, newest first: [{ day, lines: {group: distinct lines}, events: [newest first] }] and how many days
 * there are. `days` > 0 = only the newest that many. An event of another language (`locale` set and not this one) is
 * left out; an event with no `locale` is the game's.
 */
export function changes(dir, locale, { days = 0 } = {}) {
  const byDay = new Map(), seen = new Map();
  const at = (d) => { let x = byDay.get(d); if (!x) byDay.set(d, (x = { day: d, lines: {}, events: [] })); return x; };
  for (const r of readLines(journalOf(dir, locale))) {
    const d = dayOf(r.t), g = originGroup(r.o), id = `${d}\0${g}`;
    let s = seen.get(id);
    if (!s) seen.set(id, (s = new Set()));
    s.add(`${r.f}\0${r.k}`);
    at(d).lines[g] = s.size;
  }
  for (const e of readEvents(dir)) if (!e.locale || e.locale === locale) at(dayOf(e.t)).events.push(e);
  const all = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  for (const d of all) d.events.sort((a, b) => b.t - a.t);
  return { days: days > 0 ? all.slice(0, days) : all, total: all.length };
}

/**
 * What changed since the last package of this language (the installer's «Що нового для гравців»): the last package
 * (`{t, version}` or null), the distinct lines changed after it (`lines`) and per origin group (`byGroup`), and the
 * text found again after it (`extracts`: how many times; `added` / `changed` / `removed` summed).
 */
export function sincePackage(dir, locale) {
  const ev = readEvents(dir);
  let last = null;
  for (const e of ev) if (e.k === "package" && (!e.locale || e.locale === locale) && (!last || e.t >= last.t)) last = e;
  const since = last?.t || 0, all = new Set(), groups = new Map();
  for (const r of readLines(journalOf(dir, locale))) {
    if (r.t <= since) continue;
    const id = `${r.f}\0${r.k}`, g = originGroup(r.o);
    all.add(id);
    let s = groups.get(g);
    if (!s) groups.set(g, (s = new Set()));
    s.add(id);
  }
  const text = { extracts: 0, added: 0, changed: 0, removed: 0 };
  for (const e of ev) {
    if (e.k !== "extract" || e.t <= since) continue;
    text.extracts++;
    for (const k of ["added", "changed", "removed"]) text[k] += Number(e.diff?.[k]) || 0;
  }
  return { package: last ? { t: last.t, version: last.version || null } : null, lines: all.size,
    byGroup: Object.fromEntries([...groups].map(([g, s]) => [g, s.size])), text };
}
