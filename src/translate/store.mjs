// Localization storage. Per game:
//   projects/<appid>/game.json     { appid, name, source, locales[], system, sample, updated, kind? }
//                                  (kind "media" = a video's subtitles — src/media/project.mjs; not a game)
//   projects/<appid>/source.json   { files: [ { file, entries: [ { key, source, ctx? } ] } ] }   (re-extractable base;
//                                  ctx = where the line lives, e.g. a Unity field path — display only)
//   projects/<appid>/locales/<code>.json  { meta:{target,source,author,updated}, entries:{ file:{ key:target } },
//                                           proof:{ file:{ key:[bool…] } }, src:{ file:{ key:textHash } },
//                                           mt:{ file:{ key:true } }, skip:{ file:{ key:true } },
//                                           blank:{ file:{ key:true } } }
//   mt = the translation came from machine translation and nobody has edited it since (the editor's "Machine" state);
//   skip = the user marked the LINE as not for translation (another language, a technical string): it leaves the
//   untranslated count and auto-translate; blank = the translation is EMPTY on purpose (an article "The" alone in a
//   title cut into pieces — Ukrainian has none): the line is translated, its text is "", and it has no `entries` value
//   (a line holds a text or the mark, never both; a text wins). All optional — older locale files simply have none.
// Translations live PER LOCALE → import/export/merge = file ops. Re-extracting rewrites source.json and re-keys a
// removed line's translation to the new line with its text (its own group first; one to one when the counts match), with
// its speaker apart, or a regrouped text key; a positional key without one → its text key (see migrateLocales) — never
// the translation's own text.
//
// `src` = a snapshot (hash) of the source text each translation was made against. When the game later
// changes that text, buildView flags the entry `stale` ("source changed — check it") instead of silently
// pairing an old translation with new text.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "../root.mjs";
import { appendHistory, lineHistory, isSaveOrigin, isOrigin } from "./history.mjs";
import { isRussian, NO_RUSSIAN } from "./russian.mjs";
import { orderOf, shownEntries } from "./order.mjs";
import { normalizeLook } from "../install/look.mjs";

/** Short hash of a source text: the translation's snapshot, and — with "txt_" — the stable key extractors
 *  give strings that have no key of their own (Unity raw scan; tools/extract_unity.py text_key). */
export const textHash = (s) => crypto.createHash("sha1").update(String(s ?? ""), "utf8").digest("hex").slice(0, 12);
export const textKey = (s) => "txt_" + textHash(s);
const isTextKey = (k) => typeof k === "string" && k.startsWith("txt_");
// A line's value in a { file: { key: v } } map, own keys only: a key named "constructor" or "toString" is not Object's
// (such a line read as translated — DEF-139), a group "__proto__" not Object.prototype.
const ownAt = (map, file, key) => (map && Object.hasOwn(map, file) && map[file] && Object.hasOwn(map[file], key) ? map[file][key] : undefined);
// A group or key "__proto__" written as `map[file] ||= {}` reaches Object.prototype: never taken in (DEF-139).
const safeLine = (file, key) => file !== "__proto__" && key !== "__proto__";

// The changes as they happen (roadmap B9: a team project writes them into its own log — src/team/team.mjs):
// listener(appid, locale, changes) with { kind: "value", f, k, v, o, mt } · { kind: "proof", f, k, round, value } ·
// { kind: "skip", f, k, value } · { kind: "comment", f, k, act, c?, id?, value?, at? } · { kind: "stages", names }.
// A "value" may repeat the line's text with only its machine mark changed (importLocale: a table confirmed it — DEF-11).
// A "value" with `blank: true` (and v "") = the line left blank on purpose; v "" without it = cleared.
// A team's own changes (applyRemote) are not announced: they are someone else's. A listener's failure isn't the save's.
const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function announce(appid, locale, changes) {
  if (!changes?.length) return;
  for (const fn of listeners) { try { fn(appid, locale, changes); } catch { /* the save stands */ } }
}
// a history record's `b` (blank on purpose) is the change's `blank`
const valueChanges = (log, mtOf) => log.map(({ b, ...x }) => ({ kind: "value", ...x, mt: !!((x.v || b) && mtOf(x)), ...(b ? { blank: true } : {}) }));
// "left blank on purpose" on (file, key) — set or taken off; a line holds a text OR the mark
function setBlankMark(loc, file, key, on) {
  if (on) ((loc.blank ||= {})[file] ||= {})[key] = true;
  else if (loc.blank && Object.hasOwn(loc.blank, file) && loc.blank[file]) delete loc.blank[file][key];
}
// Lines a re-extraction gave new keys (migrateLocales → remapLineStores): listener(appid, moves) with moves = Map("file\0old
// key" → [{ file, key }…]). For the per-line data another module keeps in the project folder — src/shots/store.mjs
// registers at load, as src/team does onChange (it imports this module, so this one can't import it). A listener's
// failure isn't the re-extraction's.
const rekeyListeners = new Set();
export function onRekey(fn) { rekeyListeners.add(fn); return () => rekeyListeners.delete(fn); }
// The pre-2026-10 Unity raw-scan key: raw_<file prefix>_<index> — a POSITION in scan order, not an identity.
const POSITIONAL_RAW = /^raw_[^_]{1,3}_\d+$/;
const SPOKEN = /^([^:\n]{1,60}?)[ \t]*:[ \t]*/;                   // a "Speaker: " prefix (Yarn Spinner's rule: the first colon)

// Strip anything that could escape the projects dir — user-supplied appid/locale reach fs paths (guarded
// by loopback-origin, but defence in depth: no separators, no `..`). Exported so every module that turns
// an appid/locale into a path (e.g. config.mjs) uses the same guard.
export const safeSeg = (s) => String(s ?? "").replace(/[\\/]/g, "").replace(/\.{2,}/g, ".");
export function paths(appid) {
  const dir = path.join(ROOT, "projects", safeSeg(appid));
  return {
    dir, game: path.join(dir, "game.json"), source: path.join(dir, "source.json"),
    localesDir: path.join(dir, "locales"), legacy: path.join(dir, "project.json"),
  };
}
// Never a Russian translation (russian.mjs): the routes refuse it first; this is the backstop for any other way in.
// The name the file gets is checked too: `safeSeg` drops separators, so "ru/" or "r/u" would be ru.json (DEF-32).
function localePath(appid, code) {
  const seg = safeSeg(code);
  if (isRussian(code, seg)) throw new Error(NO_RUSSIAN);
  return path.join(paths(appid).localesDir, `${seg}.json`);
}

// Missing → null. Unreadable (a cut-off file after a power loss, a bad hand edit) → null too, but the file is first moved
// aside as `<name>.damaged-<time>`: an empty locale used to be read from it and the next save wrote one line over 500
// translations (DEF-33). The moved file keeps every byte for a person to mend; nothing reads it. Exported for the
// project's other local files that a write would replace whole — `shots.json`, `team.json` (DEF-52); never for a team's
// shared folder, which a cloud drive may show half-synced.
// A file that is THERE but won't open (EBUSY / EPERM / EACCES: an antivirus, a cloud drive or an editor holding it) is
// not "missing": read as null it was an empty locale, and the next save wrote one line over every translation (DEF-136).
// Tried three times (a lock like that is usually gone in a moment), then an error — the step fails, nothing is written.
const NOT_THERE = new Set(["ENOENT", "ENOTDIR"]);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function readJSON(p) {
  let text;
  for (let i = 0; ; i++) {
    try { text = fs.readFileSync(p, "utf8"); break; }
    catch (e) {
      if (NOT_THERE.has(e?.code)) return null;
      if (i >= 2) throw Object.assign(new Error(`could not read ${path.basename(p)} (${e?.code || e?.message}): another program may be holding it — nothing was changed, try again`), { code: e?.code });
      pause(60);
    }
  }
  try { return JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch {
    const aside = `${p}.damaged-${stamp()}`;
    try { fs.renameSync(p, aside); console.error(`[store] unreadable, moved aside: ${aside}`); } catch { /* kept where it is */ }
    return null;
  }
}
// ATOMIC write: serialize to a temp file, then rename over the target. A crash / power loss mid-write
// leaves the previous file intact instead of a truncated one — the user's translations are the data this
// whole app exists to protect, and readJSON silently returns null on a corrupt file (→ "looks lost").
function writeJSON(p, o) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(o, null, 2), "utf8");
  try { fs.renameSync(tmp, p); }             // rename replaces the existing file atomically (POSIX + Win32)
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* */ } throw e; }
}

// ---- migration from the old single project.json ----
// Checked once per appid per process — getGame/getSource call this on every hot read, and re-stat'ing the
// filesystem each time (years after migration) is wasted work.
const migrationChecked = new Set();
function migrateLegacy(appid) {
  const seg = safeSeg(appid);
  if (migrationChecked.has(seg)) return;
  migrationChecked.add(seg);
  const P = paths(appid);
  if (fs.existsSync(P.source) || !fs.existsSync(P.legacy)) return;
  const old = readJSON(P.legacy);
  if (!old) return;
  const srcFiles = (old.files || []).map((f) => ({ file: f.file, entries: (f.entries || []).map((e) => ({ key: e.key, source: e.source })) }));
  writeJSON(P.source, { files: srcFiles });
  writeJSON(P.game, { appid: String(appid), name: old.name, source: old.source || "en", locales: old.locales || [], system: old.system || null, sample: !!old.sample, updated: Date.now() });
  const entries = {};
  for (const f of old.files || []) { const o = {}; for (const e of f.entries || []) if (e.target) o[e.key] = e.target; if (Object.keys(o).length) entries[f.file] = o; }
  const target = old.target || "uk";
  writeJSON(localePath(appid, target), { meta: { target, source: old.source || "en", updated: Date.now() }, entries });
  try { fs.renameSync(P.legacy, P.legacy + ".bak"); } catch { /* ignore */ }
}

export function getGame(appid) { migrateLegacy(appid); return readJSON(paths(appid).game); }
export function getSource(appid) {
  migrateLegacy(appid);
  const src = readJSON(paths(appid).source);
  // a group without its `entries` (an old or hand-edited file) made the editor's view throw: the project didn't open (inventory 26)
  if (src && Array.isArray(src.files)) for (const f of src.files) if (f && !Array.isArray(f.entries)) f.entries = [];
  return src;
}
export function hasReal(appid) { const g = getGame(appid); return !!(g && !g.sample); }

// Detected-languages cache (langs.json) — filled by the on-demand language scan for games whose loc
// system we can't read structurally. Kept separate from game.json so it never implies a real extraction.
const langsPath = (appid) => path.join(paths(appid).dir, "langs.json");
export function getLangs(appid) { return readJSON(langsPath(appid)); }
export function setLangs(appid, data) { writeJSON(langsPath(appid), { ...data, updated: Date.now() }); }

// Steam store "supported languages" cache (network result → cached once).
const steamLangsPath = (appid) => path.join(paths(appid).dir, "steamlangs.json");
export function getSteamLangs(appid) { return readJSON(steamLangsPath(appid)); }
export function setSteamLangs(appid, data) { writeJSON(steamLangsPath(appid), { ...data, updated: Date.now() }); }

// Recovered Unreal AES key (aeskey.json) — from the runtime memory scan. Cached so the game is launched
// only once; reused for decrypting pak indexes and IoStore containers.
const aesKeyPath = (appid) => path.join(paths(appid).dir, "aeskey.json");
export function getAesKey(appid) { return readJSON(aesKeyPath(appid)); }
export function setAesKey(appid, data) { writeJSON(aesKeyPath(appid), { ...data, updated: Date.now() }); }

// Translation glossary (glossary.json) — LLM-extracted characters/items/terms + gender; user-editable;
// injected into local-LLM translation prompts for consistency + correct grammatical gender.
const glossaryPath = (appid) => path.join(paths(appid).dir, "glossary.json");
export function getGlossary(appid) { const g = readJSON(glossaryPath(appid)); return g && Array.isArray(g.terms) ? g.terms : []; }
/** Saves the glossary → the terms as kept. Only objects with a non-empty string `term` are kept and the text fields are
 *  strings: a `null` / `{term: 5}` entry made every reader (`genderOfName`, `glossaryForText`, the agent's `lines`) throw
 *  until the file was fixed by hand (DEF-156). */
// A term's identity: its text, case and outer spaces aside.
const termKey = (t) => String(t ?? "").trim().toLowerCase();
const rejectedOf = (g) => (Array.isArray(g?.rejected) ? g.rejected.filter((s) => typeof s === "string" && s) : []);
/** The terms the translator removed (`glossary.json` `rejected`, keys in lower case): the AI's search doesn't add them
 *  again (DEF-94). */
