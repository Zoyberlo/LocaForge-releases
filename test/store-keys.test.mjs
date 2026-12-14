// Stable keys + source snapshots: a translation must stay attached to the TEXT it was made for.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "../src/translate/store.mjs";

const IDS = ["_test_keys_1", "_test_keys_2", "_test_keys_3", "_test_keys_4", "_test_keys_5", "_test_keys_6", "_test_keys_7", "_test_keys_8", "_test_keys_9", "_test_keys_10"];
after(() => { for (const id of IDS) try { fs.rmSync(store.paths(id).dir, { recursive: true, force: true }); } catch { /* */ } });

const bySource = (view, text) => view.files.flatMap((f) => f.entries.map((e) => ({ ...e, file: f.file }))).find((e) => e.source === text);

test("textKey = txt_ + first 12 hex of SHA-1 (same formula as tools/extract_unity.py text_key)", () => {
  assert.equal(store.textKey("Hello"), "txt_f7ff9e8b7bb2");
  const s = "Ґанок і «лапки» — ї";
  assert.equal(store.textKey(s), "txt_" + crypto.createHash("sha1").update(s, "utf8").digest("hex").slice(0, 12));
});

test("re-extract: translations under old positional raw keys follow their TEXT (order swapped, regrouped)", () => {
  const A = IDS[0], D = "Dialogue & sentences";
  store.setSource(A, "G", { files: [{ file: D, entries: [{ key: "raw_Dia_0", source: "Hit the switches!" }, { key: "raw_Dia_1", source: "Aside from a weapon." }] }] });
  store.setEntry(A, "uk", D, "raw_Dia_0", "Натискайте перемикачі!");
  store.setEntry(A, "uk", D, "raw_Dia_1", "Окрім зброї.");
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", D, "raw_Dia_1", 0, true);
  store.setReviewFile(A, "uk", D, { reviewed: ["raw_Dia_0", "raw_Dia_1"], issues: [{ key: "raw_Dia_1", issue: "x", fix: "y" }], resolved: [] });

  // The new scan: content keys, the two strings in the OTHER order, one of them moved to another group.
  store.setSource(A, "G", { files: [
    { file: D, entries: [{ key: store.textKey("Aside from a weapon."), source: "Aside from a weapon." }] },
    { file: "Phrases", entries: [{ key: store.textKey("Hit the switches!"), source: "Hit the switches!" }] },
  ] });
  const v = store.buildView(A, "uk");
  const hit = bySource(v, "Hit the switches!"), aside = bySource(v, "Aside from a weapon.");
  assert.equal(hit.target, "Натискайте перемикачі!");
  assert.equal(aside.target, "Окрім зброї.");
  assert.deepEqual(aside.proof, [true]);
  assert.equal(hit.stale || aside.stale, false);
  const rv = store.getReviews(A, "uk");
  assert.deepEqual(rv.Phrases.reviewed, [store.textKey("Hit the switches!")]);
  assert.equal(rv[D].issues[0].key, store.textKey("Aside from a weapon."));
  assert.equal(store.progress(A, "uk").translated, 2);
});

test("a positional translation whose line the new scan lacks is re-keyed by text and re-attaches later", () => {
  const E = IDS[0] + "b", D = "Dialogue & sentences";
  IDS.push(E);
  store.setSource(E, "G", { files: [{ file: D, entries: [{ key: "raw_Dia_0", source: "Ouvrir la valve." }, { key: "raw_Dia_1", source: "Keep going!" }] }] });
  store.setEntry(E, "uk", D, "raw_Dia_0", "Відкрити клапан.");
  store.setSource(E, "G", { files: [{ file: D, entries: [{ key: store.textKey("Keep going!"), source: "Keep going!" }] }] });   // capped out
  assert.equal(store.getLocale(E, "uk").entries[D][store.textKey("Ouvrir la valve.")], "Відкрити клапан.", "kept under its text key");
  store.setSource(E, "G", { files: [{ file: "Phrases", entries: [{ key: store.textKey("Ouvrir la valve."), source: "Ouvrir la valve." }] }] });   // back again
  const e = store.buildView(E, "uk").files[0].entries[0];
  assert.equal(e.target, "Відкрити клапан.");
  assert.equal(e.stale, false);
});

