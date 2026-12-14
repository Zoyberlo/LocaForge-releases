// The agent's `glossary add` (src/agent/cli.mjs) on a term the glossary has already: only what was given changes — a
// character's gender (it decides the verb forms), type, translation and note stay (DEF-23). The core is a stub: the two
// glossary routes and the game list.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { callCommand } from "../src/agent/cli.mjs";

function stub(terms) {
  const saved = [];
  const api = {
    async get(p) {
      if (p === "/api/games") return [{ appid: "1", name: "Test Game", path: null }];
      if (p.startsWith("/api/glossary?")) return { terms: structuredClone(terms) };
      if (p.startsWith("/api/projects?")) return [];                           // no project of another game
      throw new Error("unexpected GET " + p);
    },
    async post(p, body) {
      if (p !== "/api/glossary-save") throw new Error("unexpected POST " + p);
      saved.push(body.terms);
      return { ok: true };
    },
  };
  return { api, saved };
}
const GLOSSARY = [
  { term: "Anna", type: "character", gender: "f", translation: "Анна", note: "the hero", count: 12 },
  { term: "Forge", type: "place", gender: "?", translation: "Кузня", note: "" },
];

test("glossary add on a term that is there: only the given fields change, the rest and its place stay", async () => {
  const { api, saved } = stub(GLOSSARY);
  const r = await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "anna", translation: "Ганна" });
  assert.deepEqual([r.terms, r.added], [2, "anna"]);
  assert.deepEqual(saved[0], [
    { term: "anna", type: "character", gender: "f", translation: "Ганна", note: "the hero", count: 12 },
    GLOSSARY[1]]);

  await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "Forge", gender: "female", note: "a town" });
  assert.deepEqual(saved[1][1], { term: "Forge", type: "place", gender: "f", translation: "Кузня", note: "a town" }, "no --translation: the translation stays");
});

test("glossary add of a new term: the defaults, at the end; remove of one that isn't there is refused", async () => {
  const { api, saved } = stub(GLOSSARY);
  await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "Bo", type: "character", gender: "male" });
  assert.deepEqual(saved[0].at(-1), { term: "Bo", type: "character", gender: "m", translation: "", note: "" });
  assert.equal(saved[0].length, 3);
  await assert.rejects(callCommand(api, { _: ["glossary", "Test Game", "remove"], term: "Nobody" }), /no term "Nobody"/);
  await assert.rejects(callCommand(api, { _: ["glossary", "Test Game", "add"], term: "X", gender: "both" }), /male, female or neuter/);
});

// a folder where the command runs that only shares the game's name (notes kept in "Test Game\"): the name still finds
// the game; the folder's refusal comes only when nothing else matches (inventory 3, 2026-12-04)
test("a game's name that is also a folder here still finds the game", async () => {
  const { api } = stub(GLOSSARY), was = process.cwd(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-cwd-"));
  try {
    fs.mkdirSync(path.join(tmp, "Test Game")); fs.mkdirSync(path.join(tmp, "Notes"));
    process.chdir(tmp);
    const r = await callCommand(api, { _: ["glossary", "Test Game"] });
    assert.equal(r.terms.length, 2);
    await assert.rejects(callCommand(api, { _: ["glossary", "Notes"] }), /not one of the games LocaForge lists/);
  } finally { process.chdir(was); fs.rmSync(tmp, { recursive: true, force: true }); }
});

// DEF-173: the editor keeps hand-made case variants as terms of their own; the command touches only the one it names
test("glossary add / remove touch one term: the exact spelling first, other case variants stay (DEF-173)", async () => {
  const terms = [{ term: "Mist", type: "place", gender: "?", translation: "Імла", note: "" },
    { term: "mist", type: "term", gender: "?", translation: "туман", note: "weather" }, { term: "Bo", type: "character", gender: "m", translation: "Бо", note: "" }];
  const { api, saved } = stub(terms);
  await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "mist", translation: "морок" });
  assert.deepEqual(saved[0].map((t) => [t.term, t.translation]), [["Mist", "Імла"], ["mist", "морок"], ["Bo", "Бо"]]);
  await callCommand(api, { _: ["glossary", "Test Game", "remove"], term: "Mist" });
  assert.deepEqual(saved[1].map((t) => t.term), ["mist", "Bo"]);
  await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "MIST", note: "x" });      // no exact spelling: the first match
  assert.deepEqual(saved[2].map((t) => t.term), ["MIST", "mist", "Bo"]);
});
