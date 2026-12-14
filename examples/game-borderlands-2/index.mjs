// Borderlands 2 (Unreal Engine 3) — a LocaForge plugin with code (roadmap D2, the first pilot). It only reads and builds
// text: the core installs what `write` returns (backups, the read-back with `read`, removal byte for byte), checks it
// with a pseudo-translation and packs it for players.
//
// The game's English text in files is WillowGame/Localization/INT/*.int: INI in UTF-16 LE with a BOM and CRLF —
// [Section] lines and Key=Value, where a value is plain text ("\n" = a line break), a "quoted" text, or a struct whose
// "quoted" fields are text: Subtitles[0]=(Text="…",Time=0), SystemOptions[1]=(ValueStrings=("On","Off")) ; comment.
// True / False and numbers are settings, and so are GFxUI's [FontLib], [Fonts] and [IME] (which fonts a language uses).
// The rest of the English — skins and heads, enemy names, some items and missions: the files every other language has
// and INT lacks — lives only inside the .upk packages. english.mjs reads it there, laid out as the reference
// language's file (DEU) lays it out: the same sections and keys, each value the object's own English. A line whose
// English isn't certain is not offered and not written, so the game keeps showing its own text there: the object's
// English, or its class's default, which Engine.int / WillowGame.int hold (translated with the rest of INT). On the
// game of 2026-10-10: 2,324 of the 16,612 text lines; the others are class defaults or objects no package holds.
//
// A translation goes over another language of the game (a slot): the slot's files get the translation, laid out as INT
// or, for the files INT lacks, as the reference language (the slot keeps its own font settings). Every slot is a
// reference language too, so no file of the slot keeps the slot's language. KOR and TWN are not slots: their folders
// are empty (their text is in the packages too).
//
// The DLCs (0.3.0): each DLC/<folder>/Compat is laid out like WillowGame — its Localization/<lang> (its own INT, and the
// files only the other languages have), its packages in DLC/<folder>/<Compat|Lic>/Content (and Content/Patch). Each
// is read and written the same way, on its own; its groups are named "DLC/<folder>/<file>" (four DLC files share a name
// with the main game's: WillowGame, WillowMenu, Presence, Subtitles). The main game's groups keep their names.
import { packageEnglish, COOKED } from "./english.mjs";

const LOC = "WillowGame/Localization";
/** The main game as a unit: its Localization folder and its packages. */
export const MAIN = { dlc: null, loc: LOC, cooked: [COOKED] };
const CONFIG = new Set(["fontlib", "fonts", "ime"]);               // settings, not text: the slot keeps its own
export const REFERENCE = ["DEU", "FRA", "ITA", "ESN", "JPN"];      // the layout of the files INT lacks: the first that has one
const EOL = "\r\n";
let log = () => {};

export function register(host) {
  if (typeof host.log === "function") log = host.log;
  host.registerGame({
    name: "Borderlands 2",
    engine: "Unreal Engine 3",
    match: { files: ["Binaries/Win32/Borderlands2.exe", `${LOC}/INT/WillowGame.int`], steam: [49520] },
    source: "INT",
    languages: { INT: "en", JPN: "ja", ITA: "it", ESN: "es", FRA: "fr", DEU: "de" },
    slots: ["JPN", "ITA", "ESN", "FRA", "DEU"],                    // JPN first: its font (DFGGothicP) may have Cyrillic
    builds: ["9218157"],                                          // the Steam build the plugin was checked on (2026-10-10; DLCs 2026-11-26)
    read: (root, lang, io) => unitsOf(io).flatMap((u) => (lang === "INT" ? [...linesOf(io, "INT", u), ...packageLines(root, io, u)] : linesOf(io, lang, u))),
    write: (root, lang, texts, io) => unitsOf(io).flatMap((u) => slotFiles(root, io, lang, texts, u)),
  });
}

// ---- the main game and its DLCs: [{ dlc, loc, cooked }] ----
const upkIn = (io, rel) => io.list(rel).some((e) => !e.dir && /\.upk$/i.test(e.name));
/** Every unit with text: the main game, then each DLC folder whose Compat/Localization has a language folder — its
 *  packages = every folder under it holding .upk files (a Patch folder first: it is the newer copy of an object). */
