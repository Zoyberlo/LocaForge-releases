// Inventory 16 (2026-12-05), the translation engines, the memory, the history, the review: DEF-203..211 — each test
// failed on the code before its fix. No network: fetch is stubbed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { buildGlossary } from "../src/translate/glossary.mjs";
import { appendHistory, lineHistory } from "../src/translate/history.mjs";
import { glossaryTermIssue, deterministicIssue, reviewTier } from "../src/translate/review.mjs";
import { genderFix } from "../src/translate/genderfix.mjs";
import { ollamaTranslate } from "../src/translate/ollama.mjs";
import { geminiTranslateMany } from "../src/translate/gemini.mjs";
import { adaptMarkup } from "../src/translate/tm.mjs";

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

test("DEF-203: /api/glossary-build and /api/review-build refuse a Russian target (400), as every other route", async () => {
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const post = (p, body) => realFetch(`http://127.0.0.1:${server.address().port}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const [p, body] of [["/api/glossary-build", { appid: "t16none", engine: "ollama:m", to: "ru" }], ["/api/review-build", { appid: "t16none", engine: "ollama:m", target: "ru-RU" }]]) {
      const r = await post(p, body);
      assert.equal(r.status, 400, p);
      assert.equal((await r.json()).russian, true, p);
    }
  } finally { server.closeAllConnections?.(); server.close(); }
  await assert.rejects(buildGlossary(["Anna came"], { toLang: "ru", ask: async () => "{}" }), /Russian/i);   // the backstop
});

test("DEF-204: a glossary build keeps the terms of a Japanese, Korean or Greek source (not only Latin lower case)", async () => {
  for (const [line, term] of [["勇者アスカが来た。", "アスカ"], ["용사 미나가 왔다.", "미나"], ["Η Ελένη ήρθε.", "Ελένη"], ["Anna came home.", "Anna"]]) {
    const terms = await buildGlossary([line], { toLang: "uk", ask: async () => JSON.stringify({ entries: [{ term, type: "character", gender: "f", translation: "X", note: "" }] }) });
    assert.equal(terms.length, 1, term);
  }
  const codes = await buildGlossary(["HP and MP"], { toLang: "uk", ask: async () => JSON.stringify({ entries: [{ term: "HP", type: "term", gender: "?", translation: "ОЗ", note: "" }] }) });
  assert.equal(codes.length, 0);                              // an all-caps code is still not a term
});

test("DEF-205: a record appended after a torn last history line is kept", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf16h-"));
  try {
    appendHistory(dir, "uk", [{ f: "a", k: "1", v: "one", o: "own" }]);
    fs.appendFileSync(path.join(dir, "history-uk.jsonl"), '{"t":1,"f":"a","k":"1","v":"torn');   // a crash mid-append
    appendHistory(dir, "uk", [{ f: "a", k: "1", v: "after-torn", o: "own" }]);
    assert.deepEqual(lineHistory(dir, "uk", "a", "1").map((x) => x.v).sort(), ["after-torn", "one"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("DEF-206: the review's glossary check finds a term that starts or ends outside ASCII letters", () => {
  assert.ok(glossaryTermIssue("勇者の剣を探す", "Знайти меч", [{ term: "勇者の剣", translation: "Клинок героя" }]));
  assert.ok(glossaryTermIssue("Éclair is here", "Блискавка тут", [{ term: "Éclair", translation: "Еклер" }]));
  assert.ok(glossaryTermIssue("Meet Dr. Who today", "Зустрінь лікаря сьогодні", [{ term: "Dr.", translation: "Доктор" }]));
  assert.equal(glossaryTermIssue("Meet Dr. Who today", "Зустрінь Доктора сьогодні", [{ term: "Dr.", translation: "Доктор" }]), null);
  assert.equal(glossaryTermIssue("Examine it", "Огляньте", [{ term: "Exa", translation: "Екза" }]), null);   // not inside a word
  assert.equal(glossaryTermIssue("용사 미나가 왔다", "Прийшла героїня Міна", [{ term: "미나", translation: "Міна" }]), null);   // Korean, a particle after
  assert.ok(glossaryTermIssue("용사 미나가 왔다", "Прийшла героїня", [{ term: "미나", translation: "Міна" }]));
});

test("DEF-207: the gender fix keeps the translation when the model's answer drops its markup or rewrites it", async () => {
  const glossary = [{ term: "Ell", type: "character", gender: "f", translation: "Ел" }];
  globalThis.fetch = async () => json({ response: "Ел втомився" });                 // {0} lost
  assert.equal(await genderFix("Ell is tired {0}", "Ел втомився {0}", glossary, "uk", "m"), "Ел втомився {0}");
  globalThis.fetch = async () => json({ response: "Ел дуже-дуже втомилася, бо цілий день працювала в полі разом з усіма" });   // a rewrite
  assert.equal(await genderFix("Ell is tired", "Ел втомився", glossary, "uk", "m"), "Ел втомився");
  globalThis.fetch = async () => json({ response: "Ел втомилася {0}" });           // a real fix still goes through
  assert.equal(await genderFix("Ell is tired {0}", "Ел втомився {0}", glossary, "uk", "m"), "Ел втомилася {0}");
});

test("DEF-208: a local model's answer loses a quote only when the quotes wrap all of it, and the line had none", async () => {
  globalThis.fetch = async () => json({ response: '"Hello," she said.' });
  assert.equal(await ollamaTranslate('"Привіт," сказала вона.', "uk", "en", "m"), '"Hello," she said.');
  globalThis.fetch = async () => json({ response: "'Tis the season" });
  assert.equal(await ollamaTranslate("Сезон", "uk", "en", "m"), "'Tis the season");
  globalThis.fetch = async () => json({ response: '"Hello"' });                     // the model wrapped a bare line
  assert.equal(await ollamaTranslate("Привіт", "uk", "en", "m"), "Hello");
  globalThis.fetch = async () => json({ response: '"Hello"' });                     // the line itself is quoted
  assert.equal(await ollamaTranslate('"Привіт"', "uk", "en", "m"), '"Hello"');
  const glossary = [{ term: "Anna", type: "character", gender: "f", translation: "Анна" }];   // no pronoun: the guard lets it through
  globalThis.fetch = async () => json({ response: '"Анна втомилася," — сказав Боб' });
  assert.equal(await genderFix('"Anna is tired," Bob said', '"Анна втомився," — сказав Боб', glossary, "uk", "m"), '"Анна втомилася," — сказав Боб');
});

test("DEF-209: Gemini's answer cut short by SAFETY with some text splits the batch instead of ending the run", async () => {
  let n = 0;
  globalThis.fetch = async (u, o) => {
    n++;
    const ids = JSON.parse(JSON.parse(o.body).contents[0].parts.map((p) => p.text).join("").match(/\[[\s\S]*\]/)[0]).map((x) => x.id);
    if (ids.length > 1) return json({ candidates: [{ finishReason: "SAFETY", content: { parts: [{ text: '[{"id":0,"text":"Прив' }] } }] });
    return json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(ids.map((id) => ({ id, text: "Рядок " + id }))) }] } }] });
  };
  const out = await geminiTranslateMany(["Hello", "World"], "en", "uk", { key: "k" });
  assert.equal(out.length, 2);
  assert.ok(out.every((x) => typeof x === "string" && x.startsWith("Рядок")), JSON.stringify(out));
  assert.ok(n >= 3);
});

test("DEF-210: the memory's markup is adapted only piece for like piece; the same pieces in another order stay as they are", () => {
  assert.equal(adaptMarkup("<b>{0}</b> hit", "{0} <b>x</b> hit", "{0} <b>x</b> вдарив").text, "{0} <b>x</b> вдарив");
  assert.equal(adaptMarkup("Got %d coins", "Got {0} coins", "Отримано {0} монет").text, "Отримано %d монет");   // as before
  assert.equal(adaptMarkup("<i>{0}</i> hit", "{0} <b>x</b> hit", "{0} <b>x</b> вдарив").text, "{0} <b>x</b> вдарив");   // kinds differ: as is
});

test("DEF-211: the review reads '5 < 6 and 7 > 3' as no tag, and a mixture model's size as its whole size", () => {
  assert.equal(deterministicIssue("5 < 6 and 7 > 3", "5 < 6 і 7 > 3", "uk"), null);
  assert.ok(deterministicIssue("<b>Hi</b>", "Привіт", "uk"));                                // a real tag lost still flagged
  assert.equal(reviewTier("mixtral:8x7b"), "strong");
  assert.equal(reviewTier("llama3.1:8b"), "medium");
  assert.equal(reviewTier("qwen2.5:3b"), "weak");
});

test("DEF-206: the QA check finds a Japanese or Korean term followed by a particle, as the review does", async () => {
  const { checkLine } = await import("../src/qa/checks.mjs");
  const glossary = [{ term: "미나", translation: "Міна" }, { term: "勇者の剣", translation: "Клинок героя" }];
  const kinds = (s, t) => checkLine(s, t, { lang: "uk", glossary }).map((x) => x.kind);
  assert.ok(kinds("용사 미나가 왔다", "Прийшла героїня").includes("glossary"));
  assert.ok(kinds("勇者の剣を探す", "Знайти меч").includes("glossary"));
  assert.ok(!kinds("용사 미나가 왔다", "Прийшла героїня Міна").includes("glossary"));
});

test("inventory 16 leftovers: a French space before ! is no issue; a numeric '5 - 3' keeps its minus; a lost second plural of one argument is seen", async () => {
  const { checkLine, fixLine, POLICY_UK } = await import("../src/qa/checks.mjs");
  const { formIssues } = await import("../src/qa/plural.mjs");
  const kinds = (s, t, lang) => checkLine(s, t, { lang }).map((x) => x.kind);
  assert.ok(!kinds("Hello!", "Bonjour !", "fr").includes("spaces"));
  assert.equal(fixLine("spaces", "Hello!", "Bonjour !", null, "fr"), "Bonjour !");
  assert.ok(kinds("Hello, you", "Bonjour , toi", "fr").includes("spaces"));      // a comma's space still is
  assert.ok(kinds("Hello!", "Привіт !", "uk").includes("spaces"));               // Ukrainian as before
  assert.ok(!kinds("Score: 5 - 3", "Рахунок: 5 - 3", "uk").includes("dash"));
  assert.equal(fixLine("dash", "Score: 5 - 3", "Рахунок: 5 - 3", POLICY_UK), "Рахунок: 5 - 3");
  assert.ok(kinds("Go - now", "Іди - зараз", "uk").includes("dash"));             // a real dash still is
  assert.equal(fixLine("dash", "Level 5 - best", "Рівень 5 - найкращий", POLICY_UK), "Рівень 5 — найкращий");
  const lost = formIssues("{0:plural:a|b} and {0:plural:c|d}", "{0:plural:а|б|в} і так", "uk");
  assert.ok(lost.some((x) => x.lost), JSON.stringify(lost));
  assert.deepEqual(formIssues("{0:plural:a|b} and {0:plural:c|d}", "{0:plural:а|б|в} і {0:plural:г|ґ|д}", "uk"), []);
});