export function getRejectedTerms(appid) { return rejectedOf(readJSON(glossaryPath(appid))); }
/** Saves the glossary → the terms as kept. Only objects with a non-empty string `term` are kept and the text fields are
 *  strings: a `null` / `{term: 5}` entry made every reader (`genderOfName`, `glossaryForText`, the agent's `lines`) throw
 *  until the file was fixed by hand (DEF-156). A stored term the new list lacks goes onto `rejected` (whoever removed it:
 *  the glossary tab, the agent); a term the list has comes off it — added again by hand (DEF-94). */
export function setGlossary(appid, terms) {
  const kept = (Array.isArray(terms) ? terms : [])
    .filter((t) => t && typeof t === "object" && !Array.isArray(t) && typeof t.term === "string" && t.term.trim())
    .map((t) => {
      const o = { ...t };
      for (const k of ["translation", "note", "type", "gender"]) if (k in o && typeof o[k] !== "string") o[k] = o[k] == null ? "" : String(o[k]);
      // a term's variants to choose from (roadmap B12): up to 3 other translations, buttons in the Glossary tab
      if ("variants" in o) {
        const v = Array.isArray(o.variants) ? [...new Set(o.variants.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 200)))].filter((x) => x !== o.translation).slice(0, 3) : [];
        if (v.length) o.variants = v; else delete o.variants;
      }
      return o;
    });
  const before = readJSON(glossaryPath(appid)) || {};
  const now = new Set(kept.map((t) => termKey(t.term)));
  const rejected = new Set(rejectedOf(before));
  for (const t of Array.isArray(before.terms) ? before.terms : []) {
    const k = typeof t?.term === "string" ? termKey(t.term) : "";
    if (k && !now.has(k)) rejected.add(k);
  }
  for (const k of now) rejected.delete(k);
  writeJSON(glossaryPath(appid), { terms: kept, ...(rejected.size ? { rejected: [...rejected] } : {}), updated: Date.now() });
  return kept;
}
/** The AI's terms MERGED into the game's glossary (`/api/glossary-build`; DEF-94, the author's call 2026-12-05): every
 *  stored term stays with all its fields; a found term already there (any case) only fills that term's EMPTY gender
 *  ("" or "?"), type or note — never its translation; a new one is added unless the translator removed it before
 *  (`rejected`). Nothing is lost, so no copy is made (the replace it took the place of copied the project first).
 *  → { terms, added, filled, skipped (removed before), kept (stored before) } */
export function mergeGlossary(appid, found) {
  const have = getGlossary(appid), rejected = new Set(getRejectedTerms(appid));
  const out = have.map((t) => ({ ...t })), at = new Map(out.map((t, i) => [termKey(t.term), i]));
  const empty = (k, v) => v == null || String(v).trim() === "" || (k === "gender" && String(v).trim() === "?");
  let added = 0, filled = 0, skipped = 0;
  for (const f of Array.isArray(found) ? found : []) {
    if (!f || typeof f !== "object" || typeof f.term !== "string" || !f.term.trim()) continue;
    const k = termKey(f.term);
    if (at.has(k)) {
      const t = out[at.get(k)]; let did = false;
      for (const p of ["gender", "type", "note"]) if (empty(p, t[p]) && !empty(p, f[p])) { t[p] = f[p]; did = true; }
      if (did) filled++;
      continue;
    }
    if (rejected.has(k)) { skipped++; continue; }
    at.set(k, out.length); out.push({ ...f }); added++;
  }
  return { terms: setGlossary(appid, out), added, filled, skipped, kept: have.length };
}

// Spelling (roadmap B2): the game's own dictionary per target language (spelling-<locale>.json) — words the translator
// made up or the game names, each with the dictionary word whose inflection it copies (`like`; none = only that form),
// and words ignored in one line (`ignore["file|key"]`). Part of the project's copies. Words for EVERY game live outside
// the games: projects/_spelling/<locale>.json.
const spellingPath = (appid, locale) => path.join(paths(appid).dir, `spelling-${safeSeg(locale)}.json`);
const userSpellingPath = (locale) => path.join(ROOT, "projects", "_spelling", `${safeSeg(locale)}.json`);
export function getSpelling(appid, locale) {
  const s = readJSON(spellingPath(appid, locale)) || {};
  return { words: Array.isArray(s.words) ? s.words : [], ignore: s.ignore && typeof s.ignore === "object" ? s.ignore : {} };
}
export function setSpelling(appid, locale, { words, ignore } = {}) {
  writeJSON(spellingPath(appid, locale), { version: 1, words: words || [], ignore: ignore || {}, updated: Date.now() });
}
export function getUserSpelling(locale) { const s = readJSON(userSpellingPath(locale)); return Array.isArray(s?.words) ? s.words : []; }
export function setUserSpelling(locale, words) { writeJSON(userSpellingPath(locale), { version: 1, words: words || [], updated: Date.now() }); }

// Blocks (roadmap B10): the translator's rules putting a whole container (a table, a namespace, a group) or one line into
// a block — blocks.json, part of the project's copies. A description's defaults (a plugin) live in game.json `blocks`.
const blocksPath = (appid) => path.join(paths(appid).dir, "blocks.json");
export function getBlocks(appid) {
  const b = readJSON(blocksPath(appid)) || {};
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  return { containers: obj(b.containers), lines: obj(b.lines), patterns: obj(b.patterns) };
}
export function setBlocks(appid, { containers, lines, patterns } = {}) {
  writeJSON(blocksPath(appid), { version: 1, containers: containers || {}, lines: lines || {}, patterns: patterns || {}, updated: Date.now() });
}

// Comments and questions on a line (roadmap B6): comments-<locale>.json { lines: { "file\0key": [{ id, t, author, text,
// kind: "comment" | "question", resolved? }] } } — part of the project's copies.
const commentsPath = (appid, locale) => path.join(paths(appid).dir, `comments-${safeSeg(locale)}.json`);
export function getComments(appid, locale) {
  const c = readJSON(commentsPath(appid, locale));
  return c?.lines && typeof c.lines === "object" && !Array.isArray(c.lines) ? c.lines : {};
}
/** One change to a line's thread: { add: { text, kind, author } } | { resolve: id, value? } (value false = open again) |
 *  { remove: id } → the thread (null: nothing to do). */
export function commentLine(appid, locale, file, key, op) {
  const lines = getComments(appid, locale), id = `${file}\u0000${key}`;
  const thread = Array.isArray(lines[id]) ? lines[id] : [];
  let change;
  if (op?.add) {
    const text = String(op.add.text || "").trim().slice(0, 4000);
    if (!text) return null;
    const c = { id: crypto.randomBytes(5).toString("hex"), t: Date.now(), author: String(op.add.author || "").trim().slice(0, 60),
      text, kind: op.add.kind === "question" ? "question" : "comment" };
    // a question's variants to choose from (roadmap B12, 2026-12-12): up to 3 texts, each a button under the line
    const vs = op.add.kind === "question" && Array.isArray(op.add.variants) ? [...new Set(op.add.variants.filter((v) => typeof v === "string" && v.trim()).map((v) => v.slice(0, 4000)))].slice(0, 3) : [];
    if (vs.length) c.variants = vs;
    thread.push(c);
    change = { act: "add", c: { ...c } };
  } else if (op?.resolve) {
    const c = thread.find((x) => x.id === op.resolve);
    if (!c) return null;
    if (op.value === false) delete c.resolved; else c.resolved = Date.now();
    change = { act: "resolve", id: c.id, value: op.value !== false, at: c.resolved || Date.now() };
  } else if (op?.remove) {
    const i = thread.findIndex((x) => x.id === op.remove);
    if (i < 0) return null;
    thread.splice(i, 1);
    change = { act: "remove", id: op.remove };
  } else return null;
  if (thread.length) lines[id] = thread; else delete lines[id];
  writeJSON(commentsPath(appid, locale), { version: 1, lines, updated: Date.now() });
  announce(appid, locale, [{ kind: "comment", f: file, k: key, ...change }]);
  return thread;
}

// Checks (roadmap B3) per target language (qa-<locale>.json): the game's typography policy (apostrophe, quotes, dash —
// src/qa/checks.mjs; null = the language's defaults) and the issues the translator dismissed in a line
// (`ignore["file|key"]` = [kind]). Part of the project's copies. `getQa` adds the game's own marks (`markup`, game.json —
// a description's): checks.mjs `policyFor` puts them into the rules; they are never saved here.
const qaPath = (appid, locale) => path.join(paths(appid).dir, `qa-${safeSeg(locale)}.json`);
export function getQa(appid, locale) {
  const q = readJSON(qaPath(appid, locale)) || {};
  return { policy: q.policy && typeof q.policy === "object" ? q.policy : null, ignore: q.ignore && typeof q.ignore === "object" ? q.ignore : {},
    hints: q.hints === true, ...(getGame(appid)?.markup ? { markup: getGame(appid).markup } : {}) };
}
// `hints` = the Russianism check's dictionary hints shown for this game (off by default — src/qa/ruhints.mjs)
export function setQa(appid, locale, { policy, ignore, hints } = {}) {
  writeJSON(qaPath(appid, locale), { version: 1, policy: policy || null, ignore: ignore || {}, hints: hints === true, updated: Date.now() });
}
// The person's decisions on the dictionaries' hints, for EVERY game (src/qa/ruhints.mjs): `add` = lemmas they call a
// Russianism (the `russianism` kind flags them), `never` = lemmas they call none (never hinted again).
const ruListPath = (locale) => path.join(ROOT, "projects", "_spelling", `${safeSeg(locale)}-russianisms.json`);
const lemmaList = (x) => Array.isArray(x) ? [...new Set(x.filter((w) => typeof w === "string" && w && w.length <= 60))] : [];
export function getRuList(locale) { const s = readJSON(ruListPath(locale)) || {}; return { add: lemmaList(s.add), never: lemmaList(s.never) }; }
export function setRuList(locale, { add, never } = {}) { writeJSON(ruListPath(locale), { version: 1, add: lemmaList(add), never: lemmaList(never), updated: Date.now() }); }

// The look in the game (look-<locale>.json, the author's plan of 2026-12-11): the sizes of the translation's texts in the
// game — a global scale, the fit on / off and its smallest size, and overrides for one text (by its line, group + key, or
// its place in the game, the object path the plugin logs). src/install/look.mjs normalizes it (every number clamped); the
// separate locale's plugin gets it as look.tsv and reads it again while the game runs. Part of the project's copies.
const lookPath = (appid, locale) => path.join(paths(appid).dir, `look-${safeSeg(locale)}.json`);
export function getLook(appid, locale) { return normalizeLook(readJSON(lookPath(appid, locale))); }
export function setLook(appid, locale, look) {
  const n = normalizeLook(look);
  writeJSON(lookPath(appid, locale), { ...n, updated: Date.now() });
  return n;
}

// AI-review results (reviews-<locale>.json) — PER FILE: which lines the AI checked (`reviewed`), the
// outstanding issues, and the user-resolved flags. Persisted so the "✓ AI" markers + ⚠ flags survive file
// switches and app restarts, per target locale.
const reviewsPath = (appid, locale) => path.join(paths(appid).dir, `reviews-${safeSeg(locale)}.json`);
export function getReviews(appid, locale) { return readJSON(reviewsPath(appid, locale)) || {}; }
export function setReviewFile(appid, locale, file, data) {
  const all = getReviews(appid, locale);
  const has = data && ((data.reviewed || []).length || (data.issues || []).length || (data.resolved || []).length);
  if (has) all[file] = { reviewed: data.reviewed || [], issues: data.issues || [], resolved: data.resolved || [], reason: data.reason || "", updated: Date.now() };
  else delete all[file];   // empty → drop the entry
  writeJSON(reviewsPath(appid, locale), all);
}

