// Blocks of a game's text (roadmap B10): a line's block from what the game says — the translator's rules, a speaker,
// LocaForge's UI-text group, the developer's container names, the key — and a marked guess otherwise; the rules stored
// per game (in the project's copies), a description's defaults, the progress per block through the real route table.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { BLOCKS, wordsOf, blockOfName, containerOf, blockOf, classify, effectiveRules, patternOf } from "../src/translate/blocks.mjs";
import { validateDescription, extractDescribed } from "../src/described/describe.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APP = `_test_blocks_${process.pid}`;
let server, base;
before(async () => {
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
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

test("a container's name read as words: the block of its first-ranked word (the author's games' real names)", () => {
  assert.deepEqual(wordsOf("ST_Journal_Quests"), ["st", "journal", "quest"]);
  assert.deepEqual(wordsOf("InventoryItems"), ["inventory", "item"]);
  assert.deepEqual(wordsOf("UI2"), ["ui"]);
  const cases = {
    ST_UI: "ui", ST_Items: "items", ST_Journal_Quests: "quests", ST_Voicelines: "dialogue", ST_Locations: "names",
    InventoryItems: "items", GUI: "ui", Dialogue_Mayor: "dialogue", Achievements: "other", "AdHocStory.Characters": "names",
    ST_101StoryNotifications: "dialogue", DispatchSettings: "ui", Bosses: "names", End_Credits: "other", Tutorial_Texts: "tutorial",
    MenuItemName_12: "ui", "Dialogue System: actors": "names", Classroom_Chapter1: "dialogue", Pause: "ui",
    // CODE VEIN II (Bandai Namco's names): an "article" is an item, Lou's diary the quest log
    STBL_ImportantArticle: "items", STBL_EnemyMaterialArticle: "items", STBL_SpecialBuff: "items", STBL_AreaBuff: "items",
    STBL_UserInterface_Status: "ui", STBL_GameSystem: "ui", STBL_DiaryOfLou: "quests",
  };
  for (const [name, block] of Object.entries(cases)) assert.equal(blockOfName(name), block, name);
  for (const name of ["Shadows", "BATCH2", "ST_GeneralLocalizeList", "Game.locres"]) assert.equal(blockOfName(name), null, name);
  // the platform isn't a UI window: CODE VEIN II's localization target sent 14 896 lines of every kind to interface
  for (const name of ["WindowsGame.locres", "WindowsNoEditor"]) assert.equal(blockOfName(name), null, name);
  assert.equal(blockOfName("PauseWindow"), "ui");
  assert.equal(blockOf("WindowsGame.locres", { key: "STBL_a40220::a40220_n0090", source: "Wait a second. Are you the hunter who stopped the Resurgence with Josée?" }).by, "guess");
});

test("the container: an Unreal namespace, an I2 category, a Unity field class, else the group", () => {
  assert.equal(containerOf("Game.locres", { key: "ST_UI::Back" }), "ST_UI");
  assert.equal(containerOf("I2Localization", { key: "Global/backToMainMenu" }), "Global");
  assert.equal(containerOf("QuestData", { key: "txt_1", ctx: "QuestData.objectiveText" }), "QuestData");
  assert.equal(containerOf("Fungus", { key: "txt_2", ctx: "SAY.BottleCap.37." }), "Fungus");
  assert.equal(containerOf("Pause", { key: "back" }), "Pause");
});

test("what decides: a rule for the line, a rule for the container, a speaker, UI text, the name, the key, then a guess", () => {
  const e = { key: "ST_GeneralLocalizeList::ItemName_Usable_1", source: "Healing Potion" };
  assert.deepEqual(blockOf("Game.locres", e), { block: "items", by: "key" });
  assert.deepEqual(blockOf("Game.locres", { key: "ST_GeneralLocalizeList::X_1", source: "Status Effect" }), { block: "ui", by: "guess" });
  assert.deepEqual(blockOf("Game.locres", { key: "ST_UI::Back", source: "Back" }), { block: "ui", by: "name" });
  assert.deepEqual(blockOf("Dialogue Database Main", { key: "95:1", source: "Hi.", speaker: "Glenn" }), { block: "dialogue", by: "speaker" });
  assert.deepEqual(blockOf("UI text", { key: "txt_3", source: "Start" }), { block: "ui", by: "ui-text" });
  const rules = { containers: { ST_GeneralLocalizeList: "other" }, lines: { "Game.locres\u0000ST_GeneralLocalizeList::ItemName_Usable_1": "names" } };
  assert.deepEqual(blockOf("Game.locres", e, rules), { block: "names", by: "line" });
  assert.deepEqual(blockOf("Game.locres", { key: "ST_GeneralLocalizeList::X_2", source: "Zzz" }, rules), { block: "other", by: "container" });
  // the guess: a name and a colon before a sentence → dialogue; a setting's value isn't one; a long text → other
  const g = (source) => blockOf("BATCH2", { key: "x_9", source }).block;
  assert.equal(g("Girl: Rumored monster hideouts and counting"), "dialogue");
  assert.equal(g("Volume: 50%"), "ui");
  assert.equal(g("Whatever happened here stays here, they said."), "other");
  // a key that is the text itself (Godot) says nothing — Until Then's "Chats" is a menu tab, not dialogue
  assert.equal(blockOf("text.en.translation", { key: "QUIT TO MAIN MENU", source: "QUIT TO MAIN MENU" }).by, "guess");
  assert.deepEqual(blockOf("text.en.translation", { key: "Chats", source: "Chats" }), { block: "ui", by: "guess" });
  // nor does a compiled Godot translation's element id (a key name not recovered); a recovered name does
  assert.equal(blockOf("text.en.translation", { key: "#103:0badf00d", source: "Chats" }).by, "guess");
  assert.deepEqual(blockOf("text.en.translation", { key: "SETTINGS_CONTROLS", source: "CONTROLS" }), { block: "ui", by: "key" });
  assert.equal(containerOf("_captured", { key: "On/Off", source: "On/Off" }), "_captured");
  // the groups LocaForge names itself (the raw scan sorts by shape) say nothing either: Blue Prince's sentences were
  // all dialogue "from the name"
  assert.deepEqual(blockOf("Dialogue & sentences", { key: "raw_Dia_1", source: "Hold the button to sprint." }), { block: "other", by: "guess" });
  assert.deepEqual(blockOf("Words & UI", { key: "raw_Wor_3", source: "Autodesk.Fbx" }), { block: "ui", by: "guess" });
  assert.deepEqual(blockOf("Phrases", { key: "txt_1a2b3c4d5e6f", source: "Controls - Next Page" }), { block: "ui", by: "guess" });
  assert.deepEqual(blockOf("Other text (heuristic)", { key: "txt_2", source: "Open the gate, Erik!" }), { block: "other", by: "guess" });
  assert.deepEqual(blockOf("UI text", { key: "txt_3", source: "Draft a room" }), { block: "ui", by: "ui-text" }, "UI components still say it");
});

test("classify and the rules in effect: a description's defaults under the translator's own", () => {
  const files = [{ file: "Weapons", entries: [{ key: "sword", source: "Sword" }] }, { file: "BATCH2", entries: [{ key: "x", source: "Blade" }] }];
  const rules = effectiveRules({ BATCH2: "ui", Weapons: "other" }, { containers: { Weapons: "items" }, lines: {} });
  const ix = classify(files, rules);
  assert.equal(ix.get("Weapons\u0000sword").block, "items");
  assert.deepEqual(ix.get("BATCH2\u0000x"), { block: "ui", by: "described" });
  assert.ok(BLOCKS.every((b) => typeof b === "string"));
});

test("a description's defaults stay under every rule of the translator's — a line, a table, every table named like one", () => {
  const talk = (n) => ({ key: `STBL_e${n}::e${n}_n0060`, source: "Something the matter?" });
  // the description names the group and two tables; the translator moved every table like them, one table and one line
  const rules = effectiveRules({ "WindowsGame.locres": "ui", STBL_e10061: "items", STBL_e20000: "names" },
    { containers: { STBL_e20000: "other" }, lines: { "WindowsGame.locres\u0000STBL_e30000::e30000_n0060": "quests" }, patterns: { "STBL_e#": "dialogue" } });
  assert.deepEqual(blockOf("WindowsGame.locres", talk(10061), rules), { block: "dialogue", by: "pattern" }, "the translator's pattern over the description's table");
  assert.deepEqual(blockOf("WindowsGame.locres", talk(20000), rules), { block: "other", by: "container" });
  assert.deepEqual(blockOf("WindowsGame.locres", talk(30000), rules), { block: "quests", by: "line" });
  // where the translator said nothing, the description decides — over the names ("article" = items), said to be its
  assert.deepEqual(blockOf("WindowsGame.locres", { key: "STBL_ImportantArticle::k1", source: "Old Key" }, rules), { block: "ui", by: "described" });
  assert.deepEqual(effectiveRules(["items"], null).defaults, {}, "a description's blocks are a map");
});

test("a game description may name its groups' blocks; the extraction keeps them as the project's defaults", () => {
  const base = { format: "locaforge-game", version: 1, name: "T", match: { files: ["a.txt"] }, source: "en", languages: { en: "en", de: "de" },
    text: [{ files: "t_{lang}.txt", format: "keyvalue" }] };
  assert.equal(validateDescription({ ...base, blocks: { Weapons: "items" } }).ok, true);
  assert.equal(validateDescription({ ...base, blocks: { Weapons: "swords" } }).ok, false);
  assert.equal(validateDescription({ ...base, blocks: ["items"] }).ok, false);
  const dir = fs.mkdtempSync(path.join(ROOT, "projects", "_test_blocks_game_"));
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "x");
    fs.writeFileSync(path.join(dir, "t_en.txt"), "sword=Sword\n");
    const ex = extractDescribed(validateDescription({ ...base, blocks: { "t_en.txt": "items" } }).desc, dir);
    assert.deepEqual(ex.blocks, { "t_en.txt": "items" });
    store.setSource(APP, "Blocks", ex);
    assert.deepEqual(store.getGame(APP).blocks, { "t_en.txt": "items" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("HTTP: the rules are stored per game and travel in its copies; the progress counts each block and its guesses", async () => {
  store.setSource(APP, "Blocks", { source: "en", files: [
    { file: "Game.locres", entries: [
      { key: "ST_UI::Back", source: "Back" }, { key: "ST_UI::Quit", source: "Quit" },
      { key: "ST_Items::Sword", source: "A sword." }, { key: "ST_Misc::A", source: "Status" },
    ] },
  ] });
  store.setEntry(APP, "uk", "Game.locres", "ST_UI::Back", "Назад");
  let r = await fetch(`${base}/api/blocks?appid=${APP}&locale=uk`).then((x) => x.json());
  const of = (b) => r.progress.find((p) => p.block === b);
  assert.deepEqual(of("ui"), { block: "ui", total: 3, translated: 1, machine: 0, guessed: 1 });   // ST_Misc "Status": a guess
  assert.equal(of("items").total, 1);

  assert.equal((await post("/api/blocks", { appid: APP, container: "ST_Misc", block: "swords" })).status, 400);
  assert.equal((await post("/api/blocks", { appid: APP, block: "ui" })).status, 400);
  assert.deepEqual((await post("/api/blocks", { appid: APP, container: "ST_Misc", block: "other" })).body.own.containers, { ST_Misc: "other" });
  await post("/api/blocks", { appid: APP, line: "Game.locres\u0000ST_UI::Quit", block: "dialogue" });
  r = await fetch(`${base}/api/blocks?appid=${APP}&locale=uk`).then((x) => x.json());
  assert.equal(of("ui").total, 1);
  assert.equal(of("other").total, 1);
  assert.equal(of("dialogue").total, 1);

  const copy = store.snapshot(APP, "test");
  await post("/api/blocks", { appid: APP, container: "ST_Misc", block: null });          // null = automatic again
  assert.deepEqual(store.getBlocks(APP).containers, {});
  store.restoreSnapshot(APP, copy);
  assert.deepEqual(store.getBlocks(APP).containers, { ST_Misc: "other" }, "the copy brought the rules back");

  store.setSource(APP, "Blocks", { source: "en", files: [                                // a re-extraction, a new line
    { file: "Game.locres", entries: [
      { key: "ST_UI::Back", source: "Back" }, { key: "ST_UI::Quit", source: "Quit" },
      { key: "ST_Items::Sword", source: "A sword." }, { key: "ST_Misc::A", source: "Status" },
      { key: "ST_Misc::B", source: "Another status" },
    ] },
  ] });
  r = await fetch(`${base}/api/blocks?appid=${APP}&locale=uk`).then((x) => x.json());
  assert.equal(of("other").total, 2, "the moved table stays moved, its new line with it");
  assert.equal(of("dialogue").total, 1, "the moved line too");
});

// CODE VEIN II keeps its conversations in 1 069 tables named by numbers (STBL_e10061, STBL_c00012…): one rule moves
// every table named like one (the author's call, 2026-10-10)
test("every table named like one: a pattern rule — under a line's and a container's rule, over what the names say", async () => {
  assert.equal(patternOf("STBL_e10061"), "STBL_e#");
  assert.equal(patternOf("a40220_n0090_x"), "a#_n#_x");
  assert.equal(patternOf("ST_UI"), null);
  const talk = (n, source = "Something the matter?") => ({ key: `STBL_e${n}::e${n}_n0060`, source });
  const rules = effectiveRules({}, { containers: { STBL_e20000: "other" }, lines: { "WindowsGame.locres\u0000STBL_e30000::e30000_n0060": "ui" },
    patterns: { "STBL_e#": "dialogue", "ST_UI#": "items" } });
  assert.deepEqual(blockOf("WindowsGame.locres", talk(10061), rules), { block: "dialogue", by: "pattern" });
  assert.deepEqual(blockOf("WindowsGame.locres", talk(20000), rules), { block: "other", by: "container" }, "a table's own rule wins");
  assert.deepEqual(blockOf("WindowsGame.locres", talk(30000), rules), { block: "ui", by: "line" }, "a line's rule wins");
  assert.deepEqual(blockOf("Game.locres", { key: "ST_UI2::Back", source: "Back" }, rules), { block: "items", by: "pattern" }, "over the name's word");
  assert.deepEqual(blockOf("WindowsGame.locres", { key: "STBL_c00012::c00012_n0050", source: "I need help." }, rules).by, "guess", "another pattern");

  store.setSource(APP, "Blocks", { source: "en", files: [{ file: "WindowsGame.locres", entries: [talk(10061), talk(10062), talk(72040, "Huh?"), { key: "STBL_c00012::c00012_n0050", source: "I need help." }] }] });
  assert.equal((await post("/api/blocks", { appid: APP, pattern: "STBL_e", block: "dialogue" })).status, 400, "a pattern has a #");
  assert.deepEqual((await post("/api/blocks", { appid: APP, pattern: "STBL_e#", block: "dialogue" })).body.own.patterns, { "STBL_e#": "dialogue" });
  const r = await fetch(`${base}/api/blocks?appid=${APP}&locale=uk`).then((x) => x.json());
  assert.equal(r.progress.find((p) => p.block === "dialogue")?.total, 3);
  assert.deepEqual(r.own.patterns, { "STBL_e#": "dialogue" });
  const copy = store.snapshot(APP, "test-pattern");
  await post("/api/blocks", { appid: APP, pattern: "STBL_e#", block: null });
  assert.deepEqual(store.getBlocks(APP).patterns, {});
  store.restoreSnapshot(APP, copy);
  assert.deepEqual(store.getBlocks(APP).patterns, { "STBL_e#": "dialogue" }, "the copy brings the pattern back");
});
