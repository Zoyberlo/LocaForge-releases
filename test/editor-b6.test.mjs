// Roadmap B6 — the editor's data: a line's history with its origin, named proofreading stages, a proofread line flagged
// when it changes (the author's call: the ticks stay), comments and questions, plural / gender forms in the checks.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { lineHistory, appendHistory } from "../src/translate/history.mjs";
import { formsIn, formIssues, addForms, categoriesFor } from "../src/qa/plural.mjs";
import { checkLine, fixLine } from "../src/qa/checks.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APP = `_test_b6_${process.pid}`;
const dir = () => store.paths(APP).dir;
let server, base;
before(async () => {
  store.setSource(APP, "B6", { source: "en", files: [{ file: "ui", entries: [
    { key: "a", source: "Back" }, { key: "b", source: "Back" }, { key: "c", source: "Quit" }, { key: "d", source: "Save" },
  ] }] });
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(dir(), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const view = () => Object.fromEntries(store.buildView(APP, "uk").files[0].entries.map((e) => [e.key, e]));

test("history: each change with its origin, newest first; an unchanged save adds nothing; repeats, memory, replace, clear, import", () => {
  store.setEntry(APP, "uk", "ui", "a", "Назад", { mt: true, repeats: true, origin: "mt:google" });
  store.setEntry(APP, "uk", "ui", "a", "Назад", { mt: true, origin: "mt:google" });              // the same text again
  store.setEntry(APP, "uk", "ui", "a", "Повернутися");                                           // the translator's own
  assert.deepEqual(lineHistory(dir(), "uk", "ui", "a").map((v) => [v.v, v.o]), [["Повернутися", "own"], ["Назад", "mt:google"]]);
  assert.deepEqual(lineHistory(dir(), "uk", "ui", "b").map((v) => v.o), ["repeat"]);
  store.setEntries(APP, "uk", [{ file: "ui", key: "c", value: "Вийти", mt: true, origin: "tm" }]);
  assert.equal(lineHistory(dir(), "uk", "ui", "c")[0].o, "tm");
  store.replaceEntries(APP, "uk", [{ file: "ui", key: "c", from: "Вийти", value: "Вихід" }]);
  assert.equal(lineHistory(dir(), "uk", "ui", "c")[0].o, "replace");
  store.importLocale(APP, "uk", { entries: { ui: { d: "Зберегти" } } }, "overlay");
  assert.equal(lineHistory(dir(), "uk", "ui", "d")[0].o, "import");
  store.clearLocale(APP, "uk", "ui");
  assert.deepEqual(lineHistory(dir(), "uk", "ui", "d").map((v) => [v.v, v.o]), [["", "clear"], ["Зберегти", "import"]]);
  // a torn last line (a crash mid-append) is skipped, the rest still reads
  fs.appendFileSync(path.join(dir(), "history-uk.jsonl"), "{\"t\":1,\"f\":\"ui\",\"k\":\"a\",\"v\":\"Наз");
  assert.equal(lineHistory(dir(), "uk", "ui", "a")[0].v, "");
});

test("named stages; a proofread line that changes keeps its ticks and is flagged until ticked again", () => {
  store.addProofRound(APP, "uk");
  store.addProofRound(APP, "uk", "Вичитка редактора");
  assert.deepEqual(store.buildView(APP, "uk").stageNames, ["", "Вичитка редактора"]);
  assert.deepEqual(store.renameProofRound(APP, "uk", 0, "  Редагування  "), ["Редагування", "Вичитка редактора"]);
  assert.equal(store.renameProofRound(APP, "uk", 5, "x"), null);
  store.setEntry(APP, "uk", "ui", "a", "Назад");
  store.setProof(APP, "uk", "ui", "a", 0, true);
  store.setEntry(APP, "uk", "ui", "a", "Назад!");
  assert.equal(view().a.changed, true);
  assert.deepEqual(view().a.proof, [true, false], "the ticks stay");
  store.setProof(APP, "uk", "ui", "a", 1, true);
  assert.equal(view().a.changed, undefined, "ticked again: looked at");
  store.replaceEntries(APP, "uk", [{ file: "ui", key: "a", from: "Назад!", value: "Назад." }]);
  assert.equal(view().a.changed, true, "a replace flags it too");
  store.removeProofRound(APP, "uk");
  assert.deepEqual(store.buildView(APP, "uk").stageNames, ["Редагування"]);
});

test("comments and questions: add, answer, open again, delete; part of the project's copies", () => {
  const add = (text, kind) => store.commentLine(APP, "uk", "ui", "c", { add: { text, kind, author: "Микола" } });
  add("Тут кнопка в меню паузи", "comment");
  const thread = add("«Quit» — вийти з гри чи в меню?", "question");
  assert.equal(thread.length, 2);
  assert.equal(thread[1].kind, "question");
  assert.equal(thread[1].author, "Микола");
  assert.equal(store.commentLine(APP, "uk", "ui", "c", { add: { text: "   " } }), null, "an empty comment is nothing");
  const q = thread[1].id;
  assert.ok(store.commentLine(APP, "uk", "ui", "c", { resolve: q })[1].resolved);
  assert.equal(store.commentLine(APP, "uk", "ui", "c", { resolve: q, value: false })[1].resolved, undefined);
  const copy = store.snapshot(APP, "test");
  store.commentLine(APP, "uk", "ui", "c", { remove: thread[0].id });
  assert.equal(store.getComments(APP, "uk")["ui\u0000c"].length, 1);
  store.restoreSnapshot(APP, copy);
  assert.equal(store.getComments(APP, "uk")["ui\u0000c"].length, 2, "the copy brought the comment back");
});

test("plural and gender forms: found in both syntaxes, what a Ukrainian translation lacks, the forms added", () => {
  const icu = "Last saved {NumMinutes} {NumMinutes}|plural(one=minute, other=minutes) ago.";   // Dispatch
  assert.deepEqual(formsIn(icu)[0].forms, { one: "minute", other: "minutes" });
  assert.deepEqual(categoriesFor("uk"), ["one", "few", "many", "other"]);
  assert.deepEqual(formIssues(icu, "Збережено {NumMinutes} хвилин тому.", "uk"), [{ kind: "plural", syntax: "icu", arg: "NumMinutes", lost: true }]);
  const short = "Збережено {NumMinutes} {NumMinutes}|plural(one=хвилину, other=хвилин) тому.";
  assert.deepEqual(formIssues(icu, short, "uk")[0].missing, ["few", "many"]);
  assert.equal(addForms(short, "uk"), "Збережено {NumMinutes} {NumMinutes}|plural(one=хвилину, few=хвилин, many=хвилин, other=хвилин) тому.");
  assert.equal(fixLine("plural", icu, short, null, "uk"), addForms(short, "uk"));
  assert.ok(checkLine(icu, short, { lang: "uk" }).some((i) => i.kind === "plural" && i.sev === "warn"));
  // Unity Smart Strings: forms by position, three for Ukrainian; nested {} inside a form
  const smart = "You have {0:plural:{} item|{} items}.";
  assert.deepEqual(formsIn(smart)[0].forms, ["{} item", "{} items"]);
  assert.equal(formIssues(smart, "У вас {0:plural:{} предмет|{} предмети}.", "uk")[0].want, 3);
  assert.equal(addForms("У вас {0:plural:{} предмет|{} предмети}.", "uk"), "У вас {0:plural:{} предмет|{} предмети|{} предмети}.");
  // gender
  assert.equal(formIssues("{G}|gender(He is ready, She is ready)", "Готово", "uk")[0].kind, "gender");
  assert.deepEqual(formIssues("Plain text", "Звичайний текст", "uk"), []);
});

test("implicit Smart String plurals ({0:a|b} — SmartFormat's plural formatter for a number): found, checked and filled like plural:", () => {
  // real lines of Windblown; measured 2026-12-04 in Unity Localization's own SmartFormat: {0:{} a|{} b} = {0:plural:…}
  const pearl = "{Asset.Value0:{} pearl upgraded!|{} pearls upgraded!}";
  assert.deepEqual(formsIn(pearl).map((f) => [f.arg, f.forms, f.implicit]), [["Asset.Value0", ["{} pearl upgraded!", "{} pearls upgraded!"], true]]);
  const two = "{Asset.Value0:{} перлину покращено!|{} перлини покращено!}";
  assert.deepEqual(formIssues(pearl, two, "uk"), [{ kind: "plural", syntax: "smart", arg: "Asset.Value0", count: 2, want: 3 }]);
  assert.ok(checkLine(pearl, two, { lang: "uk" }).some((i) => i.kind === "plural" && i.sev === "warn"));
  assert.equal(addForms(two, "uk"), "{Asset.Value0:{} перлину покращено!|{} перлини покращено!|{} перлини покращено!}");
  assert.equal(addForms("<b>{Asset.Value0:підсилення|підсилень}</b>", "uk"), "<b>{Asset.Value0:підсилення|підсилень|підсилень}</b>");
  assert.deepEqual(formIssues(pearl, "{Asset.Value0:plural:{} перлину|{} перлини|{} перлин} покращено!", "uk"), [], "explicit for implicit: the same construct");
  assert.equal(addForms("{0:{} :(|{} :)}", "uk"), "{0:{} :(|{} :)|{} :)}", "only {} nest in Smart forms, a round bracket is text");
  // a bool takes it too (the conditional formatter): a third part is ignored there, so filling is harmless
  assert.equal(addForms("{0:так|ні}", "uk"), "{0:так|ні|ні}");
  assert.equal(addForms("{Comp.HasDifficulty: {Comp.DifficultyIcon}|}", "uk"), "{Comp.HasDifficulty: {Comp.DifficultyIcon}||}");
  // not a plural: another formatter named, a condition's branches, one part, an ICU branch, a plain placeholder
  for (const s of ["{0:cond:=0?none|some}", "{Asset.State:conditional:a|b}", "{Notif.Value:choose(1|0):activated|deactivated}",
    "{0:list:{}|, | and }", "{0:=0?none|>1?many|one}", "{0:N0}", "{0}", "{count, plural, one {# item} other {# items}}", "Pick [a|b]"]) {
    assert.deepEqual(formsIn(s), [], s);
    assert.equal(addForms(s, "uk"), null, s);
  }
  // nested: a plural in a cond branch (found and filled, the cond left alone), a plural in a plural's form
  const kills = "{Asset.State:cond:=0?Голодна!|=1?Через <color=green>{Asset.RemainingKills:plural:{}</color> вбивство|{}</color> вбивства}.|Готова!}";
  assert.deepEqual(formsIn(kills).map((f) => [f.arg, f.forms.length]), [["Asset.RemainingKills", 2]]);
  assert.equal(addForms(kills, "uk"), kills.replace("{}</color> вбивства}", "{}</color> вбивства|{}</color> вбивства}"));
  assert.equal(addForms("{0:{} з {1:{} a|{} b}|{} з {1:{} c|{} d}}", "uk"), "{0:{} з {1:{} a|{} b|{} b}|{} з {1:{} c|{} d|{} d}|{} з {1:{} c|{} d|{} d}}");
});

test("HTTP: a save's origin in the history, the comments, a stage renamed", async () => {
  await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "d", value: "Зберегти гру", origin: "mt:deepl", mt: true });
  await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "d", value: "Збереження", origin: "BAD ORIGIN!" });
  const h = await fetch(`${base}/api/history?appid=${APP}&locale=uk&file=ui&key=d`).then((r) => r.json());
  assert.deepEqual(h.versions.slice(0, 2).map((v) => v.o), ["own", "mt:deepl"], "an origin that isn't one is the translator's own");
  const c = await post("/api/comments", { appid: APP, locale: "uk", file: "ui", key: "d", add: { text: "ok?", kind: "question", author: "A" } });
  assert.equal(c.status, 200);
  assert.equal(c.body.thread.at(-1).kind, "question");
  assert.equal((await post("/api/comments", { appid: APP, locale: "uk", file: "ui", key: "d" })).status, 400);
  const all = await fetch(`${base}/api/comments?appid=${APP}&locale=uk`).then((r) => r.json());
  assert.ok(all.lines["ui\u0000d"]);
  const r = await post("/api/proof-round", { appid: APP, locale: "uk", rename: { round: 0, name: "Редактура" } });
  assert.deepEqual(r.body.names, ["Редактура"]);
  assert.equal((await post("/api/proof-round", { appid: APP, locale: "uk", rename: { round: 9, name: "x" } })).status, 400);
});