test("a game update that CHANGES a line's text flags its translation as stale; re-saving confirms it", () => {
  const B = IDS[1];
  store.setSource(B, "G", { files: [{ file: "F", entries: [{ key: "menu.play", source: "Play" }, { key: "menu.quit", source: "Quit" }] }] });
  store.setEntry(B, "uk", "F", "menu.play", "Грати");
  store.setEntry(B, "uk", "F", "menu.quit", "Вийти");
  store.setSource(B, "G", { files: [{ file: "F", entries: [{ key: "menu.play", source: "Play the game" }, { key: "menu.quit", source: "Quit" }] }] });
  let v = store.buildView(B, "uk");
  assert.equal(bySource(v, "Play the game").stale, true);
  assert.equal(bySource(v, "Play the game").target, "Грати", "the translation is kept, only flagged");
  assert.equal(bySource(v, "Quit").stale, false);
  store.setEntry(B, "uk", "F", "menu.play", "Грати");             // the user confirms it still fits
  v = store.buildView(B, "uk");
  assert.equal(bySource(v, "Play the game").stale, false);
});

test("translations saved before snapshots existed get one on the next re-extract (from the OLD text)", () => {
  const C = IDS[2];
  store.setSource(C, "G", { files: [{ file: "F", entries: [{ key: "k", source: "Old text" }] }] });
  const p = path.join(store.paths(C).localesDir, "uk.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ meta: { target: "uk" }, entries: { F: { k: "Старий переклад" } } }));   // legacy: no `src`
  store.setSource(C, "G", { files: [{ file: "F", entries: [{ key: "k", source: "New text" }] }] });
  const e = store.buildView(C, "uk").files[0].entries[0];
  assert.equal(e.target, "Старий переклад");
  assert.equal(e.stale, true);
});

test("text keys are found in any file; export → import carries the snapshots", () => {
  const D = IDS[3], k = store.textKey("Welcome back!");
  store.setSource(D, "G", { files: [{ file: "Phrases", entries: [{ key: k, source: "Welcome back!" }] }] });
  store.setEntry(D, "uk", "Phrases", k, "З поверненням!");
  store.setSource(D, "G", { files: [{ file: "Dialogue & sentences", entries: [{ key: k, source: "Welcome back!" }] }] });
  assert.equal(store.buildView(D, "uk").files[0].entries[0].target, "З поверненням!");
  assert.equal(store.progress(D, "uk").translated, 1);
  const exported = store.exportLocale(D, "uk");
  store.clearLocale(D, "uk");
  store.importLocale(D, "uk", exported);
  // the regrouped key's line lives in its new group (DEF-31): its snapshot came back there
  const DS = "Dialogue & sentences";
  assert.ok(exported.src[DS][k]);
  assert.equal(store.getLocale(D, "uk").src[DS][k], exported.src[DS][k]);
  assert.equal(store.buildView(D, "uk").files[0].entries[0].stale, false);
});

test("a structured reader taking over a raw-scanned game: text-key translations move to the real keys", () => {
  const E = IDS[4], D = "Dialogue & sentences", leave = "Leave it.", back = "Back", gone = "Removed line.";
  store.setSource(E, "G", { files: [{ file: D, entries: [leave, back, gone].map((s) => ({ key: store.textKey(s), source: s })) }] });
  store.setEntry(E, "uk", D, store.textKey(leave), "Облиш це.");
  store.setEntry(E, "uk", D, store.textKey(back), "Назад");
  store.setEntry(E, "uk", D, store.textKey(gone), "Видалений рядок.");
  store.addProofRound(E, "uk");
  store.setProof(E, "uk", D, store.textKey(leave), 0, true);
  // Re-extract with real keys: the same text in two dialogue entries, an I2 term that already has its own translation.
  store.setEntry(E, "uk", "I2Localization", "UI/Back", "Повернутися");
  store.setSource(E, "G", { files: [
    { file: "Dialogue Database Main", entries: [{ key: "7:2:menu", source: leave }, { key: "9:4", source: leave }] },
    { file: "I2Localization", entries: [{ key: "UI/Back", source: back }] },
  ] });
  const v = store.buildView(E, "uk"), at = (file, key) => v.files.find((x) => x.file === file).entries.find((e) => e.key === key);
  assert.equal(at("Dialogue Database Main", "7:2:menu").target, "Облиш це.");
  assert.equal(at("Dialogue Database Main", "9:4").target, "Облиш це.");             // every line with that text
  assert.deepEqual(at("Dialogue Database Main", "9:4").proof, [true]);
  assert.equal(at("Dialogue Database Main", "9:4").stale, false);
  assert.equal(at("I2Localization", "UI/Back").target, "Повернутися");               // never overwrite a real translation
  const loc = store.getLocale(E, "uk");
  assert.equal(loc.entries[D][store.textKey(leave)], undefined);                     // moved, not copied
  assert.equal(loc.entries[D][store.textKey(gone)], "Видалений рядок.");             // nothing to move to: kept
});

test("a Yarn Spinner reader taking over field text: 'Player: …' lines follow to their line ids, the speaker apart", () => {
  const A = IDS[7], F = "Localization", P = "HB_YarnProject";
  const kept = "Player: [thought/]Corroded metal.", renamed = "Henning: Hi! I'm Henning.", spaced = "Player:[thought/]The inn is packed.", plain = "Great!";
  store.setSource(A, "G", { files: [{ file: F, entries: [kept, renamed, spaced, plain].map((s) => ({ key: store.textKey(s), source: s, ctx: "Yarn.Unity.Localization._stringTable.values[]" })) }] });
  store.setEntry(A, "uk", F, store.textKey(kept), "Player: [thought/]Іржавий метал.");           // the prefix kept, as the game needs
  store.setEntry(A, "uk", F, store.textKey(renamed), "Геннінг: Привіт! Я Геннінг.");               // the name translated
  store.setEntry(A, "uk", F, store.textKey(spaced), "Player:[thought/]У корчмі повно.");
  store.setEntry(A, "uk", F, store.textKey(plain), "Чудово!");
  store.setSource(A, "G", { files: [{ file: P, entries: [
    { key: "line:04b64f2", source: "[thought/]Corroded metal.", speaker: "Player" }, { key: "line:0b11404", source: "Hi! I'm Henning.", speaker: "Henning" },
    { key: "line:0a2", source: "[thought/]The inn is packed.", speaker: "Player" }, { key: "line:0e3a6fd", source: plain }] }] });
  const v = store.buildView(A, "uk"), at = (key) => v.files.find((x) => x.file === P).entries.find((e) => e.key === key);
  assert.deepEqual([at("line:04b64f2").target, at("line:04b64f2").stale], ["[thought/]Іржавий метал.", false], "the same prefix: exactly the line's translation");
  assert.deepEqual([at("line:0a2").target, at("line:0a2").stale], ["[thought/]У корчмі повно.", false]);
  assert.deepEqual([at("line:0b11404").target, at("line:0b11404").stale], ["Геннінг: Привіт! Я Геннінг.", true], "a translated name: moved, to be checked");
  assert.deepEqual([at("line:0e3a6fd").target, at("line:0e3a6fd").speaker], ["Чудово!", undefined]);
  assert.equal(Object.keys(store.getLocale(A, "uk").entries[F] || {}).length, 0, "moved, not copied");
});

test("a line's context (Unity field path) is stored and shown, and a translation follows the text into a new group", () => {
  const A = IDS[5], text = "Find a rope to climb the wall.", k = store.textKey(text);
  store.setSource(A, "G", { files: [{ file: "Other text (heuristic)", entries: [{ key: k, source: text }] }] });
  store.setEntry(A, "uk", "Other text (heuristic)", k, "Знайди мотузку, щоб вилізти на стіну.");
  // field-path extraction regroups the line by class and adds where it lives
  store.setSource(A, "G", { files: [{ file: "QuestData", entries: [{ key: k, source: text, ctx: "QuestData.objectiveText" }] }] });
  const e = bySource(store.buildView(A, "uk"), text);
  assert.equal(e.file, "QuestData");
  assert.equal(e.ctx, "QuestData.objectiveText");
  assert.equal(e.target, "Знайди мотузку, щоб вилізти на стіну.");
  assert.equal(JSON.parse(fs.readFileSync(store.paths(A).source, "utf8")).files[0].entries[0].ctx, "QuestData.objectiveText");
});

test("machine translations are marked until edited; a line marked 'not for translation' leaves the work and follows its text", () => {
  const A = IDS[6], D = "Dialogue & sentences";
  const fr = "Ouvrir la valve.", go = "Keep going!", hi = "Hello there.";
  store.setSource(A, "G", { files: [{ file: D, entries: [{ key: "raw_Dia_0", source: fr }, { key: "raw_Dia_1", source: go }, { key: "raw_Dia_2", source: hi }] }] });
  store.setEntry(A, "uk", D, "raw_Dia_1", "Не зупиняйся!", { mt: true });
  store.setEntry(A, "uk", D, "raw_Dia_2", "Привіт.", { mt: true });
  store.setEntry(A, "uk", D, "raw_Dia_2", "Привіт!");                                  // the user's edit
  store.setSkip(A, "uk", D, "raw_Dia_0", true);
  let v = store.buildView(A, "uk");
  assert.equal(bySource(v, go).mt, true);
  assert.equal(bySource(v, hi).mt, undefined, "an edit makes it the user's translation");
  assert.equal(bySource(v, fr).skip, true);
  assert.deepEqual([store.progress(A, "uk").total, store.progress(A, "uk").translated, store.progress(A, "uk").skipped], [2, 2, 1]);

  // re-extraction re-keys the positional lines: both marks follow their text
  store.setSource(A, "G", { files: [{ file: "Phrases", entries: [fr, go, hi].map((t) => ({ key: store.textKey(t), source: t })) }] });
  v = store.buildView(A, "uk");
  assert.equal(bySource(v, go).mt, true);
  assert.equal(bySource(v, fr).skip, true);
  assert.equal(store.progress(A, "uk").percent, 100);

  // clearing translations drops the machine marks, keeps "not for translation"; translating a skipped line un-skips it
  store.clearLocale(A, "uk", D);
  store.clearLocale(A, "uk", "Phrases");
  v = store.buildView(A, "uk");
  assert.equal(bySource(v, go).mt, undefined);
  assert.equal(bySource(v, fr).skip, true);
  store.setEntry(A, "uk", "Phrases", store.textKey(fr), "Відкрити клапан.");
  assert.equal(bySource(store.buildView(A, "uk"), fr).skip, undefined);
  store.setSkip(A, "uk", "Phrases", store.textKey(go), true);
  store.setSkip(A, "uk", "Phrases", store.textKey(go), false);
  assert.equal(bySource(store.buildView(A, "uk"), go).skip, undefined);
});

test("a compiled Godot translation's text keys become key names: every translation moves, twins share it, the story's same words get none", () => {
  // Until Then before 2026-12-04: one line per English text (676 for 692 keys); after: one per key, a name or an
  // element id. Its ink story (other groups) has a "Right" and an "Okay." of its own.
  const A = IDS[8], T = "text.en.translation", S = "assets/story/10/9/SecH.1c";
  store.setSource(A, "Until Then", { files: [
    { file: T, entries: ["May", "Right", "Okay.", "Flour"].map((s) => ({ key: s, source: s })) },
    { file: S, entries: [{ key: "ink_aaaaaaaaaaaa", source: "Right" }, { key: "ink_bbbbbbbbbbbb", source: "Okay." }] },
  ] });
  store.setEntry(A, "uk", T, "May", "травня", { mt: true });
  store.setEntry(A, "uk", T, "Right", "Праворуч");
  store.setEntry(A, "uk", T, "Okay.", "Гаразд.");
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", T, "Right", 0, true);
  store.setSkip(A, "uk", T, "Flour", true);

  const diff = store.setSource(A, "Until Then", { files: [
    { file: T, entries: [{ key: "MONTH_MAY", source: "May" }, { key: "MONTH_SHORT_MAY", source: "May" },
      { key: "SETTINGS_CTRL_RIGHT", source: "Right" }, { key: "#103:0badf00d", source: "Okay." }, { key: "BAKING_FLOUR", source: "Flour" }] },
    { file: S, entries: [{ key: "ink_aaaaaaaaaaaa", source: "Right" }, { key: "ink_bbbbbbbbbbbb", source: "Okay." }] },
  ] });
  assert.deepEqual(diff, { added: 1, changed: 0, removed: 0 }, "re-keyed lines are no change; the twin is the one new line");
  const v = store.buildView(A, "uk"), at = (file, key) => v.files.find((f) => f.file === file).entries.find((e) => e.key === key);
  assert.deepEqual([at(T, "MONTH_MAY").target, at(T, "MONTH_SHORT_MAY").target], ["травня", "травня"], "both twins, to be told apart");
  assert.ok(at(T, "MONTH_MAY").mt && at(T, "MONTH_SHORT_MAY").mt, "still machine");
  assert.deepEqual([at(T, "SETTINGS_CTRL_RIGHT").target, at(T, "SETTINGS_CTRL_RIGHT").proof], ["Праворуч", [true]]);
  assert.equal(at(T, "#103:0badf00d").target, "Гаразд.", "an element id takes its text's translation too");
  assert.equal(at(T, "BAKING_FLOUR").skip, true);
  assert.ok(v.files.find((f) => f.file === T).entries.every((e) => !e.stale));
  assert.equal(at(S, "ink_aaaaaaaaaaaa").target, "", "the story's Right is not the menu's: its own group first");
  assert.equal(at(S, "ink_bbbbbbbbbbbb").target, "");
  assert.deepEqual(Object.keys(store.getLocale(A, "uk").entries[T]).sort(), ["#103:0badf00d", "MONTH_MAY", "MONTH_SHORT_MAY", "SETTINGS_CTRL_RIGHT"],
    "moved, nothing left under the old text keys");
});

test("a ticked line whose translation was cleared keeps its ticks when the re-extraction re-keys it", () => {
  // A cleared line keeps its ticks (setEntry): written again, it is "changed after a tick". Re-keyed, the ticks went
  // nowhere — left under a key the source no longer has, the new line unticked.
  const A = IDS[9], D = "Dialogue & sentences";
  store.setSource(A, "G", { files: [{ file: D, entries: [{ key: "raw_Dia_0", source: "Open the gate." }] }] });
  store.setEntry(A, "uk", D, "raw_Dia_0", "Відчини браму.");
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", D, "raw_Dia_0", 0, true);
  store.setEntry(A, "uk", D, "raw_Dia_0", "");
  store.setSource(A, "G", { files: [{ file: D, entries: [{ key: "gate_open", source: "Open the gate." }] }] });
  const loc = store.getLocale(A, "uk");
  assert.deepEqual(loc.proof[D], { gate_open: [true] }, "the ticks moved with the line, none left under the old key");
  store.setEntry(A, "uk", D, "gate_open", "Відчиніть браму.");
  const e = store.buildView(A, "uk").files[0].entries[0];
  assert.deepEqual([e.target, e.proof, e.changed], ["Відчиніть браму.", [true], true], "written again: ticked and changed, as if never re-keyed");
});
