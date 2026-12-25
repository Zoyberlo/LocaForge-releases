// A game's markup must survive machine translation untouched: placeholders ({0}, {name}, %s, %d, %1$s, %NAME%, $X$),
// tags (<b>, </color>, <sprite=3>, <shout>, [b], [icon], [E], a story's pauses [.] [..] and the `[:` `]` around
// typed-then-erased text — the words between them are translated, Yarn Spinner's [thought/], Windblown's [pause .5/]) and escape sequences (\n,
// \t, \r, Yarn's \[ \] — two characters in the game's text). They are swapped for numbered marks before an engine sees a line and put back after. The patterns are
// the checks' own (../qa/checks.mjs), so what the checks call a tag is what a translation keeps. Why: in the beta run
// Google turned [icon] into [значок], <shout> into <крик> and %d into %д — 19 broken lines in four games.
import { PLACEHOLDER, TAG, gameTags } from "../qa/checks.mjs";

const ESCAPE = /\\[ntr]/;
export const MARKUP = new RegExp(`${PLACEHOLDER.source}|${TAG.source}|${ESCAPE.source}`, "g");
const withOwn = new WeakMap();
/** The same for a game with marks of its own (`policy.markup` — ../qa/checks.mjs `gameTags`); MARKUP without them. */
export function markupRe(markup) {
  const g = gameTags(markup);
  if (!g) return MARKUP;
  if (!withOwn.has(g)) withOwn.set(g, new RegExp(`${g.any.source}|${ESCAPE.source}`, "g"));
  return withOwn.get(g);
}

/** Texts for a translation engine with the game's OWN marks as `{g0}`, `{g1}`… — a placeholder every engine's mask (and a
 *  model's instructions) keeps, so no engine has to know the game → { texts, back(translations) → with the marks again }. */
export function guardMarks(texts, markup) {
  const g = gameTags(markup);
  if (!g) return { texts, back: (out) => out };
  const kept = texts.map(() => []);
  const hidden = texts.map((t, i) => String(t ?? "").replace(g.own, (m) => `{g${kept[i].push(m) - 1}}`));
  return { texts: hidden, back: (out) => (out || []).map((t, i) => (typeof t === "string" ? t.replace(/\{\s*g\s*(\d+)\s*\}/gi, (m, n) => kept[i]?.[n] ?? m) : t)) };
}

/** `text` with numbered marks in place of its markup → { text, marks: [the markup, in order] }. `mark(i)` writes one
 *  ({0} by default; DeepL gets XML tags). */
export function maskMarkup(text, mark = (i) => `{${i}}`) {
  const marks = [];
  const out = String(text ?? "").replace(MARKUP, (m) => { marks.push(m); return mark(marks.length - 1); });
  return { text: out, marks };
}

/** An engine's text with the markup back → { text, lost }: `lost` = how many marks the engine dropped or mangled (the
 *  line keeps what came back, and the checks flag it). `re` finds a mark, its number in group 1. */
export function unmaskMarkup(text, marks, re = /\{\s*(\d+)\s*\}/g) {
  const s = String(text ?? "");
  if (!marks?.length) return { text: s, lost: 0 };
  const seen = new Set();
  const out = s.replace(re, (m, n) => { const i = Number(n); if (i < marks.length) { seen.add(i); return marks[i]; } return m; });
  return { text: out, lost: marks.length - seen.size };
}

/** Where a line's first letter is, its markup aside (−1: none) — for keeping a capital the engine dropped. */
export function firstLetterAt(text) {
  const plain = String(text ?? "").replace(MARKUP, (m) => " ".repeat(m.length));
  return plain.search(/\p{L}/u);
}

// ── Showing the markup in the editor: the source with its marks as chips, the translation field tinted under them, the
// selected line's marks as insert buttons. The same MARKUP as the mask and the checks, so what is shown as a tag is what
// a machine translation keeps and what a check counts. ──
const WHOLE_PH = new RegExp(`^(?:${PLACEHOLDER.source})$`);

/** What a mark is: "ph" = a value the game fills in ({0}, %s, {name}), "esc" = an escape (\n, Yarn's \[ — two
 *  characters in the text), "tag" = formatting or a command (<b>, </>, [panel=4]). */
export const markKind = (m) => (/^\\[ntr[\]]$/.test(m) ? "esc" : WHOLE_PH.test(m) ? "ph" : "tag");

/** The marks in `text` → [{ s, e, m, mk }] (offsets, the mark, its kind), in order. `markup` = the game's own patterns. */
export function markupSpans(text, markup) {
  const s = String(text ?? ""), out = [];
  for (const x of s.matchAll(markupRe(markup))) if (x[0]) out.push({ s: x.index, e: x.index + x[0].length, m: x[0], mk: markKind(x[0]) });
  return out;
}

/** `text` cut at its marks → [{ t, mk? }] (`mk` on a mark). */
export function markupParts(text, markup) {
  const s = String(text ?? ""), parts = [];
  let at = 0;
  for (const x of markupSpans(s, markup)) {
    if (x.s > at) parts.push({ t: s.slice(at, x.s) });
    parts.push({ t: x.m, mk: x.mk });
    at = x.e;
  }
  if (at < s.length) parts.push({ t: s.slice(at) });
  return parts;
}

/** The source's marks, each once and in order, with how many times the source has it (`n`) and the translation (`have`)
 *  → [{ m, mk, n, have }]. `have < n` = missing (a paired tag like Moonlighter's [d]…[d] counts twice). */
export function marksTally(source, target, markup) {
  const count = (spans) => spans.reduce((c, x) => c.set(x.m, (c.get(x.m) || 0) + 1), new Map());
  const src = markupSpans(source, markup), inSrc = count(src), inTgt = count(markupSpans(target, markup));
  const seen = new Set(), out = [];
  for (const x of src) if (!seen.has(x.m)) { seen.add(x.m); out.push({ m: x.m, mk: x.mk, n: inSrc.get(x.m), have: inTgt.get(x.m) || 0 }); }
  return out;
}

/** A local model's answer without the quotes it wrapped the line in: only when ONE quote pair wraps all of it and the
 *  line it was given was not itself so wrapped. A quote at one end only belongs to the text ('"Hello," she said.',
 *  "'Tis") — stripping each end alone left dialogue with half a pair (DEF-208). */
export function unquoteReply(answer, given) {
  const a = String(answer ?? "").trim(), g = String(given ?? "").trim();
  const wrapped = (s) => s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0] && !s.slice(1, -1).includes(s[0]);
  return wrapped(a) && !wrapped(g) ? a.slice(1, -1).trim() : a;
}

/** The same markup pieces, each as many times (order aside)? */
export function sameMarkup(a, b) {
  const pieces = (s) => (String(s ?? "").match(MARKUP) || []).sort().join("\u0000");
  return pieces(a) === pieces(b);
}
