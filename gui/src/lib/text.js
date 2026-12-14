// Decide whether a source string has REAL translatable words, vs. a purely technical value that must be
// left as-is: placeholders ({Rep_DungeonName_HTE_Anc}), tags (<b>, <color=…>), printf (%s), floor/ID
// codes (B2F, 1F, HP), numbers, punctuation. Used to skip technical rows during AI translation so the
// model neither wastes time on them nor mangles them (e.g. turning "-" into "–").
//
// Words in ANY script (inventory 6a #2, 2026-12-04): a Japanese, Chinese, Korean, Greek, Arabic, Thai or Hebrew line
// had "no words" and was copied as its own translation. The word rule is src/qa/checks.mjs `hasWords`'s twin (that one
// also drops identifiers); keep the two the same — test/gui-fixes.test.mjs runs both over the same lines.
// The game's markup is the checks' own (`PLACEHOLDER`, `TAG` — relative, not "@core": Node's tests import this file):
// any {…} <…> […] span was cut before, so "[Not enough gold]", "a < b and c > d" or "{Hello World}" were technical here
// — copied as they are by auto-translate — and text for the checks, `untranslated` and the agent's (inventory 40).
import { PLACEHOLDER, TAG } from "../../../src/qa/checks.mjs";

const WORD = /\p{L}[\p{L}\p{M}]*/gu;   // a run of letters; a combining mark (Thai, Devanagari vowels) stays inside it
/** A real word: ≥ 2 lower-case letters, or ≥ 4 letters (B2F, HP, NTR, roman numerals are not) — or, in a script without
 *  case (Han, Kana, Hangul, Thai, Arabic, Hebrew…), ≥ 2 letters, or one Han / Hangul character (是, 否, 네 are words).
 *  Ā-ɏ: the old rule counted Latin Extended's capitals too — kept, so no line that was text becomes technical. */
export function realWord(w) {
  return (w.match(/[\p{Ll}Ā-ɏ]/gu) || []).length >= 2 || [...w.replace(/\p{M}/gu, "")].length >= 4
    || /\p{Lo}{2}/u.test(w.replace(/[\p{M}\p{Lm}]/gu, "")) || /[\p{Script=Han}\p{Script=Hangul}]/u.test(w);   // side by side (marks, ー aside — DEF-130): not an emoticon's ര…ര (DEF-127)
}

export function isTranslatable(s) {
  if (!s || !s.trim()) return false;
  const stripped = s
    .replace(PLACEHOLDER, " ")      // {Rep_…}, {0}, {PlayerName}, %s, %1$s, %NAME%, $name$
    .replace(TAG, " ")              // <b>, <color=…>, [b], [pause .5/], [E]
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, " ") // hex ids: Windblown's asset table holds 90243e385d660f14…, whose "ca"
                                                       // read as a word (a hex id has a digit; "defaced" stays text)
    .replace(/\\[a-z]/gi, " ")      // \n, \t
    .replace(/&[a-z]+;/gi, " ");    // &nbsp;
  return (stripped.match(WORD) || []).some(realWord);
}
