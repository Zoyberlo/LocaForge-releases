// Exchange (roadmap B4): a translation as ROWS a table or a translation tool understands, and back. One row per line:
// { group, key, source, translation, context, limit, state, problems }. The formats (csv / xlsx / xliff / po) only write
// and read rows; matching rows back to lines, the preview of an import and what it changes are here.
import { checkLine, SEVERITY } from "../qa/checks.mjs";
import { textHash } from "../translate/store.mjs";

/** The columns of a table export, in order (also the header: stable English ids a re-import recognises). */
export const COLUMNS = ["group", "key", "source", "translation", "context", "limit", "state", "problems"];
/** Header names a table may use for a column (as `headerName` reads them; ours, Crowdin's, a team's own in English or
 *  Ukrainian). Crowdin's spreadsheet columns: Identifier, Source Phrase, Translation (+ Context, Max. Length, Labels — the
 *  import doesn't take those: the context and the limit come from the game). */
const ALIASES = {
  group: ["group", "file", "група", "файл", "group / file"],
  key: ["key", "id", "identifier", "string id", "string key", "ключ", "ідентифікатор"],
  source: ["source", "source text", "source phrase", "source string", "original", "english", "en", "оригінал", "джерело", "текст оригіналу"],
  translation: ["translation", "target", "translated", "translation text", "target text", "uk", "ukrainian", "переклад", "українська"],
  state: ["state", "status", "стан", "статус"],
};
export const STATES = ["untranslated", "machine", "translated", "proofread", "skip"];
// A file's word for a line a person has checked: PO without `fuzzy`, XLIFF translated / final / signed-off (xliff.mjs),
// a table's state column. No stage tick comes from a file — "proofread" only confirms the text.
const CHECKED = new Set(["translated", "proofread"]);

/** A header cell as the aliases are written: "Translation (uk)" → "translation", "source_phrase" / "sourcePhrase" →
 *  "source phrase" (Crowdin's API names), "Max. Length" → "max. length". */
const headerName = (h) => String(h ?? "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").trim().toLowerCase()
  .replace(/\s*\([^)]*\)\s*$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/** Column indexes of a header row: { group, key, source, translation, state } (-1 = absent). */
export function findColumns(head) {
  const names = head.map(headerName);
  const cols = {};
  for (const [col, list] of Object.entries(ALIASES)) cols[col] = names.findIndex((n) => list.includes(n));
  if (cols.translation < 0) throw new Error("the table has no translation column (\"translation\", \"target\", \"Переклад\"…)");
  if (cols.key < 0 && cols.source < 0) throw new Error("the table has neither a key nor a source column to match its lines by");
  return cols;
}
/** One table row by the columns found. */
export function fromCells(cells, cols) {
  const at = (i) => (i >= 0 ? String(cells[i] ?? "") : undefined);
  return { group: at(cols.group), key: at(cols.key), source: at(cols.source), translation: at(cols.translation) ?? "", state: at(cols.state) };
}

/** A line's state as the exchange names it. A line left blank on purpose (`blank`, an empty translation cell) is
 *  translated; its empty cell read back changes nothing (`previewImport`: an empty cell is no translation). */
export function lineState(e) {
  if (e.skip) return "skip";
  if (!e.target && !e.blank) return "untranslated";
  if ((e.proof || []).some(Boolean)) return "proofread";
  return e.mt ? "machine" : "translated";
}
/** A line's context from the game in one cell: where it lives · speaker → listener · the scene · the developer's note. */
export function contextText(e) {
  return [e.ctx, e.speaker ? (e.listener ? `${e.speaker} → ${e.listener}` : e.speaker) : "", e.scene, e.note].filter(Boolean).join(" | ");
}

/** The rows of a project view (buildView): every line, or those whose "file\0key" is in `ids`. `issues` = a
 *  checkProject Map; `labels` = a problem kind → its name in the interface language. */
export function exportRows(view, { ids, issues, labels } = {}) {
  const want = ids ? new Set(ids) : null, rows = [];
  for (const f of view.files || []) for (const e of f.entries) {
    const id = `${f.file}\u0000${e.key}`;
    if (want && !want.has(id)) continue;
    const problems = (issues?.get(id) || []).map((i) => labels?.[i.kind] || i.kind).join(", ");
    rows.push({ group: f.file, key: e.key, source: e.source, translation: e.target || "", context: contextText(e),
      limit: e.max || "", state: lineState(e), problems });
  }
  return rows;
}

