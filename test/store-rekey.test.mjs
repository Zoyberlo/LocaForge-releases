// A re-extraction that gives a line a new key (a compiled Godot translation's text keys → its key names, DEF-02; a raw
// scan's text key → another group) keeps everything the line had: its translation's "changed after a tick" (DEF-09) and
// its comments, dismissed checks, spelling ignores, block rule and screenshots (DEF-10) — merged with what the new key
// already holds, never overwriting it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import * as shots from "../src/shots/store.mjs";      // registers store.onRekey: the screenshots follow

const A = `_test_rekey_a_${process.pid}`, E = `_test_rekey_e_${process.pid}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-rekey-"));
after(() => {
  for (const id of [A, E]) fs.rmSync(store.paths(id).dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});
// a picture shots/store.mjs takes: a PNG's first bytes, then something of its own
const picture = (name, n) => { const p = path.join(tmp, name); fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n])); return p; };
const line = (view, file, key) => view.files.find((f) => f.file === file)?.entries.find((e) => e.key === key);
const sorted = (a) => [...(a || [])].sort();

test("a re-keyed line keeps «changed after a tick», its comments, dismissed checks, spelling ignores, block and screenshots", () => {
  const hello = store.textKey("Hello there");
  store.setSource(A, "G", { files: [
    { file: "menu", entries: [{ key: "K_OLD", source: "Start the game" }, { key: "K2", source: "Quit" }, { key: "quit", source: "Quit" }] },
    { file: "Phrases", entries: [{ key: hello, source: "Hello there" }] },
  ] });
  // the translation, ticked, then changed → "changed after a tick"
  store.setEntry(A, "uk", "menu", "K_OLD", "Почати гру");
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", "menu", "K_OLD", 0, true);
  store.setEntry(A, "uk", "menu", "K_OLD", "Розпочати гру");
  assert.equal(line(store.buildView(A, "uk"), "menu", "K_OLD").changed, true);
  store.setEntry(A, "uk", "menu", "quit", "Вийти");
  store.setEntry(A, "uk", "menu", "K2", "Геть");
  // comments: the old line's, the line it merges into (its own), a regrouped text key's, a language with comments only
  store.commentLine(A, "uk", "menu", "K_OLD", { add: { text: "Чи «Розпочати»?", kind: "question", author: "Ann" } });
  store.commentLine(A, "uk", "menu", "quit", { add: { text: "Своє", kind: "comment", author: "Ann" } });
  store.commentLine(A, "uk", "menu", "K2", { add: { text: "Чуже", kind: "comment", author: "Bo" } });
  store.commentLine(A, "uk", "Phrases", hello, { add: { text: "Хто каже?", kind: "question", author: "Ann" } });
  store.commentLine(A, "pl", "menu", "K_OLD", { add: { text: "Pytanie", kind: "question", author: "Ann" } });
  assert.equal(fs.existsSync(path.join(store.paths(A).localesDir, "pl.json")), false, "no Polish translation, only a comment");
  store.setQa(A, "uk", { policy: { apostrophe: "’", quotes: "«»", dash: "—" }, ignore: { "menu|K_OLD": ["spaces"], "menu|K2": ["punct", "length"], "menu|quit": ["length"] } });
  store.setSpelling(A, "uk", { words: [{ w: "гру" }], ignore: { "menu|K_OLD": ["гру"], "menu|K2": ["геть", "вийти"], "menu|quit": ["вийти"] } });
  store.setBlocks(A, { containers: { menu: "ui" }, lines: { "menu\u0000K_OLD": "tutorial", "menu\u0000K2": "items", "menu\u0000quit": "dialogue" } });
  const one = shots.attachShot(A, picture("a.png", 1), [{ file: "menu", key: "K_OLD" }, { file: "menu", key: "quit" }]).id;
  const two = shots.attachShot(A, picture("b.png", 2), [{ file: "menu", key: "K2" }, { file: "Phrases", key: hello }]).id;

  // the new extraction: K_OLD → start_game, K2 gone (its text is quit's), the text key regrouped into Dialogue
  store.setSource(A, "G", { files: [
    { file: "menu", entries: [{ key: "start_game", source: "Start the game" }, { key: "quit", source: "Quit" }] },
    { file: "Dialogue", entries: [{ key: hello, source: "Hello there" }] },
  ] });

  // DEF-09: the mark moved with the translation, no orphan left
  const v = store.buildView(A, "uk"), start = line(v, "menu", "start_game");
  assert.deepEqual([start.target, start.proof, start.changed, start.stale], ["Розпочати гру", [true], true, false]);
  const loc = store.getLocale(A, "uk");
  assert.equal(loc.changed.menu.K_OLD, undefined);
  assert.equal(line(v, "menu", "quit").target, "Вийти", "a line's own translation stays");

  // DEF-10: comments (to the new line; merged with its own thread, in time order; regrouped; every language)
  const c = store.getComments(A, "uk");
  assert.deepEqual(c["menu\u0000start_game"].map((x) => [x.text, x.kind]), [["Чи «Розпочати»?", "question"]]);
  assert.deepEqual(c["menu\u0000quit"].map((x) => x.text), ["Своє", "Чуже"]);
  assert.deepEqual(c["Dialogue\u0000" + hello].map((x) => x.text), ["Хто каже?"]);
  for (const gone of ["menu\u0000K_OLD", "menu\u0000K2", "Phrases\u0000" + hello]) assert.equal(c[gone], undefined, gone);
  assert.deepEqual(Object.keys(store.getComments(A, "pl")), ["menu\u0000start_game"]);
  // dismissed checks and spelling ignores: moved, merged as sets; the policy and the dictionary kept
  const q = store.getQa(A, "uk");
  assert.deepEqual(q.ignore, { "menu|start_game": ["spaces"], "menu|quit": ["length", "punct"] });
  assert.equal(q.policy.apostrophe, "’");
  const s = store.getSpelling(A, "uk");
  assert.deepEqual(Object.keys(s.ignore).sort(), ["menu|quit", "menu|start_game"]);
  assert.deepEqual(sorted(s.ignore["menu|quit"]), ["вийти", "геть"]);
  assert.deepEqual(s.ignore["menu|start_game"], ["гру"]);
  assert.deepEqual(s.words, [{ w: "гру" }]);
  // the block rule: moved; a line's own rule wins over one moving onto it
  assert.deepEqual(store.getBlocks(A).lines, { "menu\u0000start_game": "tutorial", "menu\u0000quit": "dialogue" });
  // screenshots: moved, merged, regrouped
  const idx = shots.getShots(A);
  assert.deepEqual(idx.lines["menu\u0000start_game"], [one]);
  assert.deepEqual(sorted(idx.lines["menu\u0000quit"]), sorted([one, two]));
  assert.deepEqual(idx.lines["Dialogue\u0000" + hello], [two]);
  assert.deepEqual(Object.keys(idx.lines).sort(), ["Dialogue\u0000" + hello, "menu\u0000quit", "menu\u0000start_game"].sort());
});

test("a re-key with nothing kept beside the translation writes no new files", () => {
  store.setSource(E, "G", { files: [{ file: "menu", entries: [{ key: "old", source: "Back" }] }] });
  store.setEntry(E, "uk", "menu", "old", "Назад");
  store.setSource(E, "G", { files: [{ file: "menu", entries: [{ key: "back", source: "Back" }] }] });
  assert.equal(line(store.buildView(E, "uk"), "menu", "back").target, "Назад");
  const files = fs.readdirSync(store.paths(E).dir);
  for (const f of files) assert.doesNotMatch(f, /^(comments|qa|spelling)-|^(blocks|shots)\.json$/, f);
});
