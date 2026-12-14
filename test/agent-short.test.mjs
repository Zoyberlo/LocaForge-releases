// The agent's lines, DEF-248 and DEF-249 (2026-12-12, found translating Silksong): a line of short words ("No", "OK",
// "SIT", "ACT 1") is given out, marked `short`; a line with no letters ("...", "{0}", Act1Start) is not, but counted as
// `technical` and copied as it is by `copyTechnical`, so the progress can reach 100 %; a text of one or two words is
// never folded into one line nor fills another place (a title's piece needs another form there); `repeats: false` turns
// the folding and the filling off for longer texts too.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { packLines, applyLines, lineId, textKind, repeatable } from "../src/agent/lines.mjs";
import { ROOT } from "../src/root.mjs";

const A = `_test_agent_short_${process.pid}`;
const SOURCE = { source: "en", files: [
  { file: "Prompts", entries: [
    { key: "NO", source: "No" }, { key: "SIT", source: "SIT" }, { key: "ACT_1", source: "ACT 1" },
    { key: "DOTS", source: "..." }, { key: "NUM", source: "{0} / {1}" }, { key: "ID", source: "Act1Start" },
  ] },
  { file: "Tools", entries: [{ key: "CREST_SEAFARER", source: "Seafarer" }, { key: "LONG_A", source: "Wait for me here" }] },
  { file: "Titles", entries: [{ key: "CHAPEL_SEAFARER_MAIN", source: "Seafarer" }, { key: "LONG_B", source: "Wait for me here" }] },
] };
const idOf = (file, key) => lineId(file, key, SOURCE.files.find((f) => f.file === file).entries.find((e) => e.key === key).source);
const at = (file, key) => store.getLocale(A, "uk").entries?.[file]?.[key];

before(() => store.setSource(A, "Agent Short Test", SOURCE));
after(() => { for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true }); });

test("what a text is to an agent: words, short words, technical", () => {
  assert.deepEqual(["Start game", "No", "OK", "SIT", "ACT 1", "WE... ARE... ONE...", "...", "-", "{0} / {1}", "Act1Start", "<hpage>..."].map(textKind),
    ["words", "short", "short", "short", "short", "short", "technical", "technical", "technical", "technical", "technical"]);
  assert.deepEqual(["Seafarer", "Daughter of the Forge", "Wait for me here", "Go"].map(repeatable), [false, true, true, false]);
});

test("short lines are given out and marked; technical ones are counted, not given; one-word texts are never folded", () => {
  const b = packLines(A, "uk", {});
  const by = Object.fromEntries(b.lines.map((l) => [l.group + "|" + l.text, l]));
  assert.equal(by["Prompts|No"].short, true);
  assert.equal(by["Prompts|ACT 1"].short, true);
  assert.equal(by["Tools|Seafarer"].short, undefined);
  assert.equal(b.technical, 3);                                             // "...", "{0} / {1}", Act1Start
  assert.ok(!b.lines.some((l) => ["...", "{0} / {1}", "Act1Start"].includes(l.text)));
  assert.equal(b.lines.filter((l) => l.text === "Seafarer").length, 2);      // each place on its own
  assert.equal(b.lines.filter((l) => l.text === "Wait for me here").length, 1);   // a longer text folded, as before
  assert.equal(b.lines.find((l) => l.text === "Wait for me here").repeats, 1);
  assert.equal(packLines(A, "uk", { repeats: false }).lines.filter((l) => l.text === "Wait for me here").length, 2);
});

test("a one-word save fills no other place; a longer one does unless repeats is false; copyTechnical copies the rest", () => {
  let r = applyLines(A, "uk", { agent: "t", items: [{ id: idOf("Tools", "CREST_SEAFARER"), text: "Мореплавець" }, { id: idOf("Prompts", "NO"), text: "Ні" }] });
  assert.deepEqual([r.saved, r.repeats], [2, 0]);
  assert.equal(at("Titles", "CHAPEL_SEAFARER_MAIN"), undefined);
  r = applyLines(A, "uk", { agent: "t", repeats: false, items: [{ id: idOf("Tools", "LONG_A"), text: "Чекай на мене тут" }] });
  assert.deepEqual([r.saved, r.repeats], [1, 0]);
  assert.equal(at("Titles", "LONG_B"), undefined);
  r = applyLines(A, "uk", { agent: "t", items: [{ id: idOf("Titles", "CHAPEL_SEAFARER_MAIN"), text: "Мореплавця" }, { id: idOf("Titles", "LONG_B"), text: "Почекай тут" }] });
  assert.deepEqual([r.saved, r.repeats], [2, 0]);
  assert.equal(at("Tools", "CREST_SEAFARER"), "Мореплавець");
  r = applyLines(A, "uk", { agent: "t", copyTechnical: true, group: "Prompts", items: [] });
  assert.deepEqual([r.saved, r.copied], [3, 3]);
  assert.deepEqual([at("Prompts", "DOTS"), at("Prompts", "NUM"), at("Prompts", "ID")], ["...", "{0} / {1}", "Act1Start"]);
  assert.equal(store.getLocale(A, "uk").mt.Prompts.DOTS, true);
  assert.equal(packLines(A, "uk", {}).technical, undefined);
  r = applyLines(A, "uk", { agent: "t", copyTechnical: true, items: [] });   // nothing left: a translated line is never copied over
  assert.deepEqual([r.saved, r.copied], [0, 0]);
});