const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** What an import would do. A row finds its line by group + key, else by the key alone when it is unique, else by its
 *  source text (every line with that text — a table without keys). → { rows, added: [change], changed: [change],
 *  confirmed: [change], same, unknown, empty, dupes, broken: [{ id, kinds }] } with change = { id, group, key, source,
 *  current, incoming, mt }. `confirmed` = a Machine line whose text the file keeps but marks as checked (`CHECKED`): it
 *  becomes the translator's — only when the file shows the line's current source (a table without a source column: the
 *  line isn't stale), so a translation checked against an older text isn't taken for checked against the new one. */
export function previewImport(view, rows, { lang, policy } = {}) {
  const lines = new Map(), byKey = new Map(), bySource = new Map();
  for (const f of view.files || []) for (const e of f.entries) {
    const id = `${f.file}\u0000${e.key}`;
    lines.set(id, { group: f.file, e });
    (byKey.get(e.key) || byKey.set(e.key, []).get(e.key)).push(id);
    const s = norm(e.source);
    if (s) (bySource.get(s) || bySource.set(s, []).get(s)).push(id);
  }
  const out = { rows: rows.length, added: [], changed: [], confirmed: [], same: 0, unknown: 0, empty: 0, dupes: 0, byText: 0, broken: [] };
  const seen = new Set(), later = [];
  const take = (r, ids, incomingRaw, state) => {
    for (const id of ids) {
      if (seen.has(id)) { out.dupes++; continue; }
      seen.add(id);
      const { group, e } = lines.get(id), current = e.target || "";
      // a table tool keeps a cell's line ends as LF: a line written with CRLF (the line's own translation, else its
      // source) gets them back — "changed" for an untouched line, and the import rewrote it to LF (inventory 22)
      const crlf = current.includes("\n") ? current.includes("\r\n") : String(e.source ?? "").includes("\r\n");
      const incoming = crlf && !incomingRaw.includes("\r") ? incomingRaw.replace(/\n/g, "\r\n") : incomingRaw;
      const change = { id, group, key: e.key, source: e.source, current, incoming, mt: state === "machine" };
      if (current === incoming) {
        const sameSource = r.source == null ? !e.stale : norm(r.source) === norm(e.source);
        if (e.mt && !e.skip && CHECKED.has(state) && sameSource) out.confirmed.push(change); else out.same++;
        continue;
      }
      // a translation made for another text than the line's now: it comes in, but stale (its snapshot = that text's hash)
      if (r.source != null && norm(r.source) !== norm(e.source)) change.snap = textHash(r.source);
      (current ? out.changed : out.added).push(change);
      const kinds = checkLine(e.source, incoming, { lang, policy }).filter((i) => SEVERITY[i.kind] === "error").map((i) => i.kind);
      if (kinds.length) out.broken.push({ id, kinds });
    }
  };
  // two passes: the rows that name their line (group + key, a unique key) first, then the source-text fallback only
  // for what no row claimed — whatever the order of the rows
  for (const r of rows) {
    const incoming = String(r.translation ?? "");
    if (!incoming.trim()) { out.empty++; continue; }
    const state = String(r.state ?? "").trim().toLowerCase();
    let ids = [];
    if (r.group != null && r.key != null && lines.has(`${r.group}\u0000${r.key}`)) ids = [`${r.group}\u0000${r.key}`];
    else if (r.key != null && byKey.get(String(r.key))?.length === 1) ids = byKey.get(String(r.key));
    else if (r.source != null && bySource.get(norm(r.source))) { later.push([r, incoming, state]); continue; }
    if (!ids.length) { out.unknown++; continue; }
    take(r, ids, incoming, state);
  }
  for (const [r, incoming, state] of later) {
    out.byText++;
    take(r, bySource.get(norm(r.source)), incoming, state);
  }
  return out;
}

/** The locale overlay an import writes (store.importLocale): every added line, every confirmed one (its own text without
 *  the machine mark — importLocale drops a mark the overlay lacks) + the changed lines in `take` (a Set of ids, or "all").
 *  → { entries: { file: { key: text } }, mt: { file: { key: true } }, src: { file: { key: hash } }, count, replaced, confirmed } */
export function importOverlay(preview, take) {
  const entries = {}, mt = {}, src = {};
  let count = 0, replaced = 0;
  const put = (c) => {
    (entries[c.group] ||= {})[c.key] = c.incoming;
    if (c.mt) (mt[c.group] ||= {})[c.key] = true;
    if (c.snap) (src[c.group] ||= {})[c.key] = c.snap;   // made for another text than the line's now: it comes up stale
    count++;
  };
  for (const c of preview.added) put(c);
  for (const c of preview.confirmed || []) put(c);
  for (const c of preview.changed) if (take === "all" || take?.has?.(c.id)) { put(c); replaced++; }
  return { entries, mt, src, count, replaced, confirmed: (preview.confirmed || []).length };
}
