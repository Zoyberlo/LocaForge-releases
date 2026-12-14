// Godot text extraction: read the .pck directory, then pull source strings the cheapest way available —
// ① a shipped source CSV/PO table (plaintext keys + every locale), else ② decode the compiled binary
// `.translation` of the source locale (perfect-hash decode + smaz; one line per key, the key names recovered from the
// game's scripts, data and scenes — names.mjs). Returns the standard store shape
// { files:[{file, entries:[{key, source}]}], locales, source, system } (+ a `godotSource` path so install
// knows which compiled file to clone). Encrypted directories / embedded-in-exe pcks return a reason instead.
// While our translation is in the game (`godot.installed` = the install's undo data, given by the installer), the .pck is
// read as the game shipped it (pck.mjs asShipped): an install into the source language's slot is never read as the source.
import { readPck, extractEntry, asShipped, isGodot3 } from "./pck.mjs";
import { parseGodotCsv, csvImportOptions } from "./csv.mjs";
import { parsePo } from "./po.mjs";
import { decodeTranslation, keyFinder } from "./translation.mjs";
import { recoverNamesFor } from "./names.mjs";
import { storyFiles, storyLines, storyGroup } from "../ink/story.mjs";
import { isRussian, NO_RUSSIAN } from "../translate/russian.mjs";

// a table's path that says it is one: a CSV / PO under such a name (or a CSV with compiled siblings — `csvsOf`)
const LOC_HINT = /(locale|locali[sz]|translat|lang|i18n|l10n|strings|text|dialog|message|(^|[\\/])loc[\\/])/i;
const LOCALE_RE = /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,4}){0,2}$/;   // en, pt_BR, zh_Hans_CN (three parts: inventory 24)
const baseName = (p) => p.split(/[\\/]/).pop();
/** A table's project file name: its file name — or, when another table of the list has the same one (menu/ui.csv and
 *  shop/ui.csv), its path in the pack, so their lines don't share a group (`tableOfFile` reads either back). */