export function listLocales(appid) {
  // a Russian file that got here some other way is never a language of the project: getLocale would throw on it (DEF-32)
  try { return fs.readdirSync(paths(appid).localesDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter((c) => !isRussian(c)); }
  catch { return []; }
}
export function getLocale(appid, code) {
  const l = readJSON(localePath(appid, code));
  // a locale file that is JSON but no object (`[]`): a save set properties on the array and wrote `[]` back — lost (inventory 26)
  return l && typeof l === "object" && !Array.isArray(l) ? l : { meta: { target: code }, entries: {} };
}

// Save the extractor output as the base (source.json + game.json). Locales are only touched by
// migrateLocales (re-keying + snapshot backfill), which runs BEFORE the new source is written: if we crash in
// between, the next extraction can still map old keys through the old source.json.
// game.json also keeps, across re-extractions: `buildid` (the Steam build the source was extracted from — a different
// installed build = "the game was updated"), `sourceOverride` (the source language the USER chose), `sourceGuessed`
// (the extractor found no native / English language and took another one), and `diff` (what the last re-extraction
// changed: lines added / changed / removed). Returns that diff (null for a first extraction).
// A Russian source is refused (NO_RUSSIAN), nothing written: LocaForge never translates from Russian (russian.mjs) — the
// backstop behind every extractor's own pick (a Unity reader once fell back to a Russian table and reported "ru").
export function setSource(appid, name, ex) {
  if (isRussian(ex?.source)) throw new Error(NO_RUSSIAN);
  // ctx = where a line lives in the game (Unity: its field path "QuestData.objectiveText", a Fungus string id) — shown
  // next to the line, never part of its identity.
  // `system` = the game's localization system a group is a table of (Unity: "ul" = a Unity Localization string table —
  // the separate locale, roadmap U3, installs by it); a short id or nothing
  // `optional` = a piece the game leaves EMPTY in the source language (Team Cherry's title cards: `<KEY>_SUPER` / `_SUB`),
  // kept so a long name can be split over two lines as the official translations do; not for translation until filled
  // (`optionalLine`) — only with an empty source: once the game gives it a text it is an ordinary line
  const files = (ex.files || []).map((f) => ({ file: f.file, ...(sysId(f.system) ? { system: f.system } : {}),
    entries: (f.entries || []).map((e) => ({ key: e.key, source: e.source, ...lineContext(e),
      ...(e.optional === true && !String(e.source ?? "").trim() ? { optional: true } : {}) })) }));
  const old = getSource(appid);
  const oldGame = getGame(appid);
  const real = old && oldGame && !oldGame.sample;
  if (old) migrateLocales(appid, old, files);
  const diff = real ? sourceDiff(old.files || [], files) : null;
  const buildid = ex.buildid ? String(ex.buildid) : oldGame?.buildid || null;
  writeJSON(paths(appid).source, { files });
  writeJSON(paths(appid).game, { appid: String(appid), name, source: ex.source || "en", locales: ex.locales || [], system: ex.system || null,
    sample: false, updated: Date.now(), ...(ex.kind ? { kind: ex.kind } : {}),
    ...(buildid ? { buildid } : {}),
    ...(oldGame?.sourceOverride ? { sourceOverride: oldGame.sourceOverride } : {}),
    ...(ex.sourceGuessed ? { sourceGuessed: true } : {}),
    ...(ex.blocks && typeof ex.blocks === "object" ? { blocks: ex.blocks } : {}),   // a description's block defaults (B10)
    ...(Array.isArray(ex.markup) && ex.markup.length ? { markup: ex.markup } : {}),   // and its game's own marks (src/qa/checks.mjs)
    ...(diff ? { diff: { ...diff, at: Date.now(), fromBuild: oldGame.buildid || null, toBuild: buildid } } : {}) });
  return diff;
}

const sysId = (s) => typeof s === "string" && /^[a-z0-9-]{1,32}$/.test(s);

/** What the game says about a line besides its text (roadmap B1) — display and QA only, never part of its identity:
 *  `ctx` (where it lives: a Unity field path, a Fungus id), `speaker` / `listener` (Dialogue System: who says it to
 *  whom), `scene` (the conversation), `note` (the developer's note: I2 Description / "Translate Info"), `max` (a length
 *  limit: I2 "MAX (Length)"). Strings are trimmed to 2000 characters; `max` must be a positive integer. */
export function lineContext(e) {
  const out = {};
  for (const k of ["ctx", "speaker", "listener", "scene", "note"]) if (e[k] != null && String(e[k]).trim()) out[k] = String(e[k]).slice(0, 2000);
  const max = Number(e.max);
  if (Number.isInteger(max) && max > 0) out.max = max;
  return out;
}

/** Lines a re-extraction added, changed (same key, other text) and removed. A text key (`txt_…`) is the same line in
 *  any file — regrouping is no change. Nor is a new key for the same text in the same group: a removed line and an added
 *  one with one text pair off (a compiled Godot translation's text keys → its key names: 676 lines → 692 is 16 added,
 *  not 692 added and 676 removed). */
function sourceDiff(oldFiles, newFiles) {
  const id = (file, key) => (isTextKey(key) ? key : file + "\0" + key);
  const before = new Map();
  for (const f of oldFiles) for (const e of f.entries || []) before.set(id(f.file, e.key), { file: f.file, source: e.source });
  let changed = 0;
  const seen = new Set(), fresh = new Map();                  // "file\0text" → lines new under their key
  for (const f of newFiles) for (const e of f.entries) {
    const k = id(f.file, e.key);
    if (seen.has(k)) continue;
    seen.add(k);
    if (!before.has(k)) { const t = f.file + "\0" + e.source; fresh.set(t, (fresh.get(t) || 0) + 1); }
    else if (before.get(k).source !== e.source) changed++;
  }
  let removed = 0;
  for (const [k, o] of before) {
    if (seen.has(k)) continue;
    const t = o.file + "\0" + o.source, n = fresh.get(t) || 0;
    if (n) fresh.set(t, n - 1);                                // re-keyed: the same text in the same group
    else removed++;
  }
  let added = 0;
  for (const n of fresh.values()) added += n;
  return { added, changed, removed };
}

/** Merge fields into game.json (`buildid`, `sourceOverride`, …); `undefined` removes a field. No project → null. */
export function setGameMeta(appid, patch) {
  const g = getGame(appid);
  if (!g) return null;
  const next = { ...g, ...patch };
  for (const k of Object.keys(patch)) if (patch[k] === undefined) delete next[k];
  writeJSON(paths(appid).game, next);
  return next;
}

// ---- copies of a project: automatic ones before risky steps + a single-file copy ----
// Automatic copies live in projects/_backups/<appid>/<stamp>-<reason>/, OUTSIDE the game's own folder, so "Reset game
// data" (which deletes projects/<appid>/) cannot take them along. They hold what the user made: game.json, source.json
// (the text the translations were made against), locales/, glossary.json, the AI-review markers, the game's spelling
// dictionary and check settings — and, as config.json,
// the game's extraction config (sources added on the Text tab, ⚙ diagnose, the Inspector): a reset deletes it too, and
// without it the next re-extraction would drop the lines those sources gave.
const BACKUPS = path.join(ROOT, "projects", "_backups");
const KEEP_COPIES = 10;
const backupDir = (appid) => path.join(BACKUPS, safeSeg(appid));
// = config.mjs gameConfigPath (config.mjs imports this module, so the path is spelled out here, not imported)
const configPath = (appid) => path.join(ROOT, "configs", "plugins", "games", `${safeSeg(appid)}.json`);
/** The project's own files, as paths relative to projects/<appid>/ (what a copy holds). */
function projectFiles(appid) {
  const p = paths(appid);
  const out = ["game.json", "source.json", "glossary.json", "blocks.json"].filter((f) => fs.existsSync(path.join(p.dir, f)));
  for (const c of listLocales(appid)) out.push(`locales/${c}.json`);
  try { for (const f of fs.readdirSync(p.dir)) if (/^(reviews|spelling|qa|comments|look)-[\w-]+\.json$/.test(f)) out.push(f); } catch { /* none */ }
  return out;
}
// A copy's id starts with its time down to the millisecond, so sorting the ids sorts the copies by time: two copies in
// one second (a restore + the copy before it) must not be ordered by their reason's name — the oldest is pruned.
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\.(\d{3})Z$/, "$1");   // 20261005-143207123

/** Copy the project aside before a risky step (`reason`: re-extract, import, reset, restore…). Keeps the newest
 *  KEEP_COPIES. Nothing extracted yet → null. */
const PARTIAL = ".partial", RAW_COPY = /-raw(?:-\d+)?$/;
export function snapshot(appid, reason) {
  const p = paths(appid);
  const g = getGame(appid);
  if (!g || g.sample) return null;
  const base = `${stamp()}-${safeSeg(reason).replace(/[^\w-]/g, "") || "copy"}`;
  let id = base;
  for (let n = 2; fs.existsSync(path.join(backupDir(appid), id)); n++) id = `${base}-${n}`;
  // made under a name the list skips, then renamed: a copy cut off midway (a full disk, a file held) had only game.json,
  // was listed, and restoring it removed the project's text and translations (inventory 26)
  const dir = path.join(backupDir(appid), id), part = dir + PARTIAL;
  fs.rmSync(part, { recursive: true, force: true });
  try {
    for (const rel of projectFiles(appid)) {
      fs.mkdirSync(path.dirname(path.join(part, rel)), { recursive: true });
      fs.copyFileSync(path.join(p.dir, rel), path.join(part, rel));
    }
    if (fs.existsSync(configPath(appid))) fs.copyFileSync(configPath(appid), path.join(part, "config.json"));
    fs.renameSync(part, dir);
  } catch (e) { fs.rmSync(part, { recursive: true, force: true }); throw e; }
  // a "-raw" rescue copy (snapshotRaw: the only copy when game.json didn't read) is never pruned by the count (inventory 26)
  const all = listSnapshots(appid).filter((s) => !RAW_COPY.test(s.id));
  for (const old of all.slice(KEEP_COPIES)) fs.rmSync(path.join(backupDir(appid), old.id), { recursive: true, force: true });
  return id;
}

/** The copy "Reset game data" makes when the project has no readable `game.json` (a cut-off file was moved aside, so
 *  `snapshot` finds no game and copies nothing): the whole folder as it is — `locales/`, the moved-aside file, glossary,
 *  comments — into `_backups/<appid>/<stamp>-<reason>-raw/`. Nothing there worth keeping, or a readable game (use
 *  `snapshot`) → null. The copy has no `game.json`, so "Restore" refuses it: it is for a manual rescue (DEF-152). */
export function snapshotRaw(appid, reason) {
  const p = paths(appid);
  if (getGame(appid) || !fs.existsSync(p.dir)) return null;
  let worth = listLocales(appid).length > 0;
  try { worth = worth || fs.readdirSync(p.dir).some((n) => /\.damaged-/.test(n)); } catch { /* none */ }
  if (!worth) return null;
  const base = `${stamp()}-${safeSeg(reason).replace(/[^\w-]/g, "") || "copy"}-raw`;
  let id = base;
  for (let n = 2; fs.existsSync(path.join(backupDir(appid), id)); n++) id = `${base}-${n}`;
  fs.cpSync(p.dir, path.join(backupDir(appid), id), { recursive: true });
  return id;
}

/** Is (file, key) a line of the current source? A text key (`txt_…`) counts in any group — the editor writes it to the
 *  group it knew, and `buildView` finds it wherever the source has it now. */
export function hasLine(appid, file, key) {
  const src = getSource(appid);
  if (!src || typeof file !== "string" || (typeof key !== "string" && typeof key !== "number")) return false;
  const k = String(key);
  for (const f of src.files || []) for (const e of f.entries || []) if (e.key === k && (f.file === file || isTextKey(k))) return true;
  return false;
}

