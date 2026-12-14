// Pre-translation analysis. Uses an LLM — a local one (Ollama), or a cloud one with the user's key (Gemini, Claude, GPT,
// through the caller's `ask` — roadmap B8) — to extract a small NAMED-ENTITY glossary from the
// source text — PROPER NOUNS only: characters (with grammatical GENDER), factions, places. Its job is the
// ONE thing a plain machine translator (Google) can't do: know that "Asuna" is feminine so adjectives/verbs
// agree, and keep a name spelled the same everywhere. Generic item names, UI, mechanics and common words are
// deliberately NOT collected here — a general translator does those better and in context; stuffing them into
// the glossary just pins bad word-by-word translations. The glossary is cached, user-editable, and used two
// ways: injected into the offline LLM translator, and as a gender post-fix over Google translations.
import { HOST } from "./ollama-host.mjs";
import { isRussian, NO_RUSSIAN } from "./russian.mjs";

const KIND = { characters: "character", items: "item", places: "place", factions: "faction", terms: "term" };
const VALID_TYPES = new Set(["character", "item", "place", "faction", "term"]);
const GENDER_WORD = { m: "male", f: "female", n: "neuter / inanimate", "?": "" };
const LANG = { uk: "Ukrainian", en: "English", de: "German", fr: "French", es: "Spanish", "es-ES": "Spanish", "es-419": "Latin American Spanish", it: "Italian", pt: "Portuguese", "pt-BR": "Brazilian Portuguese", pl: "Polish", cs: "Czech", ja: "Japanese", ko: "Korean", ru: "Russian", "zh-Hans": "Simplified Chinese", "zh-Hant": "Traditional Chinese" };
const langName = (c) => LANG[c] || LANG[String(c || "").slice(0, 2)] || c;   // "uk" → "Ukrainian" so the model actually translates

// A source line worth analyzing: has real visible words, not just placeholders / codes / IDs.
// A word is the editor's (gui/src/lib/text.js realWord, the checks' hasWords — DEF-73): Unicode letters, so a Japanese,
// Chinese, Korean, Greek or Arabic source is text too; 2+ small letters, 4+ letters, or 2+ letters of a script without
// case (kana, Arabic, Thai…) side by side once marks and modifier letters like ー are set aside (DEF-127, DEF-130) or any
// Han / Hangul.
function hasRealText(s) {
  const raw = String(s || "").trim();
  if (/^\S*_\S*$/.test(raw)) return false;   // a bare snake_case identifier (Rep_AreaTitle_…, Sub_gev_…)
  const t = raw.replace(/\{[^}]*\}/g, " ").replace(/<[^>]*>/g, " ").replace(/%[0-9.$]*[sdfx@]/gi, " ").replace(/\\[a-z]/gi, " ");
  return (t.match(/\p{L}[\p{L}\p{M}]*/gu) || []).some((w) => (w.match(/[\p{Ll}Ā-ɏ]/gu) || []).length >= 2
    || [...w.replace(/\p{M}/gu, "")].length >= 4 || /\p{Lo}{2}/u.test(w.replace(/[\p{M}\p{Lm}]/gu, "")) || /[\p{Script=Han}\p{Script=Hangul}]/u.test(w));
}
// A candidate term worth keeping: not a placeholder / snake_case identifier / whole sentence / bare code.
function acceptTerm(t) {
  if (!t || t.length < 2 || t.length > 40) return false;
  if (/[{}<>%\\|]/.test(t)) return false;                 // placeholder / tag / format token
  if (/_/.test(t)) return false;                          // internal identifier (Rep_AreaTitle_…, Sub_gev_…)
  if (t.split(/\s+/).filter(Boolean).length > 6) return false; // a whole sentence, not a term
  // no real word (an all-caps code, digits): two lower-case letters of any script, or a letter of one without case —
  // Japanese, Chinese, Korean (DEF-204: `[a-z]{2}` dropped every term of a non-Latin source)
  if (!/\p{Ll}{2}|\p{Lo}/u.test(t)) return false;
  return true;
}

function chunk(arr, size) { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; }

