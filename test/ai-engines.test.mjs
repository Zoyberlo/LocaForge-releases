// Roadmap B8 (the rest): Claude and GPT with the user's own key, DeepL with the line's context and the glossary, the
// glossary's search and the AI review through a cloud model. fetch is replaced: no network, no real key — what is
// checked is what each service is SENT and how its answers (and refusals) are read.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-ai-"));
process.env.LOCAFORGE_MT_KEYS = path.join(tmp, "mt-keys.json");     // before the modules read it
const { claudeModels, claudeTranslateMany, claudeAsk, CLAUDE_DEFAULT } = await import("../src/translate/claude.mjs");
const { openaiModels, openaiTranslateMany, OPENAI_DEFAULT } = await import("../src/translate/openai.mjs");
const { deeplTranslateMany, deeplContext } = await import("../src/translate/deepl.mjs");
const { geminiAsk } = await import("../src/translate/gemini.mjs");
const { parseEngine, isCloudEngine, askJson } = await import("../src/translate/ai.mjs");
const { cloudReviewMany, REVIEW_SCHEMA } = await import("../src/translate/review.mjs");
const { buildGlossary, GLOSSARY_SCHEMA } = await import("../src/translate/glossary.mjs");
const { LINES_SCHEMA, readLines } = await import("../src/translate/llm.mjs");
const { getKey, setKey } = await import("../src/translate/mtkeys.mjs");
const store = await import("../src/translate/store.mjs");
const { ROOT } = await import("../src/root.mjs");

const realFetch = globalThis.fetch;
let calls = [];
/** Replace fetch: `answer(url, opts, body, n)` → { status, json, headers } (n = this call's number). */
function mockFetch(answer) {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(url, opts);       // the test's own server
    const body = typeof opts.body === "string" ? opts.body : "";
    calls.push({ url: u, opts, body, json: body ? JSON.parse(body) : null });
    const r = await answer(u, opts, body ? JSON.parse(body) : null, calls.length);
    return new Response(r.json === undefined ? "" : JSON.stringify(r.json), { status: r.status ?? 200, headers: { "Content-Type": "application/json", ...(r.headers || {}) } });
  };
}
after(() => { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

// ---- Claude ----
const CLAUDE_MODELS = { data: [
  { id: "claude-opus-5-5", display_name: "Claude Opus 5.5", lifecycle: "active", max_tokens: 128000,
    capabilities: { structured_outputs: { supported: true }, effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } } } },
  { id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", lifecycle: "deprecated", max_tokens: 64000,
    capabilities: { structured_outputs: { supported: false }, effort: { supported: false } } },
  { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", lifecycle: "active", max_tokens: 128000,
    capabilities: { structured_outputs: { supported: true }, effort: { supported: true, low: { supported: true }, medium: { supported: true } } } },
  { id: "claude-opus-4-1", display_name: "Claude Opus 4.1", lifecycle: "retired", capabilities: {} },
] };
/** A Claude answer: the lines echoed as "UK:<text>", but `skip` ids left out. */
const claudeLines = (req, skip = []) => {
  const items = JSON.parse(req.messages[0].content.replace(/^[\s\S]*?(?=\[\{)/, ""));
  return { content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify({ lines: items.filter((x) => !skip.includes(x.id)).map((x) => ({ id: x.id, text: `UK:${x.text}` })) }) }], stop_reason: "end_turn" };
};

test("Claude: the key's models — the default first, a deprecated one last, a retired one never; abilities read", async () => {
  mockFetch(() => ({ json: CLAUDE_MODELS }));
  const list = await claudeModels("sk-ant-k");
  assert.deepEqual(list.map((m) => m.id), ["claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-4-5"]);
  assert.deepEqual([list[0].label, list[0].structured, list[0].effort.includes("medium"), list[2].deprecated], ["Claude Opus 5.5", true, true, true]);
  assert.equal(calls[0].opts.headers["x-api-key"], "sk-ant-k", "the key travels in a header");
  assert.equal(calls[0].opts.headers["anthropic-version"], "2023-06-01");
  assert.ok(!calls[0].url.includes("sk-ant"), "never in the URL");
});

