// Spelling by WORDS for the editor's Checks tab (2026-12-12, the author's OK of the canvas "LocaForge — права панель
// редактора"): the game's flagged words grouped by a crude stem — пульсор, пульсора, пульсором are one group —, each
// group's lines and forms, and whether it is a form of a glossary term's translation. Display only: what is added to the
// dictionary is still a word and a model the person saw (SpellAddDialog, SpellTermsDialog). Pure, so Node tests it.

// Ukrainian case and number endings, the longest first; a stem keeps at least 3 letters
const ENDINGS = ["ами", "ями", "ові", "еві", "єві", "ого", "ому", "ах", "ях", "ам", "ям", "ом", "ем", "єм", "ою", "ею", "єю",
  "ів", "їв", "ей", "ий", "ій", "им", "их", "а", "я", "о", "е", "є", "и", "і", "ї", "у", "ю", "ь", "й"];

/** A word's grouping key: lower case, no apostrophes, one ending off (альтератаки, альтератакою → «альтератак»). */
export function stemOf(w) {
  const s = String(w || "").toLowerCase().replace(/['’ʼ`]/g, "");
  for (const end of ENDINGS) if (s.endsWith(end) && s.length - end.length >= 3) return s.slice(0, -end.length);
  return s;
}

const WORDS = /[\p{L}\p{M}'’ʼ-]+/gu;
/** The words of a glossary translation worth a dictionary entry: with Cyrillic, 3+ letters, not ALL-CAPS ≤ 4 (spelltext
 *  skips those). Each word: { w, g, inner } — w as the dictionary should hold it: a term's or an item's in lower case (a
 *  lower-case entry also accepts the capitalized form), a name's as written; `inner` = not the first word of a multi-word
 *  translation, where it may stand inflected («Перлина пульсора»). One word per stem — the shortest, a first word before
 *  an inner one: «пульсор» (Pulsor), not «пульсора» (Pulsor Pearl), which would be taught as a word of its own. */
export function glossaryTermWords(glossary) {
  const by = new Map();
  for (const g of glossary || []) {
    const name = ["character", "place", "faction"].includes(g.type);
    const words = (String(g.translation || "").match(WORDS) || []).map((raw) => raw.replace(/^[-'’ʼ]+|[-'’ʼ]+$/g, ""));
    words.forEach((t, i) => {
      if (!/\p{Script=Cyrillic}/u.test(t) || !/\p{L}{3}/u.test(t) || (t.length <= 4 && t === t.toUpperCase())) return;
      const w = name ? t : t.charAt(0).toLowerCase() + t.slice(1), inner = i > 0, k = stemOf(w), had = by.get(k);
      if (!had || (had.inner && !inner) || (had.inner === inner && w.length < had.w.length)) by.set(k, { w, g, inner });
    });
  }
  return [...by.values()];
}

/** stem → { w, g } for every glossary translation word (the first entry wins). */
export function glossStemMap(glossary) {
  const m = new Map();
  for (const x of glossaryTermWords(glossary)) { const k = stemOf(x.w); if (!m.has(k)) m.set(k, x); }
  return m;
}

/** A sound or an interjection, not a word to decline: БзЗз, Пф-ф, Аааа. */
export const soundLike = (w) => /(\p{L})\1\1/iu.test(w) || /\p{Ll}\p{Lu}/u.test(w) || /-(\p{L})\1*$/u.test(w);

/** An active participle in -учий / -ючий / -ачий / -ячий: often a calque (an AI-built glossary's «Розчавлюючий») —
 *  never taught to the dictionary without the person's tick. */
export const calqueLike = (w) => /(уч|юч|ач|яч)(ий|а|е|і|ого|ому|ій|их|им)$/u.test(String(w).toLowerCase());

/**
 * The flagged words of the whole game, grouped: [{ k, w, forms: [[form, n]], lines, gl, sound, mixed }], the most lines first.
 * `flagged` = the editor's spellShown (line id → [{ w, mixed }]); `stems` = glossStemMap(glossary). `w` = the glossary
 * word when the group is a term's forms, else its most frequent form.
 */
export function groupSpelling(flagged, stems) {
  const by = new Map();
  for (const errs of Object.values(flagged || {})) {
    const seen = new Set();
    for (const x of errs) {
      const k = (x.mixed ? "\u0001" : "") + stemOf(x.w);
      let grp = by.get(k);
      if (!grp) by.set(k, (grp = { k, forms: new Map(), lines: 0, gl: x.mixed ? null : stems?.get(k) || null, mixed: !!x.mixed }));
      grp.forms.set(x.w, (grp.forms.get(x.w) || 0) + 1);
      if (!seen.has(k)) { seen.add(k); grp.lines++; }
    }
  }
  return [...by.values()].map((g) => {
    const forms = [...g.forms].sort((a, b) => b[1] - a[1]);
    return { ...g, forms, w: g.gl?.w || forms[0][0], sound: !g.gl && !g.mixed && soundLike(forms[0][0]) };
  }).sort((a, b) => b.lines - a.lines || a.w.localeCompare(b.w));
}

/** Lines whose every flagged word is a form of a glossary term (what teaching the terms would clear). */
export function termOnlyLines(flagged, stems) {
  let n = 0;
  for (const errs of Object.values(flagged || {})) if (errs.length && errs.every((x) => !x.mixed && stems.has(stemOf(x.w)))) n++;
  return n;
}

/** Does a line's flagged word list hold a word of group `k` (the Checks tab's word filter)? */
export const hasStem = (errs, k) => (errs || []).some((x) => (x.mixed ? "\u0001" : "") + stemOf(x.w) === k);
