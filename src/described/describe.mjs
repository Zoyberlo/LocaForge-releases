// A described game (roadmap D1): a plugin's JSON description says how to find a game's text and where a translation
// goes — no code runs. This module validates a description, finds its files, extracts the source language and builds
// the files of a slot (the translation written over another language the game already has). Safety is the core's:
// installs go through src/install/record.mjs (a backup of every replaced file, read back, removal = restore).
//
// { format: "locaforge-game", version: 1, name, engine?, match: { files: [rel], steam?: [appid] },
//   source: code, languages: { code: iso }, slots?: [code], blocks?: { group: block } (roadmap B10),
//   builds?: [steam build id] (the builds it was checked on — another one makes the game page warn: /api/analyze pluginBuild),
//   text: [ { files: "Texts/gametexts_{lang}.txt", format: "keyvalue", separator?, comment?, newline? }
//         | { files: "loc.json", format: "json", entries: "*.*", groupBy?, columns: { code: index | [index] }, note? }
//         | { files: "i18n/{lang}/*.json", format: "json", entries: "rows.*", key: "id", value: "text", note? } ] }
// A json text is one of two: every language in one file (`columns`), or a file per language (`value`, `{lang}` in `files`).
// newLanguage? = { code, iso, files?: [{ path, json | text }] }: the game takes a language of its own — the translation adds
// files (`{lang}` = `code`) and replaces none; `files` = what else the game wants beside its text (Pathway's _config.json).
// markup? = ["[*]"]: the game's own marks beside the usual ones (src/qa/checks.mjs), for the checks and the translators.
// fonts? = the game's bitmap fonts, which get the Ukrainian letters they lack (fonts.mjs).
// `code` = the game's own name of a language (eng, lat, ru); `{lang}` and `*` work in file patterns.
import fs from "node:fs";
import path from "node:path";
import { readKeyValue, writeKeyValue, oneLine } from "./keyvalue.mjs";
import { parseLoose, entriesAt, replaceStrings } from "./jsoncols.mjs";
import { BLOCKS } from "../translate/blocks.mjs";
import { isMarkPattern } from "../qa/checks.mjs";
import { isRussian } from "../translate/russian.mjs";
import { RECORD_DIR } from "../install/record.mjs";
import { segmentRe } from "./patterns.mjs";
import { fontsErrors, looseFontFiles } from "./fonts.mjs";

export const DESCRIPTION_FORMAT = "locaforge-game";
const FORMATS = new Set(["keyvalue", "json"]);
/** A text whose every language has files of its own ({lang} in the pattern), not columns in shared ones. */
const perLanguage = (t) => t.format === "keyvalue" || !t.columns;
const isName = (s) => typeof s === "string" && !!s;

