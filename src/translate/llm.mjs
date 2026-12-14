// What the AI translation engines share (roadmap B8): Gemini, Claude and GPT get the same instructions, the game's lines
// as JSON with their context from the game (who says it to whom, with genders; the scene; the developer's note; a length
// limit) and the glossary's terms the lines use, and answer with JSON {id, text}. An engine's own file only sends one
// batch (`ask`) — its API, key, limits and errors. The markup is masked as {0} {1} (mask.mjs) and the prompt says to copy
// the marks. A batch the service declines or cuts short (an error with `smaller`) is split in two and tried again, down
// to one line, which then comes back null — one bad line doesn't cost the other 39.
import { maskMarkup, unmaskMarkup } from "./mask.mjs";
import { glossaryForText, glossaryPromptBlock } from "./glossary.mjs";

const GENDER = { m: "male", f: "female", n: "neuter" };
export const langName = (code) => { try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code; } catch { return code; } };

/** The instructions every batch follows. `shape` = how the answer is wrapped: "array" (a bare JSON array — Gemini) or
 *  "object" ({"lines": [...]} — Claude's and OpenAI's structured outputs want an object at the root). */
export function translateInstructions(from, to, shape = "array") {
  const target = langName(to);
  const uk = /^uk/i.test(to)
    ? "- Ukrainian typography: the apostrophe ’, quotes «…» (nested „…“), the dash — with spaces around it.\n" : "";
  const answer = shape === "object"
    ? `Answer with a JSON object {"lines": [{"id", "text"}]}: every id of the input, each with its translation, nothing else.`
    : `Answer with a JSON array of {"id", "text"}: every id of the input, each with its translation, nothing else.`;
  return `You translate a video game's text from ${langName(from)} into ${target}.
The input is a JSON array of the game's lines: {"id", "text"} and, where the game says so, "speaker" and "speakerGender" (who says the line), "listener" and "listenerGender" (to whom), "scene", "note" (the developer's note) and "max" (the line must fit in that many characters).
${answer}
Rules:
- Marks like {0} {1} stand for the game's markup (placeholders, tags, line breaks). Copy each mark exactly — the same marks, as many times — to where it belongs in the translated line. Never translate, renumber, add or drop one.
- Write natural, idiomatic ${target}, the way a professional game localizer would: short labels for menus and buttons, the speaker's own voice in dialogue.
- Say what the line says: add no meaning it doesn't carry (a fact, a feeling, a cause, an image, more or less force) and drop none. Where a word has two senses, let the line and its context choose one of them — never invent a third.
- Agree verbs and adjectives with the speaker's and the listener's gender when it is given; when it isn't, keep the forms the line itself implies.
- Keep the line's punctuation, capitalization style and line breaks; add no quotes, notes or explanations.
- When "max" is given, fit the translation in it.
- Translate the glossary's terms exactly as it gives them.
${uk}`;
}

/** A batch's lines as the model gets them: {id, text} and the context the game gives. */
export function linesInput(items) {
  return items.map(({ id, text, ctx }) => {
    const o = { id, text };
    if (ctx?.speaker) { o.speaker = ctx.speaker; if (GENDER[ctx.speakerGender]) o.speakerGender = GENDER[ctx.speakerGender]; }
    if (ctx?.listener) { o.listener = ctx.listener; if (GENDER[ctx.listenerGender]) o.listenerGender = GENDER[ctx.listenerGender]; }
    if (ctx?.scene) o.scene = String(ctx.scene).slice(0, 200);
    if (ctx?.note) o.note = String(ctx.note).slice(0, 400);
    if (ctx?.max) o.max = ctx.max;
    return o;
  });
}

/** One batch's request: the instructions, and the user turn — the glossary's terms the lines use, then the lines. */
export function translateRequest(items, from, to, glossary, shape = "array") {
  const relevant = glossaryForText(glossary || [], items.map((x) => x.source).join("\n"));
  return { system: translateInstructions(from, to, shape), user: glossaryPromptBlock(relevant) + JSON.stringify(linesInput(items)) };
}

