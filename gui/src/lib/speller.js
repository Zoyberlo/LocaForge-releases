// The speller behind the spelling worker (roadmap B2): Hunspell + the extra words + the text rules of spelltext.js. No
// worker API here, so test/spelling.test.mjs drives the same code in Node. `create(aff, dic)` → a Hunspell
// (hunspell-wasm's createHunspellFromStrings).
import { spellTokens, slipVariants } from "./spelltext.js";

export function makeSpeller(create) {
  let h = null, base = null;               // the Hunspell; the dictionary text (a word can't be taken out → rebuild)
  let added = new Map();                   // w → its `like` / auto mark, for every requested extra word

  const sig = (x) => `${x.like || ""}${x.auto ? "*" : ""}`;
  const put = ({ w, like }) => { if (like && h.testSpelling(like)) h.addWordWithAffix(w, like); else h.addWord(w); };

  return {
    get ready() { return !!h; },
    async init(aff, dic) {
      h?.dispose();
      h = await create(aff, dic);
      base = { aff, dic };
      added = new Map();
    },
    /** The full set of extra words: [{ w, like?, auto? }]. `like` = inflect like that dictionary word; `auto` = a
     *  glossary name, added only when the dictionary doesn't know it. A word that left the set → a fresh Hunspell. */
    async words(list) {
      const next = new Map(list.map((x) => [x.w, sig(x)]));
      if ([...added].some(([w, s]) => next.get(w) !== s)) {
        h.dispose();
        h = await create(base.aff, base.dic);
        added = new Map();
      }
      const fresh = list.filter((x) => !added.has(x.w));
      for (const x of fresh) if (!x.auto) put(x);                         // the translator's and built-in words first,
      for (const x of fresh) if (x.auto && !h.testSpelling(x.w)) put(x);  // then names the dictionary doesn't know
      for (const x of fresh) added.set(x.w, sig(x));
      return added.size;
    },
    /** The flagged words of each text: [[{ s, e, w, mixed? }]]. */
    check(texts) { return texts.map((t) => spellTokens(t).filter((x) => x.mixed || !h.testSpelling(x.w))); },
    /** Corrections, the usual Ukrainian slips first (a missing apostrophe, и/і, е/є), then Hunspell's own. */
    suggest(word) {
      const slips = slipVariants(word).filter((v) => h.testSpelling(v));
      return [...new Set([...slips, ...h.getSpellingSuggestions(word)])].slice(0, 7);
    },
    known(words) { return words.map((w) => h.testSpelling(w)); },
  };
}