/** Check a description → { ok, errors, desc } (desc normalised: slots default to every language but the source). */
export function validateDescription(raw) {
  const errors = [];
  const d = raw && typeof raw === "object" ? raw : {};
  if (d.format !== DESCRIPTION_FORMAT || d.version !== 1) errors.push(`format must be "${DESCRIPTION_FORMAT}", version 1`);
  if (!d.name) errors.push("name missing");
  const files = d.match?.files;
  if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== "string" || !safeRel(f))) errors.push("match.files: relative paths inside the game folder");
  const langs = d.languages && typeof d.languages === "object" ? d.languages : null;
  if (!langs || !Object.keys(langs).length) errors.push("languages: { gameCode: isoCode }");
  else if (!(d.source in langs)) errors.push(`source "${d.source}" is not one of the languages`);
  else if (isRussian(d.source, langs[d.source])) errors.push("source: never Russian — LocaForge doesn't translate from Russian");
  // a game code goes into paths ({lang}): a plain name — "../../.." wrote a slot file outside the game folder and the
  // install record (inventory 28)
  for (const code of Object.keys(langs || {})) if (!/^[\w.-]+$/.test(code) || code === "." || code === "..") errors.push(`languages: "${code}" — a game code is a plain name (letters, digits, _ . -)`);
  const text = Array.isArray(d.text) ? d.text : [];
  if (!text.length) errors.push("text: at least one source of text");
  text.forEach((t, i) => {
    if (!FORMATS.has(t?.format)) errors.push(`text[${i}].format: "keyvalue" or "json"`);
    if (typeof t?.files !== "string" || !safeRel(t.files.replace(/\{lang\}|\*/g, "x"))) errors.push(`text[${i}].files: a relative path pattern`);
    else if (t.files.includes("\\")) errors.push(`text[${i}].files: folders with "/" (a "\\" never matched a file — inventory 28)`);
    if (t?.format === "keyvalue" && !String(t.files).includes("{lang}")) errors.push(`text[${i}]: keyvalue files need {lang} in their path (one file per language)`);
    if (t?.newline !== undefined && (typeof t.newline !== "string" || !t.newline || /[\r\n]/.test(t.newline))) errors.push(`text[${i}].newline: the game's mark for a line break inside a value ("#", "\\\\n")`);
    if (t?.format === "json" && t.value !== undefined) {           // a file per language: the entries are objects
      if (t.columns !== undefined) errors.push(`text[${i}]: "columns" (every language in one file) or "value" (a file per language), not both`);
      if (!isName(t.value)) errors.push(`text[${i}].value: the name of the field that holds the text`);
      if (!isName(t.key)) errors.push(`text[${i}].key: the name of the field that names the line`);
      if (t.note !== undefined && !isName(t.note)) errors.push(`text[${i}].note: the name of the field with the developer's note`);
      if (t.groupBy !== undefined) errors.push(`text[${i}].groupBy: only with "columns" (here a file is a group)`);
      if (!String(t.files).includes("{lang}")) errors.push(`text[${i}]: json with "value" needs {lang} in its path (one file per language)`);
    } else if (t?.format === "json") {
      if (!t.columns || typeof t.columns !== "object" || !(d.source in t.columns)) errors.push(`text[${i}].columns: the source language's column (a file per language: "key" and "value" instead)`);
      for (const [code, cols] of Object.entries(t.columns || {})) {
        if (![].concat(cols).every((c) => Number.isInteger(c) && c >= 0)) errors.push(`text[${i}].columns.${code}: column indexes`);
      }
    }
  });
  // Russian is never a slot (russian.mjs: no translation in its place), whatever the description lists
  const listed = Array.isArray(d.slots) ? d.slots : Object.keys(langs || {}).filter((c) => c !== d.source);
  const slots = listed.filter((s) => !isRussian(s, langs?.[s]));
  for (const s of slots) if (!langs || !(s in langs) || s === d.source) errors.push(`slot "${s}" must be a language other than the source`);
  if (listed.length && !slots.length) errors.push("slots: Russian was the only one, and a translation never goes in its place");
  if (!listed.length && !d.newLanguage && langs && d.source in langs) errors.push("slots: no language other than the source to put a translation in");   // as code.mjs (inventory 28)
  // a json text needs a column for every slot: without one, every install of that slot threw (inventory 28)
  text.forEach((t, i) => { if (t?.format === "json" && t.columns && typeof t.columns === "object") for (const sl of slots) if (!(sl in t.columns)) errors.push(`text[${i}].columns: no column for the slot "${sl}"`); });
  if (d.newLanguage !== undefined) errors.push(...newLanguageErrors(d.newLanguage, langs || {}, text));
  if (d.markup !== undefined && (!Array.isArray(d.markup) || !d.markup.length || d.markup.length > 20 || !d.markup.every(isMarkPattern))) {
    errors.push(`markup: the game's own marks, ["[*]"] — signs at both ends, * = any characters but spaces and brackets (at most 20)`);
  }
  if (d.fonts !== undefined) errors.push(...fontsErrors(d.fonts, safeRel));
  if (d.builds !== undefined && (!Array.isArray(d.builds) || !d.builds.every((b) => /^\d+$/.test(String(b))))) errors.push("builds: the Steam build ids the description was checked on");
  if (d.blocks !== undefined) {                       // roadmap B10: { "group or container": block }, the editor's defaults
    if (!d.blocks || typeof d.blocks !== "object" || Array.isArray(d.blocks)) errors.push(`blocks: { "group": "${BLOCKS.join(" | ")}" }`);
    else for (const [g, b] of Object.entries(d.blocks)) if (!BLOCKS.includes(b)) errors.push(`blocks["${g}"]: one of ${BLOCKS.join(", ")}`);
  }
  return { ok: !errors.length, errors, desc: errors.length ? null : { ...d, slots, engine: d.engine || "", ...(d.newLanguage ? { newLanguage: { ...d.newLanguage, files: d.newLanguage.files || [] } } : {}) } };
}
/** `newLanguage`: a language the game doesn't have, taken from files alone — so every text needs a file per language. */
function newLanguageErrors(nl, langs, text) {
  if (!nl || typeof nl !== "object" || Array.isArray(nl)) return [`newLanguage: { code, iso, files }`];
  const errors = [], same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (typeof nl.code !== "string" || !/^[\w.-]+$/.test(nl.code) || /^\.+$/.test(nl.code)) errors.push("newLanguage.code: a plain name (letters, digits, _ . -)");
  if (typeof nl.iso !== "string" || !/^[a-z]{2,3}([-_][a-z0-9]+)*$/i.test(nl.iso)) errors.push(`newLanguage.iso: the language's ISO code ("uk")`);
  if (isRussian(nl.code, nl.iso)) errors.push("newLanguage: never Russian — LocaForge doesn't translate into Russian");
  for (const [code, iso] of Object.entries(langs)) if (same(code, nl.code) || same(iso, nl.iso)) errors.push(`newLanguage: the game already has "${code}" — a translation goes in its place (slots)`);
  text.forEach((t, i) => { if (t?.columns) errors.push(`newLanguage: text[${i}] keeps every language in one file ("columns") — a new one can't be added to it`); });
  if (nl.files !== undefined && !Array.isArray(nl.files)) errors.push("newLanguage.files: a list of { path, json | text }");
  for (const [i, f] of (Array.isArray(nl.files) ? nl.files : []).entries()) {
    const p = f?.path;
    if (typeof p !== "string" || !safeRel(p.replace(/\{lang\}/g, "x")) || /[*\\]/.test(p) || same(p.split("/")[0], RECORD_DIR)) errors.push(`newLanguage.files[${i}].path: a file inside the game folder ({lang} = the code; no *)`);
    if ((f?.json === undefined) === (f?.text === undefined) || (f?.text !== undefined && typeof f.text !== "string")) errors.push(`newLanguage.files[${i}]: "json" (a value) or "text" (a string)`);
  }
  return errors;
}
// a pattern / path that stays inside the game folder
const safeRel = (p) => !!p && !path.isAbsolute(p) && !/^[a-z]:/i.test(p) && !String(p).split(/[\\/]/).includes("..");

