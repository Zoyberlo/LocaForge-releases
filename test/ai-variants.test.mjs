// Roadmap B12 from the window (2026-12-12): the AI helper's variants for one line (src/translate/variants.mjs,
// POST /api/variants). Every variant is checked as a line is; the answer is a question on the line with the variants,
// never a change of the line. The model here is a stub of Ollama's /api/generate.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { pickVariants, variantsPrompt, askVariants } from "../src/translate/variants.mjs";
import { HOST } from "../src/translate/ollama.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const A = `_test_aivariants_${process.pid}`;
let server, base, answer = null, asked = null;
const realFetch = globalThis.fetch;
before(async () => {
  store.setSource(A, "AI Variants", { source: "en", files: [{ file: "UI", entries: [
    { key: "pet", source: "Pet the <b>{0}</b>", speaker: "Bosco" }, { key: "dev", source: "Debug" },
  ] }] });
  store.setEntry(A, "uk", "UI", "pet", "Погладити <b>{0}</b>", { mt: true });
  store.setSkip(A, "uk", "UI", "dev", true);
  globalThis.fetch = async (u, o) => {
    if (!String(u).startsWith(HOST)) return realFetch(u, o);
    asked = JSON.parse(o.body);
    return new Response(JSON.stringify({ response: JSON.stringify(answer) }), { status: 200 });
  };
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  globalThis.fetch = realFetch;
  server?.close();
  for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true });
});
const post = async (p, body) => {
  const r = await realFetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("the model's variants checked as a line: markup, ы э ъ ё, the current text, repeats, at most 3", () => {
  const r = pickVariants({ note: "Дія чи звертання", variants: ["Погладити <b>{0}</b>", "Попестити <b>{0}</b>", "Погладь {0}", "Пэстить <b>{0}</b>",
    "Попестити <b>{0}</b>", "Приголубити <b>{0}</b>", "Обійняти <b>{0}</b>", "Почухати <b>{0}</b>", 7] },
    { source: "Pet the <b>{0}</b>", target: "Погладити <b>{0}</b>", to: "uk" });
  assert.equal(r.note, "Дія чи звертання");
  assert.deepEqual(r.variants, ["Попестити <b>{0}</b>", "Приголубити <b>{0}</b>", "Обійняти <b>{0}</b>"]);
  assert.deepEqual(r.dropped.map((d) => d.reason), ["markup", "russian-letters", "too-many"]);
});

test("the request names the line, the current text, the context and the glossary", async () => {
  const { system, user } = variantsPrompt({ source: "Pet", target: "Погладити", from: "en", to: "uk", ctx: { speaker: "Bosco", speakerGender: "male" },
    terms: [{ term: "Bosco", translation: "Боско" }] });
  assert.match(system, /Ukrainian/);
  assert.match(user, /SOURCE: Pet/); assert.match(user, /CURRENT: Погладити/); assert.match(user, /speaker: Bosco \(male\)/); assert.match(user, /Bosco = Боско/);
  const r = await askVariants({ source: "Pet", target: "", to: "uk" }, async () => 'Sure: {"note":"n","variants":["Пестити"]}');
  assert.deepEqual(r.variants, ["Пестити"]);
});

test("POST /api/variants: a question with the variants on the line, the line itself as it was", async () => {
  answer = { note: "Дія чи тварина", variants: ["Попестити <b>{0}</b>", "Улюбленець {0}"] };
  const r = await post("/api/variants", { appid: A, locale: "uk", file: "UI", key: "pet", engine: "ollama:test-model" });
  assert.equal(r.status, 200);
  assert.equal(asked.model, "test-model");
  assert.match(asked.prompt, /CURRENT: Погладити <b>\{0\}<\/b>/);
  const q = r.body.thread.at(-1);
  assert.deepEqual([q.kind, q.text, q.variants, q.author], ["question", "Дія чи тварина", ["Попестити <b>{0}</b>"], "AI · test-model"]);
  assert.equal(r.body.dropped[0].reason, "markup");
  const loc = store.getLocale(A, "uk");
  assert.equal(loc.entries.UI.pet, "Погладити <b>{0}</b>");
  assert.equal(loc.mt.UI.pet, true);
  answer = { note: "x", variants: ["Улюбленець"] };
  assert.equal((await post("/api/variants", { appid: A, locale: "uk", file: "UI", key: "pet", engine: "ollama:test-model" })).body.code, "no-variants");
  assert.equal((await post("/api/variants", { appid: A, locale: "uk", file: "UI", key: "pet", engine: "" })).body.code, "no-ai");
  assert.equal((await post("/api/variants", { appid: A, locale: "uk", file: "UI", key: "dev", engine: "ollama:m" })).body.code, "skipped");
  assert.equal((await post("/api/variants", { appid: A, locale: "uk", file: "UI", key: "nope", engine: "ollama:m" })).status, 404);
  assert.equal((await post("/api/variants", { appid: A, locale: "ru", file: "UI", key: "pet", engine: "ollama:m" })).status, 400);
});
