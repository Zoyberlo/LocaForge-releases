// The editor's search, as Ctrl+F in a browser or VS Code (the author, 2026-12-13: «пошук працює незручно, треба щоб він
// працював десь як ctrl+F»): the list keeps every line in its order, the matches are marked, Enter / F3 go from one to the
// next, a counter says «3 з 17». Filtering the list to the matching lines is an option («Лише рядки зі збігом»).
// Pure, so `test/find.test.mjs` drives it in Node.

/** The fields a scope searches, in the order a line's matches are counted: the source, the translation, then the key and
 *  the line's context (everywhere ⊇ key and context — inventory 7 #14). */
export const FIND_FIELDS = {
  all: ["source", "target", "key", "ctx", "speaker", "listener", "scene", "note"],
  source: ["source"],
  target: ["target"],
  key: ["key", "ctx", "speaker", "listener", "scene", "note"],
};

/** The query as a RegExp (global, Unicode) → { re, error }: none for an empty query, `error` for a regular expression
 *  that doesn't compile. `word` = whole words only (letters, digits and _ around it don't count — Unicode-aware, `\b` is
 *  ASCII-only); `caseSensitive` off = any letter case. */
export function findRegex(q, { caseSensitive = false, word = false, regex = false } = {}) {
  const s = String(q ?? "");
  if (!s.trim()) return { re: null, error: null };
  let body = regex ? s : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (word) body = `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`;
  try { return { re: new RegExp(body, caseSensitive ? "gu" : "giu"), error: null }; }
  catch (e) { return { re: null, error: String(e?.message || e).replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, "") }; }   // the reason only
}

/** Where `re` matches in `text` → [{ s, e }]; an empty match is skipped (a regular expression like `a*`). */
export function rangesIn(text, re) {
  const out = [], t = String(text ?? "");
  if (!re || !t) return out;
  re.lastIndex = 0;
  for (const m of t.matchAll(re)) if (m[0].length) out.push({ s: m.index, e: m.index + m[0].length });
  return out;
}

/** Does the line have a match in the scope's fields (the «only matching lines» filter, the group counts). */
export function lineHasMatch(e, re, scope = "all") {
  if (!re) return true;
  for (const f of FIND_FIELDS[scope] || FIND_FIELDS.all) {
    const v = e?.[f];
    if (v == null || v === "") continue;
    re.lastIndex = 0;
    for (const m of String(v).matchAll(re)) if (m[0].length) return true;
  }
  return false;
}

/** Every match in the listed rows, in their order → [{ ri, id, field, s, e }] (`ri` = the row's index in `rows`). */
export function findMatches(rows, re, scope = "all") {
  const out = [];
  if (!re) return out;
  const fields = FIND_FIELDS[scope] || FIND_FIELDS.all;
  rows.forEach((r, ri) => {
    for (const field of fields) for (const x of rangesIn(r.e?.[field], re)) out.push({ ri, id: r.id, field, s: x.s, e: x.e });
  });
  return out;
}

/** The first match at or after row `ri` (wrapping to the first) → its index, -1 when there are none. */
export function nearestMatch(matches, ri = 0) {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.ri >= ri);
  return i < 0 ? 0 : i;
}

/** The next / previous match from `at`, wrapping around → its index. */
export const stepMatch = (n, at, d) => (n ? ((at < 0 ? (d > 0 ? -1 : 0) : at) + d + n) % n : -1);

/** A text cut into pieces around its matches → [{ t, hit, cur }] — `cur` = the piece is the current match (`curAt` = its
 *  start). `base` = the text's offset in the whole field (a piece of the source between markup chips). */
export function hitParts(text, ranges, curAt = -1, base = 0) {
  const t = String(text ?? ""), out = [];
  let at = 0;
  for (const r of ranges) {
    const s = r.s - base, e = r.e - base;
    if (e <= 0 || s >= t.length) continue;
    const a = Math.max(0, s), b = Math.min(t.length, e);
    if (a < at) continue;
    if (a > at) out.push({ t: t.slice(at, a), hit: false, cur: false });
    out.push({ t: t.slice(a, b), hit: true, cur: r.s === curAt });
    at = b;
  }
  if (at < t.length || !out.length) out.push({ t: t.slice(at), hit: false, cur: false });
  return out;
}

/** A match in its words for the list of matches: up to `before` characters before it and `after` after it, cut at a
 *  space where one is near, line breaks shown as spaces → { pre, hit, post, cutL, cutR }. */
export function snippet(text, s, e, before = 40, after = 70) {
  const t = String(text ?? "").replace(/\r?\n/g, " ");
  let a = Math.max(0, s - before), b = Math.min(t.length, e + after);
  if (a > 0) { const sp = t.indexOf(" ", a); if (sp > 0 && sp < s) a = sp + 1; }
  if (b < t.length) { const sp = t.lastIndexOf(" ", b); if (sp > e) b = sp; }
  return { pre: t.slice(a, s), hit: t.slice(s, e), post: t.slice(e, b), cutL: a > 0, cutR: b < t.length };
}

/** The matches grouped by line, the lines by group, in the list's order → [{ file, lines: [{ id, ri, at, first, n }] , n }]
 *  (`at` = the index of the line's first match in `matches`, `first` = that match, `n` = how many). */
export function matchesByGroup(matches, rows) {
  const groups = [];
  let line = null;
  matches.forEach((m, at) => {
    if (line && line.id === m.id) { line.n++; return; }
    const file = rows[m.ri]?.f?.file ?? "";
    let g = groups[groups.length - 1];
    if (!g || g.file !== file) { g = { file, lines: [], n: 0 }; groups.push(g); }
    line = { id: m.id, ri: m.ri, at, first: m, n: 1 };
    g.lines.push(line);
  });
  for (const g of groups) g.n = g.lines.reduce((a, l) => a + l.n, 0);
  return groups;
}

/** The marks beside the list's scrollbar: the matches' rows as places from 0 to 1, at most `buckets` of them (a query
 *  that matches thousands of lines draws one mark a bucket) → [{ pos, at, cur }] — `at` = the first match there. */
export function tickMarks(matches, rowCount, cur = -1, buckets = 240) {
  const out = [], seen = new Map();
  if (!matches.length || !rowCount) return out;
  matches.forEach((m, at) => {
    const b = Math.min(buckets - 1, Math.floor((m.ri / rowCount) * buckets));
    const had = seen.get(b);
    if (had) { if (at === cur) had.cur = true; return; }
    const t = { pos: (m.ri + 0.5) / rowCount, at, cur: at === cur };
    seen.set(b, t); out.push(t);
  });
  return out;
}
