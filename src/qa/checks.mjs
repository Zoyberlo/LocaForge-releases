// Checks of a translation (roadmap B3) — rules first, AI later. Pure (no Node API): the server (/api/qa/summary, the
// warning before an install or a player package) and the editor (gui, through the @core alias) run the same rules.
//
// An issue: { kind, sev, ...details }. sev "error" = can break the game or lose text (placeholders, tags); "warn" = a
// likely slip. One issue per kind per line.

import { formIssues, addForms, formsIn } from "./plural.mjs";
import { russianismsIn, inCase } from "./russianisms.mjs";
import { hintsIn, suggestionWords } from "./ruhints.mjs";
import { isKeyName } from "./keynames.mjs";

/** Typography a translation follows; "any" = not checked. Ukrainian defaults (the author's call, 2026-10-08: ’). */
export const POLICY_UK = { apostrophe: "’", quotes: "«»", dash: "—" };
export const POLICY_ANY = { apostrophe: "any", quotes: "any", dash: "any" };
export const defaultPolicy = (lang) => (String(lang || "").toLowerCase().startsWith("uk") ? { ...POLICY_UK } : { ...POLICY_ANY });
export const POLICY_CHOICES = { apostrophe: ["’", "ʼ", "'", "any"], quotes: ["«»", "“”", "\"\"", "any"], dash: ["—", "–", "any"] };

/** Every kind, in the order the report lists them (errors first). */
export const KINDS = ["placeholders", "tags", "length", "newlines", "numbers", "plural", "untranslated", "russian", "russianism", "glossary",
  "consistency", "punct", "spaces", "doubled", "apostrophe", "quotes", "dash"];
export const SEVERITY = { placeholders: "error", tags: "error" };      // everything else is a warning