async function ollamaJson(model, prompt, timeoutMs = 120000) {
  const r = await fetch(`${HOST}/api/generate`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, stream: false, format: "json", options: { temperature: 0 } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error("ollama HTTP " + r.status);
  return String((await r.json()).response || "");
}

function analysisPrompt(texts, kinds, toLang) {
  const L = langName(toLang);
  return (
    `You are building a bilingual TERMINOLOGY glossary for a video game. Target language: ${L}.\n` +
    `From the numbered source lines, extract recurring, important terms of these kinds: ${kinds.join(", ")} — ` +
    `proper nouns (character/place/faction names) AND key game terminology (items, mechanics, stats, skills, status effects) ` +
    `that must be translated CONSISTENTLY everywhere.\n` +
    `IGNORE placeholders ({HeroName}, {Num}, %s), tags, and snake_case identifiers (Rep_AreaTitle_…). ` +
    `Extract only real visible words; never invent a term; do NOT return whole sentences as a term.\n` +
    `For each term give its ${L} translation in "translation" (translate INTO ${L}; for a short item/weapon name pick the sense ` +
    `that fits a game item, not a literal homonym — e.g. a "Foil" weapon is a fencing sword, not kitchen foil).\n` +
    `For CHARACTERS decide grammatical GENDER: "m" (male), "f" (female), "n" (creature/thing), or "?" — critical for gendered languages.\n` +
    `Be SELECTIVE: only terms that recur and matter for consistency. If unsure, skip it. The "term" MUST be copied verbatim from the source.\n` +
    `Return ONLY JSON: {"entries":[{"term":"<exact source spelling>","type":"character|item|place|faction|term","gender":"m|f|n|?","translation":"<in ${L}>","note":"<3-6 word description>"}]}.\n` +
    `Source lines:\n` +
    texts.map((t, i) => `${i + 1}. ${String(t).slice(0, 220)}`).join("\n")
  );
}

/** The answer's JSON Schema for a cloud model with structured outputs (every field required — OpenAI's strict mode). */
export const GLOSSARY_SCHEMA = {
  type: "object",
  properties: { entries: { type: "array", items: { type: "object", properties: {
    term: { type: "string" }, type: { type: "string", enum: [...VALID_TYPES] }, gender: { type: "string", enum: ["m", "f", "n", "?"] },
    translation: { type: "string" }, note: { type: "string" },
  }, required: ["term", "type", "gender", "translation", "note"], additionalProperties: false } } },
  required: ["entries"], additionalProperties: false,
};

/** Parse the model's JSON → array of raw entities (tolerant of wrapping/format drift). */
export function parseEntities(raw) {
  try {
    const o = typeof raw === "string" ? JSON.parse(raw) : raw;
    const arr = Array.isArray(o) ? o : (o.entries || o.glossary || o.terms || []);
    return Array.isArray(arr) ? arr.filter((e) => e && e.term) : [];
  } catch { return []; }
}

function mergeEntity(map, e) {
  const term = String(e.term || "").trim();
  if (!acceptTerm(term)) return;    // drop placeholders / IDs / sentences / bare codes the model may echo
  const key = term.toLowerCase();
  const gender = /^[mfn]$/i.test(e.gender) ? e.gender.toLowerCase() : "?";
  const type = VALID_TYPES.has(e.type) ? e.type : "term";
  const translation = String(e.translation || "").slice(0, 120);
  const note = String(e.note || "").slice(0, 90);
  const ex = map.get(key);
  if (!ex) { map.set(key, { term, type, gender, translation, note }); return; }
  if (ex.gender === "?" && gender !== "?") ex.gender = gender;      // fill in a concrete gender
  if (ex.type === "term" && type !== "term") ex.type = type;        // upgrade a plain term to a named kind
  if (!ex.translation && translation) ex.translation = translation;
  if (!ex.note && note) ex.note = note;
}

/**
 * Build a glossary from source strings via Ollama (`model`) or a cloud model (`ask(prompt, schema) → the answer's JSON
 * text`, ai.mjs — roadmap B8). Long-running → pass onProgress + an abort signal. A local model's failed chunk is
 * skipped; a cloud model failing three chunks in a row (the key, the credit) ends the build with its reason.
 * @returns {Promise<Array<{term,type,gender,note}>>}
 */
export async function buildGlossary(sourceTexts, { toLang = "uk", model, ask = null, want = ["characters", "items", "terms", "places", "factions"], chunkSize = 50, maxChunks = 0, onProgress, signal } = {}) {
  if (!model && !ask) throw new Error("no Ollama model selected — pick a local model");
  if (isRussian(toLang)) throw new Error(NO_RUSSIAN);              // the routes refuse it first (DEF-203)
  const texts = [...new Set((sourceTexts || []).map((s) => String(s || "").trim()).filter((s) => s.length > 1 && hasRealText(s)))];
  let chunks = chunk(texts, chunkSize);
  if (maxChunks > 0 && chunks.length > maxChunks) chunks = chunks.slice(0, maxChunks);
  const kinds = [...new Set(want.map((w) => KIND[w]).filter(Boolean))];
  if (!kinds.length) kinds.push("character", "item", "term");
  const map = new Map();
  let failed = 0, okChunks = 0, lastError = null;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) break;
    const prompt = analysisPrompt(chunks[i], kinds, toLang);
    try { for (const e of parseEntities(ask ? await ask(prompt, GLOSSARY_SCHEMA) : await ollamaJson(model, prompt))) mergeEntity(map, e); failed = 0; okChunks++; }
    catch (e) { lastError = e; if (ask && ++failed >= 3) throw e; /* else skip a bad/timed-out chunk, keep going */ }
    onProgress && onProgress({ done: i + 1, total: chunks.length, terms: map.size });
  }
  // every request failed (Ollama stopped, the model missing, each one timing out): not "no terms" — the job must fail so
  // the glossary the translator has is not replaced by an empty one (DEF-150)
  if (lastError && !okChunks) throw lastError;

  // Deterministic anti-hallucination pass (no model): a real name must appear VERBATIM in the source
  // somewhere. This drops anything the model invented (the #1 cause of junk entries) while keeping every
  // genuine proper noun — even one that appears only once (a name is a name).
  const corpus = texts.map((t) => t.toLowerCase());
  const inSource = (needle) => { const low = needle.toLowerCase(); return corpus.some((line) => line.includes(low)); };
  const cleaned = [...map.values()].filter((g) => inSource(g.term));
  return cleaned.sort((a, b) => a.term.localeCompare(b.term));
}

