// The Russianism check's SECOND level: the dictionaries' hints (docs/PLAN-RUSSIANISMS-2026-12.md; the author, 2026-12-14:
// «Так, будуй» to a level that is off by default and grows the person's own list). The table (data/ru-hints-uk.tsv.gz,
// scripts/dev/ru-hints.py) holds every word form whose EVERY reading LanguageTool's replace lists or VESUM's :bad frown
// on — so the homonyms the measurement showed («Вона», «Хай», «їх», «Схоже») are not in it. A hint is no error: the
// dictionaries are stricter than use (доставка, щупальце, поломка — СУМ-11 gives «поломка» unlabelled). The person
// decides each lemma once: «a Russianism» puts it on their list (then the `russianism` kind flags it in every game),
// «not one» hides it for good. Pure: the server reads the file (./hintdata.mjs), the editor fetches it.

const APOS = /[’ʼ`]/g;
const WORD = /[\p{L}'’ʼ`]+(?:-[\p{L}'’ʼ`]+)*/gu;

/** The table's text → { lemmas: [{lemma, src, sugg}], forms: Map(form → [lemma index]) }. `src` = h (LanguageTool's
 *  replace.txt), s (replace_soft.txt), b (VESUM :bad) — any of them; `sugg` = LanguageTool's suggestions as written. */
export function parseHints(text) {
  const lemmas = [], forms = new Map();
  for (const ln of String(text ?? "").split("\n")) {
    if (!ln || ln[0] === "#") continue;
    const p = ln.split("\t");
    if (p[0] === "L") lemmas[+p[1]] = { lemma: p[2], src: p[3] || "", sugg: p[4] || "" };
    else if (p.length >= 2) forms.set(p[0], p[1].split(",").map(Number));
  }
  return { lemmas, forms };
}

/** LanguageTool's suggestions as single words to offer (at most 3): "наступний|черговий|дальший; такий" → наступний,
 *  черговий, дальший. A suggestion of several words or with a note in brackets is shown, never offered. */
export function suggestionWords(sugg) {
  return String(sugg ?? "").split(/[|;]/).map((x) => x.trim()).filter((x) => /^[\p{L}'’ʼ-]+$/u.test(x)).slice(0, 3);
}

/** The hints in a translation: [{word, s, e, lemma, src, sugg}] — `text` keeps the line's offsets (the markup blanked to
 *  as many characters); `skip` = lower-case words never hinted (the glossary's). A form of several lemmas gives the
 *  first. */
export function hintsIn(text, table, skip = null) {
  const out = [], t = String(text ?? "");
  if (!table?.forms?.size) return out;
  for (const m of t.matchAll(WORD)) {
    const w = m[0].replace(APOS, "'").toLowerCase();
    const ids = table.forms.get(w);
    if (!ids || skip?.has(w)) continue;
    const l = table.lemmas[ids[0]];
    if (l) out.push({ word: m[0], s: m.index, e: m.index + m[0].length, lemma: l.lemma, src: l.src, sugg: l.sugg });
  }
  return out;
}