// {0} {name} {0:N0} {{player}} · printf %s %d %1$s %.2f · %NAME% · $NAME$ (not ICU branches — they hold spaces)
// A `%` right after a digit is a percent sign — `+10%Gold`, `25%EXP` read `%G`, `%E` as printf and the translation
// `+10% золота` was a placeholders ERROR (inventory 21, 2026-12-11).
export const PLACEHOLDER = /\{[^{}\s]*\}|(?<!\d)%(?:\d+\$)?[-+#0]*\d*(?:\.\d+)?[sdifuxXeEgGc@]|%[A-Za-z_]\w*%|\$[A-Za-z_]\w*\$/g;
// <b> </color> <sprite=3> <RichText.Bold> </> · [b] [/i] [color=red] [panel=2] [E] [shake rate=8 level=6] (bracket text
// with Cyrillic is text) · Until Then's ink lines: pauses [.] [..] [...], typing marks [+] [++], commands
// [$ play_sound Main], and the brackets of typed-then-erased text [:Oh shi] (nested [:it's [:fine]okay] too) — the words
// inside are shown, so they are text: only `[:` (with a `]` after it) and a `]` after a `[:` are marks. Narrow on
// purpose: in 28 extracted games (191 554 lines) no other game has any of these forms (decisions.md → "Until Then's").
// Yarn Spinner's lines (Dungeons of Hinterberg): self-closing markers [thought/] [silent/] (with a value, [mood=Sad/],
// they were tags already) and the escaped brackets \[ \] of text shown in brackets — "Muesli \[1 extra HP slot\]": the
// words between are text, the backslashes keep Yarn from reading a marker (decisions.md → "Yarn Spinner's lines").
// Self-closing markers with bare arguments since 2026-12-04 — Windblown's dialogue `[pause .5/]` `[pause 1/]`, Yarn's
// `[wave size=2 /]`: a name, then space-separated arguments of [\w.+=#%-], then `/]`. Words in brackets without the
// closing slash stay text ("[Topic about the Vortex]"), as does a slash between words ("[and/or]").
export const TAG = /<\/?[A-Za-z][^<>]*>|<\/>|\[\/?[A-Za-z_][\w.-]*(?:=[^\]\n]*)?(?: +[A-Za-z_][\w-]*=[^\]\s]*)*\/?\]|\[[A-Za-z_][\w.-]*(?: +[\w.+=#%-]+)+ *\/\]|\[\.+\]|\[\++\]|\[\$ [^\]\n]*\]|\[:(?=[^\]\n]*\])|(?<=\[:[^\n]*)\]|\\[[\]]/g;   // also masked before machine translation (../translate/mask.mjs)

// ── A game's own marks (`policy.markup`, from its description — src/described/, 2026-12-25) ──
// Pathway writes [0], [!0], [img:codex_bleed]: as TAG reads other games, "[0]" is text. So the game says it, and only its
// lines are read so. Patterns, not regexes (a description runs nothing): `*` = one or more characters that are neither a
// space nor a bracket; the rest as written; a mark's two ends are signs, never letters. "[*]" = every bracket is a mark.
const MARK_PATTERN = /^(?=[^\s\p{L}\p{N}*])\S{2,40}(?<=[^\s\p{L}\p{N}*])$/u;
/** Is `p` a pattern a description may give? */
export const isMarkPattern = (p) => typeof p === "string" && MARK_PATTERN.test(p) && !p.includes("**") && p.split("*").length <= 4;
const gameTagsCache = new Map();
/** The marks of a game with patterns of its own → { own: its patterns alone, tag: with TAG, any: with PLACEHOLDER too } (global
 *  regexes, one set per list), or null when it has none. */
export function gameTags(markup) {
  const list = Array.isArray(markup) ? markup.filter(isMarkPattern).slice(0, 20) : [];
  if (!list.length) return null;
  const key = list.join("\n");
  if (!gameTagsCache.has(key)) {
    const own = list.map((p) => p.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^\\s[\\]{}<>]+")).join("|");
    gameTagsCache.set(key, { own: new RegExp(own, "g"), tag: new RegExp(`${own}|${TAG.source}`, "g"), any: new RegExp(`${own}|${PLACEHOLDER.source}|${TAG.source}`, "g") });
  }
  return gameTagsCache.get(key);
}
/** The rules a game's lines are checked by: its saved policy, else the language's, with its own marks (`qa` = store.getQa). */
export const policyFor = (qa, lang) => ({ ...(qa?.policy || defaultPolicy(lang)), ...(qa?.markup?.length ? { markup: qa.markup } : {}) });
// The marks of the game whose line is being read. Everything here is synchronous, so the checks set them for the length
// of one call (`reading`) instead of passing them through twenty helpers.
let tagNow = TAG, anyNow = new RegExp(`${PLACEHOLDER.source}|${TAG.source}`, "g");
function reading(policy, fn) {
  const g = gameTags(policy?.markup);
  if (!g) return fn();
  const was = [tagNow, anyNow];
  [tagNow, anyNow] = [g.tag, g.any];
  try { return fn(); } finally { [tagNow, anyNow] = was; }
}

const CYR = /\p{Script=Cyrillic}/u;
const CYRILLIC_TARGETS = /^(uk|ru|be|bg|sr|mk)/;
// Letters Ukrainian doesn't have — a line sliding into Russian (a machine engine's, a model's, a tired translator's)
const NOT_UKRAINIAN = /[ыэъё]/giu;
/** A Ukrainian target: uk, uk-UA. */
export const isUkrainian = (lang) => /^uk(?![a-z])/i.test(String(lang || ""));   // `\b` missed uk_UA (`_` is a word character)

const list = (s, re) => String(s).match(re) || [];
/** Items of `a` not matched in `b`, multiplicity included. */
export function minus(a, b) {
  const left = new Map();
  for (const x of b) left.set(x, (left.get(x) || 0) + 1);
  const out = [];
  for (const x of a) { const n = left.get(x) || 0; if (n) left.set(x, n - 1); else out.push(x); }
  return out;
}
// text without markup: a neutral character in its place (not a space — «Привіт{0}!» has no space before "!")
const unmark = (s) => String(s).replace(PLACEHOLDER, "\u0001").replace(tagNow, "\u0001");
// A list's bullet: a hyphen or dash first on a line (a real line break or a written \n), a space after it — in a text
// with a list, a line ending in ":" and a bullet on the next. Without one, a line's first "- " is a dialogue's dash
// ("- Hi!" → «— Привіт!», "- Hi!\n- Hello!" too).
const BULLET = /(^|\n|\\n)([ \t]*)([-–—])(?=[ \t])/g;
const hasBullets = (s) => /:[ \t]*(\n|\\n)[ \t]*[-–—][ \t]/.test(String(s ?? ""));
// ── The text a reader sees, for the rules about words and marks (2026-12-04) ──
// A plural / gender construct's forms are text, each on its own; its syntax is not — "{self}|gender(", "one=", the commas
// between the forms (DRG RogueCore's official Ukrainian: 511 false "no space after a comma" from them). Outside the
// constructs, text = what lies between the game's markup and any {…} group (a Smart String's cond: / choose: / list:,
// any depth). `mapText` puts the text pieces through `fn` and the rest through `other`: the fixes keep the rest as it
// is, `plainText` makes it a neutral character (as `unmark` does).
const NEUTRAL = String.fromCharCode(1);
function mapText(t, fn, other = (m) => m) {
  const all = formsIn(t), top = all.filter((c) => !all.some((o) => o !== c && o.start <= c.start && c.end <= o.end));
  let out = "", at = 0;
  for (const c of top) {
    out += mapPlain(t.slice(at, c.start), fn, other);
    let pos = c.start;
    for (const [a, b] of c.parts) { out += other(t.slice(pos, a)) + mapText(t.slice(a, b), fn, other); pos = b; }
    out += other(t.slice(pos, c.end));
    at = c.end;
  }
  return out + mapPlain(t.slice(at), fn, other);
}
function mapPlain(t, fn, other) {
  const spans = [];
  for (let i = 0, depth = 0, from = 0; i < t.length; i++) {         // balanced {…} groups; a lone { or } is text
    if (t[i] === "{") { if (!depth++) from = i; } else if (t[i] === "}" && depth && !--depth) spans.push([from, i + 1]);
  }
  for (const m of t.matchAll(anyNow)) spans.push([m.index, m.index + m[0].length]);
  const merged = [];
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a < last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  let out = "", at = 0;
  for (const [a, b] of merged) { out += fn(t.slice(at, a)) + other(t.slice(a, b)); at = b; }
  return out + fn(t.slice(at));
}
// without a { there is no construct or group: the markup out is all (most lines — the whole-game pass stays fast)
const plainText = (s) => (String(s ?? "").includes("{") ? mapText(String(s), (x) => x, () => NEUTRAL) : unmark(s ?? ""));
/** `re` (global) replaced by `to` wherever its match lies wholly outside the game's markup (DEF-08, 2026-12-04): the
 *  apostrophe, dash and spaces checks read the line with each placeholder and tag a neutral character (`unmark`), so their
 *  Fix leaves exactly those alone — `<sprite name="a - b">`, `<link="п'ять">` stay as the game wrote them. The regex runs
 *  over the whole line, so a lookaround sees a tag's own character where the check sees the neutral one: both are \S,
 *  neither a letter. A match is the characters it changes, its context in lookarounds. */
function outsideMarkup(t, re, to) {
  const marks = [...t.matchAll(anyNow)].map((m) => [m.index, m.index + m[0].length]);
  let out = "", at = 0;
  for (const m of t.matchAll(re)) {
    const a = m.index, b = a + m[0].length;
    if (marks.some(([x, y]) => a < y && x < b)) continue;
    out += t.slice(at, a) + to;
    at = b;
  }
  return out + t.slice(at);
}

// Three slips a translator's eye skips (ULT's checks, 2026-12-04), each only when the source has none of its kind — a
// source's "No no no!" is meant, so is its "std::move". A mark glued to the next word: , ; : ! ? before a letter, and a full
// stop only between a small letter and a capital ("кінець.Початок") — "т.д.", "e.g.", "Т.Г. Шевченко", "save.dat" pass.
const NO_SPACE_AFTER = /[,;:!?](?=\p{L})|(?<=\p{Ll})\.(?=\p{Lu})/u;
// A space before a mark: French puts one before ; : ! ? — only a comma's or a full stop's is flagged there (inventory 16:
// «Bonjour !» was flagged and its Fix wrote «Bonjour!»). `g` for the Fix, which replaces them all.
const spaceBefore = (lang, g = "") => new RegExp(/^fr(?![a-z])/i.test(String(lang || "")) ? "(?<=\\S) (?=[,.](?:\\s|$))" : "(?<=\\S) (?=[,.;:!?](?:\\s|$))", g);
// The same word twice or more in a row on one line, case aside ("в в", "the The", "в в в"): no letter, digit, apostrophe
// or hyphen around it, so "так-так" is not one. Read on the reader's text (`plainText`) — "<b>в</b> в" is no repeat. A source's
// repeat counts with marks between too ("No, no, no!" → «Ні ні ні!» is the translator's call, not a slip).
const REPEAT_WORD = /(?<![\p{L}\p{N}'’ʼ-])(\p{L}+)(?:[ \t\u00A0]+\1)+(?![\p{L}\p{N}'’ʼ-])/giu;
const SOURCE_REPEAT = /(?<![\p{L}\p{N}'’ʼ-])(\p{L}+)(?:[\s\p{P}]+\1)+(?![\p{L}\p{N}'’ʼ-])/giu;
// A minor mark doubled: ",," ";;" "::" ("!!", "??" and "..." are meant; ".." has no one sure fix)
const DOUBLE_MARK = /([,;:])\1+/g;

// ── The placeholders and tags of a line, with the plural / gender forms apart (2026-12-04, Windblown) ──
// A construct's forms each repeat its markup, and a translation may rightly have more forms than its source (Ukrainian:
// three for English's two) — `{X:plural:{}</color> kill|{}</color> kills}` → three `{}`, three `</color>`. So inside
// the forms the markup is compared form by form: each translated form against the source form it is closest to; `{}`
// there is the number itself — text. Outside the forms every mark counts as a multiset, as ever. A Smart String
// construct counts as one placeholder of its own, `{arg:…}` (explicit or implicit alike): a translation that lost it
// lost the number. A construct only one side has is read as its first form.

/** A text cut at its outermost plural / gender constructs: { outside: the text, each construct as its token, cons:
 *  [{ key, forms: [cut] }] } (nested constructs are inside a form's own cut). */
function cutForms(text) {
  const s = String(text ?? ""), all = formsIn(s, { branches: true });
  if (!all.length) return { outside: s, cons: [] };
  const top = all.filter((c) => !all.some((o) => o !== c && o.start <= c.start && c.end <= o.end));
  let outside = "", at = 0;
  const cons = [];
  for (const c of top) {
    // Smart: the token `{arg:…}`; ICU: its `{N}` as written (the `|plural(…)` after it has the forms); a choose / cond
    // keeps its head (`{0:choose(1|2):…}` — another choice set or condition formatter is another placeholder)
    const head = c.kind === "branch" ? `${s.slice(c.start, c.parts[0]?.[0] ?? c.end - 1)}…}` : `{${c.arg}:…}`;
    outside += s.slice(at, c.start) + (c.syntax === "smart" ? head : s.slice(c.start, s.indexOf("}", c.start) + 1));
    at = c.end;
    cons.push({ key: `${c.kind}\u0000${c.syntax}\u0000${c.arg}`, forms: c.parts.map(([a, b]) => cutForms(s.slice(a, b))) });
  }
  return { outside: outside + s.slice(at), cons };
}
// the marks of a cut's own text; inside a form `{}` is text
const ownMarks = (c, re, inForm) => (inForm ? list(c.outside, re).filter((m) => m !== "{}") : list(c.outside, re));
// all the marks of a cut, each construct read as its first form
function flatMarks(c, re, inForm) {
  const out = ownMarks(c, re, inForm);
  for (const k of c.cons) if (k.forms.length) out.push(...flatMarks(k.forms[0], re, true));
  return out;
}
/** The marks (`re`) the translation's cut `b` lost and added against the source's `a` → { missing, extra }. */
function compareMarks(a, b, re, inForm = false) {
  const outA = ownMarks(a, re, inForm), outB = ownMarks(b, re, inForm), inner = { missing: [], extra: [] }, used = new Set();
  for (const ka of a.cons) {
    const j = b.cons.findIndex((kb, n) => !used.has(n) && kb.key === ka.key);
    if (j < 0) { if (ka.forms.length) outA.push(...flatMarks(ka.forms[0], re, true)); continue; }
    used.add(j);
    // a choose / cond's options stand in their order (option n against option n); a plural's forms don't — Ukrainian has
    // three for English's two —, so each translated form goes against its closest source form
    const inOrder = ka.key.startsWith("branch\u0000") && ka.forms.length === b.cons[j].forms.length;
    for (const [n, fb] of b.cons[j].forms.entries()) {
      let best = null;
      for (const fa of inOrder ? [ka.forms[n]] : ka.forms) {
        const r = compareMarks(fa, fb, re, true);
        if (!best || r.missing.length + r.extra.length < best.missing.length + best.extra.length) best = r;
      }
      if (best) { inner.missing.push(...best.missing); inner.extra.push(...best.extra); }
    }
  }
  b.cons.forEach((kb, n) => { if (!used.has(n) && kb.forms.length) outB.push(...flatMarks(kb.forms[0], re, true)); });
  return { missing: [...minus(outA, outB), ...inner.missing], extra: [...minus(outB, outA), ...inner.extra] };
}

/** The letters of `text` that Ukrainian doesn't have (ы э ъ ё, either case), outside the game's markup, each once. The
 *  `russian` check (a warning) and an agent's refusal (`../agent/lines.mjs`, `russian-letters`) both come from here. */
export const russianLetters = (text) => [...new Set(list(unmark(text ?? ""), NOT_UKRAINIAN))];
const normalize = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A glossary term as a whole word: no letter or digit right before or after it — but at an edge that is a letter of a
 *  caseless script (Japanese, Chinese, Korean…), whose words are not parted by spaces (勇者の剣を: a particle follows)
 *  and the term is matched as it stands (DEF-206). Shared with the AI review (`../translate/review.mjs`). */
export function termPattern(term) {
  const t = String(term ?? ""), caseless = /\p{Lo}/u;
  const before = caseless.test(t[0] || "") ? "" : "(?<![\\p{L}\\p{N}])";
  const after = caseless.test(t.at(-1) || "") ? "" : "(?![\\p{L}\\p{N}])";
  return new RegExp(before + reEsc(t) + after, "iu");
}
/** Long enough to be checked: 3 characters, or 2 of a caseless script — 미나, 勇者 are whole names (DEF-206). */
export const termLong = (term) => String(term ?? "").length >= (/^\p{Lo}+$/u.test(String(term ?? "")) ? 2 : 3);
const stem =(w) => (w.length > 5 ? w.slice(0, -2) : w.length > 3 ? w.slice(0, -1) : w);   // the crude root
// A word of the translation in another form (2026-12-12, Windblown: 165 glossary warnings, most of them the term in
// another case — небоплавець / небоплавцю, рідкість / рідкості, ривок / ривка, мушлі / мушель, коса / кіс): Ukrainian
// moves a vowel (і ↔ о / е) or drops one (е, о) near the stem's end, where the crude root ends too. So a line's word that
// starts like the term's word — і, о, е taken as one letter, any apostrophe as one — for all but its last 2 letters
// (a word of 4–6) or 4 (a longer one; at least 5) is the term. Tried only when the crude root isn't in the line.
const fold = (w) => w.replace(/['’ʼ`]/g, "’").replace(/[іое]/g, "о");
const wordsOf = (s) => String(s).toLowerCase().match(/\p{L}+(?:['’ʼ`]\p{L}+)*/gu) || [];
const nearNeed = (n) => (n <= 6 ? Math.max(3, n - 2) : Math.max(5, n - 4));
const prefixLen = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
/** The ways a translation is found in a line: `roots` (the crude roots, matched anywhere — "Суперальтератака" holds
 *  "альтератак") and `near` (its 4+ letter words, matched at a word's start by `nearNeed`). */
export function termRoots(tr) {
  const words = String(tr ?? "").toLowerCase().match(/\p{L}+/gu) || [];
  const long = words.filter((w) => w.length >= 4).map(stem);
  // a translation with no 4+ letter word (Орк, Меч, Бог) — its 3-letter words, each at a word's start: such a term was
  // never checked (inventory 21). A short word beside a long one ("Щит і меч" → щит, меч) is still left out, or "і"
  // would be found in any line.
  const roots = long.length ? long : words.filter((w) => w.length === 3).map((w) => new RegExp(`(?<!\\p{L})${w}`, "u"));
  const near = long.length ? wordsOf(tr).filter((w) => w.length >= 4).map((w) => ({ w: fold(w), need: nearNeed(w.length) })) : [];
  return { roots, near };
}
/** Whether a line (`text`) holds the translation `termRoots` gave; `words` = a holder for the line's folded words,
 *  made once per line by the first term that needs them. */
export function termIn({ roots, near }, text, words = {}) {
  const tl = String(text ?? "").toLowerCase();
  if (roots.some((r) => (typeof r === "string" ? tl.includes(r) : r.test(tl)))) return true;
  if (!near.length) return false;
  const tw = (words.list ||= wordsOf(tl).map(fold));
  return tw.some((x) => near.some((n) => x.length >= n.need && prefixLen(x, n.w) >= n.need));
}

/** The runs of letters `hasWords` reads: the markup, `\n`-like escapes, entities and identifiers (a letter run with `_`
 *  or a digit — Act1Start, Npc_gev_STN_00) taken out first. A line with runs but no real word holds only SHORT words —
 *  "No", "OK", "SIT", "ACT 1", "WE... ARE..." (DEF-248: the agent's `lines` offers them, marked `short`); a line with
 *  none ("...", "-", "<hpage>...", Act1Start) is technical: copied as it is (`apply --copy-technical`). */
export function letterRuns(s) {
  return unmark(s).replace(/\\[a-z]/gi, " ").replace(/&[a-z]+;/gi, " ").replace(/[\w]*(?:_|\d)[\w]*/g, " ")
    .match(/\p{L}[\p{L}\p{M}]*/gu) || [];
}
/** A real word in a source — not a placeholder, a number or an identifier (Npc_gev_STN_00_80000, B3F): as
 *  gui/src/lib/text.js isTranslatable, plus identifiers (Echoes copies 1 800 of them on purpose). Letters of ANY script
 *  (inventory 6a #2, 2026-12-04: a Japanese, Chinese, Korean, Greek… source had "no words" — its copy passed as a
 *  translation and the agent's batches skipped it): ≥ 2 lower-case letters, or ≥ 4 letters, or — a script without case
 *  (Han, Kana, Hangul, Thai, Arabic, Hebrew…) — ≥ 2 letters, or one Han / Hangul character (是, 네). Ā-ɏ: the old rule
 *  counted Latin Extended's capitals too — kept, so no line that was text becomes technical. text.js has the twin. */
export function hasWords(s) {
  return letterRuns(s).some((w) => (w.match(/[\p{Ll}Ā-ɏ]/gu) || []).length >= 2 || [...w.replace(/\p{M}/gu, "")].length >= 4
    || /\p{Lo}{2}/u.test(w.replace(/[\p{M}\p{Lm}]/gu, "")) || /[\p{Script=Han}\p{Script=Hangul}]/u.test(w));   // two caseless letters side by side (marks and ー-like modifier letters aside, DEF-130): not an emoticon's ര…ര (DEF-127)
}

// A Ukrainian abbreviation's own dot at the end — "%d міс.", "{0} хв.", "тис." — is not a sentence's end (DEF-129: Until
// Then's "%dmo" got a warning; Windblown's «(увімк./вимк.)», 2026-12-12); a short word's dot ("Пуск.") still is, and so are «див» / «см», words too (DEF-130).
const ABBR_DOT = /(?<!\p{L})(?:міс|хв|год|сек|тис|млн|млрд|шт|грн|стор|напр|рр?|ст|км|кг|мм|увімк|вимк|макс|мін)\.$/u;
const abbrDot = (s) => ABBR_DOT.test(String(s).replace(tagNow, "").replace(/[\s"'»”’)\]]+$/u, ""));

// the last sentence mark of a line, past closing quotes / brackets: "." "!" "?" "…" ":" ";" or ""
function endMark(s) {
  const t = String(s).replace(tagNow, "").replace(/[\s"'»”’)\]]+$/u, "");
  const quest = /([?!])(?:\.{2,3}|…)$/.exec(t);                   // Ukrainian «Що?..» «Стій!..» end with ? / ! (DEF-34)
  if (quest) return quest[1];
  if (/(\.\.\.|…|[—–])$/.test(t)) return "…";                    // cut-off speech: "your—" and "свій…" agree
  if (/[?][!]?$|[!][?]$/.test(t)) return "?";
  const c = t.slice(-1);
  return ".!:;".includes(c) && c ? c : "";
}

// The glossary's terms as ready regexes — built once per glossary, not once per line (6 466 lines × 38 terms took 200 ms).
// Kept with the terms it was built from and built again when one changed: the editor's Glossary tab edits a term IN
// PLACE (`bind:value`), the same array, and its old translation was checked until the editor was reopened.
const glossCache = new WeakMap();
function compiled(glossary) {
  if (!glossary?.length) return [];
  const had = glossCache.get(glossary);
  if (had && had.from.length === glossary.length && had.from.every(([g, term, tr], i) => glossary[i] === g && g.term === term && g.translation === tr)) return had.c;
  const c = [];
  for (const g of glossary) {
    const term = String(g.term || "").trim(), tr = String(g.translation || "").trim();
    const { roots, near } = termRoots(tr);
    if (termLong(term) && tr.length >= 3 && roots.length) c.push({ term, tr, roots, near, re: termPattern(term) });
  }
  glossCache.set(glossary, { from: glossary.map((g) => [g, g.term, g.translation]), c });
  return c;
}

// the markup blanked out to as many characters (a hit's offsets stay the line's)
const blankMarks = (x) => x.replace(PLACEHOLDER, (m) => "\u0001".repeat(m.length)).replace(tagNow, (m) => "\u0001".repeat(m.length));
// the glossary translations' words, lower case — per compiled glossary (rebuilt with it)
const glossWordCache = new WeakMap();
function glossWords(glossary) {
  const c = compiled(glossary);
  if (!c.length) return null;
  if (!glossWordCache.has(c)) glossWordCache.set(c, new Set(c.flatMap((g) => g.tr.toLowerCase().match(/[\p{L}'’ʼ-]+/gu) || [])));
  return glossWordCache.get(c);
}

// The person's list and the dictionaries' hints (./ruhints.mjs; docs/PLAN-RUSSIANISMS-2026-12.md, the second level).
// `opts.ruHints` = { table, on, add: Set, never: Set } of lemmas — src/qa/hintdata.mjs `hintOpts` on the server, the
// editor's own. A lemma on the list is a `russianism` in every game; its replacement is offered as a button only when
// the line has the lemma's own form (LanguageTool suggests lemmas: «наступний» for «слідуючого» would break the case).
const overlaps = (a, list) => list.some((b) => a.s < b.e && b.s < a.e);
function russianismsAt(bt, s, opts) {
  const skip = glossWords(opts.glossary), ru = russianismsIn(bt, s, skip), rh = opts.ruHints;
  if (!rh?.add?.size) return ru;
  for (const h of hintsIn(bt, rh.table, skip)) {
    if (!rh.add.has(h.lemma) || overlaps(h, ru)) continue;
    const to = h.word.toLowerCase().replace(/[’ʼ`]/g, "'") === h.lemma ? suggestionWords(h.sugg).map((x) => inCase(h.word, x)) : [];
    ru.push({ id: "list", word: h.word, s: h.s, e: h.e, lemma: h.lemma, sugg: h.sugg, to });
  }
  return ru.sort((a, b) => a.s - b.s);
}
/** The dictionaries' hints in one line — not issues: `checkProject` keeps them apart (`hints`), the Problems count and
 *  the warning before an install never see them. Only with `ruHints.on`, a Ukrainian target; a lemma the person
 *  decided (on the list, or «not a Russianism» — `never`) and a word the short list or the glossary has are left out. */
export function ruHintsOf(source, target, opts = {}) { return reading(opts.policy, () => hintsOf(source, target, opts)); }
function hintsOf(source, target, opts) {
  const rh = opts.ruHints, t = String(target ?? "");
  if (!rh?.on || !isUkrainian(opts.lang) || !t.trim()) return [];
  const bt = blankMarks(t), skip = glossWords(opts.glossary), known = russianismsIn(bt, String(source ?? ""), skip);
  return hintsIn(bt, rh.table, skip).filter((h) => !rh.add.has(h.lemma) && !rh.never.has(h.lemma) && !overlaps(h, known));
}

/** A mark that stands for a word the game puts in as it is — always one form ({Rep_PartnerName_ASN} → «Асуна», Echoes of
 *  Aincrad): a language with cases may write the word itself in the form its sentence needs («запитай Асуну»), so losing
 *  such a mark is no error. Per game: `policy.wordMarks` = how those marks begin (["{Rep_"]); none by default. One the
 *  source doesn't have is still an error. */
export const isWordMark = (mark, policy) => (policy?.wordMarks || []).some((p) => mark.startsWith(p));
/** `policy.wordMarks` as given → the usable beginnings (a `{` and 2–40 letters, digits, `_`, `.`; at most 10). */
export const cleanWordMarks = (x) => [...new Set((Array.isArray(x) ? x : []).filter((p) => typeof p === "string" && /^\{[\w.]{2,40}$/.test(p)))].slice(0, 10);

/** An argument the game gives EVERY text, though the source uses it nowhere ({Gender}, the hero's, in Echoes of Aincrad: the
 *  French has `{Gender}|gender(attaqué,attaquée)` where the English has no mark): a translation may add it, but only with
 *  its forms — alone it would print its value. Per game: `policy.formMarks` (["{Gender}"]); none by default. */
export const isFormMark = (mark, policy, target) => (policy?.formMarks || []).includes(mark)
  && String(target).split(mark).slice(1).every((rest) => rest.startsWith("|gender("));
/** `policy.formMarks` as given → the usable ones (whole `{Name}` marks; at most 10). */
export const cleanFormMarks = (x) => [...new Set((Array.isArray(x) ? x : []).filter((p) => typeof p === "string" && /^\{\w{1,40}\}$/.test(p)))].slice(0, 10);

/** A word in square brackets that is TEXT, in a game whose brackets are never tags (DEF-270: "[Explorer]" signs a quest in Echoes
 *  of Aincrad, whose real tags are `<…>`). It looks like `[player]` of another game, so the game says it: `policy.bracketText:
 *  true`; off by default. One bare word only: `[/b]`, `[color=red]`, `[wave a=1]` stay tags. */
export const isBracketText = (mark, policy) => policy?.bracketText === true && /^\[[A-Za-z_][\w.-]*\]$/.test(mark);

/** The issues of one line. `opts`: { lang, max, policy, glossary, blank, ruHints }. An empty translation has none — but one left
 *  blank on purpose (`blank`: the store's mark) answers for the game's markup: a source placeholder or tag it drops is
 *  the `placeholders` / `tags` error (the game may need it); nothing else is checked in it (no `untranslated`, no end
 *  mark, no spaces — an empty line is meant to say nothing). */
export function checkLine(source, target, opts = {}) { return reading(opts.policy, () => lineIssues(source, target, opts)); }
function lineIssues(source, target, opts) {
  const s = String(source ?? ""), t = String(target ?? "");
  if (!t.trim() && !opts.blank) return [];
  const out = [];
  const add = (kind, extra) => out.push({ kind, sev: SEVERITY[kind] || "warn", ...extra });
  const policy = opts.policy || defaultPolicy(opts.lang);

  const cs = cutForms(s), ct = cutForms(t);                        // the forms of plurals apart (above)
  for (const [kind, re] of [["placeholders", PLACEHOLDER], ["tags", tagNow]]) {
    const { missing: lost, extra: added } = compareMarks(cs, ct, re);
    const extra = added.filter((m) => !isFormMark(m, policy, t) && !isBracketText(m, policy));
    const missing = t.trim() ? lost.filter((m) => !isWordMark(m, policy) && !isBracketText(m, policy)) : lost;   // a blank line wrote no word instead
    if (missing.length || extra.length) add(kind, { missing, extra });
  }
  if (!t.trim()) return out;                                       // blank on purpose: the markup only
  if (opts.max && t.length > opts.max) add("length", { len: t.length, max: opts.max });
  const nl = (x) => list(x, /\r?\n/g).length + list(x, /\\n/g).length;
  if (nl(s) !== nl(t)) add("newlines", { src: nl(s), tgt: nl(t) });
  const runs = (x) => list(unmark(x), /\d+(?:[.,\s]\d+)*/g);         // \s: also U+00A0 / U+202F (1 000)
  const digits = (x) => runs(x).map((n) => n.replace(/\D/g, ""));
  const parts = (x) => runs(x).flatMap((n) => n.split(/\D+/));
  // "Choose 1,2 or 3" → «1, 2 або 3»: a list one side writes without spaces is the other's single numbers (DEF-49)
  let lost = minus(digits(s), digits(t));
  if (lost.length && !minus(parts(s), parts(t)).length) lost = [];
  if (lost.length) add("numbers", { missing: lost });
  const forms = formIssues(s, t, opts.lang);                       // roadmap B6: plural / gender forms (./plural.mjs)
  if (forms.length) add("plural", { forms });

  const same = normalize(s) === normalize(t);
  // the reader's text (plainText): a Smart String's syntax — {Comp.HasDifficulty: …|} — is no word of the line; its forms' words are (2026-12-12, Windblown)
  const latinOnly = CYRILLIC_TARGETS.test(opts.lang || "") && !CYR.test(t) && list(plainText(t), /[A-Za-z]{3,}/g).filter((w) => !/^[A-Z0-9]+$/.test(w)).length >= 2;
  if (hasWords(plainText(s)) && (same || latinOnly) && !isKeyName(s)) add("untranslated", { same });
  if (isUkrainian(opts.lang)) {                                     // the author's word, 2026-11-28: a warning, as every kind
    const found = russianLetters(t);
    if (found.length) add("russian", { found });
    // the short list (./russianisms.mjs, 2026-12-14): offsets into the line as typed — its markup blanked to as many
    // characters —, never a glossary translation's word; and the person's own list (`ruHints.add`, ./ruhints.mjs)
    const ru = russianismsAt(blankMarks(t), s, opts);
    if (ru.length) add("russianism", { found: ru });
  }

  const gloss = compiled(opts.glossary);
  if (gloss.length) {
    // the term in the source's TEXT, not in its markup: {Asset.Rarity}, <tooltip_auto=alterattack> (the game puts the
    // term's own translation there) are no use of it (2026-12-12, Windblown)
    const words = {}, terms = [], ps = gloss.some((g) => g.re.test(s)) ? plainText(s) : "";
    for (const g of gloss) if (ps && g.re.test(ps) && !termIn(g, t, words)) terms.push({ term: g.term, translation: g.tr });
    if (terms.length) add("glossary", { terms });
  }

  // a bracket word that is text ends the line with its `]` on both sides: [Explorer] / [Дослідник] (the space = no tag for TAG)
  const said = (x) => (policy.bracketText === true ? x.replace(/\[([A-Za-z_][\w.-]*)\]/g, "[$1 ]") : x);
  const em = endMark(said(s)), et = endMark(said(t));
  if (em !== et && !(em === "." && et === "…") && !(em === "…" && et === ".") && !(em === "" && abbrDot(t))) add("punct", { src: em, tgt: et });
  const spaces = [], pt = plainText(t);                            // the reader's text: forms apart, no markup
  const ut = unmark(t), us = unmark(s);                            // spaces inside a tag are the game's (DEF-08)
  if (/^\s/.test(s) !== /^\s/.test(t)) spaces.push("start");
  if (/\s$/.test(s) !== /\s$/.test(t)) spaces.push("end");
  if (/\S {2,}\S/.test(ut) && !/\S {2,}\S/.test(us)) spaces.push("double");
  const before = spaceBefore(opts.lang);
  if (before.test(ut) && !before.test(us)) spaces.push("beforePunct");
  let ps;                                                          // the source's, read only when the translation needs it
  const src = () => (ps ??= plainText(s));
  if (NO_SPACE_AFTER.test(pt) && !NO_SPACE_AFTER.test(src())) spaces.push("afterPunct");
  if (spaces.length) add("spaces", { what: spaces });
  let words = list(pt, REPEAT_WORD), marks = list(pt, DOUBLE_MARK);
  if (words.length && list(src(), SOURCE_REPEAT).length) words = [];
  if (marks.length && list(src(), DOUBLE_MARK).length) marks = [];
  if (words.length || marks.length) add("doubled", { words: [...new Set(words.map((m) => m.split(/[ \t\u00A0]+/)[0]))], marks });

  const text = ut;
  if (!CYR.test(text)) return out;                               // typography is for the language's text, not «- - -»
  if (policy.apostrophe !== "any") {
    // ‘ ´ ′ too: typed for an apostrophe (м‘яч, п´ять), never one (inventory 21)
    const found = [...new Set(list(text, /(?<=\p{Script=Cyrillic})['’ʼ`‘´′](?=\p{Script=Cyrillic})/gu))].filter((c) => c !== policy.apostrophe);
    if (found.length) add("apostrophe", { found, want: policy.apostrophe });
  }
  if (policy.quotes !== "any") {
    // «» allows the nested „…“ (its closing mark is “)
    const wrong = { "«»": text.includes("„") ? /["”]/ : /["“”]/, "“”": /["«»]/, "\"\"": /[«»“”]/ }[policy.quotes];
    if (wrong && wrong.test(dropInches(text))) add("quotes", { want: policy.quotes });
  }
  if (policy.dash !== "any") {
    // not between two numbers: "5 - 3" is a minus, not a dash (inventory 16); nor a list's bullet where the source has
    // bullets too ("Enemy modifiers:\n- Speed increased" — 2026-12-12, Windblown)
    const bad = policy.dash === "—" ? /(^|\s)(?<!\d\s)[-–](?=\s)|(^|\s)[-–](?=\s(?!\d))/m : /(^|\s)(?<!\d\s)[-—](?=\s)|(^|\s)[-—](?=\s(?!\d))/m;
    if (bad.test(hasBullets(s) ? text.replace(BULLET, "$1$2•") : text)) add("dash", { want: policy.dash });
  }
  return out;
}

/** Every line of a project: { issues: Map("file\0key" → issues), counts: { kind → lines }, errorLines, warnLines,
 *  hints: Map("file\0key" → the dictionaries' hints, `ruHintsOf`) } — the hints only with `opts.ruHints.on`.
 *  `files` = buildView's [{ file, entries: [{ key, source, target, max?, skip?, blank? }] }]; `opts.ignore` = { "file|key":
 *  [kind] } — what the translator dismissed in a line. Adds "consistency": the same source translated in different
 *  ways (every such line gets it). */
export function checkProject(files, opts = {}) { return reading(opts.policy, () => projectIssues(files, opts)); }
function projectIssues(files, opts) {
  const issues = new Map(), bySource = new Map(), ignore = opts.ignore || {}, hints = new Map();
  const put = (id, i) => (issues.get(id) || issues.set(id, []).get(id)).push(i);
  for (const f of files || []) for (const e of f.entries || []) {
    const blank = !!e.blank && !e.target;                          // left blank on purpose: its markup only, no consistency
    if (e.skip || (!e.target && !blank)) continue;
    const id = `${f.file}\u0000${e.key}`, off = ignore[`${f.file}|${e.key}`] || [];
    for (const i of checkLine(e.source, e.target, { ...opts, max: e.max, blank })) if (!off.includes(i.kind)) put(id, i);
    if (blank) continue;
    if (opts.ruHints?.on) { const h = ruHintsOf(e.source, e.target, opts); if (h.length) hints.set(id, h); }
    const k = normalize(e.source);
    if (k && hasWords(e.source) && !off.includes("consistency")) (bySource.get(k) || bySource.set(k, []).get(k)).push({ id, t: normalize(e.target) });
  }
  for (const lines of bySource.values()) {
    const variants = new Set(lines.map((x) => x.t));
    if (variants.size > 1) for (const x of lines) put(x.id, { kind: "consistency", sev: "warn", variants: variants.size });
  }
  const counts = {};
  let errorLines = 0, warnLines = 0;
  for (const found of issues.values()) {
    for (const i of found) counts[i.kind] = (counts[i.kind] || 0) + 1;
    if (found.some((i) => i.sev === "error")) errorLines++; else warnLines++;
  }
  return { issues, counts, errorLines, warnLines, hints };
}

/** The mechanical fix of an issue, or null when a person has to decide (placeholders, numbers, wording). */
export function fixLine(kind, source, target, policy, lang = "uk") { return reading(policy, () => fixed(kind, source, target, policy, lang)); }
function fixed(kind, source, target, policy, lang) {
  let t = String(target ?? "");
  const s = String(source ?? "");
  if (kind === "plural") return addForms(t, lang);                 // the missing categories, filled from "other"
  // apostrophe, dash and spaces: never inside a placeholder or a tag (`outsideMarkup`, as their checks read the line)
  if (kind === "apostrophe" && policy?.apostrophe && policy.apostrophe !== "any") {
    return outsideMarkup(t, /(?<=\p{Script=Cyrillic})['’ʼ`‘´′](?=\p{Script=Cyrillic})/gu, policy.apostrophe);
  }
  if (kind === "dash" && policy?.dash && policy.dash !== "any") {
    const kept = [], bullets = hasBullets(s);                       // a list's bullets stay as the source has them
    const put = outsideMarkup(bullets ? t.replace(BULLET, (m, a, b, c) => (kept.push(c), a + b + "\u0002")) : t, /(?<=^|\s)(?<!\d\s)[-–—](?=\s)|(?<=^|\s)[-–—](?=\s(?!\d))/gm, policy.dash);
    return bullets ? put.replace(/\u0002/g, () => kept.shift()) : put;
  }
  if (kind === "quotes" && (policy?.quotes === "«»" || policy?.quotes === "“”")) return fixQuotes(t, policy.quotes);
  if (kind === "spaces") {
    // the glued mark first: the space it adds turns «Привіт ,ти» into «Привіт , ти», whose space before the mark goes next
    if (!NO_SPACE_AFTER.test(plainText(s))) {                         // as the check: only when the source glues none
      t = mapText(t, (x) => x.replace(/([,;:!?])(?=\p{L})/gu, "$1 ").replace(/(?<=\p{Ll})\.(?=\p{Lu})/gu, ". "));
    }
    t = outsideMarkup(outsideMarkup(t, /(?<=\S) {2,}(?=\S)/g, " "), spaceBefore(lang, "g"), "");
    const lead = /^\s*/.exec(s)[0], trail = /\s*$/.exec(s)[0];
    return lead + t.trim() + trail;
  }
  if (kind === "doubled") {                                        // the first of the two words kept, a doubled mark once
    const ps = plainText(s), words = !list(ps, SOURCE_REPEAT).length, marks = !list(ps, DOUBLE_MARK).length;
    return mapText(t, (x) => {
      if (words) x = x.replace(REPEAT_WORD, "$1");
      return marks ? x.replace(DOUBLE_MARK, "$1") : x;
    });
  }
  return null;
}

/** A line's quotes in the policy's design, by nesting — what the check accepts: «» outside and „“ inside (the Ukrainian
 *  norm; «» allows the nested „…“) or “” at every level. Which way a mark faces: « „ open and » closes; “ closes a „
 *  (else it opens, as in English); “ ” " otherwise go by their neighbours — text after and none before = opening, text
 *  before and none after = closing (a placeholder is text, a tag is looked past); a " that still can't tell closes a "
 *  opened before it, else opens. Marks inside the game's markup (<color="red">) are markup: left as they are. */
// A straight " right after a digit while no straight quote is open is an inch mark (`5" дюймів`), not a quote: the
// Fix made it a closing », and the check asked for it (inventory 21, 2026-12-11).
function dropInches(t) {
  let open = false, out = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\"") { if (!open && /\p{N}/u.test(t[i - 1] || "")) continue; open = !open; }
    out += t[i];
  }
  return out;
}
function fixQuotes(t, quotes) {
  const [open, close] = quotes, [inOpen, inClose] = quotes === "«»" ? ["„", "“"] : [open, close];
  const kind = new Uint8Array(t.length);                           // 1 = inside a tag, 2 = inside a placeholder (not a tag's)
  for (const [re, k] of [[PLACEHOLDER, 2], [tagNow, 1]]) t.replace(re, (m, at) => { kind.fill(k, at, at + m.length); return m; });
  const near = (i, step) => {                                      // the neighbouring character: a tag looked past
    for (let j = i + step; j >= 0 && j < t.length; j += step) if (kind[j] !== 1) return kind[j] === 2 ? "\u0001" : t[j];
    return "";
  };
  const textBefore = (c) => /[\p{L}\p{N}\u0001.,;:!?…)\]}]/u.test(c), textAfter = (c) => /[\p{L}\p{N}\u0001([{]/u.test(c);
  const stack = [];
  let out = "";
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (kind[i] || !"\"«»„“”".includes(c)) { out += c; continue; }
    if (c === "\"" && !stack.length && /\p{N}/u.test(t[i - 1] || "")) { out += c; continue; }   // an inch mark (`dropInches`)
    const before = textBefore(near(i, -1)), after = textAfter(near(i, 1));
    let opens;
    if (c === "«" || c === "„") opens = true;
    else if (c === "»") opens = false;
    else if (c === "“" && stack.at(-1) === "„") opens = false;
    else if (after !== before) opens = after;
    else opens = c === "“" ? true : c === "”" ? false : stack.at(-1) !== "\"";
    if (opens) stack.push(c); else stack.pop();
    const inner = stack.length > (opens ? 1 : 0);
    out += opens ? (inner ? inOpen : open) : (inner ? inClose : close);
  }
  return out;
}
