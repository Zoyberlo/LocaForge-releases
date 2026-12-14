// The AI helper (roadmap B8): the glossary's search and the AI review ask a model for JSON. A local model (Ollama) keeps
// its own paths (glossary.mjs, review.mjs — a prompt a line); a cloud model with the user's key (Gemini, Claude, GPT)
// goes through `askJson`. An engine is named like the editor's engine pref: "ollama:<model>" · "gemini:<model>" ·
// "claude:<model>" · "openai:<model>" — a bare name is a local model.
import { geminiAsk } from "./gemini.mjs";
import { claudeAsk } from "./claude.mjs";
import { openaiAsk } from "./openai.mjs";
import { getKey } from "./mtkeys.mjs";

export const AI_KINDS = ["ollama", "gemini", "claude", "openai"];
const CLOUD = { gemini: { ask: geminiAsk, label: "Gemini" }, claude: { ask: claudeAsk, label: "Claude" }, openai: { ask: openaiAsk, label: "GPT" } };

/** "claude:claude-opus-5-5" → { kind: "claude", model: "claude-opus-5-5" }; "qwen3:32b" → a local model; "" → null. */
export function parseEngine(spec) {
  const s = String(spec ?? "").trim();
  if (!s) return null;
  const at = s.indexOf(":"), kind = at > 0 ? s.slice(0, at) : "";
  if (!AI_KINDS.includes(kind)) return { kind: "ollama", model: s };
  const model = s.slice(at + 1).trim();
  return kind === "ollama" && !model ? null : { kind, model };
}

export const isCloudEngine = (engine) => !!engine && engine.kind in CLOUD;

/** Ask a cloud `engine` → the answer's JSON text. `schema` = a JSON Schema the answer must follow (where the service can
 *  hold it to one). Throws the service's own translator-worded errors (the key, the credit, the limits). */
export async function askJson(engine, { system = "", user, schema = null } = {}) {
  const c = CLOUD[engine?.kind];
  if (!c) throw new Error(`not a cloud model: ${engine?.kind}`);
  const key = getKey(engine.kind);
  if (!key) throw new Error(`${c.label}: no API key — add it in Settings → Translation & AI`);
  return c.ask(key, { model: engine.model || undefined, system, user, schema });
}
