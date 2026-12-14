// Roadmap B12 (2026-12-12): variants to choose from in doubtful places. An agent gives up to 3 other translations of a
// line with its question (each checked as the line is: a variant that lost the markup or has ы э ъ ё is dropped, named
// in `variantsDropped`, the line itself saved); a glossary term keeps up to 3 `variants`. The editor shows both as buttons.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { applyLines, lineId } from "../src/agent/lines.mjs";
import { callCommand } from "../src/agent/cli.mjs";
import { TOOLS, unknownArgs, wrongTypes } from "../src/agent/mcp.mjs";
import { ROOT } from "../src/root.mjs";

const A = `_test_variants_${process.pid}`;
const SOURCE = { source: "en", files: [{ file: "UI", entries: [
  { key: "pet", source: "Pet" }, { key: "lvl", source: "Level <b>{0}</b>" }, { key: "go", source: "Let's go" }, { key: "hi", source: "Hello there" },
] }] };
const id = (key) => lineId("UI", key, SOURCE.files[0].entries.find((e) => e.key === key).source);
const thread = (key) => store.getComments(A, "uk")[`UI\u0000${key}`] || [];

before(() => store.setSource(A, "Variants Test", SOURCE));
after(() => { for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true }); });

test("B12: an agent's variants go with its question; a broken one is dropped, the line still saved", () => {
  const r = applyLines(A, "uk", { agent: "t", items: [
    { id: id("pet"), text: "Погладити", question: "Дія чи тварина?", variants: ["Улюбленець", "Погладити", "Улюбленець", "Вихованець"] },
    { id: id("lvl"), text: "Рівень <b>{0}</b>", question: "Рівень чи щабель?", variants: ["Щабель {0}", "Етап <b>{0}</b>", "Этап <b>{0}</b>"] },
    { id: id("go"), text: "Ходімо", variants: ["Вперед"] },
    { id: id("hi"), text: "Привіт", question: "Ти чи ви?", variants: ["Вітаю", "Добрий день", "Здрастуйте", "Агов"] },
  ] });
  assert.equal(r.saved, 4);
  assert.deepEqual(r.rejected, []);                                        // a variant never refuses its line
  const q = thread("pet")[0];
  assert.equal(q.kind, "question");
  assert.deepEqual(q.variants, ["Улюбленець", "Вихованець"]);             // the line's own text and a repeat are not variants
  assert.deepEqual(thread("lvl")[0].variants, ["Етап <b>{0}</b>"]);
  assert.deepEqual(r.variantsDropped.map((d) => [d.variant, d.reason]), [
    ["Щабель {0}", "markup"], ["Этап <b>{0}</b>", "russian-letters"], ["Вперед", "needs-question"], ["Агов", "too-many"]]);
  assert.deepEqual(r.variantsDropped[0].lost, ["<b>", "</b>"]);
  assert.equal(thread("go").length, 0);
  assert.deepEqual(thread("hi")[0].variants, ["Вітаю", "Добрий день", "Здрастуйте"]);
});

test("B12: a comment's variants — only a question's, strings, at most 3", () => {
  store.commentLine(A, "uk", "UI", "go", { add: { text: "a note", kind: "comment", variants: ["x"] } });
  store.commentLine(A, "uk", "UI", "go", { add: { text: "?", kind: "question", variants: ["a", "", 5, "b", "c", "d"] } });
  const [c, q] = thread("go");
  assert.equal(c.variants, undefined);
  assert.deepEqual(q.variants, ["a", "b", "c"]);
});

test("B12: a glossary term's variants — kept clean, never its own translation", () => {
  store.setGlossary(A, [
    { term: "FREND-43V3R", type: "character", gender: "m", translation: "ДРУГ-43V3R", variants: ["AMI-43V3R", " ДРУГ-43V3R ", "", 7, "FREND-43V3R", "БРО-43V3R"] },
    { term: "Kyle", type: "character", gender: "m", translation: "Кайл", variants: "Жан Кевін" },
  ]);
  const [f, k] = store.getGlossary(A);
  assert.deepEqual(f.variants, ["AMI-43V3R", "FREND-43V3R", "БРО-43V3R"]);
  assert.equal("variants" in k, false);
});

test("B12: glossary add --variant (MCP variant) — all of the term's variants; at most 3", async () => {
  const saved = [];
  const api = { async get(p) { if (p === "/api/games") return [{ appid: "1", name: "G", path: null }]; if (p.startsWith("/api/glossary?")) return { terms: [{ term: "Kyle", type: "character", gender: "m", translation: "Кайл", note: "", variants: ["Кевін"] }] }; return []; },
    async post(p, b) { saved.push(b.terms); return { ok: true }; } };
  await callCommand(api, { _: ["glossary", "G", "add"], term: "Kyle", note: "FR Jean Kevin" });
  assert.deepEqual(saved[0][0].variants, ["Кевін"]);                       // not given: the term's own stay
  await callCommand(api, { _: ["glossary", "G", "add"], term: "Kyle", variant: ["Жан Кевін", "Кевін"] });
  assert.deepEqual(saved[1][0].variants, ["Жан Кевін", "Кевін"]);
  await assert.rejects(callCommand(api, { _: ["glossary", "G", "add"], term: "Kyle", variant: ["a", "b", "c", "d"] }), (e) => e.code === 2);
  await assert.rejects(callCommand(api, { _: ["glossary", "G"], variant: ["a"] }), (e) => e.code === 2);
  const tool = (n) => TOOLS.find((t) => t.name === n);
  assert.deepEqual(unknownArgs(tool("glossary"), { game: "G", action: "add", term: "Kyle", variant: ["x"] }), []);
  assert.deepEqual(wrongTypes(tool("glossary"), { variant: "x" }).map((w) => w.name), ["variant"]);
  assert.ok(tool("apply").inputSchema.properties.items.items.properties.variants);
});
