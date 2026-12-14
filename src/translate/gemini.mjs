// Gemini (Google AI) as a translation engine and an AI helper (roadmap B8), with the user's own key from Google AI
// Studio — its free tier covers Ukraine (2026). An LLM gets what Google Translate can't: the line's context from the game
// (who says it to whom, with genders; the scene; the developer's note; a length limit) and the game's glossary. Lines go
// 40 to a request (llm.mjs: the instructions every AI engine shares) and come back as a JSON array (responseSchema), so a
// day's free requests cover thousands of lines. A request that runs into the per-minute limit waits as long as the
// answer says (up to a minute) and tries again. `geminiAsk` = any JSON request (the glossary's search, the AI review).
import { translateInBatches, translateRequest, readLines } from "./llm.mjs";

const API = "https://generativelanguage.googleapis.com/v1beta";
/** The default model: stable, the larger free daily allowance; "gemini-3.8-flash" translates better but gets fewer. */
export const GEMINI_DEFAULT = "gemini-3.5-flash-lite";
const TIMEOUT = Number(process.env.LOCAFORGE_GEMINI_TIMEOUT) || 120000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// why an answer has no text: declined or cut short → the batch is worth splitting (llm.mjs); anything else isn't
const SMALLER = /^(SAFETY|MAX_TOKENS|RECITATION|BLOCKLIST|PROHIBITED_CONTENT|SPII|OTHER)$/;

/** A Gemini API answer that isn't a success → an Error worded for the translator (the key, the quota, the model). */
async function apiError(res, model) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const msg = body?.error?.message || `HTTP ${res.status}`;
  const e = new Error(
    res.status === 400 && /api key/i.test(msg) ? "Gemini: the API key is not valid"
      : res.status === 403 ? `Gemini: the key has no access (${msg})`
        : res.status === 404 ? `Gemini: the model "${model}" isn't available for this key`
          : res.status === 429 ? `Gemini: the free limit is used up for now (${msg})`
            : `Gemini: ${msg}`);
  e.status = res.status;
  // RetryInfo "31s" → milliseconds: how long the per-minute limit asks to wait
  const retry = (body?.error?.details || []).find((d) => /RetryInfo/.test(d?.["@type"] || ""))?.retryDelay;
  if (retry) e.retryMs = Math.ceil(parseFloat(retry) * 1000);
  return e;
}

/** The models this key can translate with: [{ id, label }] (text models with generateContent), the default first. */
export async function geminiModels(key) {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await apiError(res, "");
  const data = await res.json();
  const skip = /embedding|imagen|image|tts|audio|live|vision|aqa|learnlm|robotics|computer-use|veo|native/i;
  const list = (data.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")
    && /gemini/i.test(m.name || "") && !skip.test(m.name || ""))
    .map((m) => ({ id: String(m.name).replace(/^models\//, ""), label: m.displayName || String(m.name).replace(/^models\//, "") }));
  return list.sort((a, b) => (b.id === GEMINI_DEFAULT) - (a.id === GEMINI_DEFAULT) || a.id.localeCompare(b.id));
}

/** A JSON Schema → Gemini's own schema dialect: OpenAPI types in capitals, no `additionalProperties` (nor `enum` — the
 *  prompt names the values, the reader checks them). */
function toGeminiSchema(s) {
  const o = { type: String(s.type || "string").toUpperCase() };
  if (s.properties) o.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
  if (s.required) o.required = s.required;
  if (s.items) o.items = toGeminiSchema(s.items);
  return o;
}

/** The answer's text. No text → why (a declined or cut-short answer has `smaller`: llm.mjs splits the batch). An answer
 *  that stopped for SAFETY, RECITATION… with some text is cut short too: read as complete, its broken JSON ended the run
 *  ("isn't the JSON asked for") instead of splitting the batch (DEF-209). */
function answerText(data) {
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  const finish = data?.candidates?.[0]?.finishReason || "";
  if (!text.trim() || SMALLER.test(finish)) {
    const why = finish || data?.promptFeedback?.blockReason || "empty";
    const e = new Error(`Gemini: no answer (${why})`);
    if (SMALLER.test(why) || data?.promptFeedback?.blockReason) e.smaller = true;
    throw e;
  }
  return text;
}

/** The answer's JSON array, read leniently (a ```json fence, text around the array). → Map(id → text) */
export function parseAnswer(data) { return readLines(answerText(data), "Gemini"); }

/** One generateContent request; the per-minute limit waits as asked (≤ 70 s, three times at most), a spent DAILY quota
 *  asks for hours → given up; a server error tried again. → the answer */
async function generate(model, key, body) {
  const url = `${API}/models/${encodeURIComponent(model)}:generateContent`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT),
      headers: { "Content-Type": "application/json", "x-goog-api-key": key } });
    if (res.ok) return res.json();
    const e = await apiError(res, model);
    const wait = e.status === 429 ? e.retryMs ?? 20000 : e.status >= 500 ? 2000 * 2 ** attempt : null;
    if (wait != null && wait <= 70000 && attempt < 3) { await sleep(wait); continue; }
    throw e;
  }
}

/** The request for one batch: the masked lines with their context, the glossary terms they use. */
function requestBody(items, from, to, glossary) {
  const { system, user } = translateRequest(items, from, to, glossary, "array");
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.2, responseMimeType: "application/json",
      responseSchema: { type: "ARRAY", items: { type: "OBJECT", properties: { id: { type: "INTEGER" }, text: { type: "STRING" } }, required: ["id", "text"] } },
    },
  };
}

/** Many lines → their translations (null where the answer missed a line; an empty line comes back as itself). Throws
 *  when Gemini refuses (the key, the quota): the caller shows why. `contexts[i]` = line i's context from the game. */
export async function geminiTranslateMany(texts, from, to, { key, model = GEMINI_DEFAULT, glossary = null, contexts = null } = {}) {
  if (!key) throw new Error("Gemini: no API key");
  return translateInBatches(texts, { contexts, lines: 40, chars: 12000 },
    async (items) => parseAnswer(await generate(model, key, JSON.stringify(requestBody(items, from, to, glossary)))));
}

/** One line (with its context). */
export async function geminiTranslate(text, from, to, { context = null, ...opts } = {}) {
  if (!text || !String(text).trim()) return text || "";
  const [t] = await geminiTranslateMany([text], from, to, { ...opts, contexts: [context] });
  if (t == null) throw new Error("Gemini: the line didn't come back");
  return t;
}

/** The AI helper's request: instructions + text → the answer's JSON text (`schema` = a JSON Schema it must follow). */
export async function geminiAsk(key, { model = GEMINI_DEFAULT, system = "", user, schema = null } = {}) {
  if (!key) throw new Error("Gemini: no API key");
  const body = { contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: { temperature: 0.2, responseMimeType: "application/json" } };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (schema) body.generationConfig.responseSchema = toGeminiSchema(schema);
  return answerText(await generate(model, key, JSON.stringify(body)));
}