/** A plugin's description file (`contributes.game`, relative to the plugin folder), read and checked → { ok, errors, desc }. */
export function readDescription(dir, rel) {
  if (typeof rel !== "string" || !safeRel(rel)) return { ok: false, errors: ["contributes.game: a file inside the plugin folder"], desc: null };
  let raw;
  try { raw = JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8")); }
  catch (e) { return { ok: false, errors: [`${rel}: ${e.code === "ENOENT" ? "not found" : "not valid JSON"}`], desc: null }; }
  return validateDescription(raw);
}

/** The game folder holds every file of `match.files`. */
export function matches(desc, root) {
  return !!root && desc.match.files.every((f) => fs.existsSync(path.join(root, f)));
}

// ---- file patterns: {lang} = a language code, * = any part of a name; the matches keep what * stood for ----
/** The files of a pattern for a language: [{ rel, caps }] — rel as the names are on disk (each part of the path matched
 *  without regard to case, as Windows does; a case-sensitive file system finds them too), with "/", sorted. */
export function expand(root, pattern, lang) {
  const segs = pattern.split("/").map((s) => segmentRe(s, lang)), out = [];
  const walk = (dir, rel, i, caps) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const m = segs[i].exec(e.name);
      if (!m) continue;
      const r = rel ? `${rel}/${e.name}` : e.name, c = [...caps, ...m.slice(1)];
      if (i < segs.length - 1) { if (e.isDirectory()) walk(path.join(dir, e.name), r, i + 1, c); }
      else if (e.isFile()) out.push({ rel: r, caps: c });
    }
  };
  walk(root, "", 0, []);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