export function unitsOf(io) {
  const out = [MAIN];
  for (const d of io.list("DLC").filter((e) => e.dir).sort((a, b) => a.name.localeCompare(b.name))) {
    const base = `DLC/${d.name}`, loc = `${base}/Compat/Localization`;
    if (!io.list(loc).some((e) => e.dir)) continue;
    const dirs = [];
    const walk = (rel, depth) => {
      if (/\/Localization$/i.test(rel) || depth > 3) return;
      if (upkIn(io, rel)) dirs.push(rel);
      for (const e of io.list(rel)) if (e.dir) walk(`${rel}/${e.name}`, depth + 1);
    };
    walk(base, 0);
    const patch = (p) => (/\/patch(\/|$)/i.test(p) ? 0 : 1);
    out.push({ dlc: d.name, loc, cooked: dirs.sort((a, b) => patch(a) - patch(b) || a.localeCompare(b)) });
  }
  return out;
}
/** A file's group: its name for the main game, "DLC/<folder>/<name>" for a DLC's. */
export const groupOf = (u, base) => (u.dlc ? `DLC/${u.dlc}/${base}` : base);

// ---- the files of a language: [{ rel, base }] — INT's are *.int, a slot's carry its code as the extension ----
export function filesOf(io, lang, u = MAIN) {
  const dir = `${u.loc}/${lang}`, ext = lang === "INT" ? "int" : lang.toLowerCase();
  return io.list(dir).filter((e) => !e.dir && e.name.toLowerCase().endsWith("." + ext))
    .map((e) => ({ rel: `${dir}/${e.name}`, base: e.name.slice(0, -(ext.length + 1)) }))
    .sort((a, b) => a.base.localeCompare(b.base));
}

/** The files INT lacks, each as the first reference language that has it lays it out: [{ rel, base }]. */
export function packageFiles(io, u = MAIN) {
  const have = new Set(filesOf(io, "INT", u).map((f) => f.base.toLowerCase())), out = new Map();
  for (const lang of REFERENCE) {
    for (const f of filesOf(io, lang, u)) if (!have.has(f.base.toLowerCase()) && !out.has(f.base.toLowerCase())) out.set(f.base.toLowerCase(), f);
  }
  return [...out.values()].sort((a, b) => a.base.localeCompare(b.base));
}

// ---- one .int file parsed: every line with, for Key=Value, its text entries (spans inside the line) ----
const FLAG = /^(true|false)$/i, NUM = /^-?\d+(\.\d+)?$/;
export function parseIni(text) {
  const out = [], occ = new Map();
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const h = /^\s*\[(.*)\]\s*$/.exec(raw);
    if (h) { section = h[1]; out.push({ raw, kind: "section" }); continue; }
    const m = /^([^=;/\s][^=]*?)=(.*)$/.exec(raw);
    if (!m) { out.push({ raw, kind: "other" }); continue; }
    const key = m[1], at = m[1].length + 1, value = m[2];
    const n = (occ.get(`${section}\u0000${key}`) || 0) + 1;
    occ.set(`${section}\u0000${key}`, n);
    const id = `${section}.${key}${n > 1 ? `#${n}` : ""}`;
    const config = CONFIG.has(section.toLowerCase().split(/\s/)[0]);
    out.push({ raw, kind: "kv", section, key, id, config, entries: config ? [] : entriesOf(value, at) });
  }
  return out;
}

// the text inside a value: its spans in the line ([start, end) of the raw characters) and how they are written
function entriesOf(value, at) {
  const v = value.trim();
  if (!v || FLAG.test(v) || NUM.test(v)) return [];
  const lead = value.length - value.trimStart().length;
  if (v.startsWith("(")) {
    const seen = new Map();                                       // a field named twice in one struct: Text, Text#2
    return structStrings(value).map((s) => {
      const n = (seen.get(s.name) || 0) + 1;
      seen.set(s.name, n);
      return { name: n > 1 ? `${s.name}#${n}` : s.name, start: at + s.start, end: at + s.end, quoted: true };
    });
  }
  if (v.length >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
    return [{ name: "", start: at + lead + 1, end: at + lead + v.length - 1, quoted: true }];
  }
  return [{ name: "", start: at, end: at + value.length, quoted: false }];
}

