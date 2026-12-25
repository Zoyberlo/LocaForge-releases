// The agent entry (roadmap G, src/agent/lines.mjs): the batch an agent is given, and the rules its translations can't get
// round — a line of an agent is "Machine" with the agent as its origin; a person's or a proofread line is not changed;
// a line that lost the game's markup, a translation of an older text and a Ukrainian line with letters Ukrainian doesn't
// have are not saved; the player package's machine-translation label is never better than the lines.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { lineHistory } from "../src/translate/history.mjs";
import { packLines, applyLines, listProblems, machineLabel, lineId, agentName } from "../src/agent/lines.mjs";
import { ROOT } from "../src/root.mjs";

const A = `_test_agent_${process.pid}`;
const dir = () => store.paths(A).dir;
const SOURCE = { source: "en", files: [
  { file: "UI", entries: [
    { key: "menu.start", source: "Start <b>game</b>" },
    { key: "menu.back", source: "Go back home" },
    { key: "menu.back2", source: "Go back home" },                          // the same text (3+ words) again → one line, `repeats`
    { key: "menu.level", source: "Level {0}", max: 12 },
    { key: "menu.num", source: "{0} / {1}" },                               // no words: nothing to translate
    { key: "menu.exit", source: "Exit" },
    { key: "menu.skip", source: "Debug overlay" },
  ] },
  { file: "Talk", entries: [
    { key: "1:1", source: "I am ready.", speaker: "Zoe", listener: "Daro", scene: "Gate" },
    { key: "1:2", source: "I am ready.", speaker: "Daro", listener: "Zoe", scene: "Gate" },   // another speaker: its own line
    { key: "1:3", source: "Then we go.", speaker: "Zoe", note: "Said quietly" },
  ] },
] };
const idOf = (file, key) => lineId(file, key, SOURCE.files.find((f) => f.file === file).entries.find((e) => e.key === key).source);
const target = (file, key) => store.getLocale(A, "uk").entries?.[file]?.[key];

before(() => {
  store.setSource(A, "Agent Test", SOURCE);
  store.setGlossary(A, [{ term: "Zoe", type: "character", gender: "f", translation: "Зої", note: "" }, { term: "Level", type: "term", gender: "?", translation: "Рівень", note: "" }]);
  store.setSkip(A, "uk", "UI", "menu.skip", true);
});
after(() => {
  for (const d of [dir(), path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true });
});

test("a batch: empty lines with words, a repeat given once, the line's context, the glossary's terms, the game's marks", () => {
  const b = packLines(A, "uk", {});
  assert.equal(b.game.name, "Agent Test");
  assert.equal(b.source, "en");
  assert.deepEqual(b.policy, { apostrophe: "’", quotes: "«»", dash: "—" });
  const texts = b.lines.map((l) => l.text);
  assert.deepEqual(texts, ["Start <b>game</b>", "Go back home", "Level {0}", "Exit", "I am ready.", "I am ready.", "Then we go."]);   // no "{0} / {1}", no skipped line
  assert.equal(b.total, 7);
  assert.equal(b.left, 0);
  const back = b.lines.find((l) => l.text === "Go back home");
  assert.equal(back.repeats, 1);
  assert.equal(back.key, "menu.back");                                      // a key the developer named is shown…
  assert.equal(b.lines.find((l) => l.text === "Then we go.").key, undefined);   // …a number is not
  assert.deepEqual(b.lines[0].marks, ["<b>", "</b>"]);
  assert.equal(b.lines.find((l) => l.text === "Level {0}").max, 12);
  const zoe = b.lines.find((l) => l.speaker === "Zoe" && l.text === "I am ready.");
  assert.deepEqual([zoe.speakerGender, zoe.listener, zoe.scene, zoe.block], ["female", "Daro", "Gate", "dialogue"]);
  assert.equal(b.lines.find((l) => l.text === "Then we go.").note, "Said quietly");
  // the terms the batch's TEXTS use: "Zoe" only speaks here (her gender rides on her lines), "Level" is in a line
  assert.deepEqual(b.glossary.map((g) => [g.term, g.translation, g.gender]), [["Level", "Рівень", undefined]]);
  assert.ok(b.lines.every((l) => /^[0-9a-f]{12}$/.test(l.id) && l.state === "empty"));
});

