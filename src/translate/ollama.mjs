// Local AI translation via Ollama (offline, no API key). http://localhost:11434 by default — an optional,
// offline alternative to the free Google gtx translator. HOST + lname are shared with the sibling modules
// review.mjs (QA over existing translations) and genderfix.mjs (gender-agreement post-fix).
import { glossaryForText, glossaryPromptBlock, contextPromptBlock } from "./glossary.mjs";
import { HOST } from "./ollama-host.mjs";
import { unquoteReply } from "./mask.mjs";
export { HOST };   // re-exported so review.mjs / genderfix.mjs keep importing it from here

const NAME = {
  uk: "Ukrainian", en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian",
  pt: "Portuguese", "pt-BR": "Brazilian Portuguese", pl: "Polish", cs: "Czech", ja: "Japanese",
  ko: "Korean", "zh-Hans": "Simplified Chinese", "zh-Hant": "Traditional Chinese", "es-419": "Latin American Spanish", ru: "Russian",
};
export const lname = (c) => NAME[c] || NAME[String(c || "").slice(0, 2)] || c;

const TAGS_TIMEOUT = 4000;                                                             // model list — fast/local
const TRANSLATE_TIMEOUT = Number(process.env.LOCAFORGE_OLLAMA_TIMEOUT) || 120000;      // per-line generate (CPU can be slow)

/** List installed Ollama models (empty if Ollama isn't running). */
export async function ollamaModels() {
  const r = await fetch(`${HOST}/api/tags`, { signal: AbortSignal.timeout(TAGS_TIMEOUT) });
  if (!r.ok) throw new Error("ollama HTTP " + r.status);
  const d = await r.json();
  return (d.models || []).map((m) => m.name);
}

// A reply that carries the rules' own examples is the prompt translated, not the line.
const RULES_ECHO = /<(?:color|sprite)=…>/;

/** Translate one string with a local model. Keeps placeholders/tags; returns translation only.
 *  Pass opts.glossary (from glossary.mjs) → relevant terms are injected so gender/consistency are correct;
 *  opts.context (the line's context from the game, roadmap B1) → who speaks to whom, the note, the limit.
 *  The line comes after a "Text to translate:" label: without it a small model often translated the INSTRUCTIONS
 *  instead of a short line (decisions.md → "A local model is told where the line starts"). A reply that still echoes
 *  them is retried once, then fails — never saved as a translation. */
export async function ollamaTranslate(text, from, to, model, opts = {}) {
  if (!text || !text.trim()) return text || "";
  if (!model) throw new Error("no Ollama model selected");
  const gloss = (opts.glossary ? glossaryPromptBlock(glossaryForText(opts.glossary, text)) : "") + contextPromptBlock(opts.context);
  const prompt =
    `Translate this video-game text from ${lname(from)} to ${lname(to)}.\n` +
    `Rules: natural game localization; KEEP placeholders ({0}, %s, \\n) and rich-text tags ` +
    `(<b>…</b>, <color=…>, <sprite=…>) EXACTLY as-is; do not add quotes, notes, or romanization — ` +
    `output ONLY the translated text.\n\n${gloss}Text to translate:\n${text}`;
  let empty = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(`${HOST}/api/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: attempt ? 0 : 0.2 } }),
      signal: AbortSignal.timeout(TRANSLATE_TIMEOUT),
    });
    if (!r.ok) throw new Error("ollama HTTP " + r.status);
    const out = unquoteReply((await r.json()).response, text);          // only a pair wrapping all of it (DEF-208)
    // an empty answer is no translation: it was written as one (inventory 37)
    if (!String(out ?? "").trim()) { empty = true; continue; }
    if (!RULES_ECHO.test(out) || RULES_ECHO.test(text)) return out;
  }
  throw new Error(empty ? "the local model gave an empty answer" : "the local model translated its instructions instead of the line");
}

/** Translate many strings (low concurrency — it's a local model). Failed items → null. */
export async function ollamaMany(texts, from, to, model, concurrency = 2, opts = {}) {
  const out = new Array(texts.length); let i = 0;
  async function worker() {
    while (i < texts.length) {
      const idx = i++;
      try { out[idx] = await ollamaTranslate(texts[idx], from, to, model, { ...opts, context: opts.contexts?.[idx] }); } catch { out[idx] = null; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, texts.length || 1) }, worker));
  return out;
}
