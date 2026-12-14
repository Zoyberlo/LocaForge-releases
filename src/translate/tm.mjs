// Translation memory (roadmap B5): the translated lines of every project, for
//   · matches beside the line being translated — similar source texts with a % (70 and up), the closest first;
//   · exact matches for auto-translate — a line the memory already knows is not sent to a machine engine;
//   · a search across all games (how a word was translated before).
// Built from the projects' own files (store.translatedLines), so there is no second copy to keep in step: each project's
// part is cached and rebuilt when its locale, source or game file changes (mtime + size) — a save is in the memory at
// the next query.
// A % compares the texts with letter case, runs of spaces and the game's markup ({0}, <b>, %d, \n — ./mask.mjs) set
// aside: "You have {0} coins" and "You have %d coins" are a 99 % match, and the memory's translation gets the line's own
// markup back (adaptMarkup). 100 % = exactly the same text.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../root.mjs";
import * as store from "./store.mjs";
import { MARKUP, firstLetterAt, markKind } from "./mask.mjs";

export const TM_MIN = 70;                     // the lowest % worth showing — below it, editing takes longer than typing
const CANDIDATES = 200;                       // per project, the units sharing the most words that get a precise %
const LONG = 4e6;                             // characters × characters above this: the % compares words only (speed)

/** A text as a % compares it: lower case, markup → one neutral character, spaces collapsed. */
export function comparable(text) {
  return String(text ?? "").replace(MARKUP, "\u0001").toLowerCase().replace(/\s+/g, " ").trim();
}
const tokensOf = (cmp) => cmp.match(/[\p{L}\p{N}]+|\u0001/gu) || [];   // words and markup pieces, punctuation aside
const wordsOf = (tokens) => tokens.filter((w) => w.length > 1);        // the ones worth an index (a markup piece is one character)

/** Edit distance (Levenshtein) between two strings or two arrays. */
function distance(a, b) {
  if (a.length < b.length) [a, b] = [b, a];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j), cur = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const share = (x, y) => 1 - distance(x, y) / Math.max(x.length, y.length, 1);
// the most a share can be: an edit distance is at least the difference in length → the shorter / the longer
const ratio = (x, y) => (x === y ? 1 : Math.min(x, y) / Math.max(x, y));

/** How alike two source texts are, 0–100: 100 = the same text, 99 = the same but for letter case, spaces or markup,
 *  else the mean of the characters that stay and the words that stay, at most 98. Characters alone overrate short
 *  texts with different words ("Save game" ~ "Start Game" = 70 %); words alone underrate a changed letter or a "?"
 *  ("Quit?" ~ "Quit"). Very long texts: words only. `ac` / `bc` = their comparable(). */
export function percent(a, b, ac = comparable(a), bc = comparable(b)) {
  return atLeast(a, b, ac, bc, 0);
}
/** percent(), for a caller that needs `floor` % or more (tmMatch): -1 when even keeping every character could not lift
 *  the words' share to `floor` — the character distance, the costly part, is then not computed. `at` = ac's tokens. */
function atLeast(a, b, ac, bc, floor, at = tokensOf(ac)) {
  if (a === b) return 100;
  if (ac === bc) return 99;
  const words = share(at, tokensOf(bc));
  if (ac.length * bc.length > LONG) return Math.min(98, Math.floor(words * 100));
  if (((ratio(ac.length, bc.length) + words) / 2) * 100 + 1e-9 < floor) return -1;
  const sim = (share(ac, bc) + words) / 2;
  return Math.min(98, Math.floor(sim * 100));
}

/** The highest % percent() could give two texts, from their lengths alone — what tmMatch checks before any distance:
 *  each share is at most the shorter / the longer, of the characters (`ac` / `bc` = the comparable()) and of the tokens
 *  (`an` / `bn` = how many). Not the characters alone: punctuation is no token, so "OK" ~ "OK." is 83 % while its
 *  characters keep only 2 of 3. Not floored. */
export function maxPercent(ac, bc, an = tokensOf(ac).length, bn = tokensOf(bc).length) {
  const words = ratio(an, bn);
  return 100 * (ac.length * bc.length > LONG ? words : (ratio(ac.length, bc.length) + words) / 2);
}