const capsKey = (caps) => caps.join("/").toLowerCase();
/** A pattern filled: {lang} → `lang`, each * → the next of `caps`. */
export function fill(pattern, lang, caps = []) {
  let i = 0;
  return pattern.replace(/\{lang\}|\*/g, (m) => (m === "{lang}" ? lang : caps[i++] ?? ""));
}

/** Where a slot file the game lacks goes: the pattern filled, but each FOLDER as it is on disk — where the pattern's part
 *  doesn't name the language, the source file's own folder (`srcRel`, as `expand` found it); where it does, a folder that
 *  exists matched without regard to case, else the pattern's spelling. On a case-sensitive file system the pattern's
 *  spelling ("text/" for the game's "Text/") would make a second folder the game never reads (DEF-16); the read-back
 *  matches without regard to case, so it wouldn't notice. The file's own name is the pattern's. */
function newSlotRel(root, pattern, slot, caps, srcRel) {
  const pat = pattern.split("/"), src = srcRel.split("/"), out = [];
  let used = 0;
  pat.forEach((seg, i) => {
    const n = (seg.match(/\*/g) || []).length, filled = fill(seg, slot, caps.slice(used, used + n));
    used += n;
    if (i === pat.length - 1) return out.push(filled);
    if (!seg.includes("{lang}") && src.length === pat.length) return out.push(src[i]);
    let dirs = [];
    try { dirs = fs.readdirSync(path.join(root, ...out), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { /* not there yet */ }
    out.push(dirs.find((d) => d.toLowerCase() === filled.toLowerCase()) || filled);
  });
  return out.join("/");
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
/** A json file of the game, parsed — a broken one is named: a pattern with `*` may cover dozens. */
function readJson(root, rel) {
  try { return parseLoose(read(root, rel)); } catch (e) { throw new Error(`${rel}: not valid JSON (${e.message})`, { cause: e }); }
}

// ---- the lines: one walk serves the extraction, the install (which entry a line is) and the check's read-back ----
/** Every line of a language: [{ group, key, text, note?, at }] with `at` = where it lives ({ src, rel, caps, key } for
 *  keyvalue, { src, rel, path } for json, + caps when each language has its file). */
export function linesOf(desc, root, lang) {
  const out = [], seen = new Set();
  const add = (l) => { let id = `${l.group}\u0000${l.key}`, n = 2; while (seen.has(id)) { l.key = `${l.key.replace(/#\d+$/, "")}#${n++}`; id = `${l.group}\u0000${l.key}`; } seen.add(id); out.push(l); };
  desc.text.forEach((t, src) => {
    if (perLanguage(t)) {
      // a group is the SOURCE file's name in any language: a slot's file maps to it by what * stood for
      const srcOf = new Map(expand(root, t.files, desc.source).map((f) => [capsKey(f.caps), f.rel]));
      for (const f of expand(root, t.files, lang)) {
        const group = srcOf.get(capsKey(f.caps)) || fill(t.files, desc.source, f.caps);
        if (t.format === "keyvalue") {
          for (const e of readKeyValue(read(root, f.rel), t)) add({ group, key: e.key, text: e.value, at: { src, rel: f.rel, caps: f.caps, key: e.key } });
          continue;
        }
        // an entry without its key or its text (a number, a nested object) is not a line
        for (const { path: p, node } of entriesAt(readJson(root, f.rel).data, t.entries || "*")) {
          const key = node?.[t.key], text = node?.[t.value], note = t.note ? node?.[t.note] : null;
          if (typeof text !== "string" || !(typeof key === "string" ? key : Number.isFinite(key))) continue;
          add({ group, key: String(key), text, note: typeof note === "string" && note.trim() ? note : undefined, at: { src, rel: f.rel, caps: f.caps, path: [...p, t.value] } });
        }
      }
    } else {
      const col = [].concat(t.columns[lang] ?? [])[0];
      if (col === undefined) return;
      const found = expand(root, t.files, lang);
      for (const f of found) {
        const { data } = readJson(root, f.rel);
        const prefix = desc.text.length > 1 || found.length > 1 ? `${f.rel}: ` : "";
        for (const { path: p, node } of entriesAt(data, t.entries || "*")) {
          if (!Array.isArray(node) || typeof node[col] !== "string") continue;
          const by = Number.isInteger(t.groupBy) ? t.groupBy : Math.max(0, p.length - 1);
          const note = Number.isInteger(t.note) && typeof node[t.note] === "string" && node[t.note].trim() ? node[t.note] : undefined;
          add({ group: prefix + (p.slice(0, by).join("/") || f.rel), key: p.slice(by).join("/"), text: node[col], note, at: { src, rel: f.rel, path: p } });
        }
      }
    }
  });
  return out;
}

/** The extraction: the source language's lines (empty ones left out) as store.setSource wants them. */
export function extractDescribed(desc, root) {
  const files = new Map();
  for (const l of linesOf(desc, root, desc.source)) {
    if (!l.text.trim()) continue;
    if (!files.has(l.group)) files.set(l.group, []);
    files.get(l.group).push({ key: l.key, source: l.text, ...(l.note ? { note: l.note } : {}) });
  }
  return { source: desc.languages[desc.source], locales: Object.values(desc.languages), system: `plugin: ${desc.name}`,
    files: [...files].map(([file, entries]) => ({ file, entries })), ...(desc.blocks ? { blocks: desc.blocks } : {}), ...(desc.markup ? { markup: desc.markup } : {}) };
}

/** What the game has of the language a description would ADD ([rel]): an official translation an update brought, a
 *  Workshop one copied in, another tool's. `ours` = the files our own install put there, which don't count. */
export function newLanguageTaken(desc, root, ours = []) {
  const nl = desc.newLanguage;
  if (!nl) return [];
  const mine = new Set(ours.map((r) => r.toLowerCase())), out = new Set();
  for (const t of desc.text) for (const f of expand(root, t.files, nl.code)) out.add(f.rel);
  for (const f of nl.files) { const rel = fill(f.path, nl.code); if (fs.existsSync(path.join(root, rel))) out.add(rel); }
  return [...out].filter((r) => !mine.has(r.toLowerCase()));
}

/** The files a translation in `slot` becomes: { files: [{ rel, data: Buffer }], count, lines, expect }. `tr` =
 *  Map("group\0key" → text); a line without one gets the source text (the game shows English rather than the slot's old
 *  language), and one whose source is empty isn't touched (nothing to translate: the extraction leaves it out too).
 *  `expect` = Map(id → the text reading the slot back must give). The slot may be the description's new language: its
 *  files start as the source's and none may be in the game yet (but `ours`, our install's: a package is built over it). */
export function slotFiles(desc, root, slot, tr, { ours = [] } = {}) {
  const added = desc.newLanguage?.code === slot ? desc.newLanguage : null;
  if (!added && !desc.slots.includes(slot)) throw new Error(`"${slot}" is not a language this game can take a translation in`);
  const taken = added ? newLanguageTaken(desc, root, ours) : [];
  if (taken.length) throw Object.assign(new Error(`the game already has files of "${slot}" that LocaForge didn't add (${taken[0]}) — a new language can't go there`), { code: "has-language" });
  const src = linesOf(desc, root, desc.source), out = [], expect = new Map();
  let count = 0;
  desc.text.forEach((t, i) => {
    const mine = src.filter((l) => l.at.src === i);
    if (perLanguage(t)) {
      const byFile = new Map();
      for (const l of mine) (byFile.get(l.at.rel) || byFile.set(l.at.rel, { caps: l.at.caps, lines: [] }).get(l.at.rel)).lines.push(l);
      const slotRel = new Map(expand(root, t.files, slot).map((f) => [capsKey(f.caps), f.rel]));   // the slot's files as on disk
      for (const [srcRel, { caps, lines }] of byFile) {
        const found = added ? null : slotRel.get(capsKey(caps));
        const rel = found || newSlotRel(root, t.files, slot, caps, srcRel), values = new Map();
        if (t.format === "json") {
          // the SOURCE's file with its texts replaced: a slot's own file may lack rows (Pathway: up to 11 a file) and a row
          // can't be put into JSON without guessing the game's layout
          const changes = [];
          for (const l of lines) {
            const id = `${l.group}\u0000${l.key}`, v = tr.get(id);
            if (v == null && !l.text.trim()) continue;            // nothing to translate: it stays empty, as in the source
            expect.set(id, String(v ?? l.text));
            if (v == null) continue;                              // the source's text is there already
            count++;
            changes.push({ path: l.at.path, value: v });
          }
          out.push({ rel, data: Buffer.from(replaceStrings(read(root, srcRel), changes).text, "utf8") });
          continue;
        }
        for (const l of lines) {
          const id = `${l.group}\u0000${l.key}`, v = tr.get(id);
          if (v == null && !l.text.trim()) continue;              // nothing to translate: the slot keeps its own
          values.set(l.at.key, v ?? l.text);
          expect.set(id, oneLine(v ?? l.text, t.newline));
          if (v != null) count++;
        }
        const template = read(root, found || lines[0].at.rel);      // a slot file the game lacks starts as the source's
        out.push({ rel, data: Buffer.from(writeKeyValue(template, values, t).text, "utf8") });
      }
    } else {
      const cols = [].concat(t.columns[slot] ?? []);
      if (!cols.length) throw new Error(`the description has no column for "${slot}"`);
      const byFile = new Map();
      for (const l of mine) (byFile.get(l.at.rel) || byFile.set(l.at.rel, []).get(l.at.rel)).push(l);
      for (const [rel, lines] of byFile) {
        const changes = [];
        for (const l of lines) {
          const id = `${l.group}\u0000${l.key}`, v = tr.get(id);
          if (v == null && !l.text.trim()) continue;
          if (v != null) count++;
          expect.set(id, String(v ?? l.text));
          for (const c of cols) changes.push({ path: [...l.at.path, c], value: v ?? l.text });
        }
        out.push({ rel, data: Buffer.from(replaceStrings(read(root, rel), changes).text, "utf8") });
      }
    }
  });
  for (const f of added?.files || []) {                           // what the game wants beside the text: the language's own config
    const rel = fill(f.path, slot);
    if (out.some((o) => o.rel.toLowerCase() === rel.toLowerCase())) throw new Error(`newLanguage.files: ${rel} is one of the game's text files`);
    out.push({ rel, data: Buffer.from(f.text ?? JSON.stringify(f.json, null, 4) + "\n", "utf8") });
  }
  return { files: out, count, lines: src.length, expect };
}

/** Every file a translation could touch (any slot) — the check hashes them before and after. */
export function touchable(desc, root) {
  const out = new Set();
  desc.text.forEach((t) => {
    if (!perLanguage(t)) for (const f of expand(root, t.files, desc.source)) out.add(f.rel);
    else for (const s of desc.slots) for (const f of expand(root, t.files, s)) out.add(f.rel);
  });
  if (desc.fonts) for (const rel of looseFontFiles(desc, root)) out.add(rel);
  return [...out];
}
