// Translation memory (roadmap B5): the % of a match, markup carried over, repeats, exact matches for auto-translate, the
// search across games, find & replace — on two throwaway projects. Their "_" folders are not read by the app's memory (it
// lists projects as the library does), so the queries name them (`projects`); the texts are made up ("vortan") anyway.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { percent, maxPercent, comparable, adaptMarkup, adaptCase, tmMatch, tmExact, tmSearch } from "../src/translate/tm.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const A = `_test_tm_${process.pid}_a`, B = `_test_tm_${process.pid}_b`, C = `_test_tm_${process.pid}_c`, D = `_test_tm_${process.pid}_d`, P = [A, B];
const mine = (list) => list.filter((m) => m.appid === A || m.appid === B);
let server, base;

before(async () => {
  store.setSource(A, "Alpha", { source: "en", files: [
    { file: "ui", entries: [
      { key: "a1", source: "Open the vortan" }, { key: "a2", source: "Open the vortan" }, { key: "a5", source: "Open the vortan" },
      { key: "a3", source: "Zelkor settings" }, { key: "a4", source: "You have {0} vortan coins" }, { key: "a6", source: "Brimble" },
    ] },
    { file: "dlg", entries: [{ key: "d1", source: "Open the vortan" }, { key: "d2", source: "Open the vortan" }] },
  ] });
  store.setSource(B, "Beta", { source: "en", files: [
    { file: "f", entries: [
      { key: "b1", source: "Open the vortan gate" }, { key: "b2", source: "You have %d vortan coins" }, { key: "b3", source: "Zelkor settings" },
      { key: "b4", source: "Brimble" },
    ] },
  ] });
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  for (const id of [A, B, C, D]) {
    fs.rmSync(store.paths(id).dir, { recursive: true, force: true });
    fs.rmSync(path.join(ROOT, "projects", "_backups", id), { recursive: true, force: true });
  }
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("the % of a match: the same text 100, case / markup aside 99, a changed word lower, different words under 70", () => {
  assert.equal(percent("Back", "Back"), 100);
  assert.equal(percent("Back", "BACK"), 99);
  assert.equal(percent("You have {0} coins", "You have %d coins"), 99);
  assert.ok(percent("Quit?", "Quit") >= 85, "a question mark is a small change");
  const word = percent("The door is locked.", "The gate is locked.");
  assert.ok(word >= 70 && word < 90, `one word of four changed: ${word}`);
  assert.ok(percent("Save game", "Start Game") < 70, "short texts with different words are not a match");
  assert.deepEqual([percent("OK", "OK."), percent("Exit", "Exit..."), percent("Back", "< Back"), percent("Quit", "Quit?")], [83, 78, 83, 90]);
});

test("the length check before a %: never under what percent() gives (punctuation is no word; long texts compare words only)", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const PIECES = ["ok", "back", "Exit", "the", "двері", "a", " ", "  ", ".", "...", "?", "!", "<", ",", "{0}", "<b>", "</b>", "%d", "\\n", "7", "Б"];
  const text = () => Array.from({ length: rnd(9) }, () => PIECES[rnd(PIECES.length)]).join("");
  for (let i = 0; i < 4000; i++) {
    const a = text() || "x", b = text() || "y";
    assert.ok(percent(a, b) <= maxPercent(comparable(a), comparable(b)) + 1e-9, `${JSON.stringify(a)} ~ ${JSON.stringify(b)}`);
  }
  const plain = "word ".repeat(600), dotted = "word... ".repeat(600);   // over the words-only size, the same words
  assert.equal(percent(plain, dotted), 98);
  assert.ok(maxPercent(comparable(plain), comparable(dotted)) >= 98);
});

test("matches the lengths alone would have hidden: OK ~ OK., Exit ~ Exit..., Back ~ < Back; the cap doesn't crowd them out", () => {
  const many = Array.from({ length: 260 }, (_, i) => ({ key: "m" + i, source: `Go back to the vortan room ${i}` }));
  const long = "Vortan word ".repeat(300).trim();
  store.setSource(D, "Delta", { source: "en", files: [{ file: "ui", entries: [
    ...many, { key: "ok", source: "OK." }, { key: "exit", source: "Exit..." }, { key: "back", source: "< Back" }, { key: "quit", source: "Quit?" },
    { key: "long", source: long.replace(/(\p{L}+)/gu, "$1...") },
  ] }] });
  store.setEntries(D, "uk", [...many.map((e, i) => ({ file: "ui", key: e.key, value: `Назад до кімнати вортана ${i}` })),
    { file: "ui", key: "ok", value: "Гаразд." }, { file: "ui", key: "exit", value: "Вийти..." }, { file: "ui", key: "back", value: "< Назад" },
    { file: "ui", key: "quit", value: "Вийти?" }, { file: "ui", key: "long", value: "Слово вортана" }]);
  const best = (q) => { const [m] = tmMatch(q, { appid: B, projects: [D] }); return m && [m.source, m.pct]; };
  assert.deepEqual(best("OK"), ["OK.", 83]);
  assert.deepEqual(best("Exit"), ["Exit...", 78]);
  assert.deepEqual(best("Back"), ["< Back", 83], "260 longer lines with «back» don't take its place");
  assert.deepEqual(best("Quit"), ["Quit?", 90]);
  assert.deepEqual(best(long), [long.replace(/(\p{L}+)/gu, "$1..."), 98], "a long text: words only — its 600 «...» aside (2 of 3 characters)");
});

test("the memory's translation gets the line's own markup, by position in the source", () => {
  assert.deepEqual(adaptMarkup("You have %d coins", "You have {0} coins", "У вас {0} монет"), { text: "У вас %d монет", changed: true });
  // the translator moved the pieces: each keeps its meaning
  assert.equal(adaptMarkup("%s hits %d", "{0} hits {1}", "{1} отримує удар від {0}").text, "%d отримує удар від %s");
  // the same piece twice
  assert.equal(adaptMarkup("<i>A</i> and <i>B</i>", "<b>A</b> and <b>B</b>", "<b>А</b> і <b>Б</b>").text, "<i>А</i> і <i>Б</i>");
  // a different number of pieces → as is
  assert.deepEqual(adaptMarkup("You have %d of %d", "You have {0} coins", "У вас {0} монет"), { text: "У вас {0} монет", changed: false });
});

test("…and the line's letter case, the markup untouched", () => {
  assert.deepEqual(adaptCase("Continue", "CONTINUE", "ПРОДОВЖУЙТЕ"), { text: "Продовжуйте", changed: true });
  assert.equal(adaptCase("QUIT", "Quit", "Вийти").text, "ВИЙТИ");
  assert.equal(adaptCase("on", "On", "Увімкнено").text, "увімкнено");
  assert.equal(adaptCase("{name} HAS ARRIVED", "{name} has arrived", "{name} прибуває").text, "{name} ПРИБУВАЄ", "a placeholder keeps its case");
  assert.equal(adaptCase("<b>Back</b>", "<B>BACK</B>", "<B>НАЗАД</B>").text, "<B>Назад</B>");
  assert.deepEqual(adaptCase("Music volume", "Music Volume", "Гучність музики"), { text: "Гучність музики", changed: false });
});

test("repeats: a save fills the game's untranslated lines with the same text — never a translated or skipped one", () => {
  store.setSkip(A, "uk", "ui", "a5", true);
  store.setEntry(A, "uk", "dlg", "d2", "Відчинити вортан (своє)");           // translated before: must stay
  const r = store.setEntry(A, "uk", "ui", "a1", "Відчинити вортан", { mt: true, repeats: true });
  assert.deepEqual(r.repeats, [{ file: "ui", key: "a2" }, { file: "dlg", key: "d1" }]);
  const v = store.buildView(A, "uk");
  const e = (file, key) => v.files.find((f) => f.file === file).entries.find((x) => x.key === key);
  assert.equal(e("ui", "a2").target, "Відчинити вортан");
  assert.equal(e("ui", "a2").mt, true, "a repeat is in the state of the line it came from");
  assert.equal(e("dlg", "d1").target, "Відчинити вортан");
  assert.equal(e("ui", "a5").target, "", "not for translation stays so");
  assert.equal(e("dlg", "d2").target, "Відчинити вортан (своє)", "a translated line is never changed");
  // without `repeats` nothing else moves
  assert.deepEqual(store.setEntry(A, "uk", "ui", "a1", "Відкрити вортан"), { ok: true });
  assert.equal(store.buildView(A, "uk").files[0].entries.find((x) => x.key === "a2").target, "Відчинити вортан");
});

test("matches: other games' lines with a %, markup adapted, the line itself left out, the same pair once with a count", () => {
  store.setEntry(A, "uk", "ui", "a3", "Налаштування зелкора");
  store.setEntry(A, "uk", "ui", "a4", "У вас {0} монет вортана");
  const coins = mine(tmMatch("You have %d vortan coins", { appid: B, projects: P, file: "f", key: "b2" }));
  assert.equal(coins.length, 1);
  assert.equal(coins[0].pct, 99);
  assert.equal(coins[0].target, "У вас %d монет вортана");
  assert.equal(coins[0].adapted, true);
  assert.equal(coins[0].game, "Alpha");
  assert.equal(coins[0].same, false);

  const gate = mine(tmMatch("Open the vortan gate", { appid: B, projects: P, file: "f", key: "b1" }));
  const pair = gate.find((m) => m.target === "Відчинити вортан");
  assert.ok(pair && pair.pct >= 70 && pair.pct < 99, "a fuzzy match");
  assert.equal(pair.count, 2, "a2 and d1 — one pair");
  assert.equal(pair.state, "mt");

  // the line itself is not its own match; its repeats in the same game are
  const self = mine(tmMatch("Open the vortan", { appid: A, projects: P, file: "ui", key: "a1" }));
  assert.ok(!self.some((m) => m.file === "ui" && m.key === "a1"));
  assert.ok(self.some((m) => m.pct === 100 && m.same));
});

test("exact matches for auto-translate: this game first, else another game's; nothing → null", () => {
  const [z, none, coins] = tmExact(["Zelkor settings", "Nothing like this vortan", "You have %d vortan coins"], { appid: B, projects: P });
  assert.equal(z.target, "Налаштування зелкора");
  assert.equal(z.same, false);
  assert.equal(z.mt, false);
  assert.equal(none, null);
  assert.equal(coins, null, "99 % is not exact");
  store.setEntry(B, "uk", "f", "b3", "Зелкорові налаштування");
  assert.equal(tmExact(["Zelkor settings"], { appid: B, projects: P })[0].target, "Зелкорові налаштування", "this game's own wins");
  assert.equal(tmExact(["Zelkor settings"], { appid: B, projects: P })[0].same, true);
});

test("a stale translation and a copy of the source are not in the memory", () => {
  store.setEntry(A, "uk", "ui", "a6", "Brimble");                              // a copy of the source
  assert.equal(tmExact(["Brimble"], { appid: B, projects: P })[0], null);
  const src = store.getSource(A);
  src.files[0].entries.find((e) => e.key === "a3").source = "Zelkor options";  // the game changed the line
  fs.writeFileSync(store.paths(A).source, JSON.stringify(src));
  assert.equal(mine(tmSearch("зелкора", { appid: B, projects: P }).results).length, 0, "the old translation no longer answers for any text");
});

test("search across games: source and/or translation, letter case aside, this game first", () => {
  const s = tmSearch("VORTAN", { appid: B, projects: P, where: "source" });
  const pairs = mine(s.results).map((r) => r.target);
  assert.ok(pairs.includes("Відчинити вортан") && pairs.includes("У вас {0} монет вортана"));
  assert.equal(mine(tmSearch("вортан", { appid: B, projects: P, where: "source" }).results).length, 0, "the translation is not searched");
  assert.ok(mine(tmSearch("вортан", { appid: B, projects: P, where: "target" }).results).length >= 2);
  assert.deepEqual(tmSearch("v", { appid: B, projects: P }), { results: [], total: 0 }, "at least two characters");
});

test("repeats and exact matches follow who speaks: «я готовий» is not «я готова»", () => {
  store.setSource(C, "Gamma", { source: "en", files: [{ file: "d", entries: [
    { key: "c1", source: "I'm ready, vortan", speaker: "Bram" }, { key: "c2", source: "I'm ready, vortan", speaker: "Bram" },
    { key: "c3", source: "I'm ready, vortan", speaker: "Anna" },
  ] }] });
  assert.deepEqual(store.setEntry(C, "uk", "d", "c1", "Я готовий, вортане", { repeats: true }).repeats, [{ file: "d", key: "c2" }], "not c3: another speaker");
  const [anna] = tmExact(["I'm ready, vortan"], { appid: C, projects: [C], contexts: [{ speaker: "Anna" }] });
  assert.equal(anna.target, "Я готовий, вортане");
  assert.equal(anna.same, false, "another speaker → not a repeat → the editor saves it as Machine");
  assert.equal(tmExact(["I'm ready, vortan"], { appid: C, projects: [C], contexts: [{ speaker: "Bram" }] })[0].same, true);
  const [m] = tmMatch("I'm ready, vortan", { appid: C, projects: [C], file: "d", key: "c3", context: { speaker: "Anna" } });
  assert.equal(m.pct, 100);
  assert.equal(m.repeat, false);
});

test("HTTP: save with repeats, the memory's routes, find & replace (a copy first; a line changed since is left alone; the state stays)", async () => {
  store.setSource(B, "Beta", { source: "en", files: [{ file: "f", entries: [{ key: "b5", source: "Hello vortan" }, { key: "b6", source: "Hello vortan" }] }] });
  const saved = await post("/api/save", { appid: B, locale: "uk", file: "f", key: "b5", value: "Привіт, вортане", repeats: true });
  assert.deepEqual(saved.body, { ok: true, repeats: [{ file: "f", key: "b6" }] });
  // the routes answer (texts that read no project: the PC's own projects stay untouched by a test)
  assert.deepEqual((await post("/api/tm/match", { appid: A, locale: "uk", text: " " })).body, { matches: [] });
  assert.deepEqual((await post("/api/tm/exact", { appid: A, locale: "uk", texts: [""] })).body, { hits: [null] });
  assert.deepEqual((await (await fetch(`${base}/api/tm/search?q=v&appid=${A}`)).json()), { results: [], total: 0 });
  const many = await post("/api/save-many", { appid: A, locale: "uk", items: [{ file: "ui", key: "a6", value: "Брімбл", mt: true }, { file: "ui", key: "nope", value: "x" }] });
  assert.deepEqual(many.body, { ok: true, saved: 1 });

  store.setEntry(A, "uk", "ui", "a2", "Відчинити вортан", { mt: true });
  const copies = store.listSnapshots(A).length;
  const r = await post("/api/replace", { appid: A, locale: "uk", items: [
    { file: "ui", key: "a2", from: "Відчинити вортан", value: "Відчини вортан" },
    { file: "dlg", key: "d1", from: "something else", value: "Відчини вортан" },   // the preview was out of date
    { file: "ui", key: "a4", from: "У вас {0} монет вортана", value: "  " },        // a replace never clears a line
  ] });
  assert.deepEqual(r.body, { replaced: 1, skipped: 2 });
  assert.equal(store.listSnapshots(A).length, copies + 1);
  assert.equal(store.listSnapshots(A)[0].reason, "replace");
  const v = store.buildView(A, "uk");
  const e = (file, key) => v.files.find((f) => f.file === file).entries.find((x) => x.key === key);
  assert.equal(e("ui", "a2").target, "Відчини вортан");
  assert.equal(e("ui", "a2").mt, true, "machine stays machine");
  assert.equal(e("dlg", "d1").target, "Відчинити вортан");
  assert.equal(e("ui", "a4").target, "У вас {0} монет вортана");
});
