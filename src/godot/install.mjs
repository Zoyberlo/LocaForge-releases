// Godot install: put a Ukrainian translation into the game by OVERRIDING an existing locale slot. Godot only
// loads translations registered in project.binary's `internationalization/locale/translations` list, so a
// brand-new `uk` file wouldn't be picked up without editing that (a separate milestone). Instead we clone the
// SOURCE-locale compiled `.translation`, rewrite its strings with our Ukrainian (keeping the perfect-hash
// structure so runtime lookups still resolve), stamp it with the SLOT's locale, and splice it into the .pck
// by appending the bytes at EOF + patching that one entry's offset/size in place (no multi-GB rewrite). When
// the player selects the slot language in-game, they get Ukrainian. Reversible via the saved backup.
// A game with several tables (ui.csv, dialog.csv → ui.<lang>.translation, dialog.<lang>.translation) gets each table's
// slot file written from that table's source file (6b #4). Godot 3 packs are refused (isGodot3: not read or written yet).
import { readPck, extractEntry, appendFiles, restoreEntries, asShipped, isGodot3 } from "./pck.mjs";
import { reencodeTranslation, keyFinder } from "./translation.mjs";
import { pickSourceTranslation, localeOfTranslation, translationGroups, tableOfFile, tableSource, GODOT3, ENCRYPTED } from "./extract.mjs";
import { isRussian, NO_RUSSIAN } from "../translate/russian.mjs";
import { storyFiles, storyGroup, writeStory } from "../ink/story.mjs";

const norm = (c) => (c || "").replace(/_/g, "-");
const sameLoc = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();

/** The locales whose compiled `.translation` slots could be overridden (for the UI's slot picker). */
export function godotSlots(godot) {
  if (!godot?.pck) return [];
  const pck = readPck(godot.pck);
  if (!pck || pck.dirEncrypted || isGodot3(pck)) return [];       // Godot 3: nothing can be installed yet (GODOT3)
  return [...new Set(pck.entries.filter((e) => /\.translation$/i.test(e.path)).map((e) => localeOfTranslation(e.path))
    .filter((l) => l && !isRussian(l)))].sort();   // never in Russian's place (russian.mjs)
}

/**
 * What each element of the source `.translation` gets (decisions.md → "A compiled Godot translation: a line per key"):
 * a line's KEY names its element — a recovered name hashed the way Godot looks it up, an element id, a plain
 * Translation's key, a CSV key (the compiled file's keys are the CSV's). A line whose key the file lacks (a project
 * extracted from an older build of the game) goes by its source TEXT, onto the elements no line's key names.
 * `lines` = [{ key, source, target }] — every line, translated or not —, or { source: target } / a Map (by text only).
 * → { pick(element) → text | null, count(), byText() } (the elements written, and how many of them by text).
 */
function elementTargets(srcBuf, lines) {
  const list = Array.isArray(lines) ? lines
    : [...(lines instanceof Map ? lines : Object.entries(lines || {}))].map(([source, target]) => ({ source, target }));
  const find = keyFinder(srcBuf) || (() => null);
  const byId = new Map(), claimed = new Set(), byText = new Map();
  for (const l of list) {
    const id = l.key != null ? find(l.key) : null;
    if (id) { claimed.add(id); if (l.target) byId.set(id, l.target); else byId.delete(id); }   // the last line of a key decides, an untranslated one too
    else if (l.target && l.source != null && !byText.has(l.source)) byText.set(l.source, l.target);
  }
  let count = 0, viaText = 0;
  const pick = (el) => {
    let v = byId.get(el.id);
    if (!v && !claimed.has(el.id) && (v = byText.get(el.text))) viaText++;
    if (!v) return null;
    count++;
    return v;
  };
  return { pick, count: () => count, byText: () => viaText };
}

/** Which lines go into which table: a line whose project file names a table (`ui.csv`, `ui.en.translation` → `ui`) goes
 *  to that table only — two tables may share a key with different texts —; a line whose file names none (an older
 *  project, a { source: target } map) to every table, where its key or its text decides. `groups` = [[group, …]]. */
