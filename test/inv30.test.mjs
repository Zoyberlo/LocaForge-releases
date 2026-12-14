// Inventory 30 (2026-12-11): machine translation and the AI review. Each case failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv30-"));
process.env.LOCAFORGE_MT_KEYS = path.join(tmp, "mt-keys.json");     // before the modules read it
const { deterministicIssue, cloudReviewMany } = await import("../src/translate/review.mjs");
const { translateInBatches } = await import("../src/translate/llm.mjs");
const { glossaryForText } = await import("../src/translate/glossary.mjs");
const { deeplTranslateMany } = await import("../src/translate/deepl.mjs");
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

test("inventory 30: the review's quick check — no %E in 25%EXP, a second {0} or a paired <b> lost is seen", () => {
  assert.equal(deterministicIssue("Earn 25%EXP bonus", "Отримай 25% досвіду", "uk"), null);
  assert.equal(deterministicIssue("Deal {0} damage {0}", "Завдай {0} шкоди", "uk")?.code, "lost");
  assert.equal(deterministicIssue("Hit <b>x</b> and <b>y</b>", "Вдар x</b> і <b>y</b>", "uk")?.code, "lost");
  assert.equal(deterministicIssue("Deal {0} damage", "Завдай {0} шкоди", "uk"), null);
});

test("inventory 30: an AI review's fix is kept whole; an issue without an id lands on no line", async () => {
  const long = "Д".repeat(900);
  const items = [{ key: "a", source: "One page", target: "Одна сторінка" }, { key: "b", source: "Two", target: "Два" }];
  const r = await cloudReviewMany(items, "en", "uk", async () => JSON.stringify({ issues: [{ id: 1, issue: "x", fix: long }, { id: null, issue: "y", fix: "Інше" }] }));
  assert.deepEqual(r.issues.map((x) => [x.key, x.fix.length]), [["b", 900]]);
});

test("inventory 30: an answer numbered from 1 is shifted back; ids past the batch never land on the wrong line; a blank answer is none", async () => {
  const oneBased = async (items) => new Map(items.map((x) => [x.id + 1, `[${x.source}]`]));
  assert.deepEqual(await translateInBatches(["One", "Two", "Three"], {}, oneBased), ["[One]", "[Two]", "[Three]"]);
  const skewed = async (items) => new Map(items.length > 1 ? [[1, "Один"], [2, "Два"], [7, "Сім"]] : [[0, `[${items[0].source}]`]]);
  assert.deepEqual(await translateInBatches(["One", "Two", "Three"], {}, skewed), ["[One]", "[Two]", "[Three]"]);
  assert.deepEqual(await translateInBatches(["One", "Two"], {}, async () => new Map([[0, "   "], [1, "Два"]])), [null, "Два"]);
});

test("inventory 30: a glossary term is matched where a word starts", () => {
  const g = [{ term: "Ash", translation: "Попіл" }, { term: "Sword", translation: "Меч" }];
  assert.deepEqual(glossaryForText(g, "Flash start").map((x) => x.term), []);
  assert.deepEqual(glossaryForText(g, "Two swords of ash").map((x) => x.term), ["Ash", "Sword"]);
});

test("inventory 30: a DeepL error that isn't about the glossary doesn't drop it for the session", async () => {
  const sent = [];
  let n = 0;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url), req = typeof opts.body === "string" && opts.body ? JSON.parse(opts.body) : null;
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
    if (u.endsWith("/v3/glossaries") && opts.method === "GET") return json({ glossaries: [] });
    if (u.endsWith("/v3/glossaries") && opts.method === "POST") return json({ glossary_id: "g30", name: req.name }, 201);
    sent.push(!!req?.glossary_id);
    if (req?.glossary_id && n++ === 0) return json({ message: "Value for 'text' too long" }, 400);
    return json({ translations: req.text.map((t) => ({ text: `[uk] ${t}` })) });
  };
  const glossary = [{ term: "Kael", translation: "Каель" }];
  assert.deepEqual(await deeplTranslateMany(["Kael"], "en", "uk", { key: "k30:fx", glossary }), ["[uk] Kael"]);
  await deeplTranslateMany(["Kael again"], "en", "uk", { key: "k30:fx", glossary });
  assert.deepEqual(sent, [true, false, true]);
});
