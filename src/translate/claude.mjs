// Claude (Anthropic) as a translation engine and an AI helper (roadmap B8), with the user's own API key from the Claude
// Console (platform.claude.com → Settings → API keys). There is no free tier: every request is billed to the user's
// Anthropic account. Plain HTTPS like every engine here — the core has no dependencies, and the official SDK would be
// the first one.
// A request: the instructions as a cached system block (`cache_control` — ignored below the model's minimum size), the
// lines as the user turn (llm.mjs, 40 lines ≤ 8 000 characters a request, so the answer stays well inside `max_tokens`),
// the answer held to a JSON Schema by structured outputs (`output_config.format`) where the model has them, effort
// "medium" set explicitly (the models' own defaults differ), no `thinking` parameter (a model that thinks decides how
// much). Which model can do what comes from the models list (`capabilities`), so an older model the user picks gets only
// what it accepts. Safety classifiers can decline a request (HTTP 200, stop_reason "refusal"): on the models that offer
// it, `fallbacks: "default"` lets Anthropic retry it on its recommended model inside the same call; a batch still
// declined is split in two (llm.mjs).
import { translateInBatches, translateRequest, readLines, LINES_SCHEMA } from "./llm.mjs";

const API = "https://api.anthropic.com/v1";
/** The default model; the user picks another from the key's list (Sonnet and Haiku cost less). */
export const CLAUDE_DEFAULT = "claude-opus-5-5";
const VERSION = "2023-06-01";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const FALLBACK_MODELS = new Set(["claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);
const MAX_TOKENS = 16000, BATCH_LINES = 40, BATCH_CHARS = 8000;
const TIMEOUT = Number(process.env.LOCAFORGE_CLAUDE_TIMEOUT) || 300000;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fallbackOff = false;                 // the account refused the fallback beta once → not sent again this session
const known = new Map();                 // key → { at, list }: the models' abilities for the requests (an hour)

const headers = (key, beta = null) => ({ "x-api-key": key, "anthropic-version": VERSION, "Content-Type": "application/json", ...(beta ? { "anthropic-beta": beta } : {}) });

/** An API answer that isn't a success → an Error worded for the translator; `status`, and `retryMs` from retry-after. */
async function apiError(res, model) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const msg = body?.error?.message || `HTTP ${res.status}`;
  const e = new Error(
    res.status === 401 ? "Claude: the API key is not valid"
      : /anthropic-workspace-id/i.test(msg) ? "Claude: this key works in several workspaces — create a key for one workspace in the Claude Console"
        : res.status === 402 ? `Claude: a billing problem (${msg})`
          : res.status === 403 ? `Claude: the key has no access (${msg})`
            : res.status === 404 && model && /model/i.test(msg) ? `Claude: the model "${model}" isn't available for this key`
              : res.status === 429 ? `Claude: the rate limit is reached for now (${msg})`
                : res.status === 529 ? "Claude: Anthropic's servers are overloaded — try again in a few minutes"
                  : `Claude: ${msg}`);
  e.status = res.status;
  const after = Number(res.headers.get("retry-after"));
  if (after > 0) e.retryMs = Math.ceil(after * 1000);
  return e;
}

/** The models this key can use, newest first with the default on top: [{ id, label, deprecated?, structured, effort:
 *  [levels], maxTokens }]. Checks the key without spending anything. */
export async function claudeModels(key) {
  const res = await fetch(`${API}/models?limit=1000`, { headers: headers(key), signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await apiError(res, "");
  const data = await res.json();
  const list = (data.data || []).filter((m) => m?.id && m.lifecycle !== "retired").map((m) => {
    const c = m.capabilities || {};
    return {
      id: m.id, label: m.display_name || m.id, ...(m.lifecycle === "deprecated" ? { deprecated: true } : {}),
      structured: !!c.structured_outputs?.supported,
      effort: c.effort?.supported ? EFFORTS.filter((l) => c.effort[l]?.supported) : [],
      maxTokens: Number(m.max_tokens) || 0,
    };
  });
  list.sort((a, b) => (b.id === CLAUDE_DEFAULT) - (a.id === CLAUDE_DEFAULT) || (a.deprecated ? 1 : 0) - (b.deprecated ? 1 : 0));
  known.set(key, { at: Date.now(), list });
  return list;
}

/** What `model` accepts (from the models list, asked once an hour); null = not known → only the basic request. */
async function modelInfo(key, model) {
  const hit = known.get(key);
  let list = hit && Date.now() - hit.at < 3600000 ? hit.list : null;
  if (!list) { try { list = await claudeModels(key); } catch { list = []; } }
  return list.find((m) => m.id === model) || null;
}

/** The answer's text. Declined (`refusal`) or cut short (`max_tokens`) → an error with `smaller` (llm.mjs splits the
 *  batch); the partial text of such an answer is never used. */
function answerText(data) {
  if (data?.stop_reason === "refusal") {
    const e = new Error(`Claude declined the request${data.stop_details?.category ? ` (${data.stop_details.category})` : ""}`);
    e.smaller = true;
    throw e;
  }
  if (data?.stop_reason === "max_tokens") { const e = new Error("Claude: the answer was cut short"); e.smaller = true; throw e; }
  const text = (data?.content || []).filter((b) => b?.type === "text").map((b) => b.text || "").join("");
  if (!text.trim()) throw new Error(`Claude: an empty answer (${data?.stop_reason || "no text"})`);
  return text;
}

/** One request: instructions + the user's text → the answer's text (`schema` = a JSON Schema it must follow, where the
 *  model has structured outputs). A busy service (429 / 529 / 5xx) is waited for as it asks (≤ 70 s, three times). */
export async function claudeAsk(key, { model = CLAUDE_DEFAULT, system = "", user, schema = null, maxTokens = MAX_TOKENS } = {}) {
  if (!key) throw new Error("Claude: no API key");
  const info = await modelInfo(key, model);
  const body = { model, max_tokens: Math.min(maxTokens, info?.maxTokens || maxTokens), messages: [{ role: "user", content: user }] };
  if (system) body.system = [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
  const oc = {};
  if (info?.effort.includes("medium")) oc.effort = "medium";
  if (schema && info?.structured) oc.format = { type: "json_schema", schema };
  if (Object.keys(oc).length) body.output_config = oc;
  for (let attempt = 0; ; attempt++) {
    const fallback = !fallbackOff && FALLBACK_MODELS.has(model);
    const res = await fetch(`${API}/messages`, { method: "POST", signal: AbortSignal.timeout(TIMEOUT),
      headers: headers(key, fallback ? FALLBACK_BETA : null), body: JSON.stringify(fallback ? { ...body, fallbacks: "default" } : body) });
    if (res.ok) return answerText(await res.json());
    const e = await apiError(res, model);
    if (fallback && res.status === 400 && /anthropic-beta|fallback/i.test(e.message)) { fallbackOff = true; continue; }   // not offered to this account
    const wait = res.status === 429 ? e.retryMs ?? 20000 : res.status >= 500 ? 2000 * 2 ** attempt : null;
    if (wait != null && wait <= 70000 && attempt < 3) { await sleep(wait); continue; }
    throw e;
  }
}

/** Many lines → their translations (null where a line didn't come back; an empty line comes back as itself). Throws when
 *  Claude refuses the request itself (the key, the credit, the rate limit): the caller shows why. */
export async function claudeTranslateMany(texts, from, to, { key, model = CLAUDE_DEFAULT, glossary = null, contexts = null } = {}) {
  if (!key) throw new Error("Claude: no API key");
  return translateInBatches(texts, { contexts, lines: BATCH_LINES, chars: BATCH_CHARS }, async (items) => {
    const { system, user } = translateRequest(items, from, to, glossary, "object");
    return readLines(await claudeAsk(key, { model, system, user, schema: LINES_SCHEMA }), "Claude");
  });
}

/** One line (with its context). */
export async function claudeTranslate(text, from, to, { context = null, ...opts } = {}) {
  if (!text || !String(text).trim()) return text || "";
  const [t] = await claudeTranslateMany([text], from, to, { ...opts, contexts: [context] });
  if (t == null) throw new Error("Claude: the line didn't come back");
  return t;
}
