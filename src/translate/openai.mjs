// GPT (OpenAI) as a translation engine and an AI helper (roadmap B8), with the user's own API key
// (platform.openai.com → API keys). No free tier: every request is billed to the user's OpenAI account. Plain HTTPS like
// every engine here. The Responses API (POST /v1/responses — OpenAI's current API; every model has it, Chat Completions
// lacks some): the instructions as `instructions`, the lines as `input` (llm.mjs, 40 lines ≤ 8 000 characters), the
// answer held to a JSON Schema by structured outputs (`text.format`, strict) — a model without them gets JSON mode —,
// `store: false` (OpenAI keeps no copy of the game's text to fetch later). No reasoning or temperature parameter: the
// models differ in what they accept, each runs at its own default. A declined or cut-short answer is split in two
// (llm.mjs).
import { translateInBatches, translateRequest, readLines, LINES_SCHEMA } from "./llm.mjs";

const API = "https://api.openai.com/v1";
/** The default model (the balanced one, 2026-10); the user picks another from the key's list. */
export const OPENAI_DEFAULT = "gpt-6.1-sol";
const BATCH_LINES = 40, BATCH_CHARS = 8000;
const TIMEOUT = Number(process.env.LOCAFORGE_OPENAI_TIMEOUT) || 300000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noSchema = new Set();              // models that refused structured outputs → JSON mode from then on
// the key's models that can't translate text: speech, images, embeddings, moderation, search, agents, legacy completions
const SKIP = /audio|realtime|transcribe|tts|search|image|embedding|moderation|dall-e|whisper|instruct|codex|computer-use|deep-research|sora|oss|davinci|babbage/i;

const headers = (key) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" });

/** An API answer that isn't a success → an Error worded for the translator; `status`, `quota` (no credit left — not
 *  worth retrying) and `retryMs` from the retry-after headers. */
async function apiError(res, model) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const msg = body?.error?.message || `HTTP ${res.status}`, code = String(body?.error?.code || "");
  const quota = code === "insufficient_quota";
  const e = new Error(
    res.status === 401 ? "GPT: the API key is not valid"
      : quota ? "GPT: the account has no credit left — add some in OpenAI's billing settings"
        : res.status === 403 ? `GPT: the key has no access (${msg})`
          : model && (res.status === 404 || code === "model_not_found") ? `GPT: the model "${model}" isn't available for this key`
            : res.status === 429 ? `GPT: the rate limit is reached for now (${msg})`
              : `GPT: ${msg}`);
  e.status = res.status;
  e.quota = quota;
  const ms = Number(res.headers.get("retry-after-ms")) || Number(res.headers.get("retry-after")) * 1000;
  if (ms > 0) e.retryMs = Math.ceil(ms);
  return e;
}

/** The text models this key can use: [{ id, label }], the default first, then the newest. Checks the key without
 *  spending anything. */
export async function openaiModels(key) {
  const res = await fetch(`${API}/models`, { headers: headers(key), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await apiError(res, "");
  const data = await res.json();
  return (data.data || []).filter((m) => /^(gpt-|o\d|chatgpt-)/i.test(m?.id || "") && !SKIP.test(m.id))
    .sort((a, b) => (b.id === OPENAI_DEFAULT) - (a.id === OPENAI_DEFAULT) || (Number(b.created) || 0) - (Number(a.created) || 0) || a.id.localeCompare(b.id))
    .map((m) => ({ id: m.id, label: m.id }));
}

/** The answer's text. Declined (a refusal, the content filter) or cut short → an error with `smaller` (llm.mjs splits
 *  the batch). */
function answerText(data) {
  const parts = (data?.output || []).filter((o) => o?.type === "message").flatMap((o) => o.content || []);
  const refusal = parts.find((p) => p?.type === "refusal");
  if (refusal || data?.incomplete_details?.reason === "content_filter") {
    const e = new Error(`GPT declined the request${refusal?.refusal ? ` (${String(refusal.refusal).slice(0, 120)})` : ""}`);
    e.smaller = true;
    throw e;
  }
  if (data?.status === "incomplete") { const e = new Error("GPT: the answer was cut short"); e.smaller = true; throw e; }
  const text = parts.filter((p) => p?.type === "output_text").map((p) => p.text || "").join("");
  if (!text.trim()) throw new Error(`GPT: an empty answer (${data?.status || "no text"})`);
  return text;
}

/** One request: instructions + the user's text → the answer's text (`schema` = a JSON Schema it must follow). A busy
 *  service (429 / 5xx) is waited for as it asks (≤ 70 s, three times); no credit left is not. */
export async function openaiAsk(key, { model = OPENAI_DEFAULT, system = "", user, schema = null } = {}) {
  if (!key) throw new Error("GPT: no API key");
  for (let attempt = 0; ; attempt++) {
    const format = schema && !noSchema.has(model) ? { type: "json_schema", name: "answer", schema, strict: true } : { type: "json_object" };
    const body = { model, input: user, store: false, text: { format } };
    if (system) body.instructions = system;
    const res = await fetch(`${API}/responses`, { method: "POST", headers: headers(key), body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT) });
    if (res.ok) return answerText(await res.json());
    const e = await apiError(res, model);
    if (res.status === 400 && format.type === "json_schema" && /json_schema|text\.format|response_format/i.test(e.message)) { noSchema.add(model); continue; }
    const wait = e.quota ? null : res.status === 429 ? e.retryMs ?? 20000 : res.status >= 500 ? 2000 * 2 ** attempt : null;
    if (wait != null && wait <= 70000 && attempt < 3) { await sleep(wait); continue; }
    throw e;
  }
}

/** Many lines → their translations (null where a line didn't come back; an empty line comes back as itself). Throws when
 *  OpenAI refuses the request itself (the key, the credit, the rate limit): the caller shows why. */
export async function openaiTranslateMany(texts, from, to, { key, model = OPENAI_DEFAULT, glossary = null, contexts = null } = {}) {
  if (!key) throw new Error("GPT: no API key");
  return translateInBatches(texts, { contexts, lines: BATCH_LINES, chars: BATCH_CHARS }, async (items) => {
    const { system, user } = translateRequest(items, from, to, glossary, "object");
    return readLines(await openaiAsk(key, { model, system, user, schema: LINES_SCHEMA }), "GPT");
  });
}

/** One line (with its context). */
export async function openaiTranslate(text, from, to, { context = null, ...opts } = {}) {
  if (!text || !String(text).trim()) return text || "";
  const [t] = await openaiTranslateMany([text], from, to, { ...opts, contexts: [context] });
  if (t == null) throw new Error("GPT: the line didn't come back");
  return t;
}