/** The answer's JSON Schema for the engines with structured outputs: {"lines": [{id, text}]}. */
export const LINES_SCHEMA = {
  type: "object",
  properties: { lines: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, text: { type: "string" } }, required: ["id", "text"], additionalProperties: false } } },
  required: ["lines"], additionalProperties: false,
};

/** An answer's JSON, read leniently: a ```json fence or words around it. Throws a `who`-worded error. */
export function readJson(text, who) {
  const s = String(text ?? "");
  try { return JSON.parse(s); } catch { /* the JSON is somewhere inside */ }
  for (const [open, close] of [["[", "]"], ["{", "}"]]) {
    const a = s.indexOf(open), b = s.lastIndexOf(close);
    if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* the other bracket */ } }
  }
  throw new Error(`${who}: the answer isn't the JSON asked for`);
}

/** A translation answer → Map(id → text): a bare array or {lines: [...]}. */
export function readLines(text, who) {
  const v = readJson(text, who);
  const out = new Map();
  for (const x of Array.isArray(v) ? v : Array.isArray(v?.lines) ? v.lines : []) {
    // an id as a whole number or its digits: Number(null) / Number("") / Number(false) are 0, which put a line with no
    // id into line 0's place
    const id = typeof x?.id === "number" ? x.id : typeof x?.id === "string" && /^\s*\d+\s*$/.test(x.id) ? Number(x.id) : NaN;
    if (Number.isInteger(id) && id >= 0 && typeof x.text === "string") out.set(id, x.text);
  }
  return out;
}

/** Many lines → their translations through `ask(items) → Map(id → text)` (one engine request for a batch of
 *  {id, text (masked), source, ctx}). An empty line comes back as itself, a missed or declined one as null. Throws what
 *  `ask` throws without `smaller` (the key, the quota): the caller shows why. `contexts[i]` = line i's context. */
export async function translateInBatches(texts, { contexts = null, lines = 40, chars = 12000 } = {}, ask) {
  const out = texts.map((t) => (String(t ?? "").trim() ? null : (t ?? "")));
  const items = texts.map((t, i) => ({ i, source: String(t ?? ""), ...maskMarkup(t), ctx: contexts?.[i] || null })).filter((x) => out[x.i] === null);
  const batches = [];
  for (const it of items) {
    const last = batches[batches.length - 1];
    if (last && last.length < lines && last.chars + it.text.length <= chars) { last.push(it); last.chars += it.text.length; }
    else { const b = [it]; b.chars = it.text.length; batches.push(b); }
  }
  const run = async (batch) => {
    let got;
    try { got = await ask(batch.map((x, id) => ({ id, text: x.text, source: x.source, ctx: x.ctx }))); }
    catch (e) {
      if (!e?.smaller) throw e;
      if (batch.length > 1) { const half = Math.ceil(batch.length / 2); await run(batch.slice(0, half)); await run(batch.slice(half)); }
      return;                                            // one line declined even alone → it stays null
    }
    // numbered from 1 (1..n, no 0): shifted back; any other id past the batch → the numbering can't be trusted: the
    // halves again, a lone line stays null — "Two" got "One"'s translation (inventory 30)
    const ids = [...got.keys()];
    if (ids.some((id) => id >= batch.length)) {
      if (!got.has(0) && ids.length === batch.length && ids.every((id) => id >= 1 && id <= batch.length)) got = new Map(ids.map((id) => [id - 1, got.get(id)]));
      else { if (batch.length > 1) { const half = Math.ceil(batch.length / 2); await run(batch.slice(0, half)); await run(batch.slice(half)); } return; }
    }
    // a blank answer for a line with text is no translation (inventory 30)
    batch.forEach((x, id) => { const t = got.get(id); if (typeof t === "string" && t.trim()) out[x.i] = unmaskMarkup(t, x.marks).text; });
  };
  // one at a time: the services count requests per minute. A refusal (a quota, a key) part-way carries what the earlier
  // batches gave (`e.partial`, null where none): those were paid for and are saved (the route answers them)
  for (const batch of batches) {
    try { await run(batch); } catch (e) { if (e && typeof e === "object") e.partial = out; throw e; }
  }
  return out;
}