/** The quoted strings of a struct value, each named by its field: Text, ValueStrings[0] … A ";" outside them ends it. */
export function structStrings(v) {
  const out = [], stack = [];
  let i = 0, ident = "", field = null;
  while (i < v.length) {
    const c = v[i];
    if (c === "\"") {
      let j = i + 1;
      while (j < v.length && v[j] !== "\"") j += v[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      const name = field ?? (top ? `${top.field}[${top.n++}]` : `[${out.length}]`);
      out.push({ name, start: i + 1, end: Math.min(j, v.length) });
      field = null; i = j + 1; continue;
    }
    if (c === "(") { stack.push({ field: field ?? ident, n: 0 }); field = null; ident = ""; i++; continue; }
    if (c === ")") { stack.pop(); field = null; i++; continue; }
    if (c === "=") { field = ident; i++; continue; }
    if (c === ",") { field = null; ident = ""; i++; continue; }
    if (c === ";") break;
    if (/[\w[\]]/.test(c)) { let j = i; while (j < v.length && /[\w[\]]/.test(v[j])) j++; ident = v.slice(i, j); i = j; continue; }
    i++;
  }
  return out;
}

/**
 * The way to each quoted string of a struct value, for reading it from the object: [{ start, steps }] — steps are
 * fields ({ field, idx? }: Name, Name[2]) and array elements ({ index }), e.g. (GradeModifiers=(DisplayName="…")) →
 * GradeModifiers, DisplayName; (ValueStrings=("On","Off")) → ValueStrings, 0 / ValueStrings, 1. A "(" holding Name=…
 * is a struct, any other a list.
 */
export function structPaths(v) {
  const out = [];
  let i = 0;
  const ws = () => { while (i < v.length && /\s/.test(v[i])) i++; };
  const quoted = (steps) => {
    let j = i + 1;
    while (j < v.length && v[j] !== "\"") j += v[j] === "\\" ? 2 : 1;
    out.push({ start: i + 1, steps });
    i = j + 1;
  };
  const bare = () => { while (i < v.length && !/[,()"]/.test(v[i])) i++; };
  const value = (steps) => { ws(); if (v[i] === "\"") quoted(steps); else if (v[i] === "(") group(steps); else bare(); };
  const FIELD = /^([A-Za-z_]\w*)(?:\[(\d+)\])?\s*=/;
  const add = (steps, step) => (steps ? [...steps, step] : null);    // null: a string inside something not understood
  const group = (steps) => {
    i++; ws();
    const struct = FIELD.test(v.slice(i, i + 256));
    let n = 0;
    while (i < v.length) {
      ws();
      if (v[i] === ")") { i++; return; }
      if (v[i] === ",") { i++; continue; }
      if (!struct) { value(add(steps, { index: n++ })); continue; }
      const m = FIELD.exec(v.slice(i, i + 256));
      if (!m) { value(null); continue; }
      i += m[0].length;
      value(add(steps, m[2] !== undefined ? { field: m[1], idx: +m[2] } : { field: m[1] }));
    }
  };
  ws();
  if (v[i] === "(") group([]);
  return out.filter((p) => p.steps);
}

// "\n" is a line break; inside quotes "\"" is a quote. Any other backslash is kept as it is, both ways — so an
// untouched line is written back byte for byte.
export function decode(s, quoted) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "n") { out += "\n"; i++; continue; }
    if (quoted && s[i] === "\\" && s[i + 1] === "\"") { out += "\""; i++; continue; }
    out += s[i];
  }
  return out;
}
export const encode = (t, quoted) => (quoted ? t.replace(/"/g, "\\\"") : t).replace(/\r?\n/g, "\\n");

const lineKey = (l, e) => (e.name ? `${l.id}.${e.name}` : l.id);

// ---- read: the lines of a language — a file named as INT (or the reference language) names it, so the ids line up ----
function linesOf(io, lang, u = MAIN) {
  const group = new Map();
  for (const f of [...filesOf(io, "INT", u), ...packageFiles(io, u)]) if (!group.has(f.base.toLowerCase())) group.set(f.base.toLowerCase(), f.base);
  const out = [];
  for (const f of filesOf(io, lang, u)) {
    const g = groupOf(u, group.get(f.base.toLowerCase()) || f.base);
    for (const l of parseIni(io.text(f.rel) ?? "")) {
      if (l.kind !== "kv") continue;
      for (const e of l.entries) out.push({ group: g, key: lineKey(l, e), text: decode(l.raw.slice(e.start, e.end), e.quoted) });
    }
  }
  return out;
}

// the steps to each entry of a line: [property, …the way inside its struct] — null for an entry that can't be followed
function stepsOf(l) {
  const k = /^(\w+)(?:\[(\d+)\])?$/.exec(l.key.trim());
  if (!k) return l.entries.map(() => null);
  const top = k[2] !== undefined ? { field: k[1], idx: +k[2] } : { field: k[1] };
  const at = l.raw.indexOf("=") + 1, value = l.raw.slice(at);
  if (!value.trimStart().startsWith("(")) return l.entries.map(() => [top]);
  const paths = new Map(structPaths(value).map((p) => [at + p.start, p.steps]));
  return l.entries.map((e) => (paths.has(e.start) ? [top, ...paths.get(e.start)] : null));
}

/** The files INT lacks, parsed, each text line with `english` — its texts' English from the packages, or null when not
 *  every one of them is certain (the line then stays the game's). */
export function packageText(root, io, u = MAIN) {
  const files = packageFiles(io, u).map((f) => ({ ...f, lines: parseIni(io.text(f.rel) ?? "") }));
  const reqs = [];
  for (const f of files) {
    for (const l of f.lines) {
      if (l.kind !== "kv" || l.config || !l.entries.length) continue;
      const object = l.section.split(/\s/)[0], steps = stepsOf(l);
      l.reqs = l.entries.map((e, k) => (steps[k] ? { base: f.base, id: lineKey(l, e), object, steps: steps[k] } : null));
      for (const r of l.reqs) if (r) reqs.push(r);
    }
  }
  const got = reqs.length ? packageEnglish(root, reqs, log, u.cooked) : new Map();
  const en = (r) => (r ? got.get(`${r.base}\u0000${r.id}`) ?? null : null);
  for (const f of files) for (const l of f.lines) if (l.reqs) l.english = l.reqs.every((r) => en(r) !== null) ? l.reqs.map(en) : null;
  return files;
}

function packageLines(root, io, u = MAIN) {
  const out = [];
  for (const f of packageText(root, io, u)) for (const l of f.lines) {
    if (l.english) l.entries.forEach((e, k) => out.push({ group: groupOf(u, f.base), key: lineKey(l, e), text: l.english[k] }));
  }
  return out;
}

// ---- write: the slot's files laid out as INT (or the reference language), the texts in; the slot's own settings kept ----
function slotFiles(root, io, slot, texts, u = MAIN) {
  const slotFile = new Map(filesOf(io, slot, u).map((f) => [f.base.toLowerCase(), f]));
  const out = [];
  // the slot's own lines for the settings sections (its fonts), by id
  const ownOf = (mine) => {
    const own = new Map();
    if (mine) for (const l of parseIni(io.text(mine.rel) ?? "")) if (l.kind === "kv" && l.config) own.set(l.id, l.raw);
    return own;
  };
  const put = (base, lines) => {
    const mine = slotFile.get(base.toLowerCase());
    out.push({ path: mine ? mine.rel : `${u.loc}/${slot}/${base}.${slot.toLowerCase()}`, data: io.encode(lines.join(EOL), "utf16le", { bom: true }) });
  };
  // a text line with its entries replaced, from the end (the earlier spans keep their places)
  const filled = (base, l, fallback) => {
    let raw = l.raw;
    for (let k = l.entries.length - 1; k >= 0; k--) {
      const e = l.entries[k], id = `${groupOf(u, base)}\u0000${lineKey(l, e)}`;
      const t = texts.has(id) ? texts.get(id) : fallback?.[k];
      if (t != null) raw = raw.slice(0, e.start) + encode(t, e.quoted) + raw.slice(e.end);
    }
    return raw;
  };
  for (const f of filesOf(io, "INT", u)) {
    const own = ownOf(slotFile.get(f.base.toLowerCase()));
    put(f.base, parseIni(io.text(f.rel) ?? "").map((l) => (l.kind !== "kv" ? l.raw : l.config ? own.get(l.id) ?? l.raw : filled(f.base, l))));
  }
  for (const f of packageText(root, io, u)) {
    const own = ownOf(slotFile.get(f.base.toLowerCase())), lines = [];
    for (const l of f.lines) {
      if (l.kind !== "kv") lines.push(l.raw);
      else if (l.config) lines.push(own.get(l.id) ?? l.raw);
      else if (l.english) lines.push(filled(f.base, l, l.english));
      // a line without text, or whose English isn't certain, is left out: the game shows its own there
    }
    put(f.base, lines);
  }
  return out;
}
