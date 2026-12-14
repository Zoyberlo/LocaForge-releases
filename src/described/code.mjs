// A game a code plugin teaches LocaForge (roadmap D2; JavaScript — the author's call). The plugin's register(host) calls
// host.registerGame(spec) with its own read and write, and this turns them into the adapter install / check / package use
// (adapter.mjs). The safety stays the core's: the plugin never writes into the game — `write` RETURNS the files' new bytes;
// the core backs up what they replace, writes them, reads the slot back with the plugin's own `read` (one wrong line takes
// the install out again), and restores the game byte for byte on removal. Never Russian: not the source, never a slot.
//
// spec = {
//   name, engine?, match: { files: [rel], steam?: [appid] }, source: code, languages: { code: iso }, slots?: [code],
//   blocks?: { group: block }, builds?: [steam build id] (the builds the plugin was checked on — another one warns),
//   read(root, lang, io) → [{ group, key, text, note? }]           the game's text in one of its languages (synchronous)
//   write(root, lang, texts, io) → [{ path: rel, data }]            the files that make `lang` hold `texts`: a Map
//                                                                    "group\0key" → text, every line of the source (the
//                                                                    translation, or the source text where there is none)
//   files?(root, lang, io) → [rel]                                   what a write into `lang` could change (default: a dry
//                                                                    write's files) — the check hashes them
// }
// `read(slot)` after `write(slot, texts)` must give back exactly `texts` — that is the read-back.
import fs from "node:fs";
import path from "node:path";
import { BLOCKS } from "../translate/blocks.mjs";
import { isRussian } from "../translate/russian.mjs";
import { RECORD_DIR } from "../install/record.mjs";

const safeRel = (p) => typeof p === "string" && !!p && !path.isAbsolute(p) && !/^[a-z]:/i.test(p) && !p.split(/[\\/]/).includes("..");
const norm = (p) => p.split(/[\\/]+/).filter(Boolean).join("/");

/** Text from a file's bytes: a BOM decides UTF-8 / UTF-16 LE / UTF-16 BE; none → UTF-8. */
export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) { const b = Buffer.from(buf.subarray(2)); b.swap16(); return b.toString("utf16le"); }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString("utf8");
  return buf.toString("utf8");
}
/** Bytes for text: "utf8" | "utf16le" | "utf16be", with the BOM when `bom`. */
export function encodeText(text, enc = "utf8", { bom = false } = {}) {
  const s = String(text);
  if (enc === "utf16le") return Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, "utf16le")]);
  if (enc === "utf16be") { const b = Buffer.from(s, "utf16le"); b.swap16(); return Buffer.concat([bom ? Buffer.from([0xfe, 0xff]) : Buffer.alloc(0), b]); }
  if (enc === "utf8") return Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(s, "utf8")]);
  throw new Error(`encodeText: unknown encoding "${enc}"`);
}

/** The game folder for a plugin's read / write — paths inside it only. */
export function gameIO(root) {
  const abs = (rel = "") => {
    if (rel === "" || rel === ".") return root;
    if (!safeRel(rel)) throw new Error(`a path outside the game folder: ${rel}`);
    return path.join(root, ...rel.split(/[\\/]+/));
  };
  const io = {
    root,
    path: abs,
    exists: (rel) => fs.existsSync(abs(rel)),
    read: (rel) => { try { return fs.readFileSync(abs(rel)); } catch (e) { if (e.message?.startsWith("a path outside")) throw e; return null; } },
    text: (rel) => { const b = io.read(rel); return b == null ? null : decodeText(b); },
    list: (rel = "") => { try { return fs.readdirSync(abs(rel), { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })); } catch { return []; } },
    encode: encodeText,
  };
  return io;
}

/** Check a registerGame spec → { ok, errors, spec } (slots default to every language but the source, Russian dropped). */
export function validateSpec(raw) {
  const errors = [];
  const d = raw && typeof raw === "object" ? raw : {};
  if (!d.name || typeof d.name !== "string") errors.push("name missing");
  const files = d.match?.files;
  if (!Array.isArray(files) || !files.length || !files.every(safeRel)) errors.push("match.files: relative paths inside the game folder");
  const langs = d.languages && typeof d.languages === "object" ? d.languages : null;
  if (!langs || !Object.keys(langs).length) errors.push("languages: { gameCode: isoCode }");
  else if (!(d.source in langs)) errors.push(`source "${d.source}" is not one of the languages`);
  else if (isRussian(d.source, langs[d.source])) errors.push("source: never Russian — LocaForge doesn't translate from Russian");
  for (const fn of ["read", "write"]) if (typeof d[fn] !== "function") errors.push(`${fn}(root, lang, …) is needed`);
  if (d.files !== undefined && typeof d.files !== "function") errors.push("files: a function (root, lang, io) → [rel]");
  if (d.builds !== undefined && (!Array.isArray(d.builds) || !d.builds.every((b) => /^\d+$/.test(String(b))))) errors.push("builds: the Steam build ids the plugin was checked on");
  const listed = Array.isArray(d.slots) ? d.slots : Object.keys(langs || {}).filter((c) => c !== d.source);
  const slots = listed.filter((s) => !isRussian(s, langs?.[s]));
  for (const s of slots) if (!langs || !(s in langs) || s === d.source) errors.push(`slot "${s}" must be a language other than the source`);
  if (listed.length && !slots.length) errors.push("slots: Russian was the only one, and a translation never goes in its place");
  if (!slots.length && !listed.length) errors.push("slots: the game has no other language to take a translation in");
  if (d.blocks !== undefined) {
    if (!d.blocks || typeof d.blocks !== "object" || Array.isArray(d.blocks)) errors.push(`blocks: { "group": "${BLOCKS.join(" | ")}" }`);
    else for (const [g, b] of Object.entries(d.blocks)) if (!BLOCKS.includes(b)) errors.push(`blocks["${g}"]: one of ${BLOCKS.join(", ")}`);
  }
  return { ok: !errors.length, errors, spec: errors.length ? null : { ...d, slots, engine: d.engine || "" } };
}

