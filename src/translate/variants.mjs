// Roadmap B12 from the window (2026-12-12): the AI helper's variants for ONE doubtful line — a name, a pun, the tone,
// ти / ви. The editor asks for them on the line it shows; the answer becomes a question on the line with up to 3
// variants (the same buttons an agent's question has — src/agent/lines.mjs). Every variant is checked as a line is
// (`checkLine`: a markup error or ы э ъ ё drops it); none is saved into the line — a person's click does that.
import { checkLine } from "../qa/checks.mjs";
import { readJson } from "./llm.mjs";
import { HOST, lname } from "./ollama.mjs";

export const MAX_VARIANTS = 3;
export const VARIANTS_SCHEMA = {
  type: "object",
  properties: { note: { type: "string" }, variants: { type: "array", items: { type: "string" }, maxItems: MAX_VARIANTS } },
  required: ["note", "variants"], additionalProperties: false,
};

const ctxText = (c) => {
  if (!c || typeof c !== "object") return "";
  const parts = [];
  if (c.speaker) parts.push(`speaker: ${c.speaker}${c.speakerGender ? ` (${c.speakerGender})` : ""}`);
  if (c.listener) parts.push(`listener: ${c.listener}${c.listenerGender ? ` (${c.listenerGender})` : ""}`);
  if (c.scene) parts.push(`scene: ${c.scene}`);
  if (c.note) parts.push(`developer's note: ${c.note}`);
  return parts.join("; ");
};

/** The request: `line` = { source, target, from, to, ctx?, terms? } → { system, user }. */
export function variantsPrompt({ source, target = "", from = "en", to = "uk", ctx = null, terms = [] }) {
  const S = lname(from), L = lname(to);
  const system = `You help a video game translator with one doubtful line, ${S} into ${L}. Give up to ${MAX_VARIANTS} good ${L} `
    + `translations of SOURCE that differ in a real choice — the meaning taken, the tone, formal or informal "you", a pun, `
    + `a name, the sound (a rhyme, the rhythm of a title) — never the CURRENT one, never only punctuation apart. Every `
    + `variant says what SOURCE says: a sense SOURCE itself has, never added meaning (a fact, a feeling, a cause, an image, `
    + `more or less force) and nothing dropped — if a variant read back word for word says more or less, leave it out. `
    + `Keep every placeholder and tag ({0}, {name}, %s, <b>, `
    + `[b], \\n) exactly as in SOURCE. Use the glossary's translations. In "note" say in ${L}, in one short sentence, what `
    + `the variants differ in and where in SOURCE that choice is. Output ONLY JSON: {"note": "...", "variants": ["...", "..."]}.`;
  const user = [`SOURCE: ${source}`, `CURRENT: ${target || "(none yet)"}`, ctxText(ctx) && `CONTEXT: ${ctxText(ctx)}`,
    terms.length ? `GLOSSARY: ${terms.map((t) => `${t.term} = ${t.translation}`).join("; ")}` : ""].filter(Boolean).join("\n");
  return { system, user };
}

/** The model's answer checked: → { note, variants: [text], dropped: [{ variant, reason }] }. `opts` = checkLine's
 *  ({ max, policy, glossary }). */
export function pickVariants(answer, { source, target = "", to = "uk", max, policy, glossary } = {}) {
  const raw = Array.isArray(answer?.variants) ? answer.variants : [];
  const variants = [], dropped = [];
  for (const v0 of raw) {
    if (typeof v0 !== "string") continue;
    const v = v0.trim();
    if (!v || v === String(target).trim() || variants.includes(v)) continue;
    if (variants.length >= MAX_VARIANTS) { dropped.push({ variant: v, reason: "too-many" }); continue; }
    const issues = checkLine(source, v, { lang: to, max, policy, glossary });
    if (issues.some((x) => x.sev === "error")) { dropped.push({ variant: v, reason: "markup" }); continue; }
    if (issues.some((x) => x.kind === "russian")) { dropped.push({ variant: v, reason: "russian-letters" }); continue; }
    variants.push(v);
  }
  return { note: typeof answer?.note === "string" ? answer.note.trim().slice(0, 400) : "", variants, dropped };
}

/** Ask a local model (Ollama) for JSON: → the answer's text. */
export const ollamaAsk = (model, { timeoutMs = 180000 } = {}) => async (system, user) => {
  const r = await fetch(`${HOST}/api/generate`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt: `${system}\n\n${user}`, stream: false, format: "json", options: { temperature: 0.7 } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`Ollama: HTTP ${r.status}`);
  return String((await r.json()).response || "");
};

/** One line's variants: `ask(system, user, schema)` → the answer's text (askJson's for a cloud model, `ollamaAsk`'s for a
 *  local one). → pickVariants' answer. */
export async function askVariants(line, ask, who = "AI") {
  const { system, user } = variantsPrompt(line);
  const text = String(await ask(system, user, VARIANTS_SCHEMA) ?? "");
  // the object first: readJson tries "[" before "{", and a model's words around {"variants": [...]} gave the inner array
  const at = text.indexOf("{"), end = text.lastIndexOf("}");
  let o = null;
  try { o = JSON.parse(text); } catch { try { if (at >= 0 && end > at) o = JSON.parse(text.slice(at, end + 1)); } catch { /* below */ } }
  return pickVariants(o && typeof o === "object" && !Array.isArray(o) ? o : readJson(text, who), line);
}
