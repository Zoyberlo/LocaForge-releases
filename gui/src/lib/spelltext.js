// Spelling (roadmap B2), the text side: which words of a translation the spelling worker checks, and the Ukrainian
// typing slips it tries first when suggesting. Markup and placeholders are blanked out WITHOUT moving offsets, so a
// flagged word's [s, e) is its place in the line. Pure (no browser API): the worker, the editor and
// test/spelling.test.mjs share it.

const CYR = /\p{Script=Cyrillic}/u;
const LAT = /\p{Script=Latin}/u;
// Blanked spans: FORMAT (a tag, an entity, an escape — a boundary between words) or VALUE (a placeholder that stands
// for a word or a number — letters glued to it are a word's ending: "{item}ові").
const FORMAT = "\u0000", VALUE = "\u0001";
// A span with Cyrillic inside is text (ICU plural branches, «[Натисни E]»), so it stays.
const MASKS = [
  [/https?:\/\/\S+/g, FORMAT],                                   // links
  [/\\[nrt]/g, FORMAT],                                          // an escaped line break / tab ("\n" as two characters)
  [/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, FORMAT],                    // HTML entities
  [/<\/?[^<>\p{Script=Cyrillic}]*>/gu, FORMAT],                  // tags: <b>, </color>, <sprite=3>, <RichText.Bold>, </>
  [/\[[^[\]\p{Script=Cyrillic}]*\]/gu, FORMAT],                  // BBCode / Ren'Py / bracket tags: [b], [panel=2], [name]
  [/\{[^{}\p{Script=Cyrillic}]*\}/gu, VALUE],                    // placeholders: {0}, {0:N0}, {name}, {{player}}
  [/%[A-Za-z_]\w*%/g, VALUE],                                    // %NAME%
  [/%(?:\d+\$)?[-+#0]*\d*(?:\.\d+)?[a-zA-Z%]/g, VALUE],          // printf: %s %d %1$s %.2f %%
  [/\$[A-Za-z_]\w*\$?/g, VALUE],                                 // $NAME$, $var
];
// A word: letters (with combining marks — a stress mark), joined by apostrophes or hyphens.
// ʼ (U+02BC) is a modifier LETTER: only between letters, as an apostrophe — "ʼслово" was looked up with it (inventory 40)
const WORD = /(?:(?!ʼ)[\p{L}\p{M}])+(?:['’ʼ`-](?:(?!ʼ)[\p{L}\p{M}])+)*/gu;
const DIGIT = /\p{N}/u;

/** The text with markup and placeholders replaced by control characters of the same length (offsets stay). */
export function maskMarkup(text) {
  let s = String(text ?? "");
  for (const [re, fill] of MASKS) s = s.replace(re, (m) => fill.repeat(m.length));
  return s;
}

const glued = (c) => c === VALUE || DIGIT.test(c || "");
const allCaps = (w) => w === w.toUpperCase() && w !== w.toLowerCase();

/** The words of a translation to check: [{ s, e, w, mixed? }]. `mixed` = Cyrillic and Latin letters in one word (a
 *  Latin "i" or "o" typed into a Ukrainian word) — an error without asking the dictionary. Skipped: words without
 *  Cyrillic (names in Latin, codes), ALL-CAPS words of ≤ 4 letters (abbreviations: ХП, ОК), and fragments glued to a
 *  placeholder or a digit ("{item}ові", "3-го"). A hyphenated word with a Latin part ("Steam-версія") checks its
 *  Cyrillic parts one by one. */
export function spellTokens(text) {
  const m = maskMarkup(text), out = [];
  for (const x of m.matchAll(WORD)) {
    const word = x[0], s = x.index, e = s + word.length;
    if (!CYR.test(word)) continue;
    const before = m[s - 1], after = m[e];
    if (glued(before) || glued(after) || (before === "-" && glued(m[s - 2])) || (after === "-" && glued(m[e + 1]))) continue;
    if (!LAT.test(word)) {
      if (!(allCaps(word) && word.replace(/[^\p{L}]/gu, "").length <= 4)) out.push({ s, e, w: word });
      continue;
    }
    let at = s;
    for (const part of word.split("-")) {
      const ps = at, pe = at + part.length;
      at = pe + 1;
      if (!CYR.test(part)) continue;
      out.push(LAT.test(part) ? { s: ps, e: pe, w: part, mixed: true } : { s: ps, e: pe, w: part });
    }
  }
  return out;
}

// Ukrainian slips a dictionary's edit distance ranks low: a missing apostrophe (пять → п'ять), и/і and е/є swapped,
// Russian letters (ы э ъ ё).
const LABIAL = "бпвмфрБПВМФР", IOTATED = "яюєїЯЮЄЇ";
const SWAP = { "и": "і", "і": "и", "И": "І", "І": "И", "е": "є", "є": "е", "Е": "Є", "Є": "Е", "ы": "и", "Ы": "И", "э": "е", "Э": "Е" };

/** Candidate corrections of a word for the usual slips — the caller keeps those the dictionary knows. */
export function slipVariants(word) {
  const w = String(word), out = new Set();
  for (let i = 1; i < w.length; i++) {
    if (LABIAL.includes(w[i - 1]) && IOTATED.includes(w[i])) out.add(w.slice(0, i) + "'" + w.slice(i));
  }
  for (let i = 0; i < w.length; i++) if (SWAP[w[i]]) out.add(w.slice(0, i) + SWAP[w[i]] + w.slice(i + 1));
  out.add(w.replace(/[ъЪ]/g, "'").replace(/ё/g, "йо").replace(/Ё/g, "Йо"));   // Ъ too: ОБЪЄКТ (inventory 40)
  out.delete(w);
  return [...out];
}

/** A dictionary suggestion (the dictionary writes ') with the game's apostrophe: `want` = the typography policy's
 *  (’ ʼ or ' — src/qa/checks.mjs; the checks would flag any other); with no policy ("any" or none yet), the one the
 *  translator typed in the word, else the dictionary's. dict_uk reads ’ and ʼ as ' (ICONV), so the speller accepts it. */
export function withApostrophe(suggestion, original, want) {
  const a = want && want !== "any" ? want : /[’ʼ`]/.exec(original)?.[0];
  return a ? suggestion.replace(/['’ʼ`]/g, a) : suggestion;
}
