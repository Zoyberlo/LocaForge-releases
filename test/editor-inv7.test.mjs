// Inventory 7 (the translation editor, 2026-12-04) — what Node can test of its fixes:
//  #1 a review that ends with no editor following it is saved by the server (/api/review-build)
//  #6 a new review ADDS to the group's last one (src/translate/reviewmerge.mjs — the server and the editor share it)
//  #2 a copy of the project before a ticked stage is removed (/api/proof-round)
//  #9 one auto-translate run per game, known outside the editor that started it (gui/src/lib/autorun.js)
//  #14 the review's instant findings carry a code the editor words (review.mjs)
// The rest (#3, #4, #5, #7, #8, #10–#13, #14's search / restore / export label) lives in Editor.svelte /
// ExchangeDialog.svelte: checked by the build and in the window (inventory-7-fixes.md), not here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { mergeReview } from "../src/translate/reviewmerge.mjs";
import { deterministicIssue, glossaryTermIssue, ollamaReviewMany } from "../src/translate/review.mjs";
import { beginRun, runOf, runProgress, runLines, endRun, watchRun } from "../gui/src/lib/autorun.js";
import { listenLoopback } from "../src/server/port.mjs";

const APP = `_test_inv7_${process.pid}`;
let server, base;
before(async () => {
  store.setSource(APP, "Inv7", { source: "en", files: [
    { file: "ui", entries: [{ key: "a", source: "Play" }, { key: "b", source: "You have {0} gold" }, { key: "c", source: "Quit" }, { key: "d", source: "Options" }] },
    { file: "story", entries: [{ key: "s1", source: "Hello there" }] },
  ] });
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {}, steamBuildId: () => null }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const getJson = async (p) => (await fetch(base + p)).json();
async function finished(p) {
  for (let i = 0; i < 200; i++) { const s = await getJson(p); if (s.finished) return s; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error("the job never finished");
}

test("#6 mergeReview: the run's verdicts for the lines it checked, the earlier ones for the rest, the Ignores kept", () => {
  const prev = {
    reviewed: ["a", "b", "c", "d"],
    issues: [{ key: "b", issue: "old b" }, { key: "c", issue: "old c" }, { key: "d", issue: "old d" }],
    resolved: ["e"],
  };
  // the run reached a and b only (a 5-minute budget): b is fine now, a has a flag; c and d keep theirs; e (ignored) is
  // flagged again by the run — not shown
  const run = { reviewed: ["a", "b", "e"], issues: [{ key: "a", issue: "new a", fix: "A" }, { key: "e", issue: "again" }] };
  const m = mergeReview(prev, run);
  assert.deepEqual(m.reviewed.sort(), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(m.issues.map((x) => [x.key, x.issue]).sort(), [["a", "new a"], ["c", "old c"], ["d", "old d"]]);
  assert.deepEqual(m.resolved, ["e"]);
  // lines edited while the run read them: no verdict from it, nor the earlier one
  const d = mergeReview(prev, run, { drop: ["a", "c"] });
  assert.deepEqual(d.reviewed.sort(), ["b", "d", "e"]);
  assert.deepEqual(d.issues.map((x) => x.key).sort(), ["d"]);
  // nothing before: the run as it is; a flag keeps its code and params
  const first = mergeReview(null, { reviewed: ["x"], issues: [{ key: "x", issue: "term", code: "term", p: { term: "A", tr: "Б" } }] });
  assert.deepEqual(first, { reviewed: ["x"], issues: [{ key: "x", issue: "term", code: "term", p: { term: "A", tr: "Б" } }], resolved: [] });
});

test("#14 the instant findings carry a code + params; the English text stays for the agent and the logs", async () => {
  assert.deepEqual(deterministicIssue("Play", "Play", "uk"), { issue: "untranslated (same as source)", code: "same" });
  assert.deepEqual(deterministicIssue("You have {0} gold", "У тебе золото", "uk"), { issue: "placeholder/tag lost: {0}", code: "lost", p: { x: "{0}" } });
  assert.equal(deterministicIssue("Main Menu", "Options screen here", "uk").code, "latin");
  assert.deepEqual(glossaryTermIssue("A mine used as a trap", "Шахта як пастка", [{ term: "mine", translation: "міна" }]),
    { issue: 'term "mine" → "міна"', code: "term", p: { term: "mine", tr: "міна" } });
  const r = await ollamaReviewMany([{ key: "k", source: "Play", target: "Play" }], "en", "uk", "tiny:1b");   // weak: no model asked
  assert.deepEqual(r.issues, [{ key: "k", issue: "untranslated (same as source)", code: "same" }]);
});

test("#1 a review that ends is saved by the server, merged into the group's last one", async () => {
  store.setEntry(APP, "uk", "ui", "a", "Play");                       // untranslated (the same as the source)
  store.setEntry(APP, "uk", "ui", "b", "У тебе {0} золота");          // fine
  store.setEntry(APP, "uk", "ui", "c", "Вийти");                      // fine
  // the last review: b flagged (the run finds it fine now), d flagged though no longer translated (not in this run: kept),
  // c ignored by the translator
  store.setReviewFile(APP, "uk", "ui", { reviewed: ["b", "c", "d"], issues: [{ key: "b", issue: "old" }, { key: "d", issue: "kept" }], resolved: ["c"], reason: "budget" });
  store.setReviewFile(APP, "uk", "story", { reviewed: ["s1"], issues: [], resolved: [], reason: "done" });
  // a weak local model = the instant checks only: no model is asked, the job ends at once — no editor follows it
  const rb = await post("/api/review-build", { appid: APP, engine: "ollama:tiny:1b", target: "uk", file: "ui", budgetMin: 5 });
  assert.deepEqual([rb.status, rb.body.total], [200, 3]);
  const s = await finished(`/api/review-progress?appid=${APP}`);
  assert.equal(s.error, null);
  const saved = store.getReviews(APP, "uk");
  assert.deepEqual(saved.ui.reviewed.sort(), ["a", "b", "c", "d"]);
  assert.deepEqual(saved.ui.issues.map((x) => [x.key, x.code || x.issue]).sort(), [["a", "same"], ["d", "kept"]]);
  assert.deepEqual(saved.ui.resolved, ["c"]);
  assert.equal(saved.ui.reason, "done");
  assert.deepEqual(saved.story.reviewed, ["s1"], "another group's review is left alone");
});

test("#2 removing a stage makes a copy first when a line is ticked at it", async () => {
  const copies = () => store.listSnapshots(APP).filter((c) => c.reason === "stage").length;
  await post("/api/proof-round", { appid: APP, locale: "uk" });
  await post("/api/proof-round", { appid: APP, locale: "uk" });
  const n0 = copies();
  // nothing ticked at stage 2: removed without a copy (it would push an older copy out for nothing)
  assert.equal((await post("/api/proof-round", { appid: APP, locale: "uk", remove: true })).body.rounds, 1);
  assert.equal(copies(), n0);
  await post("/api/proof-round", { appid: APP, locale: "uk" });
  assert.equal((await post("/api/proof", { appid: APP, locale: "uk", file: "ui", key: "c", round: 1, value: true })).status, 200);
  const r = await post("/api/proof-round", { appid: APP, locale: "uk", remove: true });
  assert.equal(r.body.rounds, 1);
  assert.equal(copies(), n0 + 1, "a copy before the ticks went");
  const copy = store.listSnapshots(APP).find((c) => c.reason === "stage");
  const old = JSON.parse(fs.readFileSync(path.join(ROOT, "projects", "_backups", APP, copy.id, "locales", "uk.json"), "utf8"));
  assert.deepEqual(old.proof.ui.c, [false, true], "the copy still has the tick");
  assert.deepEqual(store.getLocale(APP, "uk").proof.ui.c, [false]);
});

test("#9 one auto-translate run per game: a second is refused, every editor of the game hears it", () => {
  const ev = [], other = [];
  const unwatch = watchRun("g1", (e) => ev.push(e.kind));
  watchRun("g2", (e) => other.push(e.kind));
  watchRun("g1", () => { throw new Error("one editor's bug"); });     // doesn't stop the others
  assert.equal(runOf("g1"), null);
  const run = beginRun("g1", "uk", 10);
  assert.ok(run);
  assert.equal(beginRun("g1", "uk", 5), null, "a second run of the same game");
  assert.deepEqual(runOf("g1"), { id: run.id, appid: "g1", locale: "uk", done: 0, total: 10 });
  runProgress(run, 4);
  assert.equal(runOf("g1").done, 4);
  const got = [];
  const unwatch2 = watchRun("g1", (e) => { if (e.kind === "lines") got.push(...e.lines.map((l) => l.key)); });
  runLines(run, [{ file: "ui", key: "a", value: "Грати", mt: true }]);
  runLines(run, []);                                                    // nothing to say: no event
  endRun(run);
  assert.equal(runOf("g1"), null);
  assert.deepEqual(ev, ["begin", "progress", "lines", "end"]);
  assert.deepEqual(got, ["a"]);
  assert.deepEqual(other, [], "another game's editors hear nothing");
  runProgress(run, 9); endRun(run);                                     // an ended run says nothing more
  assert.deepEqual(ev, ["begin", "progress", "lines", "end"]);
  assert.ok(beginRun("g1", "pl", 3), "the next run can start");
  unwatch(); unwatch2();
});