/** A code plugin's spec as an adapter (adapter.mjs). Throws when the spec is not valid. */
export function codeAdapter(raw, { log = () => {} } = {}) {
  const v = validateSpec(raw);
  if (!v.ok) throw new Error(`registerGame: ${v.errors.join("; ")}`);
  const spec = v.spec;
  const who = `plugin game "${spec.name}"`;

  const lines = (root, lang) => {
    const got = spec.read(root, lang, gameIO(root));
    if (!Array.isArray(got)) throw new Error(`${who}: read() must return an array of lines`);
    const out = [], seen = new Set();
    for (const l of got) {
      if (!l || typeof l.group !== "string" || !l.group || typeof l.key !== "string" || !l.key || typeof l.text !== "string") {
        throw new Error(`${who}: read() gave a line without a group, a key or a text: ${JSON.stringify(l)?.slice(0, 120)}`);
      }
      let key = l.key, n = 2;                                     // a repeated id gets #2, #3 … (as a description's lines)
      while (seen.has(`${l.group}\u0000${key}`)) key = `${l.key}#${n++}`;
      seen.add(`${l.group}\u0000${key}`);
      out.push({ group: l.group, key, text: l.text, ...(typeof l.note === "string" && l.note.trim() ? { note: l.note } : {}) });
    }
    return out;
  };

  const build = (root, slot, tr) => {
    if (!spec.slots.includes(slot)) throw new Error(`"${slot}" is not a language this game can take a translation in`);
    const src = lines(root, spec.source), texts = new Map();
    let count = 0;
    for (const l of src) {
      const id = `${l.group}\u0000${l.key}`, v = tr.get(id);
      if (v == null && !l.text.trim()) continue;                  // nothing to translate: the plugin keeps the game's own
      texts.set(id, v ?? l.text);
      if (v != null) count++;
    }
    const files = written(spec.write(root, slot, texts, gameIO(root)));
    return { files, count, lines: src.length, expect: texts };
  };

  // what write() returned, checked: inside the game folder, not our own record, each path once, bytes
  const written = (got) => {
    if (!Array.isArray(got)) throw new Error(`${who}: write() must return an array of { path, data }`);
    const seen = new Set();
    return got.map((f) => {
      if (!f || !safeRel(f.path)) throw new Error(`${who}: write() gave a path outside the game folder: ${f?.path}`);
      const rel = norm(f.path);
      if (rel.split("/")[0].toLowerCase() === RECORD_DIR.toLowerCase()) throw new Error(`${who}: write() may not touch ${RECORD_DIR}/`);
      if (seen.has(rel.toLowerCase())) throw new Error(`${who}: write() gave ${rel} twice`);
      seen.add(rel.toLowerCase());
      const data = Buffer.isBuffer(f.data) ? f.data : f.data instanceof Uint8Array ? Buffer.from(f.data) : typeof f.data === "string" ? Buffer.from(f.data, "utf8") : null;
      if (!data) throw new Error(`${who}: write() gave ${rel} without bytes (a Buffer or a string)`);
      return { rel, data };
    });
  };

  const isos = [...new Set(Object.values(spec.languages))];
  return {
    name: spec.name, engine: spec.engine, source: spec.source, languages: spec.languages, slots: spec.slots,
    matchFiles: spec.match.files.map(norm), blocks: spec.blocks, formats: ["code"], builds: (spec.builds || []).map(String),
    matches: (root) => !!root && spec.match.files.every((f) => fs.existsSync(path.join(root, ...f.split(/[\\/]+/)))),
    lines,
    extract(root) {
      const files = new Map();
      for (const l of lines(root, spec.source)) {
        if (!l.text.trim()) continue;
        if (!files.has(l.group)) files.set(l.group, []);
        files.get(l.group).push({ key: l.key, source: l.text, ...(l.note ? { note: l.note } : {}) });
      }
      log(`extract: ${[...files.values()].reduce((n, e) => n + e.length, 0)} lines in ${files.size} group(s)`);
      return { source: spec.languages[spec.source], locales: isos, system: `plugin: ${spec.name}`,
        files: [...files].map(([file, entries]) => ({ file, entries })), ...(spec.blocks ? { blocks: spec.blocks } : {}) };
    },
    build,
    touchable(root, slot = spec.slots[0]) {
      if (spec.files) {
        const got = spec.files(root, slot, gameIO(root));
        if (!Array.isArray(got) || !got.every(safeRel)) throw new Error(`${who}: files() must return relative paths inside the game folder`);
        return got.map(norm);
      }
      return build(root, slot, new Map()).files.map((f) => f.rel).filter((rel) => fs.existsSync(path.join(root, ...rel.split("/"))));
    },
  };
}
