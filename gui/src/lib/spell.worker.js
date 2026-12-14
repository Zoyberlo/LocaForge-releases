// The spelling worker (roadmap B2): the speller (speller.js — Hunspell via hunspell-wasm, taken under its LGPL option —
// the GPL-compatible one of its three; MPL-1.1 isn't —, with the downloaded dictionary) off the interface thread. lib/spell.js talks to it: {id, type, …} in, {id, …} or {id, error} out.
//   init  {aff, dic}                   — the two files' URLs: fetch them, build the speller
//   words {words: [{w, like?, auto?}]} — the full set of extra words
//   check {texts}                      → {results: [[{s, e, w, mixed?}]]}
//   suggest {word}                     → {list}
//   known {words}                      → {known: [bool]}
import { createHunspellFromStrings } from "hunspell-wasm";
import { makeSpeller } from "./speller.js";

const sp = makeSpeller(createHunspellFromStrings);
const text = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`dictionary: HTTP ${r.status}`); return r.text(); };
const handlers = {
  async init({ aff, dic }) { const [a, d] = await Promise.all([text(aff), text(dic)]); await sp.init(a, d); return { ok: true }; },
  async words({ words }) { return { count: await sp.words(words) }; },
  check({ texts }) { return { results: sp.check(texts) }; },
  suggest({ word }) { return { list: sp.suggest(word) }; },
  known({ words }) { return { known: sp.known(words) }; },
};

// One message at a time: a rebuild awaits, and a check must not meet a disposed speller.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      if (data.type !== "init" && !sp.ready) throw new Error("the speller is not ready");
      self.postMessage({ id: data.id, ...(await handlers[data.type](data)) });
    } catch (e) {
      self.postMessage({ id: data.id, error: e?.message || String(e) });
    }
  });
};