test("a batch by block and by size; the id carries the text, so another text is another id", () => {
  assert.deepEqual(packLines(A, "uk", { block: "dialogue" }).lines.map((l) => l.speaker), ["Zoe", "Daro", "Zoe"]);
  const two = packLines(A, "uk", { limit: 2 });
  assert.deepEqual([two.lines.length, two.left, two.total], [2, 5, 7]);
  assert.equal(packLines(A, "uk", { group: "Talk" }).lines.length, 3);
  assert.notEqual(lineId("UI", "menu.exit", "Exit"), lineId("UI", "menu.exit", "Quit"));
  assert.equal(packLines("_test_agent_nothing", "uk", {}), null);
});

test("an agent's lines are saved as Machine, with the agent as their origin; a repeat is filled; a question is kept", () => {
  const r = applyLines(A, "uk", { agent: "Claude Code", items: [
    { id: idOf("UI", "menu.back"), text: "Назад" },
    { id: idOf("Talk", "1:1"), text: "Я готова.", question: "Is Zoe speaking to a superior here?" },
  ] });
  assert.deepEqual([r.saved, r.repeats, r.rejected.length, r.questions], [2, 1, 0, 1]);
  const loc = store.getLocale(A, "uk");
  assert.equal(loc.entries.UI["menu.back"], "Назад");
  assert.equal(loc.entries.UI["menu.back2"], "Назад");                      // the repeat
  assert.equal(loc.entries.Talk["1:2"], undefined);                         // the same words of another speaker: not a repeat
  assert.equal(loc.mt.UI["menu.back"], true);
  assert.equal(loc.mt.UI["menu.back2"], true);
  assert.deepEqual(lineHistory(dir(), "uk", "UI", "menu.back").map((v) => [v.v, v.o]), [["Назад", "agent:claude-code"]]);
  assert.deepEqual(lineHistory(dir(), "uk", "UI", "menu.back2").map((v) => v.o), ["repeat"]);
  const thread = store.getComments(A, "uk")["Talk" + String.fromCharCode(0) + "1:1"];
  assert.deepEqual([thread.length, thread[0].kind, thread[0].author], [1, "question", "claude-code"]);
  assert.equal(agentName("  GPT 5 / Codex!! "), "gpt-5-codex");
  assert.equal(agentName(""), "agent");
});

test("not saved: a lost tag or placeholder, an older text's id, an empty text, a line not for translation, a line given twice", () => {
  const r = applyLines(A, "uk", { items: [
    { id: idOf("UI", "menu.start"), text: "Почати гру" },                   // <b> … </b> lost
    { id: idOf("UI", "menu.level"), text: "Рівень {1}" },                   // {0} lost, {1} added
    { id: lineId("UI", "menu.exit", "Quit"), text: "Вийти" },               // the text the agent saw is not the text now
    { id: idOf("UI", "menu.exit"), text: "   " },
    { id: idOf("UI", "menu.skip"), text: "Налагодження" },
    { id: idOf("Talk", "1:3"), text: "Тоді ходімо." },
    { id: idOf("Talk", "1:3"), text: "Тоді рушаймо." },
  ] });
  assert.equal(r.saved, 1);
  const why = Object.fromEntries(r.rejected.map((x) => [x.id + (x.reason === "twice" ? "#2" : ""), x]));
  assert.deepEqual(why[idOf("UI", "menu.start")].lost, ["<b>", "</b>"]);
  assert.deepEqual([why[idOf("UI", "menu.level")].reason, why[idOf("UI", "menu.level")].lost, why[idOf("UI", "menu.level")].added], ["markup", ["{0}"], ["{1}"]]);
  assert.equal(why[lineId("UI", "menu.exit", "Quit")].reason, "stale");
  assert.equal(why[idOf("UI", "menu.exit")].reason, "empty");
  assert.equal(why[idOf("UI", "menu.skip")].reason, "skipped");
  assert.equal(why[idOf("Talk", "1:3") + "#2"].reason, "twice");
  assert.equal(target("Talk", "1:3"), "Тоді ходімо.");
  assert.equal(target("UI", "menu.start"), undefined);
});

