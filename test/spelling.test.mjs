// Spelling (roadmap B2): which words of a translation are checked (markup blanked out, offsets kept), the Ukrainian
// slips suggested first, the "inflect like…" models and the glossary's names, the game's dictionary in the project and
// its copies, the /api/spell/* routes, and the speller itself (hunspell-wasm with a tiny dictionary — skipped where
// the GUI's dependencies aren't installed, as in CI's test step).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spellTokens, slipVariants, withApostrophe } from "../gui/src/lib/spelltext.js";
import { modelsFor, glossaryWords, guessBases, previewForms, MODELS_UK, SLANG_UK } from "../gui/src/lib/spellmodels.js";
import { makeSpeller } from "../gui/src/lib/speller.js";
import { checkLine, POLICY_UK } from "../src/qa/checks.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = "_test_spell_7373", LANG = "zz";               // a language no real dictionary list uses
const words = (s) => spellTokens(s).map((x) => s.slice(x.s, x.e));

test("markup and placeholders are blanked out without moving a word", () => {
  const s = "<b>Привіт</b>, {name}! Маєш %d монет і [color=red]меч[/color] — <sprite=3> &nbsp;кінець";
  assert.deepEqual(words(s), ["Привіт", "Маєш", "монет", "і", "меч", "кінець"]);
  for (const x of spellTokens(s)) assert.equal(s.slice(x.s, x.e), x.w, "offsets point into the original line");
  assert.deepEqual(words("Рядок\\nдругий\\tтретій"), ["Рядок", "другий", "третій"], "an escaped \\n is not a letter");
  assert.deepEqual(words("[Натисни E] щоб узяти"), ["Натисни", "щоб", "узяти"], "Cyrillic in brackets is text");
  assert.deepEqual(words("{count, plural, one {# предмет} few {# предмети}}"), ["предмет", "предмети"], "ICU branches are text");
});

test("fragments glued to a placeholder or a digit, Latin words and short abbreviations are skipped", () => {
  assert.deepEqual(words("Дайте {item}ові меч"), ["Дайте", "меч"]);
  assert.deepEqual(words("на 3-му рівні, 2D-графіка"), ["на", "рівні"]);
  assert.deepEqual(words("Steam Deck, LocaForge, ХП, ОК та ГОЛОВНЕ меню"), ["та", "ГОЛОВНЕ", "меню"]);
  assert.deepEqual(words("п’ять сімʼї м'ята будь-який"), ["п’ять", "сімʼї", "м'ята", "будь-який"], "apostrophes and hyphens join a word");
});

test("Latin letters inside a Ukrainian word are an error; a Latin part of a hyphenated word is not", () => {
  const mixed = spellTokens("пpивіт");                         // a Latin p
  assert.deepEqual(mixed, [{ s: 0, e: 6, w: "пpивіт", mixed: true }]);
  assert.deepEqual(spellTokens("Steam-версія"), [{ s: 6, e: 12, w: "версія" }]);
});

test("the usual slips come first in suggestions: a missing apostrophe, и/і, е/є, Russian letters", () => {
  assert.ok(slipVariants("пять").includes("п'ять"));
  assert.ok(slipVariants("мясо").includes("м'ясо"));
  assert.ok(slipVariants("мисто").includes("місто"));
  assert.ok(slipVariants("ейний").includes("єйний"));
  assert.ok(slipVariants("сьогодны").includes("сьогодни"));
  assert.ok(!slipVariants("кіт").includes("кіт"));
  assert.equal(withApostrophe("п'ять", "пять’"), "п’ять", "a suggestion takes the translator's apostrophe");
  assert.equal(withApostrophe("м'ята", "мята"), "м'ята");
});

test("a suggestion takes the game's apostrophe (the checks' policy) — a word typed without one too", () => {
  assert.equal(withApostrophe("п'ять", "пять", "’"), "п’ять", "not the dictionary's ', which the checks would flag");
  assert.equal(withApostrophe("п'ять", "пять’", "ʼ"), "пʼять", "the policy over the mark typed");
  assert.equal(withApostrophe("п’ятірка", "пятірка", "'"), "п'ятірка");
  assert.equal(withApostrophe("п'ять", "пʼять", "any"), "пʼять", "no policy: the mark typed");
  assert.equal(checkLine("Five", withApostrophe("п'ять", "пять", POLICY_UK.apostrophe), { lang: "uk" }).find((i) => i.kind === "apostrophe"), undefined);
});

