// Spelling (roadmap B2), the editor's side: one worker for the whole app session (the dictionary loads once), the
// flagged words cached per text, the extra words (built-in gaming words, every game's, this game's, the glossary's
// names) sent as one set. For the interface:
//   spell    — { state: idle | unsupported | missing | downloading | loading | ready | error, lang, info, pct, error }
//   spellGen — bumps when the extra words change: every line must be checked again.
import { writable, get } from "svelte/store";
import { getJson, postJson, pollJob } from "./api.js";
import { SLANG_UK, glossaryWords } from "./spellmodels.js";

export const spell = writable({ state: "idle" });
export const spellGen = writable(0);

const base = (lang) => String(lang || "").toLowerCase().split(/[-_]/)[0];
/** A target language with a dictionary (mirrors src/spell/dicts.mjs DICTS). */
export const spellSupported = (lang) => base(lang) === "uk";

let worker = null, seq = 0, loaded = null;     // loaded = the id of the dictionary in the worker
const waiting = new Map();
let cache = new Map();                          // text → flagged words (before a line's ignores)
let wordsKey = "";

function call(msg) {
  if (!worker) {
    worker = new Worker(new URL("./spell.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const p = waiting.get(data.id);
      if (!p) return;
      waiting.delete(data.id);
      if (data.error) p.reject(new Error(data.error)); else p.resolve(data);
    };
    worker.onerror = (e) => {
      const err = new Error(e.message || "the spelling worker failed");
      for (const p of waiting.values()) p.reject(err);
      waiting.clear(); worker?.terminate(); worker = null; loaded = null;
      spell.update((s) => ({ ...s, state: "error", error: err.message }));
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}

/** Get the speller for a target language ready — or say why it can't be (the state). */
export async function spellStart(lang) {
  let info;
  try { info = await getJson(`/api/spell/status?lang=${encodeURIComponent(lang)}`); }
  catch (e) { spell.set({ state: "error", lang, error: e.message }); return; }
  if (!info.supported) return spell.set({ state: "unsupported", lang });
  if (!info.ready) return spell.set({ state: "missing", lang, info });
  if (loaded === info.id) return spell.set({ state: "ready", lang, info });
  spell.set({ state: "loading", lang, info });
  try {
    const url = (part) => `${location.origin}/api/spell/dict?lang=${encodeURIComponent(lang)}&part=${part}&v=${encodeURIComponent(info.id)}`;
    await call({ type: "init", aff: url("aff"), dic: url("dic") });
    loaded = info.id; wordsKey = ""; cache = new Map();
    spell.set({ state: "ready", lang, info });
  } catch (e) { spell.set({ state: "error", lang, info, error: e.message }); }
}

/** Download the language's dictionary (a background job on the server), then get the speller ready. */
export async function spellDownload(lang, signal) {
  const info = get(spell).info;
  spell.set({ state: "downloading", lang, info, pct: 0 });
  try {
    await postJson("/api/spell/download", { lang });
    const s = await pollJob(`/api/spell/download-progress?lang=${encodeURIComponent(lang)}`,
      (j) => spell.update((x) => ({ ...x, pct: Math.min(100, Math.round((100 * (j.done || 0)) / (j.total || 1))) })),
      { signal, intervalMs: 300 });
    if (s.error) throw new Error(s.error);
  } catch (e) {
    if (e?.name !== "AbortError") spell.set({ state: "error", lang, info, error: e.message });
    return;
  }
  await spellStart(lang);
}

/** The extra words for the speller, as one set (a word that left the set needs a fresh speller — the worker knows). */
export async function spellWords(lang, { user = [], game = [], glossary = [] } = {}) {
  const list = [...(base(lang) === "uk" ? SLANG_UK : []), ...user, ...game, ...glossaryWords(glossary)];
  const key = JSON.stringify(list);
  if (key === wordsKey) return;
  await call({ type: "words", words: list });
  wordsKey = key; cache = new Map();
  spellGen.update((n) => n + 1);
}

/** The flagged words of each text: [[{ s, e, w, mixed? }]] — one list per text, [] for an empty one. */
export async function spellCheck(texts) {
  const c = cache, todo = [...new Set(texts.filter((t) => t && !c.has(t)))];
  for (let i = 0; i < todo.length; i += 2000) {             // a big group goes in slices: the worker stays responsive
    const part = todo.slice(i, i + 2000);
    const { results } = await call({ type: "check", texts: part });
    part.forEach((t, j) => c.set(t, results[j]));             // into the cache it was asked for: words may have changed
  }
  return texts.map((t) => (t && c.get(t)) || []);
}

export async function spellSuggest(word) { return (await call({ type: "suggest", word })).list; }
export async function spellKnown(words) { return (await call({ type: "known", words })).known; }

// The word lists on the server: { game: [{w, like?}], ignore: {"file|key": [w]}, user: [{w, like?}] }
const q = (appid, lang) => `appid=${encodeURIComponent(appid)}&lang=${encodeURIComponent(lang)}`;
export const spellLists = (appid, lang) => getJson(`/api/spell/words?${q(appid, lang)}`);
export const spellAddWord = (appid, lang, scope, w, like) => postJson("/api/spell/words", { appid, lang, scope, add: { w, like } });
export const spellRemoveWord = (appid, lang, scope, w) => postJson("/api/spell/words", { appid, lang, scope, remove: w });
export const spellIgnore = (appid, lang, file, key, word, on = true) => postJson("/api/spell/ignore", { appid, lang, file, key, word, on });