test("not saved: a Ukrainian line with letters Ukrainian doesn't have — a tag's own text aside", () => {
  const r = applyLines(A, "uk", { items: [{ id: idOf("UI", "menu.exit"), text: "Выход" }, { id: idOf("Talk", "1:2"), text: "Я готовый." }] });
  assert.deepEqual([r.saved, r.rejected.map((x) => x.reason)], [0, ["russian-letters", "russian-letters"]]);
  const ok = applyLines(A, "uk", { items: [{ id: idOf("UI", "menu.exit"), text: "Вихід" }] });
  assert.equal(ok.saved, 1);
});

test("a warning doesn't stop a line: it is saved and named (too long for the game's limit)", () => {
  const r = applyLines(A, "uk", { items: [{ id: idOf("UI", "menu.level"), text: "Рівень персонажа {0}" }] });
  assert.equal(r.saved, 1);
  assert.deepEqual(r.warnings, [{ id: idOf("UI", "menu.level"), text: "Рівень персонажа {0}", issues: [{ kind: "length", len: 20, max: 12 }] }]);
  // its own line is still Machine, so the agent may write it again
  assert.equal(applyLines(A, "uk", { items: [{ id: idOf("UI", "menu.level"), text: "Рівень {0}" }] }).saved, 1);
  assert.equal(target("UI", "menu.level"), "Рівень {0}");
});

test("what the person dismissed in a line counts for an agent's text too — only the marks that line already lacks (DEF-279)", () => {
  const D = `${A}_dismissed`, at = (key, source) => lineId("Weapons", key, source), HELD = "[Held] Fires a <b>burning</b> ball {0}.";
  const HOOK = "[Held] Hooks an enemy.", OLD = "[Held] Old words of <b>it</b>.", now = (key) => store.getLocale(D, "uk").entries.Weapons[key];
  const say = (...items) => applyLines(D, "uk", { items });
  try {
    store.setSource(D, "Dismissed", { source: "en", files: [{ file: "Weapons", entries: [{ key: "a", source: HELD }, { key: "b", source: HOOK }, { key: "c", source: "[Held] Old words." }] }] });
    store.setEntries(D, "uk", [{ file: "Weapons", key: "a", value: "[Утримання] Випускає <b>палаючу</b> кулю {0}.", mt: true },
      { file: "Weapons", key: "b", value: "[Утримання] Чіпляє ворога.", mt: true }, { file: "Weapons", key: "c", value: "[Утримання] Старі слова.", mt: true }], { origin: "own" });
    const again = { id: at("a", HELD), text: "[Утримання] Випускає <b>палаюче</b> ядро {0}.", question: "Куля чи ядро?", variants: ["[Утримання] Випускає <b>вогняне</b> ядро {0}.", "[Утримання] Випускає вогняне ядро {0}."] };
    assert.deepEqual(say(again).rejected.map((x) => [x.reason, x.lost]), [["markup", ["[Held]"]]]);   // nothing dismissed: refused as ever

    store.setQa(D, "uk", { ignore: { "Weapons|a": ["tags", "punct"], "Weapons|c": ["tags"] } });
    const r = say(again);
    assert.deepEqual([r.saved, r.rejected, r.questions], [1, [], 1]);
    assert.equal(now("a"), again.text);
    assert.deepEqual(r.variantsDropped.map((d) => [d.reason, d.lost]), [["markup", ["<b>", "</b>"]]]);   // a variant by the same rule
    // one more lost mark is refused, and named alone; a placeholder was never dismissed
    assert.deepEqual(say({ id: at("a", HELD), text: "[Утримання] Випускає палаюче ядро {0}." }).rejected[0].lost, ["<b>", "</b>"]);
    assert.deepEqual(say({ id: at("a", HELD), text: "[Утримання] Випускає <b>палаюче</b> ядро." }).rejected[0].lost, ["{0}"]);
    assert.deepEqual(say({ id: at("a", HELD), blank: true }).rejected[0].lost.includes("[Held]"), true);   // a blank answers for every mark
    // a dismissed warning isn't named again, another kind is; ы э ъ ё stay refused whatever was dismissed
    assert.deepEqual(say({ id: at("a", HELD), text: "[Утримання] Випускає <b>палаюче</b> ядро {0}" }).warnings, []);
    assert.deepEqual(say({ id: at("a", HELD), text: "[Утримання] Випускає <b>палаюче</b>  ядро {0}." }).warnings[0].issues.map((x) => x.kind), ["spaces"]);
    store.setQa(D, "uk", { ignore: { "Weapons|a": ["tags", "russian"], "Weapons|c": ["tags"] } });
    assert.equal(say({ id: at("a", HELD), text: "[Утримання] Выпускает <b>ядро</b> {0}." }).rejected[0].reason, "russian-letters");
    // another line's dismissal is not this one's
    assert.equal(say({ id: at("b", HOOK), text: "[Утримання] Ловить ворога." }).rejected[0].reason, "markup");
    // the game's text changed since: the old text lacks the new marks too, but nobody dismissed those
    store.setSource(D, "Dismissed", { source: "en", files: [{ file: "Weapons", entries: [{ key: "a", source: HELD }, { key: "b", source: HOOK }, { key: "c", source: OLD }] }] });
    assert.deepEqual(say({ id: at("c", OLD), text: "[Утримання] Старі слова про це." }).rejected[0].lost, ["[Held]", "<b>", "</b>"]);
  } finally { for (const d of [store.paths(D).dir, path.join(ROOT, "projects", "_backups", D)]) fs.rmSync(d, { recursive: true, force: true }); }
});