function linesByTable(lines, groups) {
  if (!Array.isArray(lines)) return () => lines;
  // a line's table: its group's path (a file named by its path: two tables of one name) or its group's last part
  const tables = new Set(groups.flatMap((g) => [g, g.split("/").pop()]));
  const own = new Map(), loose = [];
  for (const l of lines) {
    const t = l.file != null ? tableOfFile(l.file) : null;
    if (t && tables.has(t)) { if (!own.has(t)) own.set(t, []); own.get(t).push(l); } else loose.push(l);
  }
  // a line named by the bare name ("ui": an older project) goes to every table of that name — but only while no group is
  // named so exactly: a root-level ui.*.translation beside menu/ui.* is group "ui", and its lines are its own (DEF-126)
  const named = new Set(groups);
  return (group) => {
    const last = group.split("/").pop();
    const bare = last !== group && !named.has(last) ? own.get(last) || [] : [];
    // the loose lines first: elementTargets lets the LAST line of a key win, so a table's own line beats a line of a table
    // the game lacks (DEF-160)
    return [...loose, ...new Set([...bare, ...(own.get(group) || [])])];
  };
}

/**
 * Build the slot's new `.translation` files (not written anywhere): `lines` = the project's lines [{ file, key, source,
 * target }] (`elementTargets`: by key, a key the game's file lacks by its text; the old { source: target } still goes by
 * text). `slot` = the existing locale to override (default: the first non-source locale; one the game doesn't have is
 * refused — a language never gets another's text). Each TABLE (`translationGroups`: ui, dialog…) that has both the source
 * language and the slot gets its slot file written from its source file; a table without either keeps its own. `story`
 * = the ink story's lines, Map("group\0key" → { source, target }) (../ink/story.mjs): when one of them is translated,
 * every story file the slot has (locales/<slot>/…) is written from the game's own story — the translated lines in, the
 * rest in the source language, like the .translation. `installed` = our install's undo data while it is in (a package
 * built then): the game's own bytes are read (pck.mjs asShipped). Nothing translated that the game's files have (the
 * lines are another build's / another table's) → refused, never an English copy over the slot.
 * Returns { pck, files: [{ entry, buffer, path, group, count }], entry, buffer, path (the first file's), slot, count,
 * byText, skipped: [group], stories: [{ entry, buffer, path }], storyCount } or { error }. installGodot splices them into
 * the game; a player package carries the buffers and the entries' paths.
 */
export function buildGodotPatch(godot, lines, { slot, story, installed } = {}) {
  if (!godot?.pck) return { error: "no .pck" };
  const pck = asShipped(readPck(godot.pck), installed);
  if (!pck) return { error: "unreadable .pck" };
  if (pck.dirEncrypted) return { error: "encrypted .pck — not supported" };
  if (isGodot3(pck)) return { error: GODOT3 };
  const trs = pck.entries.filter((e) => /\.translation$/i.test(e.path));
  if (!trs.length) return { error: "this game has no compiled .translation files to override" };
  if (isRussian(slot)) return { error: NO_RUSSIAN };

  // the source: a table's file in English, else the first language that isn't Russian (a file without a locale is no table)
  const srcEntry = pickSourceTranslation(trs.filter((e) => localeOfTranslation(e.path))) || pickSourceTranslation(trs);
  if (!srcEntry) return { error: NO_RUSSIAN };                       // the game's only text is Russian
  const srcLoc = localeOfTranslation(srcEntry.path);
  const locs = trs.map((e) => localeOfTranslation(e.path)).filter(Boolean);
  let slotLoc;
  if (slot) {
    slotLoc = locs.find((l) => sameLoc(l, slot));
    if (!slotLoc) return { error: `the game has no ${slot} translation to put the text in` };
  } else slotLoc = locs.find((l) => !sameLoc(l, srcLoc) && !isRussian(l)) || srcLoc;
  if (!slotLoc || isRussian(slotLoc)) return { error: NO_RUSSIAN };

  const groups = translationGroups(trs);
  const forTable = linesByTable(lines, [...groups.keys()]);
  const files = [], skipped = [];
  let count = 0, byText = 0;
  for (const [group, byLoc] of groups) {
    const src = tableSource(byLoc, srcLoc), dst = [...byLoc].find(([l]) => sameLoc(l, slotLoc))?.[1];
    if (!src || !dst) { skipped.push(group); continue; }               // the table has no source text or no such slot
    // our plain bytes in an entry flagged encrypted would be decrypted by the game into garbage (inventory 24)
    if (src.encrypted || dst.encrypted) return { error: ENCRYPTED };
    const mine = [src, dst].find((e) => appendedByOthers(pck, e));
    if (mine) return { error: appendedError(mine) };
    const srcBuf = extractEntry(godot.pck, src);
    if (!srcBuf) return { error: `cannot read ${src.path}` };
    let t, buf;
    try { t = elementTargets(srcBuf, forTable(group)); buf = reencodeTranslation(srcBuf, t.pick, slotLoc); }
    catch { skipped.push(group); continue; }                           // a table the extraction couldn't read either (inventory 24)
    if (!buf) return { error: "cannot build the .translation resource" };
    files.push({ entry: dst, buffer: buf, path: dst.rawPath, group, count: t.count() });
    count += t.count(); byText += t.byText();
  }
  if (!files.length) return { error: `no translation table of the game has both ${srcLoc} and ${slotLoc}` };
  const st = buildStoryPatch(godot, pck, story, slotLoc);
  if (st.error) return st;
  if (!count && !st.count) {
    return { error: "none of the translated lines is in the game's translation files — nothing was installed (extract the text again?)" };
  }
  return { pck, files, entry: files[0].entry, buffer: files[0].buffer, path: files[0].path, slot: slotLoc, count, byText, skipped,
    stories: st.stories, storyCount: st.count };
}