test("Claude: the lines with their context and glossary in; structured output, effort, the cached instructions, the fallback", async () => {
  mockFetch((url, opts, req) => (url.endsWith("/models?limit=1000") ? { json: CLAUDE_MODELS } : { json: claudeLines(req, [1]) }));
  const glossary = [{ term: "Zoe", translation: "Зої", type: "character", gender: "f" }];
  const out = await claudeTranslateMany(["Hi, <shout>Zoe!", "", "Third", "Fourth [icon]"], "en", "uk",
    { key: "sk-ant-k", glossary, contexts: [{ speaker: "Daro", speakerGender: "m", listener: "Zoe", listenerGender: "f" }, null, null, null] });
  assert.deepEqual(out, ["UK:Hi, <shout>Zoe!", "", null, "UK:Fourth [icon]"], "a missed line is null, the markup comes back");
  const sent = calls.find((c) => c.url.endsWith("/messages"));
  const req = sent.json;
  assert.equal(req.model, CLAUDE_DEFAULT);
  assert.equal(req.max_tokens, 16000);
  assert.equal(req.thinking, undefined, "no thinking parameter: the model decides");
  assert.deepEqual(req.output_config, { effort: "medium", format: { type: "json_schema", schema: LINES_SCHEMA } });
  assert.deepEqual(req.system[0].cache_control, { type: "ephemeral" });
  assert.match(req.system[0].text, /into Ukrainian[\s\S]*\{"lines": \[\{"id", "text"\}\]\}[\s\S]*Copy each mark exactly/);
  assert.match(req.messages[0].content, /Zoe → Зої/);
  assert.deepEqual(JSON.parse(req.messages[0].content.replace(/^[\s\S]*?(?=\[\{)/, ""))[0],
    { id: 0, text: "Hi, {0}Zoe!", speaker: "Daro", speakerGender: "male", listener: "Zoe", listenerGender: "female" });
  assert.equal(req.fallbacks, "default");
  assert.equal(sent.opts.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
});

test("Claude: a model without structured outputs or effort gets neither; no fallback where the model has none", async () => {
  mockFetch((url, opts, req) => (url.endsWith("/models?limit=1000") ? { json: CLAUDE_MODELS }
    : { json: { content: [{ type: "text", text: "Here you go:\n```json\n" + JSON.stringify(claudeLines(req).content[1].text ? JSON.parse(claudeLines(req).content[1].text) : {}) + "\n```" }], stop_reason: "end_turn" } }));
  assert.deepEqual(await claudeTranslateMany(["Yes"], "en", "uk", { key: "sk-ant-k2", model: "claude-sonnet-4-5" }), ["UK:Yes"], "the JSON read out of the words around it");
  const req = calls.find((c) => c.url.endsWith("/messages")).json;
  assert.equal(req.output_config, undefined);
  assert.equal(req.max_tokens, 16000);
  assert.equal(req.fallbacks, undefined);
  await claudeTranslateMany(["Yes"], "en", "uk", { key: "sk-ant-k2", model: "claude-haiku-5-5" });
  const haiku = calls.filter((c) => c.url.endsWith("/messages")).pop();
  assert.equal(haiku.json.fallbacks, undefined, "Haiku 5.5 has no server-side fallback");
  assert.equal(haiku.opts.headers["anthropic-beta"], undefined);
});

test("Claude: a declined batch is split until the declined line stands alone; it comes back null, the rest translated", async () => {
  mockFetch((url, opts, req) => {
    if (url.endsWith("/models?limit=1000")) return { json: CLAUDE_MODELS };
    if (/Bad/.test(req.messages[0].content)) return { json: { content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber" } } };
    return { json: claudeLines(req) };
  });
  const out = await claudeTranslateMany(["One", "Two", "Bad", "Four"], "en", "uk", { key: "sk-ant-k3" });
  assert.deepEqual(out, ["UK:One", "UK:Two", null, "UK:Four"]);
  // 4 lines → declined; [One, Two] ok; [Bad, Four] → declined; [Bad] declined; [Four] ok
  assert.equal(calls.filter((c) => c.url.endsWith("/messages")).length, 5);
});

test("Claude: a wrong key, an overloaded service waited for, a cut-short answer split; the fallback beta refused once → not sent again", async () => {
  mockFetch(() => ({ status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } }));
  await assert.rejects(claudeModels("bad"), /Claude: the API key is not valid/);
  await assert.rejects(claudeAsk(null, { user: "x" }), /Claude: no API key/);
  let n = 0;
  mockFetch((url, opts, req) => {
    if (url.endsWith("/models?limit=1000")) return { json: CLAUDE_MODELS };
    n++;
    if (n === 1) return { status: 429, json: { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, headers: { "retry-after": "0.05" } };
    if (n === 2) return { status: 529, json: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } };
    return { json: claudeLines(req) };
  });
  assert.deepEqual(await claudeTranslateMany(["Yes"], "en", "uk", { key: "sk-ant-k4" }), ["UK:Yes"]);
  assert.equal(n, 3, "429 then 529, then the answer");
  mockFetch((url, opts, req) => (url.endsWith("/models?limit=1000") ? { json: CLAUDE_MODELS }
    : JSON.parse(req.messages[0].content.replace(/^[\s\S]*?(?=\[\{)/, "")).length > 1 ? { json: { content: [{ type: "text", text: "{\"lines\": [{\"id\": 0, \"te" }], stop_reason: "max_tokens" } }
      : { json: claudeLines(req) }));
  assert.deepEqual(await claudeTranslateMany(["A", "B"], "en", "uk", { key: "sk-ant-k5" }), ["UK:A", "UK:B"], "cut short → halves");
  mockFetch((url, opts, req) => {
    if (url.endsWith("/models?limit=1000")) return { json: CLAUDE_MODELS };
    if (req.fallbacks) return { status: 400, json: { type: "error", error: { type: "invalid_request_error", message: "Unexpected value(s) `server-side-fallback-2026-07-01` for the `anthropic-beta` header." } } };
    return { json: claudeLines(req) };
  });
  assert.deepEqual(await claudeTranslateMany(["Yes"], "en", "uk", { key: "sk-ant-k6" }), ["UK:Yes"]);
  await claudeTranslateMany(["No"], "en", "uk", { key: "sk-ant-k6" });
  const msgs = calls.filter((c) => c.url.endsWith("/messages"));
  assert.deepEqual(msgs.map((c) => !!c.json.fallbacks), [true, false, false], "refused once, then never sent");
});

// ---- GPT (OpenAI) ----
test("GPT: the key's text models — the default first, then the newest; speech, images, embeddings left out", async () => {
  mockFetch(() => ({ json: { data: [
    { id: "gpt-6-luna", created: 300 }, { id: "gpt-4o-mini-tts", created: 900 }, { id: OPENAI_DEFAULT, created: 100 },
    { id: "text-embedding-3-large", created: 50 }, { id: "gpt-image-2", created: 800 }, { id: "gpt-6-astra", created: 500 },
    { id: "gpt-realtime", created: 700 }, { id: "o4-mini", created: 200 }, { id: "whisper-1", created: 1 },
  ] } }));
  assert.deepEqual((await openaiModels("sk-k")).map((m) => m.id), [OPENAI_DEFAULT, "gpt-6-astra", "gpt-6-luna", "o4-mini"]);
  assert.equal(calls[0].opts.headers.Authorization, "Bearer sk-k");
});

const gptLines = (req, text = null) => {
  const lines = () => JSON.parse(req.input.replace(/^[\s\S]*?(?=\[\{)/, "")).map((x) => ({ id: x.id, text: `UK:${x.text}` }));
  return { status: "completed", output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant",
    content: [{ type: "output_text", text: text ?? JSON.stringify({ lines: lines() }) }] }] };
};

test("GPT: the Responses API — instructions, the lines, a strict JSON Schema, nothing stored", async () => {
  mockFetch((url, opts, req) => ({ json: gptLines(req) }));
  assert.deepEqual(await openaiTranslateMany(["Hello {0}", "Bye"], "en", "uk", { key: "sk-k" }), ["UK:Hello {0}", "UK:Bye"]);
  const req = calls[0].json;
  assert.match(calls[0].url, /\/v1\/responses$/);
  assert.equal(req.model, OPENAI_DEFAULT);
  assert.equal(req.store, false);
  assert.deepEqual(req.text.format, { type: "json_schema", name: "answer", schema: LINES_SCHEMA, strict: true });
  assert.match(req.instructions, /into Ukrainian/);
  assert.equal(req.temperature, undefined);
  assert.equal(req.reasoning, undefined, "each model at its own default");
});

test("GPT: the content filter splits the batch; no credit left is not retried; a model without structured outputs gets JSON mode", async () => {
  mockFetch((url, opts, req) => (/Bad/.test(req.input) ? { json: { status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] } } : { json: gptLines(req) }));
  assert.deepEqual(await openaiTranslateMany(["Good", "Bad"], "en", "uk", { key: "sk-k" }), ["UK:Good", null]);
  mockFetch(() => ({ status: 429, json: { error: { message: "You exceeded your current quota", type: "insufficient_quota", code: "insufficient_quota" } } }));
  await assert.rejects(openaiTranslateMany(["Hi"], "en", "uk", { key: "sk-k" }), /no credit left/);
  assert.equal(calls.length, 1, "not retried");
  mockFetch((url, opts, req) => (req.text.format.type === "json_schema"
    ? { status: 400, json: { error: { message: "Invalid parameter: 'text.format' of type 'json_schema' is not supported with this model.", code: null } } }
    : { json: gptLines(req) }));
  assert.deepEqual(await openaiTranslateMany(["Hi"], "en", "uk", { key: "sk-k", model: "gpt-4-turbo" }), ["UK:Hi"]);
  assert.deepEqual(calls.map((c) => c.json.text.format.type), ["json_schema", "json_object"]);
  mockFetch(() => ({ status: 401, json: { error: { message: "Incorrect API key provided", code: "invalid_api_key" } } }));
  await assert.rejects(openaiModels("bad"), /GPT: the API key is not valid/);
});

// ---- DeepL: the line's context, the glossary ----
test("DeepL: one context a request — lines that share it go together; the context is plain sentences", async () => {
  assert.equal(deeplContext({ speaker: "Daro", speakerGender: "m", listener: "Zoe", listenerGender: "f", scene: "Camp" }),
    "A line from a video game. Daro (male) says this to Zoe (female). Scene: Camp.");
  assert.equal(deeplContext({ max: 20 }), "", "a length limit alone is no context");
  mockFetch((url, opts, req) => ({ json: { translations: req.text.map((t) => ({ text: `[uk] ${t}` })) } }));
  const ctx = [{ speaker: "Daro" }, null, { speaker: "Daro" }, null];
  const out = await deeplTranslateMany(["Hi", "Menu", "Bye", "Quit"], "en", "uk", { key: "k:fx", contexts: ctx });
  assert.deepEqual(out, ["[uk] Hi", "[uk] Menu", "[uk] Bye", "[uk] Quit"]);
  assert.deepEqual(calls.map((c) => [c.json.text, c.json.context]), [[["Hi", "Bye"], "A line from a video game. Daro says this."], [["Menu", "Quit"], undefined]]);
});

test("DeepL: the glossary's translated terms become a DeepL glossary, made once and reused; a refused one is dropped", async () => {
  const old = (n, t) => ({ glossary_id: `old${n}`, name: `LocaForge en-uk ${"0".repeat(11)}${n}`, creation_time: t });
  let made = 0;
  mockFetch((url, opts, req) => {
    if (url.endsWith("/v3/glossaries") && opts.method === "GET") return { json: { glossaries: [old(1, "2026-01-01"), old(2, "2026-02-01"), old(3, "2026-03-01"), old(4, "2026-04-01"), old(5, "2026-05-01"), { glossary_id: "x", name: "Someone else's" }] } };
    if (url.endsWith("/v3/glossaries") && opts.method === "POST") { made++; return { status: 201, json: { glossary_id: "g-new", name: req.name } }; }
    if (opts.method === "DELETE") return { status: 204 };
    return { json: { translations: req.text.map((t) => ({ text: `[uk] ${t}` })) } };
  });
  const glossary = [{ term: "Zoe", translation: "Зої" }, { term: "zoe", translation: "Зоя" }, { term: "Shard", translation: "" }, { term: "Mana\tCore", translation: "Ядро мани" }];
  await deeplTranslateMany(["Zoe found it"], "en", "uk", { key: "k2:fx", glossary });
  const post = calls.find((c) => c.url.endsWith("/v3/glossaries") && c.opts.method === "POST").json;
  assert.match(post.name, /^LocaForge en-uk [0-9a-f]{12}$/);
  assert.deepEqual(post.dictionaries, [{ source_lang: "en", target_lang: "uk", entries: "Zoe\tЗої\nMana Core\tЯдро мани", entries_format: "tsv" }],
    "only terms with a translation, a term once, no tab inside a cell");
  assert.equal(calls.find((c) => c.url.endsWith("/v2/translate")).json.glossary_id, "g-new");
  assert.deepEqual(calls.filter((c) => c.opts.method === "DELETE").map((c) => c.url.split("/").pop()), ["old1"], "the newest 5 of the pair kept");
  const first = calls.length;
  await deeplTranslateMany(["Zoe again"], "en", "uk", { key: "k2:fx", glossary });
  assert.equal(made, 1, "the same terms → the same glossary, not made again");
  assert.equal(calls.slice(first).filter((c) => c.url.endsWith("/v3/glossaries")).length, 0, "nor looked up again");
  // /v2/translate refuses the glossary → the lines again without it; never again this session
  mockFetch((url, opts, req) => (req?.glossary_id ? { status: 400, json: { message: "Glossary not found" } } : { json: { translations: req.text.map((t) => ({ text: `[uk] ${t}` })) } }));
  assert.deepEqual(await deeplTranslateMany(["Zoe"], "en", "uk", { key: "k2:fx", glossary }), ["[uk] Zoe"]);
  await deeplTranslateMany(["Zoe once more"], "en", "uk", { key: "k2:fx", glossary });
  assert.deepEqual(calls.map((c) => !!c.json?.glossary_id), [true, false, false]);
});

// ---- the AI helper: the glossary's search, the AI review ----
test("the AI helper's engine names; asking a cloud model without its key says where to add one", async () => {
  assert.deepEqual(parseEngine("claude:claude-opus-5-5"), { kind: "claude", model: "claude-opus-5-5" });
  assert.deepEqual(parseEngine("qwen3:32b"), { kind: "ollama", model: "qwen3:32b" });
  assert.deepEqual(parseEngine("ollama:qwen3:32b"), { kind: "ollama", model: "qwen3:32b" });
  assert.equal(parseEngine(""), null);
  assert.equal(parseEngine("ollama:"), null);
  assert.deepEqual([isCloudEngine(parseEngine("openai:gpt-6-luna")), isCloudEngine(parseEngine("qwen3:32b"))], [true, false]);
  await assert.rejects(askJson(parseEngine("claude:claude-opus-5-5"), { user: "x" }), /Claude: no API key — add it in Settings/);
});

test("Gemini as the AI helper: the JSON Schema in Gemini's own dialect", async () => {
  mockFetch(() => ({ json: { candidates: [{ content: { parts: [{ text: "{\"issues\":[]}" }] } }] } }));
  assert.equal(await geminiAsk("k", { system: "S", user: "U", schema: REVIEW_SCHEMA }), "{\"issues\":[]}");
  const req = calls[0].json;
  assert.deepEqual(req.generationConfig.responseSchema, { type: "OBJECT", properties: { issues: { type: "ARRAY", items: { type: "OBJECT",
    properties: { id: { type: "INTEGER" }, issue: { type: "STRING" }, fix: { type: "STRING" } }, required: ["id", "issue", "fix"] } } }, required: ["issues"] });
  assert.equal(req.systemInstruction.parts[0].text, "S");
});

test("the glossary through a cloud model: the schema asked for, the answers merged; three failures in a row end it with the reason", async () => {
  const asked = [];
  const ask = async (prompt, schema) => {
    asked.push(schema);
    return JSON.stringify({ entries: [{ term: "Zoe", type: "character", gender: "f", translation: "Зої", note: "the heroine" }, { term: "Made up", type: "term", gender: "?", translation: "x", note: "" }] });
  };
  const texts = ["Zoe looks around.", "Zoe smiles at Daro.", "Daro waves."];
  const terms = await buildGlossary(texts, { ask, chunkSize: 2 });
  assert.deepEqual(terms.map((g) => [g.term, g.gender, g.translation]), [["Zoe", "f", "Зої"]], "a term the source doesn't have is dropped");
  assert.equal(asked.length, 2);
  assert.equal(asked[0], GLOSSARY_SCHEMA);
  const failing = async () => { throw new Error("Claude: the API key is not valid"); };
  await assert.rejects(buildGlossary(texts.concat(texts, texts), { ask: failing, chunkSize: 1 }), /the API key is not valid/);
});

test("AI review through a cloud model: the instant checks first, then 25 lines a request; only real fixes kept", async () => {
  const items = [
    { key: "a", source: "Play", target: "Play" },                                  // untranslated → instant
    { key: "b", source: "Place a mine", target: "Постав шахту", ctx: { speaker: "Daro", speakerGender: "m" } },
    { key: "c", source: "Health", target: "Здоров'я" },
    { key: "d", source: "Back", target: "Назад" },
  ];
  const sent = [];
  const ask = async (system, user, schema) => {
    sent.push({ system, user, schema });
    return JSON.stringify({ issues: [{ id: 0, issue: "wrong sense: a mine is an explosive", fix: "Постав міну" }, { id: 2, issue: "fine actually", fix: "назад" }] });
  };
  const progress = [];
  const r = await cloudReviewMany(items, "en", "uk", ask, { glossary: [{ term: "Back", translation: "Назад" }], onProgress: (d, t) => progress.push([d, t]) });
  assert.equal(r.tier, "cloud");
  assert.equal(r.reason, "done");
  assert.deepEqual(r.issues.map((x) => x.key).sort(), ["a", "b"], "a fix that only changes the case is no issue");
  assert.equal(r.issues.find((x) => x.key === "b").fix, "Постав міну");
  assert.equal(sent.length, 1, "three lines, one request");
  assert.equal(sent[0].schema, REVIEW_SCHEMA);
  assert.match(sent[0].user, /Known game terms that must be used: "Back" → "Назад"/);
  assert.deepEqual(JSON.parse(sent[0].user.replace(/^[\s\S]*?(?=\[\{)/, ""))[0], { id: 0, source: "Place a mine", target: "Постав шахту", speaker: "Daro", speakerGender: "male" });
  assert.match(sent[0].system, /senior Ukrainian video-game localization reviewer/);
  assert.deepEqual(progress.at(-1), [4, 4]);
  // the service refuses mid-way → the review ends with what was done and why
  const many = Array.from({ length: 60 }, (_, i) => ({ key: `k${i}`, source: `Line ${i}`, target: `Рядок ${i}` }));
  let n = 0;
  const flaky = async () => { if (++n === 2) throw new Error("Claude: the rate limit is reached for now"); return "{\"issues\":[]}"; };
  const r2 = await cloudReviewMany(many, "en", "uk", flaky, {});
  assert.deepEqual([r2.reason, r2.reviewed.length, r2.error], ["error", 25, "Claude: the rate limit is reached for now"]);
});

test("the answer's JSON is read from a bare array or {lines}", () => {
  assert.deepEqual([...readLines("[{\"id\":0,\"text\":\"a\"}]", "X")], [[0, "a"]]);
  assert.deepEqual([...readLines("Sure! {\"lines\":[{\"id\":\"1\",\"text\":\"b\"}]} Done.", "X")], [[1, "b"]]);
  assert.throws(() => readLines("no json", "X"), /X: the answer isn't the JSON asked for/);
  // a line without a real id is no line: Number(null) is 0, and it took line 0's place
  const odd = [{ id: null, text: "x" }, { id: "", text: "y" }, { id: false, text: "z" }, { id: 2.5, text: "h" }, { id: -1, text: "n" }, { id: 3, text: "ok" }];
  assert.deepEqual([...readLines(JSON.stringify(odd), "X")], [[3, "ok"]]);
});

// ---- the routes ----
const APP = `_test_b8_${process.pid}`;
let server, base;
before(async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  const { handleRequest } = await import("../src/server/routes.mjs");
  await loadPlugins();
  store.setSource(APP, "B8", { source: "en", files: [{ file: "ui", entries: [
    { key: "a", source: "Place a mine", speaker: "Daro" }, { key: "b", source: "Back" }, { key: "c", source: "Zoe smiles." },
  ] }] });
  store.setEntry(APP, "uk", "ui", "a", "Постав шахту");
  store.setEntry(APP, "uk", "ui", "b", "Назад");
  // a port fetch refuses to call ("bad port": 5060, 6000, 6666…) can come up when the system's dynamic range is wide
  const BAD_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
  for (;;) {
    server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
    await listenLoopback(server);
    if (!BAD_PORTS.has(server.address().port)) break;
    server.close();
  }
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});
const post = async (p, body) => { const r = await realFetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const get = async (p) => (await realFetch(base + p)).json();
async function finished(p) {
  for (let i = 0; i < 200; i++) { const s = await get(p); if (s.finished) return s; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("the job didn't finish");
}

test("/api/mt-keys: a Claude key is checked (the models list, free) before it is stored; the page gets ids and names only", async () => {
  mockFetch(() => ({ status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } }));
  const bad = await post("/api/mt-keys", { name: "claude", key: "sk-ant-wrong" });
  assert.deepEqual([bad.status, bad.body.error], [400, "Claude: the API key is not valid"]);
  assert.equal(getKey("claude"), null, "a refused key is not stored");
  mockFetch(() => ({ json: CLAUDE_MODELS }));
  const ok = await post("/api/mt-keys", { name: "claude", key: "sk-ant-good-4321" });
  assert.deepEqual([ok.status, ok.body.keys.claude, ok.body.defaultModel], [200, { set: true, tail: "4321" }, CLAUDE_DEFAULT]);
  assert.deepEqual(ok.body.models[0], { id: "claude-opus-5-5", label: "Claude Opus 5.5" });
  assert.deepEqual(ok.body.models[2], { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", deprecated: true });
  assert.ok(!JSON.stringify(ok.body).includes("sk-ant-good"), "the key never comes back");
  const info = await get("/api/mt-engine?name=claude");
  assert.deepEqual([info.set, info.models.length], [true, 3]);
});

test("/api/translate-batch with Claude; /api/review-build and /api/glossary-build through a cloud model", async () => {
  setKey("claude", "sk-ant-route");
  setKey("openai", "sk-route");
  mockFetch((url, opts, req) => {
    if (url.endsWith("/models?limit=1000")) return { json: CLAUDE_MODELS };
    if (url.endsWith("/messages")) return { json: claudeLines(req) };
    // GPT as the AI helper: the review answers for its lines, the glossary search lists Zoe
    if (/reviewer/.test(req.instructions || "")) return { json: gptLines(req, JSON.stringify({ issues: [{ id: 0, issue: "a mine is an explosive", fix: "Постав міну" }] })) };
    return { json: gptLines(req, JSON.stringify({ entries: [{ term: "Zoe", type: "character", gender: "f", translation: "Зої", note: "" }] })) };
  });
  const tr = await post("/api/translate-batch", { texts: ["Hello", "Bye"], from: "en", to: "uk", provider: "claude", model: "claude-opus-5-5" });
  assert.deepEqual(tr.body.translations, ["UK:Hello", "UK:Bye"]);
  const rb = await post("/api/review-build", { appid: APP, engine: "openai:gpt-6-luna", target: "uk", file: "ui" });
  assert.deepEqual([rb.status, rb.body.total], [200, 2]);
  const rs = await finished(`/api/review-progress?appid=${APP}`);
  assert.equal(rs.error, null);
  assert.deepEqual(rs.result.issues, [{ key: "a", issue: "a mine is an explosive", fix: "Постав міну" }]);
  const sent = calls.find((c) => /reviewer/.test(c.json?.instructions || "")).json;
  assert.equal(sent.model, "gpt-6-luna");
  assert.equal(JSON.parse(sent.input.replace(/^[\s\S]*?(?=\[\{)/, ""))[0].speaker, "Daro", "the line's context goes to the reviewer");
  const gb = await post("/api/glossary-build", { appid: APP, engine: "openai:gpt-6-luna", to: "uk" });
  assert.deepEqual([gb.status, gb.body.chunks], [200, 1], "a cloud model reads 120 lines a request");
  const gs = await finished(`/api/glossary-progress?appid=${APP}`);
  assert.deepEqual([gs.error, gs.result.count], [null, 1]);
  assert.equal(store.getGlossary(APP)[0].term, "Zoe");
  assert.equal((await post("/api/review-build", { appid: APP })).status, 400, "no engine, no review");
  setKey("claude", ""); setKey("openai", "");
});