test("a word mark of the game's policy: the agent sees it in the batch and may write the word instead", () => {
  const B = A + "_wm", src = "{Rep_Name_1}: Ask {Rep_Name_2} about {0}.", id = lineId("Talk", "k", src);
  store.setSource(B, "Word marks", { source: "en", files: [{ file: "Talk", entries: [{ key: "k", source: src }] }] });
  try {
    const item = [{ id, text: "{Rep_Name_1}: Спитай Асуну про {0}." }];
    assert.deepEqual(applyLines(B, "uk", { items: item }).rejected, [{ id, reason: "markup", lost: ["{Rep_Name_2}"], added: [] }]);
    store.setQa(B, "uk", { policy: { apostrophe: "’", quotes: "«»", dash: "—", wordMarks: ["{Rep_"] } });
    assert.deepEqual(packLines(B, "uk", {}).policy.wordMarks, ["{Rep_"]);
    const r = applyLines(B, "uk", { items: item });
    assert.deepEqual([r.saved, r.rejected, r.warnings], [1, [], []]);
    assert.deepEqual(applyLines(B, "uk", { items: [{ id, text: "{Rep_Name_1}: Спитай Асуну." }] }).rejected.map((x) => x.lost), [["{0}"]]);
  } finally { for (const d of [store.paths(B).dir, path.join(ROOT, "projects", "_backups", B)]) fs.rmSync(d, { recursive: true, force: true }); }
});

test("bracket words as text (policy.bracketText, DEF-270): not among the batch's marks, and saved translated", () => {
  const B = A + "_bt", src = "Bring it to me, {0}. [Explorer]", id = lineId("Quest", "k", src);
  store.setSource(B, "Brackets", { source: "en", files: [{ file: "Quest", entries: [{ key: "k", source: src }] }] });
  try {
    const items = [{ id, text: "Принеси це мені, {0}. [Дослідник]" }];
    assert.deepEqual(packLines(B, "uk", {}).lines[0].marks, ["{0}", "[Explorer]"]);
    assert.deepEqual(applyLines(B, "uk", { items }).rejected.map((x) => x.lost), [["[Explorer]"]]);
    store.setQa(B, "uk", { policy: { apostrophe: "’", quotes: "«»", dash: "—", bracketText: true } });
    assert.deepEqual(packLines(B, "uk", {}).lines[0].marks, ["{0}"]);
    const r = applyLines(B, "uk", { items });
    assert.deepEqual([r.saved, r.rejected], [1, []]);
  } finally { for (const d of [store.paths(B).dir, path.join(ROOT, "projects", "_backups", B)]) fs.rmSync(d, { recursive: true, force: true }); }
});