test("inflection models fit the word's ending; the glossary gives its names, not its terms", () => {
  assert.deepEqual(modelsFor("Айнкрад"), ["Іван", "Лондон"]);
  assert.deepEqual(modelsFor("лутбокс"), ["автомат", "дим", "дракон"]);
  assert.equal(modelsFor("Асуна")[0], "Марта");
  assert.deepEqual(modelsFor("катсцена"), ["книга"]);
  assert.deepEqual(modelsFor("Токіо"), []);
  for (const m of Object.keys(MODELS_UK)) assert.ok(modelsFor(m).length >= 0);
  assert.ok(SLANG_UK.every((x) => !x.like || x.like.length > 1) && !SLANG_UK.some((x) => x.w === "урон"), "no russianisms");
  const got = glossaryWords([
    { term: "Asuna", translation: "Асуна", type: "character", gender: "f" },
    { term: "Kirito", translation: "Кіріто", type: "character", gender: "m" },
    { term: "Aincrad", translation: "Айнкрад", type: "place" },
    { term: "Crushing", translation: "Розчавлюючий", type: "term" },
    { term: "Carmen", translation: "Кармен", type: "character", gender: "f" },
    { term: "Excalibur", translation: "", type: "item" },
  ]);
  assert.deepEqual(got, [
    { w: "Асуна", like: "Марта", auto: true }, { w: "Кіріто", auto: true },          // a foreign name in -о doesn't decline
    { w: "Айнкрад", like: "Лондон", auto: true }, { w: "Кармен", auto: true },
  ]);
});

test("a flagged form's base: книга's sound change (книзі) doesn't keep feminine nouns in -а from it", () => {
  assert.deepEqual(guessBases("катсценою")[0], { base: "катсцена", like: "книга" }, "not «катсценой» like хокей");
  assert.ok(guessBases("катсцени").some((g) => g.base === "катсцена" && g.like === "книга"), "-и fits автомат too: both are offered");
  assert.deepEqual(guessBases("саги")[0], { base: "сага", like: "книга" }, "a word in -га keeps the full paradigm");
  assert.deepEqual(guessBases("книзі")[0], { base: "книга", like: "книга" });
  assert.deepEqual(guessBases("Айнкраді")[0], { base: "Айнкрад", like: "Лондон" });
  assert.equal(previewForms("катсцена", "книга"), "катсцени, катсцену, катсценою");
  assert.equal(previewForms("сага", "книга"), "саги, сазі, сагу, сагою");
});

