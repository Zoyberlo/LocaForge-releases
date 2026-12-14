// Context from the game (roadmap B1): who says a line to whom and the conversation (Dialogue System), a length limit and
// the developer's note (I2) — read by tools/extract_unity.py, kept by the store next to the line (never part of its
// identity), shown by the editor, and handed to a local model with the characters' genders from the glossary.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as store from "../src/translate/store.mjs";
import { contextPromptBlock, genderOfName } from "../src/translate/glossary.mjs";
import { PY, py } from "./_python.mjs";

const APPID = "_test_linectx_4242";
after(() => fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true }));

const t = PY ? test : test.skip;
const f = (title, value, typeString = "CustomFieldType_Text") => ({ title, value, type: 0, typeString });

t("Dialogue System: the speaker and the listener by actor id, the conversation as the scene", () => {
  const db = {
    conversations: [{ id: 7, fields: [f("Title", "NPC/Valve")], dialogueEntries: [
      { id: 0, fields: [f("Dialogue Text", "")] },
      { id: 1, fields: [f("Actor", "2", "CustomFieldType_Actor"), f("Conversant", "1", "CustomFieldType_Actor"), f("Dialogue Text", "Keep the lid closed!")] },
      { id: 2, fields: [f("Actor", "9"), f("Dialogue Text", "Who?")] },                                     // an unknown actor id
    ] }],
    actors: [{ id: 1, fields: [f("Name", "Player")] }, { id: 2, fields: [f("Name", "Researcher"), f("Display Name", "Dr. Lee")] }],
  };
  const out = py(`import extract_unity as x
print(json.dumps(x.dialogue_meta(${JSON.stringify(db)}, "en")))`);
  assert.deepEqual(out["7:1"], { speaker: "Dr. Lee", listener: "Player", scene: "NPC/Valve" }, "the Display Name wins");
  assert.deepEqual(out["7:1:menu"], out["7:1"]);
  assert.deepEqual(out["7:2"], { scene: "NPC/Valve" });
});

t("I2: the MAX (Length) column is a limit; Description and Translate Info are the developer's note; fonts are skipped", () => {
  const src = { mLanguages: [{ Name: "MAX (Length)", Code: "" }, { Name: "Translate Info", Code: "" }, { Name: "English", Code: "en" }],
    mTerms: [
      { Term: "UI/Back", TermType: 0, Description: "Pause menu button", Languages: ["12", "keep short", "Back"] },
      { Term: "UI/Title", TermType: 0, Languages: ["", "", "Hollow Peak"] },                                // nothing to say
      { Term: "UI/Done", TermType: 0, Languages: ["", "DONE", "Done"] },                                    // a vendor's status: no note
      { Term: "UI/Ok", TermType: 0, Languages: ["", "BATCH 18", "OK"] },
      { Term: "FONT_BIG", TermType: 1, Description: "a font", Languages: ["30", "", "Fairfax"] },
    ] };
  const out = py(`import extract_unity as x
print(json.dumps(x.i2_meta(${JSON.stringify(src)})))`);
  assert.deepEqual(out, { "UI/Back": { max: 12, note: "Pause menu button\nTranslate Info: keep short" } });
});

test("the store keeps a line's context (trimmed, a positive integer limit) and the editor view carries it", () => {
  assert.deepEqual(store.lineContext({ key: "k", source: "s", speaker: " Dr. Lee ", note: "", max: "12", extra: 1 }), { speaker: " Dr. Lee ", max: 12 });
  assert.deepEqual(store.lineContext({ max: -3, scene: null }), {});
  store.setSource(APPID, "Context Test", { source: "en", files: [{ file: "Dialogue", entries: [
    { key: "7:1", source: "Keep the lid closed!", speaker: "Dr. Lee", listener: "Player", scene: "NPC/Valve" },
    { key: "UI/Back", source: "Back", max: 12, note: "Pause menu button" },
  ] }] });
  const [a, b] = store.buildView(APPID, "uk").files[0].entries;
  assert.deepEqual([a.speaker, a.listener, a.scene, a.max], ["Dr. Lee", "Player", "NPC/Valve", undefined]);
  assert.deepEqual([b.max, b.note, b.speaker], [12, "Pause menu button", undefined]);
});

test("a local model gets the context: who speaks to whom with their genders from the glossary, the note, the limit", () => {
  const glossary = [{ term: "Dr. Lee", gender: "f", type: "character" }, { term: "Player", gender: "?", type: "character" }];
  assert.equal(genderOfName(glossary, "dr. lee"), "f");
  assert.equal(genderOfName(glossary, "Player"), null, "an unknown gender is not guessed");
  const block = contextPromptBlock({ speaker: "Dr. Lee", listener: "Player", speakerGender: "f", note: "Pause menu button", max: 12 });
  assert.match(block, /Spoken by: Dr\. Lee \(female — words about the speaker are feminine\)\n/);
  assert.match(block, /Addressed to: Player \(gender not given — words about them stay masculine\)\n/,
    "once one gender is known the other side is pinned, or the model gives the listener the speaker's gender");
  assert.match(block, /fit in 12 characters/);
  assert.match(contextPromptBlock({ speaker: "Bob", listener: "Ann", listenerGender: "f" }), /Spoken by: Bob \(gender not given.*\nAddressed to: Ann \(female — words about the listener are feminine\)/);
  assert.match(contextPromptBlock({ speaker: "Bob", listener: "Ann" }), /Spoken by: Bob\nAddressed to: Ann\n/, "no gender at all: just the names");
  assert.equal(contextPromptBlock({}), "");
});