/** Automatic copies, newest first: [{ id, reason, at, translated }] (translated = Ukrainian lines in that copy). */
export function listSnapshots(appid, target = "uk") {
  let ids;
  try { ids = fs.readdirSync(backupDir(appid), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith(PARTIAL)).map((d) => d.name); }
  catch { return []; }
  return ids.sort().reverse().map((id) => {
    const m = id.match(/^(\d{8})-(\d{6})(\d{3})?-(.+?)(?:-\d+)?$/);
    const at = m ? Date.parse(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4)}.${m[3] || "000"}Z`) : null;
    // not readJSON: a copy's damaged file stays where it is — moved aside, the copy read as one without that locale, and
    // its restore deleted the project's own (DEF-137); a copy that doesn't read says so (`damaged`), restoring it refuses
    let loc = null, damaged = false;
    try { loc = JSON.parse(fs.readFileSync(path.join(backupDir(appid), id, "locales", `${safeSeg(target)}.json`), "utf8").replace(/^\uFEFF/, "")); }
    catch (e) { damaged = e?.code !== "ENOENT"; }
    let translated = 0;
    for (const f in loc?.entries || {}) for (const k in loc.entries[f]) if (loc.entries[f][k]) translated++;
    for (const f in loc?.blank || {}) for (const k in loc.blank[f] || {}) if (loc.blank[f][k] && !loc.entries?.[f]?.[k]) translated++;   // blank on purpose
    return { id, reason: m ? m[4] : "", at, translated, ...(damaged ? { damaged: true } : {}) };
  });
}

/** Put a project's files back from `files` ({ relative path → parsed JSON }; `config.json` = the extraction config):
 *  first a copy of the current state, then the files written and the ones the copy doesn't have removed (a locale, the
 *  glossary, the config) — afterwards the project is exactly the copy. */
function restoreFiles(appid, files) {
  const p = paths(appid);
  // without a readable game.json `snapshot` copies nothing: the folder as it is, or the restore deleted the project's newer
  // files with no copy of them (inventory 26)
  snapshot(appid, "before-restore") || snapshotRaw(appid, "before-restore");
  const { "config.json": config, ...all } = files;
  // a copy's Russian locale (or its comments, checks, spelling, review markers) is not written back (DEF-32)
  const own = Object.fromEntries(Object.entries(all).filter(([rel]) => !isRussian(LOCALE_OF.exec(rel)?.[1])));
  for (const rel of projectFiles(appid)) if (!(rel in own)) fs.rmSync(path.join(p.dir, rel), { force: true });
  for (const [rel, data] of Object.entries(own)) writeJSON(path.join(p.dir, rel), data);
  if (config) writeJSON(configPath(appid), config);
  else fs.rmSync(configPath(appid), { force: true });
  return Object.keys(files).length;
}
const COPY_FILE = /^(game|source|glossary|blocks|config)\.json$|^locales\/[\w-]+\.json$|^(reviews|spelling|qa|comments|look)-[\w-]+\.json$/;
const LOCALE_OF = /^(?:locales\/|(?:reviews|spelling|qa|comments|look)-)([\w-]+)\.json$/;      // the language a copy's file is of

/** Restore an automatic copy by its id. A copy with a file that doesn't read (cut off by a power cut while it was made)
 *  is refused whole and left as it is: its `null` was written over the project's file — a `game.json` of null made the
 *  project look gone, a locale's lost the translation (DEF-46). */
export function restoreSnapshot(appid, id) {
  const dir = path.join(backupDir(appid), safeSeg(id));
  if (!fs.existsSync(path.join(dir, "game.json"))) throw new Error("no such copy: " + id);
  const files = {}, damaged = [];
  const walk = (sub) => {
    for (const d of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${d.name}` : d.name;
      if (d.isDirectory()) walk(rel);
      else if (/\.json\.damaged-/.test(d.name)) damaged.push(rel);   // moved aside by an older LocaForge: the copy lacks that file (DEF-137)
      else if (COPY_FILE.test(rel)) {
        // not readJSON: a copy is history, its damaged file is not moved aside (a second try would then restore the
        // copy without it — and remove the project's own)
        let v = null;
        try { v = JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8").replace(/^\uFEFF/, "")); } catch { /* damaged */ }
        if (v && typeof v === "object") files[rel] = v; else damaged.push(rel);
      }
    }
  };
  walk("");
  if (damaged.length) throw new Error(`this copy is damaged (${damaged.join(", ")}) — nothing was restored; pick another copy`);
  return restoreFiles(appid, files);
}

// The single-file copy ("Save a copy of the project"): one JSON a user keeps, sends or moves to another PC.
const COPY_FORMAT = "locaforge-project";
/** The project as one object: { format, version, appid, name, created, files: { relative path → parsed JSON } } —
 *  the extraction config is `files["config.json"]`. */
export function exportProject(appid) {
  const g = getGame(appid);
  if (!g || g.sample) return null;
  const files = {};
  for (const rel of projectFiles(appid)) { const v = readJSON(path.join(paths(appid).dir, rel)); if (v) files[rel] = v; }
  const config = readJSON(configPath(appid));
  if (config) files["config.json"] = config;
  return { format: COPY_FORMAT, version: 1, appid: String(appid), name: g.name, created: new Date().toISOString(), files };
}

/** Restore a single-file copy into its game. A copy of ANOTHER game is refused (its keys and text don't belong here). */
export function importProject(appid, copy) {
  if (!copy || copy.format !== COPY_FORMAT || copy.version !== 1 || typeof copy.files !== "object") throw new Error("not a LocaForge project copy");
  if (String(copy.appid) !== String(appid)) throw new Error(`this copy is of another game: ${copy.name || copy.appid}`);
  const files = {};
  for (const [rel, data] of Object.entries(copy.files)) if (COPY_FILE.test(rel) && data && typeof data === "object") files[rel] = data;
  if (!files["game.json"] || !files["source.json"]) throw new Error("the copy has no game.json / source.json");
  files["game.json"] = { ...files["game.json"], appid: String(appid) };
  return restoreFiles(appid, files);
}

/**
 * Keep every stored translation attached to the TEXT it was made for when the source is replaced:
 *  1. Translations under old positional raw keys (raw_Dia_120) move to the text key of the same string — with
 *     their proofread marks, snapshots and AI-review markers. If the new scan lacks that string, it still
 *     moves to its text key (so it re-attaches when the string is scanned again) — it is never left behind.
 *  2. Translated entries without a snapshot (made before snapshots existed) get one from the OLD source
 *     text — the text they were made against — so a changed source shows as `stale` after this update.
 *  A moved translation takes its proof ticks, machine mark, snapshot and "changed after a tick" (DEF-09) along — a cleared
 *  line, which keeps its ticks, takes them too (DEF-48); the
 *  line's comments, dismissed checks, spelling ignores, block rule and screenshots follow every re-keyed line —
 *  regrouped text keys too (remapLineStores, DEF-10).
 */
function migrateLocales(appid, oldSrc, newFiles) {
  const oldText = new Map();                                   // "file\0key" → old source text
  for (const f of oldSrc.files || []) for (const e of f.entries || []) oldText.set(f.file + "\0" + e.key, e.source);
  const newIds = new Set(), newTextKeys = new Map();           // text key → every new {file,key} with it
  const newByText = new Map();                                 // text → every new {file,key} with that text
  const newBySpoken = new Map();                               // "Speaker: text" → the new lines that keep the speaker apart
  for (const f of newFiles) for (const e of f.entries) {
    newIds.add(f.file + "\0" + e.key);
    if (isTextKey(e.key)) { const l = newTextKeys.get(e.key); if (l) l.push({ file: f.file, key: e.key }); else newTextKeys.set(e.key, [{ file: f.file, key: e.key }]); }
    const at = { file: f.file, key: e.key }, list = newByText.get(e.source);
    if (!String(e.source ?? "").trim()) continue;              // an empty text (an optional piece) is no line's text
    if (list) list.push(at); else newByText.set(e.source, [at]);
    if (e.speaker) {
      const k = `${e.speaker}: ${e.source}`, spoken = { ...at, speaker: e.speaker, source: e.source }, l = newBySpoken.get(k);
      if (l) l.push(spoken); else newBySpoken.set(k, [spoken]);
    }
  }
  const remap = new Map();                                     // "file\0oldKey" → [{file,key}, …]
  const regrouped = new Map();                                 // "file\0txt_…" → the text key's lines in its new groups
  for (const [id, text] of oldText) {
    if (newIds.has(id)) continue;                              // still there under the same key
    const key = id.slice(id.indexOf("\0") + 1);
    // regrouped into another file — the translation's lookup finds text keys anywhere; what is kept by (file, key) moves
    if (isTextKey(key) && newTextKeys.has(key)) { regrouped.set(id, newTextKeys.get(key)); continue; }
    if (!String(text ?? "").trim()) continue;                  // an optional piece gone: its translation says nothing elsewhere
    // The same TEXT under new keys: e.g. a raw-scanned line (txt_…) that a structured reader now gives its real key
    // (I2 term, dialogue id) — possibly several lines with that text. Otherwise an old positional key still gets its
    // text key in its old file: that re-attaches the translation once the string is scanned again.
    // A line that read "Player: Hi." and now reads "Hi." with its speaker apart (Yarn Spinner's "Character: " prefix — field
    // text kept it, the reader gives it as `speaker`) follows too: its translation loses the same prefix, else is stale.
    // Its own group first: a line re-keyed inside its group stays there (a compiled Godot translation's text keys → its
    // key names, while the game's ink story has a "Right" of its own, not the menu's); only a text its group no longer
    // has is looked for in every group.
    const file = id.slice(0, id.indexOf("\0")), byText = newByText.get(text), own = byText?.filter((t) => t.file === file);
    const targets = (own?.length ? own : byText) || newBySpoken.get(String(text).replace(SPOKEN, "$1: "));
    if (targets) remap.set(id, targets);
    else if (POSITIONAL_RAW.test(key)) remap.set(id, [{ file, key: textKey(text) }]);
  }
  // As many removed lines with one text as new lines with it ("Back" = «Назад» and "Back" = «Спина»): one to one, in
  // order. Each went to every new line, so the first removed line's translation filled both and the second's — its
  // ticks too — was left under the old key, out of sight (inventory 26).
  const sameTargets = new Map();
  for (const [id, targets] of remap) if (targets.length > 1) {
    const sig = targets.map((t) => t.file + "\0" + t.key).join("\u0001");
    (sameTargets.get(sig) || sameTargets.set(sig, []).get(sig)).push(id);
  }
  for (const ids of sameTargets.values()) {
    const targets = remap.get(ids[0]);
    if (ids.length === targets.length) ids.forEach((id, i) => remap.set(id, [targets[i]]));
  }
  // What belongs to the LINE, not to its translation — "not for translation", dismissed checks, the AI review's marks,
  // comments, spelling ignores, a block rule, screenshots — follows only the SAME line: its own group, a renamed group's
  // same key, a key that is the text (txt_…, raw_…), the line with its speaker apart. A removed group's "Back" is not the
  // menu's "Back": its translation is offered there (the fallback above), its skip and dismissals are not (DEF-138).
  const sameLine = (id, to) => {
    const [file, key] = splitId(id);
    return to.file === file || to.key === key || !!to.speaker || isTextKey(key) || POSITIONAL_RAW.test(key);
  };
  const lineMoves = new Map(regrouped);
  for (const [id, targets] of remap) { const t = targets.filter((to) => sameLine(id, to)); if (t.length) lineMoves.set(id, t); }
  for (const code of listLocales(appid)) {
    const loc = getLocale(appid, code);
    const ent = (loc.entries ||= {}), prf = (loc.proof ||= {}), snap = (loc.src ||= {});
    const mt = loc.mt || {}, skip = loc.skip || {}, chg = loc.changed || {}, bl = loc.blank || {};
    const gotIt = new Map();                                   // id → the line its translation went to (the review follows it)
    let changed = false;
    // a line that has a translation: a text, or "blank on purpose"
    const held = (f, k) => !!ownAt(ent, f, k) || !!ownAt(loc.blank, f, k);
    // a regrouped text key moves like a re-keyed line: the readers found it in any group, but every writer (a save, a
    // tick, un-skip, clear, the machine mark) writes the line's own group, so the old group's data outlived them (DEF-31)
    for (const [id, targets] of [...remap, ...regrouped]) {
      const [file, key] = id.split("\0"), same = lineMoves.get(id) || [];
      if (ownAt(skip, file, key) && same.length) {                  // "not for translation" belongs to the LINE, translated or not
        for (const to of same) ((loc.skip ||= {})[to.file] ||= {})[to.key] = true;
        delete skip[file][key];
        changed = true;
      }
      const value = ownAt(ent, file, key);
      // "blank on purpose" is a translation (an empty one): it moves as a text does, with its marks
      const blank = value == null && !!ownAt(bl, file, key);
      if (value == null && !blank) {                           // a cleared line keeps its ticks (setEntry): they follow too
        if (ownAt(prf, file, key) && same.length) {
          for (const to of same) if (!held(to.file, to.key) && !ownAt(prf, to.file, to.key)) (prf[to.file] ||= {})[to.key] = [...prf[file][key]];
          delete prf[file][key];
          changed = true;
        }
        continue;
      }
      let moved = false;
      for (const to of targets) {
        if (held(to.file, to.key)) continue;                        // that line already has its own translation
        // the speaker's prefix kept as it was ("Player: Привіт.") → exactly the new line's translation; otherwise stale
        const pre = !blank && to.speaker && String(value).match(SPOKEN), same = pre && pre[1] === to.speaker;
        if (blank) setBlankMark(loc, to.file, to.key, true);
        else (ent[to.file] ||= {})[to.key] = same ? String(value).slice(pre[0].length) : value;
        if (ownAt(prf, file, key)) (prf[to.file] ||= {})[to.key] = [...prf[file][key]];
        if (ownAt(mt, file, key)) ((loc.mt ||= {})[to.file] ||= {})[to.key] = true;
        if (ownAt(chg, file, key)) ((loc.changed ||= {})[to.file] ||= {})[to.key] = true;   // changed after a tick (DEF-09)
        (snap[to.file] ||= {})[to.key] = textHash(same ? to.source : oldText.get(id));
        if (!gotIt.has(id)) gotIt.set(id, to);
        moved = true;
      }
      if (!moved) continue;
      if (ent[file]) delete ent[file][key];
      if (bl[file]) delete bl[file][key];
      if (prf[file]) delete prf[file][key];
      if (snap[file]) delete snap[file][key];
      if (mt[file]) delete mt[file][key];
      if (chg[file]) delete chg[file][key];
      changed = true;
    }
    for (const map of [ent, loc.blank || {}]) for (const file in map) for (const key in map[file]) {
      if (ownAt(snap, file, key) || (map !== ent && !map[file][key])) continue;
      const text = oldText.get(file + "\0" + key);
      if (text == null) continue;
      (snap[file] ||= {})[key] = textHash(text);
      changed = true;
    }
    if (changed) { loc.meta = { ...(loc.meta || {}), target: code, updated: Date.now() }; writeJSON(localePath(appid, code), loc); }
    // the AI review's marks are of the translation: to the line it went to — the first target took them, and a line that
    // kept its own translation showed "✓ AI" and a flag about another text (inventory 26); only to the same line (DEF-138)
    const reviewed = new Map([...gotIt].filter(([id, to]) => (lineMoves.get(id) || []).some((t) => t.file === to.file && t.key === to.key)));
    if (reviewed.size) remapReviews(appid, code, reviewed);
  }
  const moves = new Map([...lineMoves].map(([id, targets]) => [id, targets.map((t) => ({ file: t.file, key: t.key }))]));
  if (moves.size) remapLineStores(appid, moves);
}

