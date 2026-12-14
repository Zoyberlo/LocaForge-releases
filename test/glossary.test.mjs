import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEntities, glossaryForText, glossaryPromptBlock, buildGlossary } from "../src/translate/glossary.mjs";

test("parseEntities tolerates wrapping and junk", () => {
  assert.equal(parseEntities('{"entries":[{"term":"Asuna"}]}').length, 1);
  assert.equal(parseEntities('[{"term":"Kirito"}]').length, 1);
  assert.equal(parseEntities('{"glossary":[{"term":"X"}]}').length, 1);
  assert.equal(parseEntities("not json at all").length, 0);
  assert.equal(parseEntities('{"entries":[{"note":"no term"}]}').length, 0);
});

test("glossaryForText returns only terms present in the line", () => {
  const g = [
    { term: "Asuna", type: "character", gender: "f", translation: "Асуна" },
    { term: "Kirito", type: "character", gender: "m", translation: "Кіріто" },
    { term: "Stagger", type: "term", translation: "Оглушення" },
  ];
  const rel = glossaryForText(g, "Asuna used Stagger.");
  assert.deepEqual(rel.map((r) => r.term).sort(), ["Asuna", "Stagger"]);
});

test("glossaryPromptBlock emits fixed translations + gender", () => {
  const block = glossaryPromptBlock([
    { term: "Asuna", type: "character", gender: "f", translation: "Асуна" },
    { term: "Stagger", type: "term", translation: "Оглушення" },
    { term: "Kirito", type: "character", gender: "m", translation: "" },  // no fixed translation
  ]);
  assert.match(block, /Asuna → Асуна \[female\]/);
  assert.match(block, /Stagger → Оглушення/);
  assert.match(block, /Kirito \(male character\)/);
  // a character with no gender (or one the glossary doesn't know) gets no tag — it read "[undefined]"
  const none = glossaryPromptBlock([{ term: "Bosco", type: "character", translation: "Боско" }, { term: "Zed", type: "character", gender: "" }, { term: "Rune" }]);
  assert.ok(!/undefined/.test(none), none);
  assert.match(none, /- Bosco → Боско\n- Zed \(character\)\n- Rune\n/);
});

test("glossaryForText handles empty inputs", () => {
  assert.deepEqual(glossaryForText([], "text"), []);
  assert.deepEqual(glossaryForText(null, "text"), []);
  assert.equal(glossaryPromptBlock([]), "");
});

// DEF-73's rest: the glossary's search reads the game's lines with the editor's word rule — a Japanese, Chinese, Korean,
// Greek or Arabic source is text, not a code (it used to send the model nothing but Latin lines).
test("buildGlossary sends non-Latin lines and drops codes", async () => {
  const sent = [];
  const ask = async (prompt) => { sent.push(prompt); return { entries: [] }; };
  const text = ["勇者よ、剣を取れ", "王都", "용사여 일어나라", "Ο ήρωας", "البطل", "Take the sword", "Ελλάς", "ゲーム"];
  const codes = ["UI_Button_01", "{0}", "HP", "<b>{1}</b>", "%d", "A1", "⸂⸂⸜(രᴗര๑)⸝⸃⸃"];   // the editor's rule exactly (DEF-127, DEF-130)
  await buildGlossary([...text, ...codes], { ask, chunkSize: 100 });
  assert.equal(sent.length, 1);
  for (const t of text) assert.ok(sent[0].includes(t), `${t} is text`);
  for (const c of codes) assert.ok(!sent[0].includes(c), `${c} is not text`);
});

test("the AI glossary MERGES into the stored one: the translator's terms and fields stay, a removed term stays out (DEF-94)", async () => {
  const fs = await import("node:fs");
  const store = await import("../src/translate/store.mjs");
  const path = await import("node:path");
  const ID = "t94gloss";
  const copies = path.join(path.dirname(store.paths(ID).dir), "_backups", ID);   // the copies live apart from the project
  const clean = () => { for (const d of [store.paths(ID).dir, copies]) fs.rmSync(d, { recursive: true, force: true }); };
  clean();
  try {
    store.setSource(ID, "Gloss test", { source: "en", files: [{ file: "a", entries: [{ key: "k", source: "Hello Mira" }] }] });
    // the translator's own terms: one with every field, one with an empty gender and note
    store.setGlossary(ID, [
      { term: "Mira", translation: "Міра", type: "character", gender: "f", note: "mine" },
      { term: "Bob", translation: "Боб", type: "character", gender: "?", note: "" },
    ]);
    const r = store.mergeGlossary(ID, [
      { term: "mira", translation: "Мира", type: "place", gender: "m", note: "AI" },   // there (any case): nothing of it changes
      { term: "Bob", translation: "Робер", type: "character", gender: "m", note: "the smith" },   // the empty fields are filled, never the translation
      { term: "Sword", translation: "Меч", type: "item", gender: "m", note: "" },    // new
    ]);
    assert.deepEqual([r.added, r.filled, r.kept], [1, 1, 2]);
    assert.deepEqual(store.getGlossary(ID).map((t) => [t.term, t.translation, t.type, t.gender, t.note]), [
      ["Mira", "Міра", "character", "f", "mine"],
      ["Bob", "Боб", "character", "m", "the smith"],
      ["Sword", "Меч", "item", "m", ""],
    ]);
    // the translator removes "Sword": the next search doesn't bring it back; adding it by hand takes it off the list
    store.setGlossary(ID, store.getGlossary(ID).filter((t) => t.term !== "Sword"));
    const again = store.mergeGlossary(ID, [{ term: "SWORD", translation: "Меч", type: "item", gender: "m", note: "" }]);
    assert.deepEqual([again.added, again.skipped], [0, 1]);
    assert.ok(!store.getGlossary(ID).some((t) => t.term.toLowerCase() === "sword"));
    store.setGlossary(ID, [...store.getGlossary(ID), { term: "Sword", translation: "Клинок", type: "item", gender: "m", note: "" }]);
    store.setGlossary(ID, store.getGlossary(ID));                                  // a save that removes nothing keeps it so
    assert.equal(store.mergeGlossary(ID, [{ term: "Shield", translation: "Щит", type: "item", gender: "m", note: "" }]).added, 1);
    assert.equal(store.getGlossary(ID).find((t) => t.term === "Sword").translation, "Клинок");
    assert.equal(store.listSnapshots(ID).filter((c) => c.reason === "glossary").length, 0);   // nothing lost, no copy needed
  } finally { clean(); }
});