export function tableFileNames(paths) {
  const n = new Map();
  for (const p of paths) { const b = baseName(p).toLowerCase(); n.set(b, (n.get(b) || 0) + 1); }
  return (p) => (n.get(baseName(p).toLowerCase()) > 1 ? p.replace(/^res:\/\//, "") : baseName(p));
}

/** `<name>.<locale>.translation` → locale (normalized with `-`), or "" if none. */
export function localeOfTranslation(p) {
  const base = baseName(p).replace(/\.translation$/i, "");
  const seg = base.split(".").pop();
  return LOCALE_RE.test(seg) && base.includes(".") ? seg.replace(/_/g, "-") : "";
}
/** `<dir>/<name>.<locale>.translation` → `<dir>/<name>` (lower case): the files Godot's import made of ONE table (a CSV),
 *  one per language — a game with ui.csv and dialog.csv has two groups. "" for a file without a locale. */
export function translationGroup(p) {
  if (!localeOfTranslation(p)) return "";
  return p.replace(/^res:\/\//, "").replace(/\.translation$/i, "").replace(/\.[^./\\]+$/, "").toLowerCase();
}
/** A project file's table name: `ui.csv` / `ui.en.translation` → `ui` (lower case) — what ties a line to its group
 *  (`translationGroup`'s last part). A CSV's name carries no language; a compiled file's ends with one. */
export function tableOfFile(file) {
  const f = String(file || "").replace(/\\/g, "/"), name = baseName(f), dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "";
  if (/\.csv$/i.test(name)) return (dir + name.slice(0, -4)).toLowerCase();
  const base = name.replace(/\.translation$/i, "");
  const seg = base.includes(".") ? base.split(".").pop() : "";
  return (dir + (seg && LOCALE_RE.test(seg) ? base.slice(0, -seg.length - 1) : base)).toLowerCase();   // path-named: its group
}
/** A table's file in the source locale — or, for an English source, the table's own English file (one table `en`, another
 *  `en_US`: that table was left out without a word; inventory 24). */
export function tableSource(byLoc, srcLoc) {
  return byLoc.get(srcLoc) || (isEn(srcLoc) ? [...byLoc].find(([l]) => isEn(l))?.[1] : undefined);
}
/** The compiled translations by group: Map(group → Map(locale → entry)); a file without a locale is no slot. */
export function translationGroups(trs) {
  const groups = new Map();
  for (const e of trs) {
    const g = translationGroup(e.path), l = localeOfTranslation(e.path);
    if (!g) continue;
    if (!groups.has(g)) groups.set(g, new Map());
    if (!groups.get(g).has(l)) groups.get(g).set(l, e);
  }
  return groups;
}
/** The text of Godot 3 / older packs is not read or written yet — what the analysis, the extraction and the install say. */
export const GODOT3 = "a Godot 3 game (.pck format 1): its compiled translations (PHashTranslation, Godot 3's Translation) are not read or written yet — LocaForge supports Godot 4 games";

/** `<name>.<locale>.po` or `<locale>.po` → locale, or "". */
function localeOfPo(p) {
  const base = baseName(p).replace(/\.(po|pot)$/i, "");
  const seg = base.includes(".") ? base.split(".").pop() : base;
  return LOCALE_RE.test(seg) ? seg.replace(/_/g, "-") : "";
}
const isEn = (c) => /^en(?:[-_]|$)/i.test(c);
/** The `Language:` of a .po's header (normalized with `-`), or "". */
export function poLanguage(text) {
  const m = /^\s*"Language:[ \t]*([^"\\]*)/m.exec(String(text).slice(0, 4096));
  const l = (m?.[1] || "").trim();
  return LOCALE_RE.test(l) ? l.replace(/_/g, "-") : "";
}

/** Prefer the source-locale (English) compiled translation; fall back to the first that isn't Russian (LocaForge never
 *  translates from Russian — russian.mjs), else null. */
export function pickSourceTranslation(entries) {
  return entries.find((e) => isEn(localeOfTranslation(e.path))) || entries.find((e) => !isRussian(localeOfTranslation(e.path))) || null;
}

export function extractGodotText(godot) {
  if (!godot || !godot.pck) return { files: [], error: godot?.embedded ? "pck embedded in the exe (not yet supported)" : "no .pck found" };
  const pck = asShipped(readPck(godot.pck), godot.installed);
  if (!pck) return { files: [], error: "unreadable .pck" };
  if (pck.dirEncrypted) return { files: [], encrypted: true };
  const r = extractTranslations(godot, pck), st = extractStories(godot, pck);
  if (!st.files.length) return r;
  // the story's lines join whatever the localization gave (Until Then: 676 interface lines + its ink story)
  const { error: _e, ...rest } = r;
  return { ...rest, files: [...(r.files || []), ...st.files], source: r.source || "en",
    system: (r.files?.length ? `${r.system} + ` : "") + `ink story (inkcpp, ${st.files.length} scenes)`, ...(st.unreadable ? { storyUnreadable: st.unreadable } : {}) };
}

/** The game's inkcpp stories (../ink/story.mjs): one group per story file with text, `assets/story/1/1b/1c` — the
 *  game's own translations of each (locales/<lang>/) decide which strings are text. */
export function extractStories(godot, pck = readPck(godot.pck)) {
  const { bases, mirrors } = storyFiles(pck?.entries || []);
  const files = [];
  let unreadable = 0;
  for (const [p, e] of bases) {
    const buf = extractEntry(godot.pck, e);
    if (!buf) { unreadable++; continue; }
    const trs = [...(mirrors.get(p) || new Map())].filter(([l]) => !isRussian(l)).map(([, m]) => extractEntry(godot.pck, m)).filter(Boolean);
    let lines;
    try { ({ lines } = storyLines(buf, trs)); } catch { unreadable++; continue; }   // another inkbin version, a damaged file
    if (lines.length) files.push({ file: storyGroup(p), entries: lines });
  }
  return { files, unreadable };
}

export const ENCRYPTED = "this game's translation files are encrypted (Godot's script encryption key) — not supported";
const unreadable = (e, err) => ({ kind: null, entries: [], reason: `${baseName(e.path)}: unreadable .translation (${err.message})` });
function safeDecode(e, buf, opts) { try { return decodeTranslation(buf, opts); } catch (err) { return unreadable(e, err); } }

function extractTranslations(godot, pck) {

  const localeSet = new Set();
  let source = "en", sawEn = false;

  // ① EASY — shipped source CSV/PO (richest: plaintext keys + all locales). A CSV whose compiled tables are in the pack
  // (`<dir>/<name>.<locale>.translation` beside it, Godot's import) is one whatever its folder is called (6b #4: `loc/`).
  // from the .translation files only: over every entry, a CSV's own name (`items.csv`: "csv" reads as a locale) made each
  // CSV of the pack its own compiled sibling — every data table was a translation table (inventory 24)
  const compiled = new Set(pck.entries.filter((e) => /\.translation$/i.test(e.path)).map((e) => translationGroup(e.path)).filter(Boolean));
  // An encrypted file (Godot's script key) is never read as text (inventory 24).
  const isCompiled = (e) => compiled.has(e.path.replace(/\.csv$/i, "").toLowerCase());
  const csvs = pck.entries.filter((e) => !e.encrypted && /\.csv$/i.test(e.path) && (LOC_HINT.test(e.path) || isCompiled(e)));
  const pos = pck.entries.filter((e) => !e.encrypted && /\.(po|pot)$/i.test(e.path) && LOC_HINT.test(e.path));
  const files = [], csvName = tableFileNames(csvs.map((e) => e.path));
  const godot3 = isGodot3(pck);
  for (const ce of csvs) {
    const buf = extractEntry(godot.pck, ce); if (!buf) continue;
    // its `.import` (shipped in the pack) says the delimiter and whether Godot unescaped the keys / messages (DEF-161)
    const ie = pck.entries.find((e) => e.path.toLowerCase() === ce.path.toLowerCase() + ".import");
    const ib = ie && extractEntry(godot.pck, ie);
    const opts = ib ? csvImportOptions(ib.toString("utf8")) : {};
    const { locales, columns, rows } = parseGodotCsv(buf.toString("utf8"), { ...opts, godot3 });
    if (!rows.length || !locales.length) continue;
    // A CSV named like text but not compiled is a table only as Godot would import one: its `.import` says
    // `csv_translation` (else it is the game's data — `keep`), and without one every column is a locale. A data table
    // (`textures/items.csv`: id,name,price) was taken for the text, and the compiled tables never read (inventory 24).
    if (!isCompiled(ce)) {
      const importer = ib ? /^\s*importer\s*=\s*"([^"]*)"/m.exec(ib.toString("utf8"))?.[1] : null;
      if (importer ? importer !== "csv_translation" : !locales.every((l) => LOCALE_RE.test(l))) continue;
    }
    locales.forEach((l) => localeSet.add(l.replace(/_/g, "-")));
    // the English column, else the first one that isn't Russian; a table only in Russian gives no source
    const en = locales.findIndex((l) => isEn(l)), si = en >= 0 ? en : locales.findIndex((l) => !isRussian(l));
    if (si < 0) continue;
    if (en >= 0) { source = "en"; sawEn = true; } else if (!sawEn) source = locales[si].replace(/_/g, "-");
    const entries = [];
    for (const row of rows) { const key = row[0]; const s = row[columns[si]]; if (key && s && s.trim()) entries.push({ key, source: s }); }
    if (entries.length) files.push({ file: csvName(ce.path), entries });
  }
  // A .po's language is its header's `Language:` (as Godot reads it), else its file name.
  const poFiles = [];
  for (const pe of pos) {
    const buf = extractEntry(godot.pck, pe); if (!buf) continue;
    const text = buf.toString("utf8"), loc = poLanguage(text) || localeOfPo(pe.path);
    if (loc) localeSet.add(loc);
    poFiles.push({ pe, text, loc, pot: /\.pot$/i.test(pe.path) });
  }
  // The source .po files: the English ones and the templates (.pot). Without those and without a CSV, the files of the
  // first language that isn't Russian — one language, never every language's file as English (DEF-24). The other
  // languages' .po files only add to the locale list; a Russian .po never gives text.
  let fromPo = poFiles.filter((p) => !isRussian(p.loc) && (isEn(p.loc) || p.pot));
  if (!fromPo.length && !csvs.length) {
    const first = poFiles.find((p) => !isRussian(p.loc));
    fromPo = first ? poFiles.filter((p) => p.loc === first.loc) : [];
    if (first?.loc && !isEn(first.loc)) source = first.loc;
  }
  for (const p of fromPo) {
    const entries = parsePo(p.text).map((it) => ({ key: it.msgid, source: it.msgstr || it.msgid })).filter((e) => e.source && e.source.trim());
    if (entries.length) { files.push({ file: baseName(p.pe.path), entries }); if (isEn(p.loc)) source = "en"; }
  }
  if (files.length) return { files, locales: [...localeSet].sort(), source, system: "Godot source CSV/PO" };

  // ② HARD — decode the compiled binary `.translation` of the source locale: one group per table (ui, dialog — 6b #4), each
  // from its file in the source language; a table without that language is left out (its text would be another
  // language's under the source's name).
  const trs = pck.entries.filter((e) => /\.translation$/i.test(e.path));
  for (const te of trs) { const l = localeOfTranslation(te.path); if (l) localeSet.add(l); }
  if (trs.length) {
    if (isGodot3(pck)) return { files: [], locales: [...localeSet].sort(), error: GODOT3, godot3: true };
    const srcEntry = pickSourceTranslation(trs.filter((e) => localeOfTranslation(e.path))) || pickSourceTranslation(trs);
    if (!srcEntry) return { files: [], locales: [...localeSet].sort(), error: NO_RUSSIAN };   // only Russian text
    const srcLoc0 = localeOfTranslation(srcEntry.path);
    const groups = translationGroups(trs);
    const sources = groups.size ? [...groups.values()].map((byLoc) => tableSource(byLoc, srcLoc0)).filter(Boolean) : [srcEntry];
    if (!sources.length) sources.push(srcEntry);
    // one table that can't be read (cut off, encrypted, a newer resource) leaves the others — it threw a RangeError for all
    const decoded = sources.map((e) => {
      if (e.encrypted) return { e, buf: null, dec: { kind: null, entries: [], reason: ENCRYPTED } };
      const buf = extractEntry(godot.pck, e);
      return { e, buf, dec: buf ? safeDecode(e, buf) : { kind: null, entries: [] } };
    });
    // an OptimizedTranslation keeps only its keys' hashes: the names come from the game's own files (./names.mjs) — one
    // scan of them for every table
    const opt = decoded.filter((d) => {
      if (d.dec.kind !== "optimized" || !d.dec.entries.length) return false;
      try { d.find = keyFinder(d.buf); return true; } catch (err) { d.dec = unreadable(d.e, err); return false; }
    });
    let named = "";
    if (opt.length) {
      const r = recoverNamesFor(godot.pck, pck, opt.map((d) => d.find), { texts: opt.flatMap((d) => d.dec.entries.map((e) => e.source)) });
      let found = 0, total = 0;
      opt.forEach((d, i) => { d.dec = safeDecode(d.e, d.buf, { names: r.names[i] }); found += r.names[i].size; total += d.dec.total || 0; });
      named = `, key names ${found}/${total}`;
    }
    const ok = decoded.filter((d) => d.dec.kind && d.dec.entries.length);
    if (ok.length) {
      const dec = ok[0].dec;
      const srcLoc = srcLoc0 || dec.locale || "en";
      const kinds = [...new Set(ok.map((d) => d.dec.kind))].join(" + ");
      const trName = tableFileNames(ok.map((d) => d.e.path));
      return {
        files: ok.map((d) => ({ file: trName(d.e.path), entries: d.dec.entries })),
        locales: [...localeSet].sort(),
        source: srcLoc || "en",
        system: "Godot .translation (" + kinds + named + (ok.length > 1 ? `, ${ok.length} tables` : "")
          + (decoded.length > ok.length ? `, ${decoded.length - ok.length} not read` : "") + ")",
        godotSource: ok[0].e.path,
      };
    }
    return { files: [], locales: [...localeSet].sort(), error: decoded.find((d) => d.dec.reason)?.dec.reason || "could not decode .translation" };
  }
  return { files: [], locales: [...localeSet].sort(), error: "no CSV/PO/.translation localization found" };
}