test("a person's line and a proofread line are not an agent's to change — unless told to, and then the project is copied first", () => {
  store.setEntry(A, "uk", "UI", "menu.start", "Почати <b>гру</b>", { origin: "own" });        // a person wrote it
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", "UI", "menu.back", 0, true);                                        // a person ticked the agent's line
  const items = [{ id: idOf("UI", "menu.start"), text: "Розпочати <b>гру</b>" }, { id: idOf("UI", "menu.back"), text: "Повернутися" }];
  const r = applyLines(A, "uk", { items });
  assert.deepEqual([r.saved, r.rejected.map((x) => [x.reason, x.state])], [0, [["protected", "human"], ["protected", "proofread"]]]);
  assert.equal(target("UI", "menu.start"), "Почати <b>гру</b>");
  assert.equal(store.listSnapshots(A).length, 0);
  const forced = applyLines(A, "uk", { items, overwrite: true });
  assert.deepEqual([forced.saved, forced.overwritten], [2, 2]);
  assert.equal(target("UI", "menu.start"), "Розпочати <b>гру</b>");
  assert.deepEqual(store.listSnapshots(A).map((s) => s.reason), ["agent"]);
  assert.deepEqual(store.getLocale(A, "uk").proof.UI["menu.back"], [true]);                   // the tick stays; the line is flagged as changed
  assert.equal(store.getLocale(A, "uk").changed.UI["menu.back"], true);
  // "machine" lines are the ones an agent made and nobody touched
  assert.ok(packLines(A, "uk", { state: "machine" }).lines.every((l) => l.state === "machine" && l.current));
});

test("the checks' findings come as lines an agent can fix", () => {
  store.setEntry(A, "uk", "UI", "menu.start", "Почати гру", { origin: "own" });               // a person lost the tags
  const p = listProblems(A, "uk", {});
  assert.equal(p.errorLines, 1);
  const line = p.lines.find((l) => l.id === idOf("UI", "menu.start"));
  assert.deepEqual([line.kinds.includes("tags"), line.current, line.state], [true, "Почати гру", "human"]);
  assert.equal(listProblems(A, "uk", { kind: "placeholders" }).lines.length, 0);
});

test("the package's label: any Machine line → unedited; none → never better than \"edited\" unless the translator said so", () => {
  assert.equal(machineLabel({ machine: 3 }, "none"), "unedited");
  assert.equal(machineLabel({ machine: 3 }, "edited"), "unedited");
  assert.equal(machineLabel({ machine: 0 }, undefined), "edited");
  assert.equal(machineLabel({ machine: 0 }, "none"), "edited");
  assert.equal(machineLabel({ machine: 0 }, "unedited"), "unedited");
});