/** Glossary entries whose term appears in `text` where a word starts, for injecting into a translation prompt. */
export function glossaryForText(glossary, text) {
  if (!glossary?.length || !text) return [];
  // where a word starts (its endings still match: "Swords" has "Sword"); "Ash" inside "Flash" went into the AI prompt as
  // a term to use (inventory 30). A caseless script (勇者) has no word starts: matched as it stands.
  const s = String(text);
  return glossary.filter((g) => {
    if (!g.term) return false;
    const t = String(g.term), esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp((/\p{Lo}/u.test(t[0]) ? "" : "(?<![\\p{L}\\p{N}])") + esc, "iu").test(s);
  });
}

/** The gender the glossary gives a character name ("m" / "f" / "n"), or null. */
export function genderOfName(glossary, name) {
  if (!name) return null;
  const n = String(name).trim().toLowerCase();
  const g = (glossary || []).find((t) => t.term && t.term.trim().toLowerCase() === n);
  return g && g.gender && g.gender !== "?" ? g.gender : null;
}

const AGREE = { m: "masculine", f: "feminine", n: "neuter" };

/** The line's context from the game (roadmap B1) for an LLM prompt: who says it to whom — with the character's gender
 *  (`speakerGender` / `listenerGender`, from the glossary: a Ukrainian past tense agrees with the speaker, a "you" with
 *  the listener) —, the scene (a conversation's title), the developer's note and the length limit. "" when there is none.
 *  Once one side's gender is known, the other side is told to stay masculine: a small model otherwise gives the listener
 *  the speaker's gender (decisions.md → "A local model gets the line's context"). */
export function contextPromptBlock(ctx) {
  if (!ctx) return "";
  const known = !!(AGREE[ctx.speakerGender] || AGREE[ctx.listenerGender]);
  const g = (x, role) => (AGREE[x] ? ` (${GENDER_WORD[x]} — words about the ${role} are ${AGREE[x]})`
    : known ? " (gender not given — words about them stay masculine)" : "");
  const lines = [];
  if (ctx.speaker) lines.push(`Spoken by: ${ctx.speaker}${g(ctx.speakerGender, "speaker")}`);
  if (ctx.listener) lines.push(`Addressed to: ${ctx.listener}${g(ctx.listenerGender, "listener")}`);
  if (ctx.scene) lines.push(`Scene: ${String(ctx.scene).slice(0, 200)}`);
  if (ctx.note) lines.push(`Note from the developer: ${String(ctx.note).slice(0, 400)}`);
  if (ctx.max) lines.push(`It must fit in ${ctx.max} characters.`);
  return lines.length ? `Context (for you only — do not translate or output it):\n${lines.join("\n")}\n\n` : "";
}

/** Format a compact glossary block for a translation prompt (only the relevant entries). Prefers the
 *  fixed translation of each term (consistency); marks gender for characters. */
export function glossaryPromptBlock(relevant) {
  if (!relevant?.length) return "";
  const lines = relevant.slice(0, 40).map((g) => {
    const gw = g.type === "character" ? GENDER_WORD[g.gender] : "";   // no gender, "?" or one we don't know → no tag (not "[undefined]")
    const gtag = gw ? ` [${gw}]` : "";
    if (g.translation) return `- ${g.term} → ${g.translation}${gtag}`;                      // fixed term translation
    const tag = gw ? ` (${gw} character)` : g.type && g.type !== "term" ? ` (${g.type})` : "";
    return `- ${g.term}${tag}${g.note ? ` — ${g.note}` : ""}`;
  });
  return `Terminology — translate these terms EXACTLY as shown and keep them consistent (for characters use the marked grammatical gender):\n${lines.join("\n")}\n\n`;
}