// ---- what else a re-keyed line keeps by (file, key) (DEF-10, 2026-12-04) ----
const splitId = (id) => { const i = id.indexOf("\0"); return [id.slice(0, i), id.slice(i + 1)]; };
const union = (a, b) => [...new Set([...(Array.isArray(b) ? b : []), ...(Array.isArray(a) ? a : [])])];
/** Move the per-line values of `obj` ({ idOf(file, key) → value }) along `moves`: every old line's value is taken off
 *  first (a chain of keys can't move a value twice), then given to its new lines — `first`: only the first, as a
 *  comment's id belongs to one line — merged with what a new line already has (`merge(moved, own)`). → moved any */
function moveLines(obj, moves, idOf, merge, { first = false } = {}) {
  const taken = [];
  for (const [id, targets] of moves) {
    const from = idOf(...splitId(id));
    if (!Object.hasOwn(obj, from)) continue;
    taken.push([obj[from], first ? targets.slice(0, 1) : targets]);
    delete obj[from];
  }
  for (const [value, targets] of taken) for (const to of targets) {
    const k = idOf(to.file, to.key), v = Array.isArray(value) ? [...value] : value;
    obj[k] = Object.hasOwn(obj, k) ? merge(v, obj[k]) : v;
  }
  return taken.length > 0;
}
/** A re-keyed line keeps what belongs to it, in every target language that has it: its comments and questions (to its
 *  first new line; a thread both lines have is merged by comment id, in time order), the checks dismissed in it and the
 *  words spelling ignores in it (each new line, merged), a rule putting it in a block (each new line that has none of its
 *  own), its own size in the game (the look's override by line — each new line that has none of its own) — and, through `onRekey`, its screenshots (src/shots/store.mjs). Missing files move nothing. Not the line's history:
 *  an append-only journal (history.mjs), read by (file, key). */
function remapLineStores(appid, moves) {
  const codes = new Set(listLocales(appid));
  try { for (const f of fs.readdirSync(paths(appid).dir)) { const m = /^(?:comments|qa|spelling|look)-([\w-]+)\.json$/.exec(f); if (m) codes.add(m[1]); } } catch { /* no folder */ }
  const lineId = (f, k) => `${f}\u0000${k}`, pipeId = (f, k) => `${f}|${k}`;
  const byTime = (moved, own) => {
    const mine = Array.isArray(own) ? own : [];
    return [...mine, ...(Array.isArray(moved) ? moved : []).filter((c) => !mine.some((x) => x?.id === c?.id))].sort((a, b) => (Number(a?.t) || 0) - (Number(b?.t) || 0));
  };
  for (const code of codes) {
    const c = readJSON(commentsPath(appid, code));
    if (c?.lines && typeof c.lines === "object" && !Array.isArray(c.lines) && moveLines(c.lines, moves, lineId, byTime, { first: true })) {
      writeJSON(commentsPath(appid, code), { ...c, lines: c.lines, updated: Date.now() });
    }
    if (fs.existsSync(qaPath(appid, code))) {
      const q = getQa(appid, code);
      if (moveLines(q.ignore, moves, pipeId, union)) setQa(appid, code, q);
    }
    if (fs.existsSync(spellingPath(appid, code))) {
      const s = getSpelling(appid, code);
      if (moveLines(s.ignore, moves, pipeId, union)) setSpelling(appid, code, s);
    }
    if (fs.existsSync(lookPath(appid, code))) {         // the look's overrides by line: each new line (its own one kept)
      const l = getLook(appid, code), byLine = {};
      for (const o of l.overrides) if (!o.path) byLine[lineId(o.group, o.key)] = o;
      if (moveLines(byLine, moves, lineId, (moved, own) => own)) {
        const rest = l.overrides.filter((o) => o.path);
        for (const [id, o] of Object.entries(byLine)) { const [group, key] = splitId(id); rest.push({ ...o, group, key }); }
        setLook(appid, code, { ...l, overrides: rest });
      }
    }
  }
  if (fs.existsSync(blocksPath(appid))) {
    const b = getBlocks(appid);
    if (moveLines(b.lines, moves, lineId, (moved, own) => own)) setBlocks(appid, b);
  }
  for (const fn of rekeyListeners) { try { fn(appid, moves); } catch { /* the re-extraction stands */ } }
}

/** AI-review markers (reviewed / issues / resolved) follow re-keyed lines — possibly into another file. */
function remapReviews(appid, code, remap) {
  const all = getReviews(appid, code);
  if (!Object.keys(all).length) return;
  const out = {};
  const bucket = (file, from) => (out[file] ||= { reviewed: [], issues: [], resolved: [], reason: from.reason || "", updated: Date.now() });
  for (const file in all) {
    const r = all[file];
    const to = (key) => remap.get(file + "\0" + key);
    for (const k of r.reviewed || []) { const t = to(k); bucket(t ? t.file : file, r).reviewed.push(t ? t.key : k); }
    for (const it of r.issues || []) { const t = to(it.key); bucket(t ? t.file : file, r).issues.push(t ? { ...it, key: t.key } : it); }
    for (const k of r.resolved || []) { const t = to(k); bucket(t ? t.file : file, r).resolved.push(t ? t.key : k); }
  }
  writeJSON(reviewsPath(appid, code), out);
}

/** Look up a stored translation: by (file, key) — and for text keys in ANY file, because a raw-scan string
 *  can be regrouped into another file ("Phrases" → "Dialogue") while it stays the same text. A line left blank on purpose
 *  is a translation too: `{ file, value: "", blank: true }` (a text in `entries` wins over the mark). */
function makeLookup(loc) {
  const ent = loc.entries || {}, bl = loc.blank || {};
  let byTextKey = null;
  const at = (file, key) => { const v = ownAt(ent, file, key); return v ? { file, value: v } : ownAt(bl, file, key) ? { file, value: "", blank: true } : null; };
  return (file, key) => {
    const own = at(file, key);
    if (own || !isTextKey(key)) return own;
    if (!byTextKey) {
      byTextKey = new Map();
      for (const fl in bl) for (const k in bl[fl]) if (isTextKey(k) && bl[fl][k]) byTextKey.set(k, fl);
      for (const fl in ent) for (const k in ent[fl]) if (isTextKey(k) && ent[fl][k]) byTextKey.set(k, fl);   // a text wins
    }
    const fl = byTextKey.get(key);
    return fl ? at(fl, key) : null;
  };
}
/** A per-line marker map ({ file: { key: true } }) read like translations: by (file, key), text keys in any file. */
function makeMarks(map) {
  const m = map || {};
  let byTextKey = null;
  return (file, key) => {
    if (ownAt(m, file, key)) return true;
    if (!isTextKey(key)) return false;
    if (!byTextKey) { byTextKey = new Set(); for (const fl in m) for (const k in m[fl]) if (isTextKey(k) && m[fl][k]) byTextKey.add(k); }
    return byTextKey.has(key);
  };
}
export function setSample(appid, name, ex) {
  // sample fallback (no real extraction): store as source + an empty locale, flagged sample
  setSource(appid, name, ex);
  const g = getGame(appid); g.sample = true; writeJSON(paths(appid).game, g);
}

// An optional piece (`optional`, setSource) with no translation is not for translation: hidden from the work, the progress
// and every engine as a line marked so; a text typed into it makes it an ordinary translated line (the editor's «Заповнити»
// lifts the mark on the page only — none is stored), a clear makes it optional again.
const optionalLine = (e, hit) => !!(e.optional && !hit);

// Merge source + a target locale into the editor view (incl. per-entry proofread state). `stale` = the
// translation was made against a different source text than the current one (game update / changed line).
// `blank` = translated, on purpose, as nothing: `target` is "" and the line counts as translated (progress, the checks,
// the agent's lines); an installer that builds a map from `target` still sees "" — see deferred-work → "Blank lines".
export function buildView(appid, target = "uk") {
  const game = getGame(appid); const source = getSource(appid);
  if (!game || !source) return null;
  const loc = getLocale(appid, target);
  const prf = loc.proof || {}; const snap = loc.src || {};
  const lookup = makeLookup(loc), isMt = makeMarks(loc.mt), isSkip = makeMarks(loc.skip), changed = makeMarks(loc.changed);
  const rounds = loc.meta?.proofRounds || 0;
  // the order shown (DEF-266, `order.mjs`): the game's, or KEY order for a group the game stores scrambled
  const files = source.files.map((f) => { const order = orderOf(f); return {
    file: f.file, ...(sysId(f.system) ? { system: f.system } : {}),
    ...(order.by === "key" ? { order } : {}),
    entries: shownEntries(f, order).map((e) => {
      const hit = lookup(f.file, e.key);
      const made = hit ? ownAt(snap, hit.file, e.key) : null;
      return {
        key: e.key, source: e.source, ...lineContext(e),
        target: hit ? hit.value : "",
        proof: (hit && ownAt(prf, hit.file, e.key)) || ownAt(prf, f.file, e.key) || [],
        stale: !!(made && made !== textHash(e.source)),
        ...(hit && isMt(hit.file, e.key) ? { mt: true } : {}),
        ...(hit?.blank ? { blank: true } : {}),                   // translated as "" on purpose (target "")
        ...(isSkip(f.file, e.key) || optionalLine(e, hit) ? { skip: true } : {}),
        ...(e.optional ? { optional: true } : {}),
        ...(hit && changed(hit.file, e.key) ? { changed: true } : {}),
      };
    }),
  }; });
  return { appid: String(appid), name: game.name, source: game.source, target, sample: !!game.sample,
    locales: game.locales || [], availableLocales: listLocales(appid), proofRounds: rounds, stageNames: loc.meta?.stageNames || [], files };
}

/** The order the game's groups are shown in (DEF-266, `order.mjs`) → { groups, byKey, series, out } (the scrambled ones'
 *  numbered series summed) — the work page's «Джерела тексту» and the agents' `status` say it; null without a source. */
export function orderSummary(appid) {
  const source = getSource(appid); if (!source) return null;
  let byKey = 0, series = 0, out = 0, hashed = 0;
  for (const f of source.files) {
    const o = orderOf(f);
    if (o.by !== "key") continue;
    byKey++; series += o.series; out += o.out;
    if (o.why === "system") hashed++;
  }
  return { groups: source.files.length, byKey, series, out, ...(hashed ? { hashed } : {}) };
}

