// Machine translation engines (roadmap B8 + the beta run's findings): the game's markup masked from every engine
// (src/translate/mask.mjs), Google in batches with the one-line fallback, Gemini and DeepL with the user's own keys
// (mt-keys.json, never sent back whole). fetch is replaced: no network, no real key.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-mt-"));
process.env.LOCAFORGE_MT_KEYS = path.join(tmp, "mt-keys.json");     // before the modules read it
const { maskMarkup, unmaskMarkup, firstLetterAt } = await import("../src/translate/mask.mjs");
const { gtranslateMany, gtranslate } = await import("../src/translate/gtranslate.mjs");
const { geminiModels, geminiTranslateMany, parseAnswer, GEMINI_DEFAULT } = await import("../src/translate/gemini.mjs");
const { deeplTranslateMany, deeplUsage, toXml, fromXml, deeplCode } = await import("../src/translate/deepl.mjs");
const { getKey, setKey, keyInfo } = await import("../src/translate/mtkeys.mjs");

const realFetch = globalThis.fetch;
let calls = [];
/** Replace fetch: `answer(url, opts, body)` → { status, json } (or a text). */
function mockFetch(answer) {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(url, opts);       // the test's own server
    const body = typeof opts.body === "string" ? opts.body : "";
    calls.push({ url: u, opts, body });
    const r = await answer(u, opts, body);
    return new Response(typeof r.json === "undefined" ? r.text ?? "" : JSON.stringify(r.json), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  };
}
after(() => { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

test("the markup is masked as numbered marks and comes back; a lost mark is counted", () => {
  const src = "Use your <b>Skill Points</b> [icon] — {0} left, %d%%\\n<shout>Go!";
  const m = maskMarkup(src);
  assert.equal(m.text, "Use your {0}Skill Points{1} {2} — {3} left, {4}%%{5}{6}Go!");
  assert.deepEqual(m.marks, ["<b>", "</b>", "[icon]", "{0}", "%d", "\\n", "<shout>"]);
  assert.equal(unmaskMarkup("Ось {0}очки{1} {2} — {3}, { 4 }%%{5}{6}Вперед!", m.marks).text, "Ось <b>очки</b> [icon] — {0}, %d%%\\n<shout>Вперед!");
  assert.deepEqual(unmaskMarkup("Ось {0}очки", m.marks), { text: "Ось <b>очки", lost: 6 });
  assert.equal(firstLetterAt("<shout>Daro!"), 7);
  assert.equal(firstLetterAt("{0} 42"), -1);
});

test("Google: one request for a batch, the markup masked, a capital kept; a failed batch goes line by line", async () => {
  mockFetch((url, opts, body) => {
    if (url.includes("clients5.google.com")) {
      const qs = new URLSearchParams(body).getAll("q");
      return { json: qs.map((q) => q.replace("Sword", "меч").replace("Use your", "Використайте свої").replace("Main menu", "Головне меню")) };
    }
    return { status: 500 };
  });
  const out = await gtranslateMany(["Sword", "Use your {0} [icon] now", "", "Main menu"], "en", "uk");
  assert.deepEqual(out, ["Меч", "Використайте свої {0} [icon] now", "", "Головне меню"]);
  assert.equal(calls.length, 1, "three lines, one request");
  assert.deepEqual(new URLSearchParams(calls[0].body).getAll("q"), ["Sword", "Use your {0} {1} now", "Main menu"]);
  // the batch endpoint refuses → the gtx endpoint, one line at a time
  mockFetch((url) => (url.includes("clients5") ? { status: 400 } : { json: [[["Привіт", "Hello"]]] }));
  assert.deepEqual(await gtranslateMany(["Hello", "Hello"], "en", "uk"), ["Привіт", "Привіт"]);
  assert.equal(calls.filter((c) => c.url.includes("translate_a/single")).length, 2);
  mockFetch(() => ({ status: 400 }));
  await assert.rejects(gtranslate("Hello", "en", "uk"), /no answer from Google/);
});

test("Gemini: models of the key, the default first", async () => {
  mockFetch(() => ({ json: { models: [
    { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    { name: `models/${GEMINI_DEFAULT}`, supportedGenerationMethods: ["generateContent", "countTokens"] },
    { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
    { name: "models/gemini-3.1-flash-tts", supportedGenerationMethods: ["generateContent"] },
  ] } }));
  assert.deepEqual((await geminiModels("k")).map((m) => m.id), [GEMINI_DEFAULT, "gemini-3.8-flash"]);
  assert.equal(calls[0].opts.headers["x-goog-api-key"], "k", "the key travels in a header, not the URL");
  assert.ok(!calls[0].url.includes("k="));
});

test("Gemini: lines with their context and glossary in, JSON out, the markup back; a missed line is null", async () => {
  let asked;
  mockFetch((url, opts, body) => {
    asked = JSON.parse(body);
    const items = JSON.parse(asked.contents[0].parts[0].text.replace(/^[\s\S]*?(?=\[\{)/, ""));
    const answer = items.filter((x) => x.id !== 1).map((x) => ({ id: x.id, text: `UK:${x.text}` }));   // ids count the non-empty lines: 1 = "Third"
    return { json: { candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify(answer) + "\n```" }] } }] } };
  });
  const glossary = [{ term: "Zoe", translation: "Зої", type: "character", gender: "f" }];
  const out = await geminiTranslateMany(["Hi, <shout>Zoe!", "", "Third", "Fourth [icon]"], "en", "uk",
    { key: "k", glossary, contexts: [{ speaker: "Daro", speakerGender: "m", listener: "Zoe", listenerGender: "f", max: 30 }, null, null, null] });
  assert.deepEqual(out, ["UK:Hi, <shout>Zoe!", "", null, "UK:Fourth [icon]"]);
  assert.match(calls[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.match(asked.systemInstruction.parts[0].text, /into Ukrainian[\s\S]*Copy each mark exactly[\s\S]*apostrophe ’/);
  assert.match(asked.contents[0].parts[0].text, /Zoe → Зої/);
  const sent = JSON.parse(asked.contents[0].parts[0].text.replace(/^[\s\S]*?(?=\[\{)/, ""));
  assert.deepEqual(sent[0], { id: 0, text: "Hi, {0}Zoe!", speaker: "Daro", speakerGender: "male", listener: "Zoe", listenerGender: "female", max: 30 });
  assert.equal(asked.generationConfig.responseMimeType, "application/json");
});

test("Gemini: the per-minute limit waits as asked and retries; a bad key says so", async () => {
  let n = 0;
  mockFetch(() => (n++ === 0
    ? { status: 429, json: { error: { code: 429, message: "Resource exhausted", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "0.05s" }] } } }
    : { json: { candidates: [{ content: { parts: [{ text: "[{\"id\":0,\"text\":\"Так\"}]" }] } }] } }));
  assert.deepEqual(await geminiTranslateMany(["Yes"], "en", "uk", { key: "k" }), ["Так"]);
  assert.equal(n, 2);
  mockFetch(() => ({ status: 400, json: { error: { code: 400, message: "API key not valid. Please pass a valid API key." } } }));
  await assert.rejects(geminiTranslateMany(["Yes"], "en", "uk", { key: "bad" }), /the API key is not valid/);
  await assert.rejects(geminiTranslateMany(["Yes"], "en", "uk", {}), /no API key/);
  assert.throws(() => parseAnswer({ candidates: [{ finishReason: "SAFETY" }] }), /no answer \(SAFETY\)/);
});

test("DeepL: the markup as <x/> tags, the rest escaped; the free endpoint for a :fx key; a used-up month says so", async () => {
  assert.equal(toXml("A <b>b</b> & {0}").xml, "A <x id=\"0\"/>b<x id=\"1\"/> &amp; <x id=\"2\"/>");
  const { marks } = toXml("A <b>b</b> & {0}");
  assert.equal(fromXml("Б <x id=\"0\"/>б<x id=\"1\" /> &amp; <x id=\"2\"></x>", marks), "Б <b>б</b> & {0}");
  // a numeric entity too (an apostrophe as &#39; / &#x27;); an escaped one stays escaped
  assert.equal(fromXml("Це &#39;так&#x27; &amp;#39; &#0;", {}), "Це 'так' &#39; &#0;");
  assert.deepEqual([deeplCode("uk", { target: true }), deeplCode("en"), deeplCode("en", { target: true }), deeplCode("pt-BR", { target: true })], ["UK", "EN", "EN-US", "PT-BR"]);
  let asked;
  mockFetch((url, opts, body) => {
    if (url.endsWith("/v2/usage")) return { json: { character_count: 1234, character_limit: 500000 } };
    asked = JSON.parse(body);
    return { json: { translations: asked.text.map((t) => ({ text: t.replace("Hello", "Привіт") })) } };
  });
  assert.deepEqual(await deeplTranslateMany(["Hello <b>you</b>", "", "Hello & bye"], "en", "uk", { key: "abc:fx" }), ["Привіт <b>you</b>", "", "Привіт & bye"]);
  assert.match(calls[0].url, /^https:\/\/api-free\.deepl\.com\/v2\/translate$/);
  assert.equal(calls[0].opts.headers.Authorization, "DeepL-Auth-Key abc:fx");
  assert.deepEqual([asked.target_lang, asked.source_lang, asked.tag_handling], ["UK", "EN", "xml"]);
  assert.deepEqual(await deeplUsage("abc:fx"), { count: 1234, limit: 500000 });
  mockFetch(() => ({ status: 456, json: { message: "Quota exceeded" } }));
  await assert.rejects(deeplTranslateMany(["Hi"], "en", "uk", { key: "pro-key" }), /allowance is used up/);
  assert.match(calls[0].url, /^https:\/\/api\.deepl\.com\//, "a Pro key goes to api.deepl.com");
  // two contexts = two requests; the month runs out on the second: the first's lines come with the error (e.partial)
  let n = 0;
  mockFetch((url, opts, body) => (++n === 1 ? { json: { translations: JSON.parse(body).text.map(() => ({ text: "Так" })) } } : { status: 456, json: { message: "Quota exceeded" } }));
  const e = await deeplTranslateMany(["Yes", "No"], "en", "uk", { key: "pro-key", contexts: [{ speaker: "Ana" }, { speaker: "Bo" }] }).catch((x) => x);
  assert.match(e.message, /allowance is used up/);
  assert.deepEqual(e.partial, ["Так", null]);
});

test("keys: stored in mt-keys.json, shown only by their last 4 characters, removed with an empty key", () => {
  assert.deepEqual(keyInfo(), { gemini: { set: false }, deepl: { set: false }, claude: { set: false }, openai: { set: false } });
  setKey("gemini", "  AIza-secret-1234  ");
  assert.equal(getKey("gemini"), "AIza-secret-1234");
  assert.deepEqual(keyInfo().gemini, { set: true, tail: "1234" });
  setKey("gemini", "");
  assert.equal(getKey("gemini"), null);
  assert.throws(() => setKey("bing", "x"), /unknown engine/);
});

// ---- the routes: a key is checked before it is stored; a batch goes to the engine the editor names ----
let server, base;
before(async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  const { handleRequest } = await import("../src/server/routes.mjs");
  await loadPlugins();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
const post = async (p, body) => { const r = await realFetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test("/api/mt-keys checks a key with its service before storing it; /api/translate-batch uses the engine named", async () => {
  mockFetch((url) => (url.endsWith("/v2/usage") ? { status: 403, json: { message: "Forbidden" } } : { status: 500 }));
  const bad = await post("/api/mt-keys", { name: "deepl", key: "wrong:fx" });
  assert.deepEqual([bad.status, bad.body.error], [400, "DeepL: the API key is not valid"]);
  assert.equal(getKey("deepl"), null, "a refused key is not stored");
  mockFetch((url, opts, body) => (url.endsWith("/v2/usage") ? { json: { character_count: 10, character_limit: 500000 } }
    : { json: { translations: JSON.parse(body).text.map((t) => ({ text: `[uk] ${t}` })) } }));
  const ok = await post("/api/mt-keys", { name: "deepl", key: "good-key-9876:fx" });
  assert.deepEqual([ok.status, ok.body.keys.deepl, ok.body.usage.limit, ok.body.free], [200, { set: true, tail: ":fx".padStart(4, "6") }, 500000, true]);
  assert.ok(!JSON.stringify(ok.body).includes("good-key"), "the key never comes back");
  const tr = await post("/api/translate-batch", { texts: ["Hello", "Bye"], from: "en", to: "uk", provider: "deepl" });
  assert.deepEqual(tr.body.translations, ["[uk] Hello", "[uk] Bye"]);
  // the month runs out part-way (two contexts = two requests): a 502 with the reason AND the lines that came first —
  // the editor saves those (they were paid for)
  let n = 0;
  mockFetch((url, opts, body) => (++n === 1 ? { json: { translations: JSON.parse(body).text.map((t) => ({ text: `[uk] ${t}` })) } } : { status: 456, json: { message: "Quota exceeded" } }));
  const part = await post("/api/translate-batch", { texts: ["Hello", "Bye"], contexts: [{ speaker: "Ana" }, { speaker: "Bo" }], from: "en", to: "uk", provider: "deepl", appid: "_nope_" });
  assert.deepEqual([part.status, /allowance is used up/.test(part.body.error), part.body.translations], [502, true, ["[uk] Hello", null]]);
  assert.equal((await post("/api/mt-keys", { name: "deepl", key: "" })).body.keys.deepl.set, false);
  const none = await post("/api/translate-batch", { texts: ["Hello"], from: "en", to: "uk", provider: "gemini" });
  assert.deepEqual([none.status, /no API key/.test(none.body.error)], [502, true]);
});

test("translateInBatches: a refusal part-way carries what the earlier batches gave (e.partial) — they were paid for", async () => {
  const { translateInBatches } = await import("../src/translate/llm.mjs");
  let calls = 0;
  const ask = async (items) => {
    if (++calls === 2) throw Object.assign(new Error("quota"), { status: 429 });
    return new Map(items.map((x) => [x.id, x.text.toUpperCase()]));
  };
  const err = await translateInBatches(["a", "b", "", "c", "d"], { lines: 2 }, ask).catch((e) => e);
  assert.equal(err.message, "quota");
  assert.deepEqual(err.partial, ["A", "B", "", null, null], "the first batch kept, the refused one null, a blank line as it was");
});