/** The memory's translation with the line's own markup: when the line and the memory's source carry the same NUMBER of
 *  markup pieces, the k-th occurrence of a piece in the memory's source becomes the line's piece at that position,
 *  wherever the translation has it ("{0}" → "%d", order kept as the translator put it). Otherwise — or when the markup is
 *  already the same — the translation as it is. → { text, changed }
 *  Only piece for like piece: a placeholder for a placeholder, an opening tag for an opening tag… The same pieces in
 *  another order, or pieces of other kinds at a position, leave the translation as it is — mapped by position anyway,
 *  `<b>{0}</b> hit` from `{0} <b>x</b> hit` became `<b> {0}x</b> вдарив` (DEF-210). */
export function adaptMarkup(lineSource, memSource, memTarget) {
  const a = String(lineSource ?? "").match(MARKUP) || [], b = String(memSource ?? "").match(MARKUP) || [];
  if (!b.length || a.length !== b.length || a.every((m, i) => m === b[i])) return { text: memTarget, changed: false };
  const shape = (m) => { const k = markKind(m); return k !== "tag" ? k : /^<\/|^\[\//.test(m) ? "close" : /\/[>\]]$/.test(m) ? "self" : "open"; };
  if ([...a].sort().join("\u0000") === [...b].sort().join("\u0000") || a.some((m, i) => shape(m) !== shape(b[i]))) return { text: memTarget, changed: false };
  const at = new Map();                       // a piece of the memory's source → its positions there
  b.forEach((m, i) => { let p = at.get(m); if (!p) at.set(m, (p = [])); p.push(i); });
  const met = new Map();                      // a piece → how many times the translation had it so far
  let changed = false;
  const text = String(memTarget).replace(MARKUP, (m) => {
    const p = at.get(m);
    if (!p) return m;                         // a piece the source doesn't have — the translator's own, keep it
    const k = met.get(m) || 0;
    met.set(m, k + 1);
    const to = a[p[Math.min(k, p.length - 1)]];
    if (to !== m) changed = true;
    return to;
  });
  return { text, changed };
}

/** Letter case of the memory's translation as the line has it, the markup never touched ({name} stays {name}): a line
 *  in capitals gets capitals; a line not in capitals, from a memory line in capitals, gets lower case — then the first
 *  letter follows the line's ("CONTINUE → ПРОДОВЖУЙТЕ" for "Continue" → "Продовжуйте"; "On → Увімкнено" for "on" →
 *  "увімкнено"). → { text, changed } */
export function adaptCase(lineSource, memSource, memTarget) {
  const caps = (s) => { const l = String(s ?? "").replace(MARKUP, "").replace(/[^\p{L}]/gu, ""); return l.length > 1 && l === l.toUpperCase() && l !== l.toLowerCase(); };
  const outside = (s, fn) => {
    let out = "", at = 0;
    for (const m of s.matchAll(MARKUP)) { out += fn(s.slice(at, m.index)) + m[0]; at = m.index + m[0].length; }
    return out + fn(s.slice(at));
  };
  const was = String(memTarget ?? "");
  const lineCaps = caps(lineSource), memCaps = caps(memSource);
  let t = was;
  if (lineCaps && !memCaps) t = outside(t, (p) => p.toLocaleUpperCase());
  else {
    if (memCaps && !lineCaps) t = outside(t, (p) => p.toLocaleLowerCase());
    const a = firstLetterAt(lineSource), b = firstLetterAt(t);
    // only a first letter that has case: a Chinese, Japanese or Korean line's "first letter" is neither, and every
    // memory hit came back in lower case, at 100 % too (inventory 37)
    if (!lineCaps && a >= 0 && b >= 0 && /[\p{Lu}\p{Ll}]/u.test(String(lineSource)[a])) {
      const c = t[b], want = /\p{Lu}/u.test(String(lineSource)[a]) ? c.toLocaleUpperCase() : c.toLocaleLowerCase();
      if (want !== c && want.length === 1) t = t.slice(0, b) + want + t.slice(b + 1);
    }
  }
  return { text: t, changed: t !== was };
}

// ── the memory: one cached part per project and target language ──
const cache = new Map();                      // `${id}\0${target}` → { stamp, part }

function buildPart(id, target) {
  const g = store.getGame(id);
  if (!g || g.sample) return null;
  const lines = store.translatedLines(id, target);
  if (!lines.length) return null;
  const tokens = [];                          // per unit; only their count stays in it (`nt`, for maxPercent)
  const units = lines.map((l) => {
    const cmp = comparable(l.source), t = tokensOf(cmp);
    tokens.push(t);
    return { ...l, appid: String(id), game: g.name || String(id), cmp, nt: t.length, lsrc: l.source.toLowerCase(), ltgt: String(l.target).toLowerCase() };
  });
  const words = new Map(), exact = new Map(), loose = new Map();
  const add = (map, k, i) => { const a = map.get(k); if (a) a.push(i); else map.set(k, [i]); };
  units.forEach((u, i) => {
    for (const w of new Set(wordsOf(tokens[i]))) add(words, w, i);
    add(exact, u.source, i);
    add(loose, u.cmp, i);
  });
  return { units, words, exact, loose };
}

// The projects, as the library lists them: a folder starting with "_" is the app's own (copies, installs, the spelling
// words, a test's throwaway game) — never read: on Windows a read can make another process's atomic rename fail.
function projectIds() {
  try { return fs.readdirSync(path.join(ROOT, "projects"), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith("_")).map((d) => d.name); }
  catch { return []; }
}

/** Every project's part of the memory for `target` (`only`: these projects instead of all), rebuilt where a file
 *  changed. A folder without a game and a locale file has nothing to give. */
function parts(target, only = null) {
  const out = [];
  for (const id of Array.isArray(only) ? only.map(String) : projectIds()) {
    const P = store.paths(id), k = `${id}\0${target}`;
    let stamp;
    try {
      const l = fs.statSync(path.join(P.localesDir, `${store.safeSeg(target)}.json`)), s = fs.statSync(P.source), g = fs.statSync(P.game);
      stamp = `${l.mtimeMs}:${l.size}:${s.mtimeMs}:${s.size}:${g.mtimeMs}`;
    } catch { cache.delete(k); continue; }
    let hit = cache.get(k);
    if (!hit || hit.stamp !== stamp) {
      try { cache.set(k, (hit = { stamp, part: buildPart(id, target) })); }
      catch { if (!hit) continue; }                            // a file held by another program: the part read before, if any (DEF-136)
    }
    if (hit.part) out.push(hit.part);
  }
  return out;
}

const stateOf = (u) => (u.proof ? "proof" : u.mt ? "mt" : "done");
const trust = (u) => (u.proof ? 2 : u.mt ? 0 : 1);   // proofread > the translator's own > machine

/** Matches for one line: [{ pct, source, target, adapted, appid, game, same, repeat, file, key, state, proof, count }],
 *  the closest first (then this game's, then the most trusted). `same` = from this game; `repeat` = this game, 100 % and
 *  the same speaker and listener as the line's `context` (inserted in the state of the line it came from — anything
 *  else goes in as "Machine"). The line itself (appid + file + key) is left out; the same source and translation met
 *  in many lines come once, with `count`. */
export function tmMatch(text, { target = "uk", appid = null, file = null, key = null, context = null, limit = 5, min = TM_MIN, projects = null } = {}) {
  const src = String(text ?? "");
  if (!src.trim()) return [];
  const qc = comparable(src), qt = tokensOf(qc), qw = [...new Set(wordsOf(qt))], app = String(appid ?? "");
  // the lengths alone keep a unit under `min` — no precise % for it (a hair of slack for floating point; the same text
  // and the same comparable() always pass: their lengths are equal)
  const could = (u) => maxPercent(qc, u.cmp, qt.length, u.nt) + 1e-9 >= min;
  const found = [];
  for (const part of parts(target, projects)) {
    const cand = new Set([...(part.exact.get(src) || []), ...(part.loose.get(qc) || [])]);
    if (qw.length) {
      const shared = new Map();
      for (const w of qw) for (const i of part.words.get(w) || []) shared.set(i, (shared.get(i) || 0) + 1);
      const need = Math.max(1, Math.ceil(qw.length * 0.4));
      // the length check comes before the cap, so the CANDIDATES places go to units that can still reach `min`
      [...shared].filter(([i, n]) => n >= need && could(part.units[i])).sort((x, y) => y[1] - x[1]).slice(0, CANDIDATES).forEach(([i]) => cand.add(i));
    }
    for (const i of cand) {
      const u = part.units[i];
      if (u.appid === app && u.key === key && (u.file === file || String(key).startsWith("txt_"))) continue;   // the line itself (a text key: in any group)
      const pct = atLeast(src, u.source, qc, u.cmp, min, qt);
      if (pct >= min) found.push({ u, pct });
    }
  }
  found.sort((x, y) => y.pct - x.pct || (y.u.appid === app) - (x.u.appid === app) || trust(y.u) - trust(x.u));
  const out = [], seen = new Map();
  for (const { u, pct } of found) {
    const k = u.source + "\0" + u.target;
    if (seen.has(k)) { seen.get(k).count++; continue; }
    if (out.length >= limit) continue;
    const ad = adaptMarkup(src, u.source, u.target), ac = adaptCase(src, u.source, ad.text);   // the line's markup, then its case
    const m = { pct, source: u.source, target: ac.text, adapted: ad.changed || ac.changed, appid: u.appid, game: u.game, same: u.appid === app,
      repeat: u.appid === app && pct === 100 && sameSpeakers(u, context), file: u.file, key: u.key, state: stateOf(u), proof: u.proof, count: 1 };
    seen.set(k, m);
    out.push(m);
  }
  return out;
}

const sameSpeakers = (u, c) => (u.speaker || "") === (c?.speaker || "") && (u.listener || "") === (c?.listener || "");

/** Exact matches (100 %) for auto-translate: per text, the memory's translation of exactly that text, or null. `same` =
 *  a repeat — this game, and the same speaker and listener as the line's `contexts[i]` (a Ukrainian "I'm ready" depends
 *  on who says it); the editor saves a repeat in its line's state and anything else as "Machine". Preferred: a repeat,
 *  then this game, then the most trusted. → [{ target, appid, game, same, mt } | null] */
export function tmExact(texts, { target = "uk", appid = null, contexts = null, projects = null } = {}) {
  if (!(texts || []).some((t) => String(t ?? "").trim())) return (texts || []).map(() => null);
  const ps = parts(target, projects), app = String(appid ?? "");
  return (texts || []).map((t, k) => {
    const s = String(t ?? "");
    if (!s.trim()) return null;
    const c = contexts?.[k] || null;
    let best = null, rank = -1, repeat = false;
    for (const part of ps) for (const i of part.exact.get(s) || []) {
      const u = part.units[i], rep = u.appid === app && sameSpeakers(u, c);
      const r = (rep ? 20 : 0) + (u.appid === app ? 10 : 0) + trust(u);
      if (r > rank) { best = u; rank = r; repeat = rep; }
    }
    return best ? { target: best.target, appid: best.appid, game: best.game, same: repeat, mt: !!best.mt } : null;
  });
}

/** A search across all games: translated lines whose source and/or translation contain `q`, letter case aside (at least
 *  2 characters). This game's first, then the shortest sources (the word itself before the sentences that use it); the
 *  same source and translation once, with `count`. → { results: [{ source, target, appid, game, same, file, key, state,
 *  proof, count }], total } */
export function tmSearch(q, { target = "uk", appid = null, where = "both", limit = 100, projects = null } = {}) {
  const needle = String(q ?? "").trim().toLowerCase();
  if (needle.length < 2) return { results: [], total: 0 };
  const app = String(appid ?? ""), seen = new Map();
  for (const part of parts(target, projects)) for (const u of part.units) {
    if (!((where !== "target" && u.lsrc.includes(needle)) || (where !== "source" && u.ltgt.includes(needle)))) continue;
    const k = u.source + "\0" + u.target, prev = seen.get(k);
    if (prev) {
      prev.count++;
      if (u.appid === app && !prev.same) Object.assign(prev, { appid: u.appid, game: u.game, same: true, file: u.file, key: u.key });
      continue;
    }
    seen.set(k, { source: u.source, target: u.target, appid: u.appid, game: u.game, same: u.appid === app, file: u.file, key: u.key,
      state: stateOf(u), proof: u.proof, count: 1 });
  }
  const all = [...seen.values()].sort((x, y) => y.same - x.same || x.source.length - y.source.length);
  return { results: all.slice(0, Math.max(1, limit)), total: all.length };
}