// Translation + proofread progress for a target locale. A line left blank on purpose is translated (the lookup's hit).
export function progress(appid, target = "uk") {
  const source = getSource(appid); if (!source) return null;
  const loc = getLocale(appid, target);
  const prf = loc.proof || {};
  const lookup = makeLookup(loc), isSkip = makeMarks(loc.skip), isMt = makeMarks(loc.mt);
  const rounds = loc.meta?.proofRounds || 0;
  let total = 0, translated = 0, skipped = 0, machine = 0; const proofDone = new Array(rounds).fill(0);
  for (const f of source.files) for (const e of f.entries) {
    const hit = lookup(f.file, e.key);
    if (!hit && (isSkip(f.file, e.key) || e.optional)) { skipped++; continue; }   // not for translation: not part of the work
    total++;
    if (hit) translated++;
    if (hit && isMt(hit.file, e.key)) machine++;                  // machine-made, not edited since
    const p = (hit && ownAt(prf, hit.file, e.key)) || ownAt(prf, f.file, e.key) || [];
    for (let i = 0; i < rounds; i++) if (p[i]) proofDone[i]++;
  }
  return { total, translated, percent: total ? Math.round((translated / total) * 100) : 0, rounds, proof: proofDone, skipped, machine };
}

/** Translation progress grouped by `keyOf(file, entry)` (roadmap B10: per block) → { [key]: { total, translated,
 *  machine } }; lines not for translation left out, as in progress(). */
export function progressBy(appid, target, keyOf) {
  const source = getSource(appid);
  if (!source) return null;
  const loc = getLocale(appid, target);
  const lookup = makeLookup(loc), isSkip = makeMarks(loc.skip), isMt = makeMarks(loc.mt);
  const out = {};
  for (const f of source.files) for (const e of f.entries) {
    const hit = lookup(f.file, e.key);
    if (!hit && (isSkip(f.file, e.key) || e.optional)) continue;
    const c = (out[keyOf(f.file, e)] ||= { total: 0, translated: 0, machine: 0 });
    c.total++;
    if (hit) { c.translated++; if (isMt(hit.file, e.key)) c.machine++; }
  }
  return out;
}

/** Every game with an extracted source — the library's "in progress" list: [{ appid, name, total, translated,
 *  percent, updated }] (updated = the newer of the extraction and the last translation save). Placeholder projects
 *  (nothing extracted) and media projects (videos — they have their own page) are skipped. */
export function listProjects(target = "uk") {
  let dirs;
  try { dirs = fs.readdirSync(path.join(ROOT, "projects"), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith("_")).map((d) => d.name); }   // _backups
  catch { return []; }
  const out = [];
  for (const appid of dirs) {
    let g, p;
    try { g = getGame(appid); p = g && !g.sample && g.kind !== "media" ? progress(appid, target) : null; }
    catch { continue; }                                        // a file held by another program: left out this time (DEF-136)
    if (!g || g.sample || g.kind === "media") continue;
    if (!p || !p.total) continue;
    let updated = g.updated || 0;
    try { updated = Math.max(updated, fs.statSync(localePath(appid, target)).mtimeMs); } catch { /* nothing translated yet */ }
    out.push({ appid: String(appid), name: g.name, total: p.total, translated: p.translated, percent: p.percent, updated });
  }
  return out;
}