/** A Godot 4.4+ pack (format v3) keeps its directory AFTER every file's data: an entry whose data lies past it was
 *  appended by an install — ours without its undo data, or another tool's. Cloning it would take that text as the game's
 *  own (and its removal would put it back), so the install refuses. Older formats have no such mark. */
function appendedByOthers(pck, e) { return pck.version >= 3 && pck.dirOffset != null && e.offset >= pck.dirOffset; }
const appendedError = (e) => `${e.path} in the game's .pck was already replaced (its data is after the .pck's directory) and LocaForge has no undo data for it — verify the game's files in Steam, then install again`;

/** The slot's story files with the translation in (../ink/story.mjs writeStory) — none while no story line is
 *  translated (the slot keeps its own story, as before stories were read). → { stories, count } or { error }. */
function buildStoryPatch(godot, pck, story, slotLoc) {
  if (!story?.size || ![...story.values()].some((v) => v?.target)) return { stories: [], count: 0 };
  const { bases, mirrors } = storyFiles(pck.entries);
  const stories = [];
  let count = 0;
  for (const [p, base] of bases) {
    const mine = [...(mirrors.get(p) || new Map())].find(([l]) => sameLoc(l, slotLoc))?.[1];
    if (!mine) continue;                                            // the slot has no copy of this story: it shows the source's
    const buf = extractEntry(godot.pck, base);
    if (!buf) return { error: `cannot read ${p}` };
    const group = storyGroup(p);
    let w;
    try { w = writeStory(buf, (k) => story.get(`${group}\u0000${k}`)); } catch (e) { return { error: `${p}: ${e.message}` }; }
    stories.push({ entry: mine, buffer: w.buffer, path: mine.rawPath });
    count += w.count;
  }
  return { stories, count };
}

/** Install into `godot.pck` (append + patch the slot's entries); `lines` as buildGodotPatch takes them. `beforeWrite(backup)`
 *  = the caller keeps the undo data before the .pck is touched (pck.mjs appendFiles; throwing = nothing written). Returns
 *  { ok, slot, path, count, byText, storyCount, stories, tables, skipped, backup } or { error, code? }. */
export function installGodot(godot, lines, { slot, story, beforeWrite } = {}) {
  const b = buildGodotPatch(godot, lines, { slot, story });
  if (b.error) return b;
  const r = appendFiles(godot.pck, b.pck, [...b.files.map(({ entry, buffer }) => ({ entry, buffer })), ...b.stories.map(({ entry, buffer }) => ({ entry, buffer }))],
    { beforeWrite });
  if (r.error) return { error: r.error, ...(r.code ? { code: r.code } : {}), ...(r.rolledBack === false ? { rolledBack: false } : {}) };
  return { ok: true, slot: b.slot, path: b.path, count: b.count, byText: b.byText, storyCount: b.storyCount, stories: b.stories.length,
    tables: b.files.length, skipped: b.skipped, backup: r.backup };
}

/** Undo installGodot using the backup saved at install time (an `unfinished` one — a run cut off — whatever it got to).
 *  → { uninstalled: true, changed? } (`changed` = the .pck is the game's new one: an update, nothing written) · { uninstalled:
 *  false, missing: true } · { error, code, partial? } (`code` = why the .pck can't be opened: EBUSY… = the game holds it;
 *  `partial` = it stopped after it began writing — the undo data is then only good as `unfinished`). */
export function uninstallGodot(godot, backup) {
  if (!godot?.pck) return { error: "no .pck" };
  if (!backup || !backup.patches) return { uninstalled: false, missing: true };
  const r = restoreEntries(godot.pck, backup, { unfinished: !!backup.unfinished });
  return r.error ? { error: r.error, ...(r.code ? { code: r.code } : {}), ...(r.partial ? { partial: true } : {}) }
    : { uninstalled: true, ...(r.changed ? { changed: true } : {}) };
}