// ---- the game's dictionary in the project + the routes ----
let server, base;
before(async () => {
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APPID), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_spelling", `${LANG}.json`), { force: true });
  try { fs.rmdirSync(path.join(ROOT, "projects", "_spelling")); } catch { /* the user's own words live there */ }
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("routes: a dictionary per language, words for the game or every game, words ignored in one line", async () => {
  assert.deepEqual(await (await fetch(`${base}/api/spell/status?lang=pt`)).json(), { lang: "pt", supported: false });
  const uk = await (await fetch(`${base}/api/spell/status?lang=uk-UA`)).json();
  assert.equal(uk.supported, true);
  assert.match(uk.id, /^uk_UA-/);
  if (!uk.ready) assert.equal((await fetch(`${base}/api/spell/dict?lang=uk&part=dic`)).status, 404, "nothing to serve before the download");

  let r = await post("/api/spell/words", { appid: APPID, lang: LANG, add: { w: "Айнкрад", like: "Лондон" } });
  assert.deepEqual(r.body, { game: [{ w: "Айнкрад", like: "Лондон" }], ignore: {}, user: [] });
  r = await post("/api/spell/words", { appid: APPID, lang: LANG, add: { w: "Айнкрад" } });
  assert.deepEqual(r.body.game, [{ w: "Айнкрад" }], "adding again replaces the entry");
  r = await post("/api/spell/words", { appid: APPID, lang: LANG, scope: "user", add: { w: "геймдев", like: "дим" } });
  assert.deepEqual(r.body.user, [{ w: "геймдев", like: "дим" }]);
  assert.equal((await post("/api/spell/words", { appid: APPID, lang: LANG, add: { w: "два слова" } })).status, 400, "one word only");
  r = await post("/api/spell/ignore", { appid: APPID, lang: LANG, file: "Dialogue", key: "7:1", word: "Хрум" });
  assert.deepEqual(r.body.ignore, { "Dialogue|7:1": ["Хрум"] });
  r = await post("/api/spell/ignore", { appid: APPID, lang: LANG, file: "Dialogue", key: "7:1", word: "Хрум", on: false });
  assert.deepEqual(r.body.ignore, {});
  r = await post("/api/spell/words", { appid: APPID, lang: LANG, scope: "user", remove: "геймдев" });
  assert.deepEqual(r.body.user, []);
  assert.deepEqual(store.getSpelling(APPID, LANG).words, [{ w: "Айнкрад" }]);
});

test("the game's dictionary goes into the project's copies", () => {
  store.setSource(APPID, "Spelling Test", { source: "en", files: [{ file: "Dialogue", entries: [{ key: "7:1", source: "Hi" }] }] });
  store.setSpelling(APPID, "uk", { words: [{ w: "Айнкрад", like: "Лондон" }], ignore: {} });
  assert.deepEqual(store.exportProject(APPID).files["spelling-uk.json"].words, [{ w: "Айнкрад", like: "Лондон" }]);
  const id = store.snapshot(APPID, "test");
  store.setSpelling(APPID, "uk", { words: [], ignore: {} });
  store.restoreSnapshot(APPID, id);
  assert.deepEqual(store.getSpelling(APPID, "uk").words, [{ w: "Айнкрад", like: "Лондон" }], "a restore brings the words back");
});

// ---- the speller (hunspell-wasm) with a tiny dictionary ----
const HW = path.join(ROOT, "gui", "node_modules", "hunspell-wasm", "dist", "Hunspell.js");
const t = fs.existsSync(HW) ? test : test.skip;
const AFF = "SET UTF-8\nWORDCHARS -'\nSFX A Y 4\nSFX A 0 а .\nSFX A 0 у .\nSFX A 0 ом .\nSFX A 0 і .\n";
const DIC = "5\nЛондон/A\nкіт\nп'ять\nмісто\nв\n";

t("the speller: flags, inflect-like, a glossary name only when unknown, a removed word is gone, slips first", async () => {
  const { createHunspellFromStrings } = await import("file:///" + HW.replace(/\\/g, "/"));
  const sp = makeSpeller(createHunspellFromStrings);
  await sp.init(AFF, DIC);
  const flagged = (s) => sp.check([s])[0].map((x) => x.w);
  assert.deepEqual(flagged("Лондона кіт в місто"), []);
  assert.deepEqual(flagged("Айнкрада кіт, пpивіт"), ["Айнкрада", "пpивіт"], "an unknown word and a mixed one");
  await sp.words([{ w: "Айнкрад", like: "Лондон" }]);
  assert.deepEqual(flagged("Айнкрада Айнкраду Айнкрадом Айнкраді"), [], "every form of the model");
  await sp.words([{ w: "кіт", like: "Лондон", auto: true }]);
  assert.deepEqual(flagged("кіта"), ["кіта"], "a glossary name the dictionary knows is not re-added (no new forms)");
  assert.deepEqual(flagged("Айнкрада"), ["Айнкрада"], "a word that left the set is gone (a fresh speller)");
  assert.equal(sp.suggest("пять")[0], "п'ять", "the missing apostrophe first");
  assert.deepEqual(sp.known(["кіт", "кот"]), [true, false]);
});

t("the missing-apostrophe suggestion with the game's ’ passes the speller (dict_uk reads ’ as ') and the checks", async () => {
  const { createHunspellFromStrings } = await import("file:///" + HW.replace(/\\/g, "/"));
  const sp = makeSpeller(createHunspellFromStrings);
  await sp.init(AFF.replace("WORDCHARS -'", "WORDCHARS -'’ʼ\nICONV 2\nICONV ’ '\nICONV ʼ '"), DIC);   // as dict_uk's .aff
  const line = withApostrophe(sp.suggest("пять")[0], "пять", POLICY_UK.apostrophe);
  assert.equal(line, "п’ять");
  assert.deepEqual(sp.check([line])[0], [], "the speller accepts it");
  assert.deepEqual(checkLine("Five", line, { lang: "uk" }), [], "the checks too");
});