test("Smart String plurals with three Ukrainian forms are saved; markup lost outside the forms is still refused (Windblown)", () => {
  const W = `_test_agent_plural_${process.pid}`;
  const lines = {
    lost: "You lost {Asset.Resources:plural:{} resource|{} resources}.",
    pearl: "{Asset.Value0:{} pearl upgraded!|{} pearls upgraded!}",
    drop: "Arenas drop <b>{Asset.Value0}</b> <b>{Asset.Value0:boost|boosts}</b>.",
    kills: "{Asset.State:cond:=0?Hungry!|=1?Ready in <color=green>{Asset.RemainingKills:plural:{}</color> kill|{}</color> kills}.|Ready!}",
    talk: "[pause .5/]Well[pause 1/], [s]no[/s].",
  };
  store.setSource(W, "Plural Test", { source: "en", files: [{ file: "BoscoMenus", system: "ul", entries: Object.entries(lines).map(([key, source]) => ({ key, source })) }] });
  try {
    const id = (k) => lineId("BoscoMenus", k, lines[k]);
    const r = applyLines(W, "uk", { items: [
      { id: id("lost"), text: "Ви втратили {Asset.Resources:plural:{} ресурс|{} ресурси|{} ресурсів}." },
      { id: id("pearl"), text: "{Asset.Value0:{} перлину покращено!|{} перлини покращено!|{} перлин покращено!}" },
      { id: id("drop"), text: "Арени дають <b>{Asset.Value0:підсилення|підсилення|підсилень}</b>." },          // {Asset.Value0} outside lost
      { id: id("kills"), text: "{Asset.State:cond:=0?Голодна!|=1?Буде за <color=green>{Asset.RemainingKills:plural:{}</color> вбивство|{}</color> вбивства|{}</color> вбивств}.|Готова!}" },
      { id: id("talk"), text: "Ну[pause 1/], [s]ні[/s]." },                                                    // [pause .5/] lost
    ] });
    assert.equal(r.saved, 3);
    assert.deepEqual(r.warnings, [], "three forms: not even a warning");
    const why = Object.fromEntries(r.rejected.map((x) => [x.id, [x.reason, x.lost, x.added]]));
    assert.deepEqual(why[id("drop")], ["markup", ["{Asset.Value0}", "<b>", "</b>"], []]);
    assert.deepEqual(why[id("talk")], ["markup", ["[pause .5/]"], []]);
    // two forms are saved with the plural warning; the whole construct lost is refused
    const two = applyLines(W, "uk", { items: [{ id: id("pearl"), text: "{Asset.Value0:{} перлину покращено!|{} перлини покращено!}" },
      { id: id("lost"), text: "Ви втратили ресурси." }] });
    assert.equal(two.saved, 1);
    assert.deepEqual(two.warnings.map((w) => w.issues.map((i) => i.kind)), [["plural"]]);
    assert.deepEqual(two.rejected.map((x) => [x.reason, x.lost]), [["markup", ["{Asset.Resources:…}"]]]);
  } finally {
    for (const d of [store.paths(W).dir, path.join(ROOT, "projects", "_backups", W)]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("never Russian: not a target for an agent's lines either", () => {
  assert.throws(() => applyLines(A, "ru", { items: [{ id: idOf("UI", "menu.exit"), text: "Выход" }] }));
});

// DEF-171: the game's text changes after the agent translated a line: `lines --state stale|todo` hands it out again and
// `apply` must take it (the agent's own Machine line); a stale line a person wrote or proofread stays protected
test("a stale line the agent itself made is handed out and taken again; a stale person's line stays protected (DEF-171)", () => {
  const B = `_test_agent_stale_${process.pid}`;
  const src = (a, b) => ({ source: "en", files: [{ file: "UI", entries: [{ key: "k.a", source: a }, { key: "k.b", source: b }] }] });
  try {
    store.setSource(B, "Stale Test", src("Alpha", "Beta"));
    const first = [{ id: lineId("UI", "k.a", "Alpha"), text: "Альфа" }, { id: lineId("UI", "k.b", "Beta"), text: "Бета" }];
    assert.equal(applyLines(B, "uk", { items: first }).saved, 2);
    store.setEntry(B, "uk", "UI", "k.b", "Бета!", { origin: "own" });                         // a person took the second line over
    store.setSource(B, "Stale Test", src("Alpha 2", "Beta 2"));                                // the game was updated
    const got = packLines(B, "uk", { state: "stale" }).lines;
    assert.deepEqual(got.map((l) => l.state), ["stale", "stale"]);
    const r = applyLines(B, "uk", { items: [{ id: lineId("UI", "k.a", "Alpha 2"), text: "Альфа 2" }, { id: lineId("UI", "k.b", "Beta 2"), text: "Бета 2" }] });
    assert.deepEqual([r.saved, r.rejected.map((x) => [x.reason, x.state])], [1, [["protected", "stale"]]]);
    assert.equal(store.getLocale(B, "uk").entries.UI["k.a"], "Альфа 2");
  } finally { for (const d of [store.paths(B).dir, path.join(ROOT, "projects", "_backups", B)]) fs.rmSync(d, { recursive: true, force: true }); }
});