// Proofreading stages (rounds): add / remove / rename a stage, or (un)tick one entry for a stage. A stage's name lives in
// meta.stageNames (roadmap B6; "" = the interface's default: Editing, Proofreading, Stage N).
export function addProofRound(appid, target, name = "") {
  const loc = getLocale(appid, target);
  const rounds = (loc.meta?.proofRounds || 0) + 1;
  const names = [...(loc.meta?.stageNames || [])].slice(0, rounds - 1);
  while (names.length < rounds - 1) names.push("");
  names.push(String(name || "").slice(0, 60));
  loc.meta = { ...(loc.meta || {}), target, proofRounds: rounds, stageNames: names, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  announce(appid, target, [{ kind: "stages", names: [...names] }]);
  return loc.meta.proofRounds;
}
const stageList = (loc) => { const n = [...(loc.meta?.stageNames || [])].slice(0, loc.meta?.proofRounds || 0); while (n.length < (loc.meta?.proofRounds || 0)) n.push(""); return n; };
/** The ticks cut to `rounds` stages; a line left without any tick is no longer "changed after a tick". */
function cutStages(loc, rounds) {
  for (const file in (loc.proof || {})) for (const key in loc.proof[file]) loc.proof[file][key] = (loc.proof[file][key] || []).slice(0, rounds);
  for (const file in (loc.changed || {})) for (const key in loc.changed[file]) if (!proofed(loc, file, key)) delete loc.changed[file][key];
}
export function removeProofRound(appid, target) {
  const loc = getLocale(appid, target);
  const rounds = Math.max(0, (loc.meta?.proofRounds || 0) - 1);
  loc.meta = { ...(loc.meta || {}), target, proofRounds: rounds, stageNames: (loc.meta?.stageNames || []).slice(0, rounds), updated: Date.now() };
  cutStages(loc, rounds);
  writeJSON(localePath(appid, target), loc);
  announce(appid, target, [{ kind: "stages", names: stageList(loc) }]);
  return rounds;
}
export function renameProofRound(appid, target, round, name) {
  const loc = getLocale(appid, target);
  const rounds = loc.meta?.proofRounds || 0;
  if (!(round >= 0 && round < rounds)) return null;
  const names = [...(loc.meta?.stageNames || [])];
  while (names.length < rounds) names.push("");
  names[round] = String(name || "").trim().slice(0, 60);
  loc.meta = { ...(loc.meta || {}), target, stageNames: names, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  announce(appid, target, [{ kind: "stages", names: [...names] }]);
  return names;
}
export function setProof(appid, target, file, key, round, value) {
  if (!safeLine(file, key)) return { ok: false, error: "no such line" };
  const loc = getLocale(appid, target);
  const rounds = loc.meta?.proofRounds || 0;
  if (round < 0 || round >= rounds) return { ok: false, error: "no such round" };
  loc.proof = loc.proof || {}; loc.proof[file] = loc.proof[file] || {};
  const arr = loc.proof[file][key] || [];
  while (arr.length < rounds) arr.push(false);
  arr[round] = !!value;
  loc.proof[file][key] = arr;
  if (value) unmarkChanged(loc, file, key);           // ticked again after the change: looked at
  loc.meta = { ...(loc.meta || {}), target, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  announce(appid, target, [{ kind: "proof", f: file, k: key, round, value: !!value }]);
  return { ok: true };
}

// A proofread line whose translation changes keeps its ticks and is flagged `changed` (the editor's "Needs attention")
// until a stage is ticked again — the author's call, 2026-10-09 (not clearing the ticks, as Crowdin does).
const proofed = (loc, file, key) => { const p = ownAt(loc.proof, file, key); return Array.isArray(p) && p.some(Boolean); };   // a stored proof that isn't an array threw on every save (inventory 26)
function markChanged(loc, file, key) { if (proofed(loc, file, key)) ((loc.changed ||= {})[file] ||= {})[key] = true; }
function unmarkChanged(loc, file, key) { if (loc.changed?.[file]) delete loc.changed[file][key]; }
// what a save says it is (history.mjs isSaveOrigin); anything else — or none — is the translator's own, a machine's, a clear
const originOf = (value, mt, origin) => (isSaveOrigin(origin) ? origin : null) || (value ? (mt ? "mt" : "own") : "clear");

/** Current source text of (file, key), or null. */
function sourceTextOf(src, file, key) {
  const f = (src?.files || []).find((x) => x.file === file);
  const e = f?.entries.find((x) => x.key === key);
  return e ? e.source : null;
}

// Saving a translation also snapshots the source text it was made against (re-saving an unchanged value is
// how the user confirms a `stale` translation still fits). `mt`: machine translation — any other save is the
// user's own text and clears the marker; a translated line is no longer "not for translation".
// `repeats` (roadmap B5): the game's other lines with the same source text and no translation get this one too →
// `{ ok, repeats: [{ file, key }] }`. A changed value goes into the line's history (B6) with its `origin` (own, mt:google,
// tm, restore… — history.mjs); a proofread line that changes is flagged `changed`. `ifEmpty` (auto-translate): a line
// that has a translation by now — a teammate's, the translator's — is left as it is → `{ ok, kept: { value, mt } }` (DEF-51).
// `blank`: the line is translated as NOTHING on purpose (value ignored, "") — its mark instead of a text, the source
// snapshot, the machine mark as `mt` says; any other save (a text, a clear) takes the mark off. History: `v: ""`, `b: 1`.
export function setEntry(appid, target, file, key, value, { mt = false, repeats = false, origin = null, ifEmpty = false, blank = false } = {}) {
  const src = getSource(appid);
  if (!src || !safeLine(file, key)) return null;
  const loc = getLocale(appid, target);
  if (blank) value = "";
  const tr = !!(value || blank);                         // the line gets a translation (a text or the blank mark)
  const had = ifEmpty && tr ? heldBy(loc, file, key) : null;
  if (had) return { ok: true, kept: had };
  loc.entries = loc.entries || {};
  loc.entries[file] = loc.entries[file] || {};
  loc.src = loc.src || {};
  loc.src[file] = loc.src[file] || {};
  const prev = ownAt(loc.entries, file, key) ?? "", wasBlank = !!ownAt(loc.blank, file, key), unskip = !!(tr && ownAt(loc.skip, file, key));
  if (tr) {
    if (value) loc.entries[file][key] = value; else delete loc.entries[file][key];
    const text = sourceTextOf(src, file, key);
    if (text != null) loc.src[file][key] = textHash(text); else delete loc.src[file][key];
    if (loc.skip?.[file]) delete loc.skip[file][key];
  } else { delete loc.entries[file][key]; delete loc.src[file][key]; }
  setBlankMark(loc, file, key, blank);
  if (tr && mt) ((loc.mt ||= {})[file] ||= {})[key] = true;
  else if (loc.mt?.[file]) delete loc.mt[file][key];
  const log = [], b = blank ? { b: 1 } : {};
  if ((value || "") !== prev || blank !== wasBlank) {
    if (tr) markChanged(loc, file, key); else unmarkChanged(loc, file, key);
    log.push({ f: file, k: key, v: value || "", o: originOf(tr, mt, origin), ...b });
  }
  const filled = tr && repeats ? fillRepeats(src, loc, file, key, value, mt, blank) : [];
  for (const r of filled) log.push({ f: r.file, k: r.key, v: value, o: "repeat", ...b });
  loc.meta = { ...(loc.meta || {}), target, source: (getGame(appid) || {}).source, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  appendHistory(paths(appid).dir, target, log);
  // translating a line takes it out of "not for translation": said too, so a team's re-read doesn't put the skip back
  announce(appid, target, [...valueChanges(log, () => mt), ...(unskip ? [{ kind: "skip", f: file, k: key, value: false }] : [])]);
  return filled.length ? { ok: true, repeats: filled } : { ok: true };
}

// Repeats: the lines with exactly this line's source text — and the same speaker and listener, when the game names them
// (a Ukrainian "I'm ready" is «я готовий» or «я готова» by who says it) — and NO translation yet get its translation and
// its machine mark (the author's call, 2026-10-09: a repeat is in the state of the line it came from). A line that has
// a translation is never changed: the same English word can mean two things ("Back": a menu, a body part), and a
// translator who changes one must not change the other. Lines not for translation stay so.
const sameSpeakers = (a, b) => (a?.speaker || "") === (b?.speaker || "") && (a?.listener || "") === (b?.listener || "");
// `blank`: the line was left blank on purpose — its repeats get the mark (a lone "The" is nothing wherever it stands).
function fillRepeats(src, loc, file, key, value, mt, blank = false) {
  const me = (src.files || []).find((x) => x.file === file)?.entries.find((x) => x.key === key);
  if (!me || me.optional || !String(me.source ?? "").trim()) return [];   // an empty source repeats nothing (Silksong: 303 pieces)
  const text = me.source;
  const lookup = makeLookup(loc), isSkip = makeMarks(loc.skip), hash = textHash(text);
  const out = [];
  for (const f of src.files || []) for (const e of f.entries || []) {
    if (e.source !== text || e.optional || !sameSpeakers(e, me) || (f.file === file && e.key === key) || lookup(f.file, e.key) || isSkip(f.file, e.key)) continue;
    if (blank) setBlankMark(loc, f.file, e.key, true);
    else ((loc.entries ||= {})[f.file] ||= {})[e.key] = value;
    ((loc.src ||= {})[f.file] ||= {})[e.key] = hash;
    if (mt) ((loc.mt ||= {})[f.file] ||= {})[e.key] = true;
    else if (loc.mt?.[f.file]) delete loc.mt[f.file][e.key];
    out.push({ file: f.file, key: e.key });
  }
  return out;
}

// The translation a line holds now, as the view finds it (a text key in any group) → { value, mt, blank? } or null (DEF-51)
function heldBy(loc, file, key, lookup = makeLookup(loc)) {
  const hit = lookup(file, key);
  return hit ? { value: hit.value, mt: !!ownAt(loc.mt, hit.file, key), ...(hit.blank ? { blank: true } : {}) } : null;
}

/** Many translations in one write — auto-translate's exact matches from the translation memory (roadmap B5), which can
 *  be thousands of lines: [{ file, key, value, mt, blank? }] (`blank: true` = left blank on purpose, as setEntry's
 *  `blank`), each saved as setEntry saves one (its source snapshot, the machine
 *  mark, no longer "not for translation"). `origin` = where ALL of them came from, said by the server itself (any
 *  `isOrigin` — an agent's lines, `agent:<name>`, roadmap G), else each item's own save origin; `repeats` = each saved
 *  line also fills its empty repeats, as setEntry does (off for the memory's matches) — a function `(sourceText) => bool`
 *  = only the lines whose text it says yes to (the agent's: three words or more, DEF-249). `ifEmpty` = setEntry's: a line
 *  translated by now is left as it is, listed in `kept: [{ file, key, value, mt }]` (DEF-51). → { ok, saved }, with
 *  `repeats` (how many were filled) and `kept` only when they were asked for. */
export function setEntries(appid, target, items, { origin = null, repeats = false, ifEmpty = false } = {}) {
  const src = getSource(appid);
  if (!src) return null;
  const loc = getLocale(appid, target);
  const textOf = new Map();
  for (const f of src.files || []) for (const e of f.entries || []) textOf.set(f.file + "\0" + e.key, e.source);
  const from = isOrigin(origin) ? origin : null;
  let saved = 0, filled = 0;
  const log = [], unskipped = [], kept = [], lookup = makeLookup(loc);
  for (const it of items || []) {
    const blank = it?.blank === true, value = blank ? "" : String(it?.value ?? "");   // blank: left blank on purpose (setEntry)
    if (!it?.file || it.key == null || (!value && !blank) || !textOf.has(it.file + "\0" + it.key)) continue;
    const had = ifEmpty ? heldBy(loc, it.file, it.key, lookup) : null;
    if (had) { kept.push({ file: it.file, key: it.key, ...had }); continue; }
    const prev = ownAt(loc.entries, it.file, it.key) ?? "", wasBlank = !!ownAt(loc.blank, it.file, it.key), b = blank ? { b: 1 } : {};
    if (value) ((loc.entries ||= {})[it.file] ||= {})[it.key] = value;
    else if (loc.entries?.[it.file]) delete loc.entries[it.file][it.key];
    setBlankMark(loc, it.file, it.key, blank);
    ((loc.src ||= {})[it.file] ||= {})[it.key] = textHash(textOf.get(it.file + "\0" + it.key));
    if (ownAt(loc.skip, it.file, it.key)) { delete loc.skip[it.file][it.key]; unskipped.push({ kind: "skip", f: it.file, k: it.key, value: false }); }
    if (it.mt) ((loc.mt ||= {})[it.file] ||= {})[it.key] = true;
    else if (loc.mt?.[it.file]) delete loc.mt[it.file][it.key];
    if (value !== prev || blank !== wasBlank) { markChanged(loc, it.file, it.key); log.push({ f: it.file, k: it.key, v: value, o: from || originOf(true, it.mt, it.origin), ...b }); }
    saved++;
    if (repeats && (typeof repeats !== "function" || repeats(textOf.get(it.file + "\0" + it.key))))   // a function: only for the texts it says yes to (DEF-249)
      for (const r of fillRepeats(src, loc, it.file, it.key, value, !!it.mt, blank)) { log.push({ f: r.file, k: r.key, v: value, o: "repeat", ...b }); filled++; }
  }
  if (saved) {
    loc.meta = { ...(loc.meta || {}), target, source: (getGame(appid) || {}).source, updated: Date.now() };
    writeJSON(localePath(appid, target), loc);
    appendHistory(paths(appid).dir, target, log);
    announce(appid, target, [...valueChanges(log, (x) => ownAt(loc.mt, x.f, x.k)), ...unskipped]);   // un-skips said, as setEntry
  }
  // `/api/save-many`'s answer stays as it was
  return { ok: true, saved, ...(repeats ? { repeats: filled } : {}), ...(ifEmpty ? { kept } : {}) };
}

/** Find & replace (roadmap B5): new text for lines that HAVE a translation, each only while it still is `from` (what the
 *  translator saw in the preview — a line changed since is left alone) and only with a non-empty result (a replace
 *  never clears a line). The line keeps its state: machine stays machine, a stale line stays stale, proofreading stays —
 *  a bulk replace is not a review. `items` = [{ file, key, from, value }] → { replaced, skipped } */
export function replaceEntries(appid, target, items) {
  if (!getSource(appid)) return null;
  const loc = getLocale(appid, target);
  const lookup = makeLookup(loc);
  let replaced = 0, skipped = 0;
  const log = [];
  for (const it of items || []) {
    const hit = lookup(it?.file, it?.key);
    const value = String(it?.value ?? "");
    if (!hit || hit.blank || hit.value !== it.from || !value.trim()) { skipped++; continue; }   // a blank line has no text to replace
    loc.entries[hit.file][it.key] = value;
    markChanged(loc, hit.file, it.key);
    log.push({ f: hit.file, k: it.key, v: value, o: "replace" });
    replaced++;
  }
  if (replaced) {
    loc.meta = { ...(loc.meta || {}), target, updated: Date.now() };
    writeJSON(localePath(appid, target), loc);
    appendHistory(paths(appid).dir, target, log);
    announce(appid, target, valueChanges(log, (x) => ownAt(loc.mt, x.f, x.k)));
  }
  return { replaced, skipped };
}

/** Every translated line of a project, for the translation memory (roadmap B5, ./tm.mjs): [{ file, key, source, target,
 *  mt, proof, speaker?, listener? }] (proof = how many proofreading rounds the line passed). Left out: lines not for translation,
 *  translations made for an older source text (stale — they would pair a translation with a text it doesn't translate)
 *  and copies of the source (they tell nothing about how a text is translated). */
export function translatedLines(appid, target = "uk") {
  const source = getSource(appid);
  if (!source) return [];
  const loc = getLocale(appid, target);
  const lookup = makeLookup(loc), isMt = makeMarks(loc.mt), isSkip = makeMarks(loc.skip);
  const prf = loc.proof || {}, snap = loc.src || {};
  const out = [];
  for (const f of source.files || []) for (const e of f.entries || []) {
    const hit = lookup(f.file, e.key);
    if (!hit || !String(hit.value).trim() || hit.value === e.source || isSkip(f.file, e.key) || !String(e.source ?? "").trim()) continue;
    const made = ownAt(snap, hit.file, e.key);
    if (made && made !== textHash(e.source)) continue;
    const proof = (ownAt(prf, hit.file, e.key) || ownAt(prf, f.file, e.key) || []).filter(Boolean).length;
    out.push({ file: f.file, key: e.key, source: e.source, target: hit.value, mt: isMt(hit.file, e.key), proof,
      ...(e.speaker ? { speaker: e.speaker } : {}), ...(e.listener ? { listener: e.listener } : {}) });
  }
  return out;
}
/** Mark a LINE as not for translation (another language, a technical string) — or take the mark back. */
export function setSkip(appid, target, file, key, value) {
  if (!getSource(appid) || !safeLine(file, key)) return null;
  const loc = getLocale(appid, target);
  if (value) ((loc.skip ||= {})[file] ||= {})[key] = true;
  else if (loc.skip?.[file]) delete loc.skip[file][key];
  loc.meta = { ...(loc.meta || {}), target, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  announce(appid, target, [{ kind: "skip", f: file, k: key, value: !!value }]);
  return { ok: true };
}
/** The user fixed a line's SOURCE text (a video's misheard cue, src/media editCue): the translation made for the old text
 *  goes to the new text's line in every locale — only where that line has none yet — and keeps the old text's snapshot,
 *  so it reads `stale` ("source changed — check it") until it is saved again. The old line keeps its own (another cue may
 *  still say it). Its machine mark goes along. → the locales it was carried in. Call after `setSource` has the new text. */
export function carryText(appid, file, oldText, newText) {
  const src = getSource(appid);
  if (!src || oldText === newText || sourceTextOf(src, file, textKey(newText)) == null) return [];
  const from = textKey(oldText), to = textKey(newText), done = [];
  for (const code of listLocales(appid)) {
    const loc = getLocale(appid, code), value = ownAt(loc.entries, file, from), blank = !value && !!ownAt(loc.blank, file, from);
    if ((!value && !blank) || ownAt(loc.entries, file, to) || ownAt(loc.blank, file, to)) continue;
    if (blank) setBlankMark(loc, file, to, true);                // blank on purpose goes along as a translation does
    else ((loc.entries ||= {})[file] ||= {})[to] = value;
    ((loc.src ||= {})[file] ||= {})[to] = ownAt(loc.src, file, from) || textHash(oldText);
    if (ownAt(loc.mt, file, from)) ((loc.mt ||= {})[file] ||= {})[to] = true;
    loc.meta = { ...(loc.meta || {}), target: code, updated: Date.now() };
    writeJSON(localePath(appid, code), loc);
    appendHistory(paths(appid).dir, code, [{ f: file, k: to, v: value || "", o: "copy", ...(blank ? { b: 1 } : {}) }]);
    done.push(code);
  }
  return done;
}
// Clear TRANSLATIONS only (targets + proofread + snapshots + machine marks + "blank on purpose"), keeping the extracted
// source and the "not for translation" marks (they describe source lines). One file, or all.
export function clearLocale(appid, target, file) {
  const loc = getLocale(appid, target);
  const log = [];                                       // the line's history keeps what was there
  for (const f of file ? [file] : Object.keys(loc.entries || {})) for (const k in loc.entries?.[f] || {}) if (loc.entries[f][k]) log.push({ f, k, v: "", o: "clear" });
  for (const f of file ? [file] : Object.keys(loc.blank || {})) for (const k in loc.blank?.[f] || {}) if (loc.blank[f][k] && !ownAt(loc.entries, f, k)) log.push({ f, k, v: "", o: "clear" });
  if (file) { for (const m of [loc.entries, loc.proof, loc.src, loc.mt, loc.changed, loc.blank]) if (m) delete m[file]; }
  else { loc.entries = {}; loc.proof = {}; loc.src = {}; loc.mt = {}; loc.changed = {}; delete loc.blank; }
  loc.meta = { ...(loc.meta || {}), target, updated: Date.now() };
  writeJSON(localePath(appid, target), loc);
  appendHistory(paths(appid).dir, target, log);
  announce(appid, target, valueChanges(log, () => false));
  return { ok: true };
}

// ---- import / export / merge (operate on locales/) ----
export function exportLocale(appid, code) { return getLocale(appid, code); }
/** `unskip`: a line given a translation stops being "not for translation" (as setEntry does) — the table exchange. A line
 *  whose text stays the same but whose machine mark changes (a confirmed Machine line), or which stops being "not for
 *  translation", is announced too (a team hears it — DEF-11); only a changed text goes into the line's history.
 *  The file's `blank` marks (lines left blank on purpose) come in as translations do: over a text in "overlay", only into
 *  an untranslated line in "fill"; a text given for a line here blank takes the mark off. A table's empty cell is no
 *  translation (above), so the exchange can't clear or set the mark. */
export function importLocale(appid, code, data, mode = "overlay", { unskip = false } = {}) {
  const cur = getLocale(appid, code);
  cur.entries = cur.entries || {};
  cur.src = cur.src || {};
  // a file from outside (the ⋯ menu's .json, someone else's): only a non-empty string is a translation — an empty one
  // or a number / null / object is left out, never written over the line's own; a group must be an object (a string
  // was read letter by letter into keys "0", "1", …) (DEF-45)
  const incoming = {};
  let skipped = 0;
  for (const [file, group] of Object.entries(isPlain(data?.entries) ? data.entries : {})) {
    if (!isPlain(group) || !safeLine(file, "")) { skipped++; continue; }
    for (const [key, v] of Object.entries(group)) {
      if (typeof v === "string" && v !== "" && safeLine(file, key)) (incoming[file] ||= {})[key] = v; else skipped++;
    }
  }
  const incomingSnap = isPlain(data?.src) ? data.src : {};
  const textOf = new Map();                                   // one index — an import can carry thousands of lines
  for (const f of getSource(appid)?.files || []) for (const e of f.entries) textOf.set(f.file + "\0" + e.key, e.source);
  // lines left blank on purpose (`blank`, the store's own export / a locale merged in) travel as translations: `true` only,
  // and never over a text the same file gives the line
  const incomingBlank = {};
  for (const [file, group] of Object.entries(isPlain(data?.blank) ? data.blank : {})) {
    if (!isPlain(group) || !safeLine(file, "")) continue;
    for (const [key, on] of Object.entries(group)) if (on === true && safeLine(file, key) && !ownAt(incoming, file, key)) (incomingBlank[file] ||= {})[key] = true;
  }
  const log = [], marks = [];                                   // marks: what changed besides the text (DEF-11)
  const both = new Set([...Object.keys(incoming), ...Object.keys(incomingBlank)]);
  for (const file of both) {
    cur.entries[file] = cur.entries[file] || {};
    cur.src[file] = cur.src[file] || {};
    const lines = [...Object.keys(incoming[file] || {}), ...Object.keys(incomingBlank[file] || {})];
    for (const key of lines) {
      const blank = !ownAt(incoming, file, key);              // this line comes in blank on purpose
      if (mode === "fill" && (ownAt(cur.entries, file, key) || ownAt(cur.blank, file, key))) continue; // keep existing on fill
      const value = blank ? "" : incoming[file][key], wasBlank = !!ownAt(cur.blank, file, key);
      const same = (ownAt(cur.entries, file, key) ?? "") === value && blank === wasBlank, wasMt = !!ownAt(cur.mt, file, key);
      if (!same) {
        markChanged(cur, file, key);
        log.push({ f: file, k: key, v: value, o: "import", ...(blank ? { b: 1 } : {}) });
      }
      if (blank) delete cur.entries[file][key]; else cur.entries[file][key] = value;
      setBlankMark(cur, file, key, blank);
      if (unskip && ownAt(cur.skip, file, key)) {
        delete cur.skip[file][key];
        marks.push({ kind: "skip", f: file, k: key, value: false });
      }
      // machine marks travel too; a file with no marks at all (a plain .json from another tool) says nothing about them:
      // an unchanged line keeps its own — a Machine line re-imported as it was turned a person's, hiding machine text
      // from proofreading and from the package's label (inventory 26). A table's import always gives `mt` (DEF-11).
      if (ownAt(data.mt, file, key)) ((cur.mt ||= {})[file] ||= {})[key] = true;
      else if (cur.mt?.[file] && (isPlain(data?.mt) || !same)) delete cur.mt[file][key];
      // the same text, only its machine mark changed (a table confirmed a Machine line — PO without fuzzy, XLIFF final):
      // the team hears it as the line's value with the new mark; the line's history is its text's and doesn't change
      const mt = !!ownAt(cur.mt, file, key);
      if (same && mt !== wasMt) marks.push({ kind: "value", f: file, k: key, v: value, o: "import", mt, ...(blank ? { blank: true } : {}) });
      // The snapshot travels with the translation (an export carries it); without one, assume it was made
      // for the current source — so at least FUTURE changes of that line get flagged.
      const text = textOf.get(file + "\0" + key);
      const given = ownAt(incomingSnap, file, key), h = (typeof given === "string" && given) || (text != null ? textHash(text) : null);
      if (h) cur.src[file][key] = h; else delete cur.src[file][key];
    }
  }
  cur.meta = { ...(cur.meta || {}), target: code, updated: Date.now() };
  writeJSON(localePath(appid, code), cur);
  appendHistory(paths(appid).dir, code, log);
  announce(appid, code, [...valueChanges(log, (x) => ownAt(cur.mt, x.f, x.k)), ...marks]);
  return { ok: true, files: both.size, skipped };
}
const isPlain = (o) => !!o && typeof o === "object" && !Array.isArray(o);

/** A team's changes from the other members (roadmap B9, src/team/team.mjs — already decided: the last change wins),
 *  one write for the locale and one for the comments: [{ kind: "value", f, k, v, mt, blank?, by } · { kind: "proof", f, k, round,
 *  value } · { kind: "skip", f, k, value } · { kind: "comment", f, k, act, c? | id, value?, at? } · { kind: "stages",
 *  names } (a change of the stages: the list as it is now) · { kind: "first-stages", lists } (the members' stages from
 *  when they started or joined, best first: the stages become their union with these — never fewer than here; a name
 *  from the first list that has one, else the one here) · { kind: "past", f, k, v, by, t } (a teammate's older wording
 *  that lost to a newer one: into the line's history only, at its own time, below the line's latest version, once)].
 *  Applied as the editor's own saves apply them (the source snapshot, the machine mark, a proofread line flagged
 *  `changed`); what the line already says is left as it is (a log read again changes nothing) — only its machine mark
 *  follows the value's (a Machine line a table import confirmed without changing it, DEF-11). Not announced; the history
 *  says whose ("team:<member>"). → { lines: [{ file, key }] (what changed), comments, stages, count (changes made),
 *  skipped: [{ op, why }] — "line": a line the local source doesn't have; "comment": a resolve whose comment isn't here yet; "stage": a tick of a stage not here (yet) } */
export function applyRemote(appid, target, ops) {
  const src = getSource(appid);
  const out = { lines: [], comments: false, stages: false, count: 0, skipped: [] };
  if (!src || !ops?.length) return out;
  const textOf = new Map();
  for (const f of src.files || []) for (const e of f.entries || []) textOf.set(f.file + "\0" + e.key, e.source);
  const loc = getLocale(appid, target), changed = new Map(), log = [], dir = paths(appid).dir;
  let dirty = false, comments = null;
  const cleanNames = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((n) => String(n ?? "").trim().slice(0, 60));
  const setStages = (names) => {
    const now = stageList(loc);
    if (now.length === names.length && now.every((n, i) => n === names[i])) return;
    loc.meta = { ...(loc.meta || {}), target, proofRounds: names.length, stageNames: names };
    cutStages(loc, names.length);
    dirty = true; out.stages = true; out.count++;
  };
  // the stages first: a tick that came with a new stage (a member's first changes) needs the stage to be there
  const stagesFirst = (o) => o.kind === "stages" || o.kind === "first-stages";
  for (const op of [...ops.filter(stagesFirst), ...ops.filter((o) => !stagesFirst(o))]) {
    if (op.kind === "stages") { setStages(cleanNames(op.names)); continue; }
    if (op.kind === "first-stages") {
      const lists = (Array.isArray(op.lists) ? op.lists : []).map(cleanNames), here = stageList(loc);
      const n = Math.min(20, Math.max(here.length, ...lists.map((l) => l.length)));
      setStages(Array.from({ length: n }, (_, i) => lists.find((l) => l[i])?.[i] || here[i] || ""));
      continue;
    }
    const id = op.f + "\0" + op.k;
    if (typeof op.f !== "string" || op.k == null) continue;
    if (!textOf.has(id)) { if (op.kind !== "past") out.skipped.push({ op, why: "line" }); continue; }
    if (op.kind === "past") {
      const v = typeof op.v === "string" ? op.v : "", o = `team:${op.by}`;
      if (!v || v === (ownAt(loc.entries, op.f, op.k) ?? "")) continue;
      const versions = lineHistory(dir, target, op.f, op.k, Infinity);
      if (versions.some((x) => x.v === v && x.o === o) || log.some((x) => x.f === op.f && x.k === op.k && x.v === v && x.o === o)) continue;
      // its own time, below the latest version; a time not known (0: what a member started with) → below the oldest
      const t = Number(op.t) > 0 ? Math.min(op.t, versions.length ? versions[0].t - 1 : Date.now() - 1) : (versions.length ? versions.at(-1).t - 1 : Date.now() - 1);
      log.push({ f: op.f, k: op.k, v, o, t });
      continue;
    }
    if (op.kind === "value") {
      // `blank`: a teammate left the line blank on purpose (its v is "")
      const blank = op.blank === true && !(typeof op.v === "string" && op.v), value = !blank && typeof op.v === "string" ? op.v : "";
      const prev = ownAt(loc.entries, op.f, op.k) ?? "", wasBlank = !!ownAt(loc.blank, op.f, op.k), tr = !!(value || blank);
      if (value === prev && blank === wasBlank) {       // already so: the line keeps its state (its source snapshot) —
        // but its machine mark is the field's too: a teammate's table import confirmed a Machine line without changing
        // its text (DEF-11). The mark follows; no history (the text didn't change), not "changed after a tick".
        if (!tr || !!op.mt === !!ownAt(loc.mt, op.f, op.k)) continue;
        if (op.mt) ((loc.mt ||= {})[op.f] ||= {})[op.k] = true; else delete loc.mt[op.f][op.k];
      } else {
        // keepSkip / tickedWith: the value is the one a member's starting state ticked or kept "not for translation"
        // (src/team: those come first, at time 1) — not a new translation over them (DEF-20, DEF-21)
        if (tr) {
          if (value) ((loc.entries ||= {})[op.f] ||= {})[op.k] = value;
          else if (loc.entries?.[op.f]) delete loc.entries[op.f][op.k];
          ((loc.src ||= {})[op.f] ||= {})[op.k] = textHash(textOf.get(id));
          if (loc.skip?.[op.f] && !op.keepSkip) delete loc.skip[op.f][op.k];
        } else { if (loc.entries?.[op.f]) delete loc.entries[op.f][op.k]; if (loc.src?.[op.f]) delete loc.src[op.f][op.k]; }
        setBlankMark(loc, op.f, op.k, blank);
        if (tr && op.mt) ((loc.mt ||= {})[op.f] ||= {})[op.k] = true;
        else if (loc.mt?.[op.f]) delete loc.mt[op.f][op.k];
        if (tr && !op.tickedWith) markChanged(loc, op.f, op.k); else unmarkChanged(loc, op.f, op.k);
        log.push({ f: op.f, k: op.k, v: value, o: `team:${op.by}`, ...(blank ? { b: 1 } : {}) });
      }
    } else if (op.kind === "proof") {
      const rounds = loc.meta?.proofRounds || 0, r = Number(op.round);
      if (!(r >= 0 && r < rounds)) { if (Number.isInteger(r) && r >= 0 && r < 20) out.skipped.push({ op, why: "stage" }); continue; }
      const arr = [...(ownAt(loc.proof, op.f, op.k) || [])];
      while (arr.length < rounds) arr.push(false);
      if (arr[r] === !!op.value) continue;
      arr[r] = !!op.value;
      ((loc.proof ||= {})[op.f] ||= {})[op.k] = arr;
      if (op.value) unmarkChanged(loc, op.f, op.k);
    } else if (op.kind === "skip") {
      if (!!ownAt(loc.skip, op.f, op.k) === !!op.value) continue;
      if (op.value) ((loc.skip ||= {})[op.f] ||= {})[op.k] = true;
      else delete loc.skip[op.f][op.k];
    } else if (op.kind === "comment") {
      comments ||= getComments(appid, target);
      const thread = Array.isArray(comments[id]) ? comments[id] : [];
      let touched = false;
      if (op.act === "add" && op.c?.id && !thread.some((x) => x.id === String(op.c.id))) {
        const text = String(op.c.text || "").trim().slice(0, 4000);
        if (text) { thread.push({ id: String(op.c.id).slice(0, 24), t: Number(op.c.t) || Date.now(), author: String(op.c.author || "").trim().slice(0, 60),
          text, kind: op.c.kind === "question" ? "question" : "comment", ...(op.c.resolved ? { resolved: Number(op.c.resolved) || Date.now() } : {}) }); touched = true; }
      } else if (op.act === "resolve") {
        const c = thread.find((x) => x.id === op.id), at = op.value === false ? undefined : Number(op.at) || Date.now();
        if (!c) { out.skipped.push({ op, why: "comment" }); continue; }   // its comment isn't here yet: src/team keeps it waiting (DEF-148)
        if (c.resolved !== at) { if (at === undefined) delete c.resolved; else c.resolved = at; touched = true; }
      } else if (op.act === "remove") {
        const i = thread.findIndex((x) => x.id === op.id);
        if (i >= 0) { thread.splice(i, 1); touched = true; }
      }
      if (!touched) continue;
      if (thread.length) comments[id] = thread; else delete comments[id];
      out.comments = true; out.count++;
      changed.set(id, { file: op.f, key: op.k });
      continue;
    } else continue;
    dirty = true; out.count++;
    changed.set(id, { file: op.f, key: op.k });
  }
  if (dirty) {
    loc.meta = { ...(loc.meta || {}), target, updated: Date.now() };
    writeJSON(localePath(appid, target), loc);
  }
  appendHistory(dir, target, log);
  if (out.comments) writeJSON(commentsPath(appid, target), { version: 1, lines: comments, updated: Date.now() });
  out.lines = [...changed.values()];
  return out;
}
export function mergeLocale(appid, target, from, mode = "fill") {
  return importLocale(appid, target, getLocale(appid, from), mode);
}
