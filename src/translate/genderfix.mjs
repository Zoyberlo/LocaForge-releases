// Gender-agreement post-fix (the hybrid path). Google produces clean grammar but doesn't know a name's
// gender, so a sentence about a female character can come back with masculine adjectives/verbs. Here the
// local model corrects ONLY that agreement, guided by the glossary's character genders. This is an EDIT
// (not a translation), which small local models do reliably — and a deterministic pronoun guard keeps it
// strictly do-no-harm (it only touches short "Name + adjective/verb" lines with no confusing pronoun).
import { HOST, lname } from "./ollama.mjs";
import { glossaryForText } from "./glossary.mjs";
import { unquoteReply, sameMarkup } from "./mask.mjs";

const GWORD = { m: "male", f: "female", n: "neuter" };

/** Glossary characters with a known gender that appear in a source line. */
export function charactersIn(glossary, srcText) {
  if (!glossary?.length || !srcText) return [];
  return glossaryForText(glossary, srcText).filter((g) => g.type === "character" && (g.gender === "m" || g.gender === "f" || g.gender === "n"));
}

// Third-person / relative pronouns per target language. A translated sentence containing ANY of these is
// LEFT ALONE by the gender post-fix: the model cannot reliably tell whether such a pronoun refers to the
// named character or to someone else, and would wrongly "correct" it (вона→він).
// Languages without a list here get NO gender fix at all (we won't risk what we can't guard).
const PRONOUN_SETS = {
  uk: "він вона воно вони його її їй йому ним нею них їх ньому ній нім нього неї ними хто який яка яке які котрий котра котре котрі",
  ru: "он она оно они его её ему ей им ими них нём ней кто который которая которое которые",
  pl: "on ona ono oni one jego jej jemu niego niej nim nią nich nimi kto który która które którzy",
  cs: "on ona ono oni ony jeho její jemu jí ním ní nich nimi kdo který která které kteří",
};
const PRONOUNS = Object.fromEntries(Object.entries(PRONOUN_SETS).map(([k, v]) => [k, new Set(v.split(" "))]));

/** True = safe to attempt a gender fix; false = pronoun present, skip; null = language unsupported, skip. */
function fixAllowed(translated, to) {
  const set = PRONOUNS[String(to || "").slice(0, 2)];
  if (!set) return null;
  const tokens = String(translated).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return !tokens.some((w) => set.has(w));
}

/** Deterministic (no model call): whether the gender post-fix will actually run for this line. It runs only
 *  when there's a model + a glossaried character in the source + a supported target language + NO pronoun in
 *  the translation (the pronoun guard is what keeps the fix do-no-harm). Exposed for testing + pre-filtering. */
export function willGenderFix(srcText, translated, glossary, to, model) {
  return !!model && !!translated && !!String(translated).trim() &&
    charactersIn(glossary, srcText).length > 0 && fixAllowed(translated, to) === true;
}

/** Correct grammatical gender agreement on one already-translated line using the glossary's character
 *  genders. Returns the input unchanged if there is nothing to anchor on, no model, or the call fails. */
export async function genderFix(srcText, translated, glossary, to, model) {
  if (!willGenderFix(srcText, translated, glossary, to, model)) return translated;   // guard: do no harm
  const chars = charactersIn(glossary, srcText);
  const list = chars.map((c) => {
    const nm = c.translation || c.term;
    const aka = c.translation && c.translation.toLowerCase() !== c.term.toLowerCase() ? ` (aka ${c.term})` : "";
    return `- "${nm}"${aka}: ${GWORD[c.gender]}`;
  }).join("\n");
  const names = chars.map((c) => `"${c.translation || c.term}"`).join(", ");
  const prompt =
    `This is a ${lname(to)} sentence from a game. These character NAMES have a fixed grammatical gender:\n${list}\n\n` +
    `Sentence:\n${translated}\n\n` +
    `Task: fix grammatical gender ONLY on an adjective or past-tense verb whose DIRECT grammatical subject is one of these name tokens (${names}) appearing in THIS sentence.\n` +
    `STRICT rules:\n` +
    `- NEVER change any pronoun (він/вона/воно/вони, he/she/it/they) — pronouns may refer to other people.\n` +
    `- NEVER change a word whose subject is a pronoun or an unlisted name. Only words directly agreeing with a listed NAME.\n` +
    `- If a listed name is not the direct subject of a gendered word, change nothing.\n` +
    `- Do NOT retranslate, rephrase, reorder, add quotes, or alter wording, punctuation, placeholders or tags.\n` +
    `Output ONLY the sentence — corrected if a name is mis-gendered, otherwise identical.`;
  try {
    const r = await fetch(`${HOST}/api/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0 } }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) return translated;
    const out = unquoteReply((await r.json()).response, translated);    // only a pair wrapping all of it (DEF-208)
    // The answer must still be this line with a word or two agreeing: the same markup, as many lines, about as long.
    // Else it is a rewrite, a shortening or an explanation, and the translation stays (DEF-207: "{0}" was lost).
    const close = Math.abs(out.length - translated.length) <= Math.max(6, translated.length * 0.3);
    const lines = (s) => s.split("\n").length;
    // agreement changes endings, not how many words there are: another count is a rewrite (inventory 37)
    const words = (s) => s.split(/\s+/).filter(Boolean).length;
    return out && close && sameMarkup(out, translated) && lines(out) === lines(translated) && words(out) === words(translated) ? out : translated;
  } catch { return translated; }
}

/** Apply genderFix across many (src, translated) pairs. Only lines that mention a glossaried character are
 *  sent to the model; the rest pass through untouched. Low concurrency (local model). */
export async function genderFixMany(srcs, translations, glossary, to, model, concurrency = 2) {
  if (!glossary?.length || !model) return translations;
  const out = translations.slice();
  const todo = [];
  for (let i = 0; i < srcs.length; i++) if (willGenderFix(srcs[i], translations[i], glossary, to, model)) todo.push(i);
  let k = 0;
  async function worker() {
    while (k < todo.length) { const idx = todo[k++]; out[idx] = await genderFix(srcs[idx], translations[idx], glossary, to, model); }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length || 1) }, worker));
  return out;
}