test("origins: a save keeps only what an editor's save says; anything else is the translator's own (or machine); old odd ones read as own", async () => {
  const last = (k) => lineHistory(dir(), "uk", "ui", k)[0].o;
  const save = (value, extra) => post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "c", value, ...extra });
  for (const [value, extra, want] of [
    ["Вихід 1", { origin: "mt:claude", mt: true }, "mt:claude"], ["Вихід 2", { origin: "restore" }, "restore"],
    ["Вихід 3", { origin: "bogus" }, "own"], ["Вихід 4", { origin: "bogus", mt: true }, "mt"],
    ["Вихід 5", { origin: "import" }, "own"], ["Вихід 6", { origin: "team:abcdef12" }, "own"], ["", { origin: "bogus" }, "clear"],
  ]) { await save(value, extra); assert.equal(last("c"), want, `${value} ${JSON.stringify(extra)}`); }
  await post("/api/save-many", { appid: APP, locale: "uk", items: [{ file: "ui", key: "c", value: "Вихід 7", origin: "weird" }, { file: "ui", key: "d", value: "Зберегти 2", mt: true, origin: "tm" }] });
  assert.deepEqual([last("c"), last("d")], ["own", "tm"]);
  // the store's own writes and a teammate's change keep theirs; a line written by something else reads as own
  appendHistory(dir(), "uk", [{ f: "ui", k: "c", v: "Вихід 8", o: "team:abcdef12" }, { f: "ui", k: "d", v: "Зберегти 3", o: "made-up" }]);
  assert.deepEqual([last("c"), last("d")], ["team:abcdef12", "own"]);
  fs.appendFileSync(path.join(dir(), "history-uk.jsonl"), JSON.stringify({ t: Date.now() + 1, f: "ui", k: "d", v: "Зберегти 4", o: "zzz" }) + "\n");
  assert.equal(last("d"), "own");
});

test("a stage removed: a line left without any tick is no longer «changed after a tick» — with no stage at all, none is", () => {
  store.addProofRound(APP, "uk", "Вичитка");                                      // two stages: Редактура, Вичитка
  store.setEntry(APP, "uk", "ui", "b", "Назад");
  store.setProof(APP, "uk", "ui", "b", 1, true);                                  // only the second ticked
  store.setEntry(APP, "uk", "ui", "b", "Назад!");
  store.setEntry(APP, "uk", "ui", "a", "Повернутися!");                           // "a" keeps its first-stage tick
  assert.deepEqual([view().a.changed, view().b.changed], [true, true]);
  store.removeProofRound(APP, "uk");
  assert.deepEqual([view().b.proof, view().b.changed, view().a.changed], [[false], undefined, true], "b has no tick left; a still has one");
  store.removeProofRound(APP, "uk");
  assert.deepEqual([store.buildView(APP, "uk").proofRounds, view().a.changed], [0, undefined], "no stage: nothing to tick, nothing needs attention");
});
