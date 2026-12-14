// Inventory 21 (2026-12-11): the translation checks, the players' package. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLine, fixLine, isUkrainian, POLICY_UK } from "../src/qa/checks.mjs";
import { formsIn } from "../src/qa/plural.mjs";
import { readme } from "../src/package/build.mjs";

const kinds = (s, t, o = {}) => checkLine(s, t, { lang: "uk", ...o }).map((i) => i.kind);
const issue = (s, t, kind, o = {}) => checkLine(s, t, { lang: "uk", ...o }).find((i) => i.kind === kind);

test("inventory 21: a choose / cond Smart String's options are text — translated, no placeholders error", () => {
  assert.deepEqual(kinds("{0:choose(1|2):one|two}", "{0:choose(1|2):один|два}"), []);
  assert.deepEqual(kinds("{0:cond:=0?none|one}", "{0:cond:=0?нема|один}"), []);
  // its head is still a placeholder to keep: another choice set, or the construct lost
  assert.deepEqual(issue("{0:choose(1|2):one|two}", "{0:choose(1|3):один|два}", "placeholders").missing, ["{0:choose(1|2):…}"]);
  assert.deepEqual(issue("You have {0:choose(1|2):one|two}", "У вас щось", "placeholders").missing, ["{0:choose(1|2):…}"]);
  // the options in their order: a tag lost from the first one is seen
  assert.deepEqual(issue("{0:cond:=0?<b>none</b>|one}", "{0:cond:=0?нема|один}", "tags").missing, ["<b>", "</b>"]);
  assert.deepEqual(kinds("{0:cond:=0?<b>none</b>|one}", "{0:cond:=0?<b>нема</b>|один}"), []);
  // never a plural: no forms are wanted of it, and the editor's plural note doesn't show
  assert.deepEqual(formsIn("{0:choose(1|2):one|two}"), []);
  // the fixes still leave a group alone (a space after `?` would be shown)
  assert.equal(fixLine("spaces", "I am sure, yes", "так,ні {0:cond:=0?нема|один}", { apostrophe: "’", quotes: "«»", dash: "—" }), "так, ні {0:cond:=0?нема|один}");
});

test("inventory 21: the glossary check — a term edited in place, a short translation", () => {
  const g = [{ term: "Shield", translation: "Захисник" }];
  assert.deepEqual(kinds("A Shield", "Гарний захисник", { glossary: g }), []);
  g[0].term = "Sword"; g[0].translation = "Клинок";                  // the Glossary tab's bind:value: the same array
  assert.deepEqual(issue("A Sword", "Гарний меч", "glossary", { glossary: g }).terms, [{ term: "Sword", translation: "Клинок" }]);
  assert.deepEqual(kinds("A Sword", "Гарний клинок", { glossary: g }), []);
  // a translation of 3-letter words only (Орк, Меч): checked at a word's start
  const orc = [{ term: "Orc", translation: "Орк" }];
  assert.ok(issue("The Orc attacks", "Гоблін атакує", "glossary", { glossary: orc }));
  assert.deepEqual(kinds("The Orc attacks", "Орк атакує", { glossary: orc }), []);
  assert.deepEqual(kinds("Kill the Orc", "Убий орка", { glossary: orc }), [], "an inflected form");
  assert.ok(issue("The Orc attacks", "Він торкнувся", "glossary", { glossary: orc }), "not inside another word");
  // the 3-letter words, never «і» (it would be in any line)
  const pair = [{ term: "Sword and shield", translation: "Щит і меч" }];
  assert.ok(issue("Sword and shield", "Сокира і булава", "glossary", { glossary: pair }));
  assert.deepEqual(kinds("Sword and shield", "Меч і щит", { glossary: pair }), []);
});

test("inventory 21: a % after a digit is a percent sign; printf still counts", () => {
  assert.deepEqual(kinds("+10%Gold", "+10% золота"), []);
  assert.deepEqual(kinds("Deals 10%damage", "Завдає 10% шкоди"), []);
  assert.deepEqual(issue("Got %d coins", "Отримано монет", "placeholders").missing, ["%d"]);
  assert.deepEqual(issue("Lv.%d", "Рівень", "placeholders").missing, ["%d"]);
});

test("inventory 21: ‘ ´ ′ typed for an apostrophe; an inch mark is no quote; uk_UA is Ukrainian", () => {
  const policy = { apostrophe: "’", quotes: "«»", dash: "—" };
  assert.deepEqual(issue("ball", "м‘яч і п´ять", "apostrophe", { policy }).found.sort(), ["´", "‘"].sort());
  assert.equal(fixLine("apostrophe", "", "м‘яч і п´ять і ь′я", policy), "м’яч і п’ять і ь’я");
  assert.equal(fixLine("quotes", "", "Висота 5\" дюймів і \"так\"", policy), "Висота 5\" дюймів і «так»");
  assert.equal(issue("5\" tall", "Висота 5\" дюймів", "quotes", { policy }), undefined, "the check: an inch mark alone");
  assert.ok(issue("say \"yes\"", "скажи \"так\"", "quotes", { policy }), "a straight quote is still asked for");
  assert.ok(isUkrainian("uk_UA") && isUkrainian("uk-UA") && isUkrainian("uk") && !isUkrainian("ukx"));
  assert.ok(issue("Hi", "Ёж", "russian", { lang: "uk_UA" }));
});

test("inventory 21: the package's README — a note on several lines gets the README's CRLF", () => {
  const m = { game: { name: "Game" }, tool: "LocaForge", install: { files: [] },
    translation: { version: "1.0", machine: "none", play: "auto", notes: "line1\nline2\r\nline3" } };
  const text = readme(m);
  assert.match(text, /line1\r\nline2\r\nline3\r\n/);
  assert.equal(/(?<!\r)\n/.test(text), false, "no bare LF");
});

test("2026-12-12: the glossary check knows a Ukrainian word in another form (Windblown's false warnings)", async () => {
  const g = [
    { term: "Skyfarer", translation: "небоплавець" }, { term: "Rarity", translation: "рідкість" },
    { term: "Dash", translation: "ривок" }, { term: "Shells", translation: "мушлі" }, { term: "Scythe", translation: "коса" },
    { term: "Corrosive", translation: "роз’їдання" }, { term: "Memory", translation: "спогад" },
    { term: "Trinket", translation: "дрібничка" }, { term: "Alterattack", translation: "альтератака" },
  ];
  const terms = (s, t) => (issue(s, t, "glossary", { glossary: g })?.terms || []).map((x) => x.term);
  // a dropped or moved vowel near the stem's end, an apostrophe written another way
  assert.deepEqual(terms("Skyfarer?", "Небоплавцю?"), []);
  assert.deepEqual(terms("higher Rarity", "вищої рідкості"), []);
  assert.deepEqual(terms("after a Dash", "після ривка"), []);
  assert.deepEqual(terms("100 Shells", "100 мушель"), []);
  assert.deepEqual(terms("more Scythes", "більше кіс"), []);
  assert.deepEqual(terms("a Corrosive pool", "роз'їдальну калюжу"), []);
  // still a warning: another word, a word that only starts the same, the crude root anywhere still counts
  assert.deepEqual(terms("lost Memory", "втратили пам’ять"), ["Memory"]);
  assert.deepEqual(terms("a Memory", "спосіб"), ["Memory"]);
  assert.deepEqual(terms("a Trinket", "дріб"), ["Trinket"]);
  assert.deepEqual(terms("Super Alterattack", "Суперальтератака"), []);
  // the AI review's instant term check reads the same rule
  const { glossaryTermIssue } = await import("../src/translate/review.mjs");
  assert.equal(glossaryTermIssue("Skyfarer?", "Небоплавцю?", g), null);
  assert.equal(glossaryTermIssue("lost Memory", "втратили пам’ять", g)?.code, "term");
});

test("2026-12-12: the glossary check reads the source's text, never a term inside its markup", () => {
  const g = [{ term: "Rarity", translation: "рідкість" }, { term: "Alterattack", translation: "альтератака" }];
  assert.equal(issue("{Asset.Rarity}: {Asset.Chance}% chance", "{Asset.Rarity}: шанс {Asset.Chance}%", "glossary", { glossary: g }), undefined);
  assert.equal(issue("Enhance your <tooltip_auto=alterattack> now", "Посильте <tooltip_auto=alterattack>", "glossary", { glossary: g }), undefined);
  // the term as text beside the markup is still checked
  assert.ok(issue("<b>Rarity</b> up", "<b>Шанс</b> вищий", "glossary", { glossary: g }));
  // and inside a plural's forms (they are text)
  assert.ok(issue("{0} {0:plural:Rarity|Rarities}", "{0} {0:plural:шанс|шанси|шансів}", "glossary", { glossary: g }));
});

test("2026-12-12: a list's bullets are no dash where the source has a list too", () => {
  const policy = { apostrophe: "’", quotes: "«»", dash: "—" };
  const k = (s, t) => checkLine(s, t, { lang: "uk", policy }).map((i) => i.kind);
  assert.deepEqual(k("Enemy modifiers:\n- Speed increased\n- More loot", "Модифікатори:\n- Вища швидкість\n- Більше здобичі"), []);
  assert.deepEqual(k("Modifiers:\\n- Speed", "Модифікатори:\\n- Швидкість"), [], "a written \\n");
  // no list (no line ending in ":" before a bullet): a dialogue's dash, one line or an exchange
  assert.deepEqual(k("- <color=green>0</color>% chance", "- <color=green>0</color>% шансу"), ["dash"]);
  assert.deepEqual(k("- Hi!\n- Hello!", "- Привіт!\n- Вітаю!"), ["dash"]);
  // a dash inside the line is still one; with no bullets in the source a line's first hyphen is a dash
  assert.deepEqual(k("Modifiers:\n- Speed - fast", "Модифікатори:\n- Швидкість - висока"), ["dash"]);
  assert.deepEqual(k("Who? I am.", "- Хто? Я."), ["dash"]);
  // the Fix keeps the bullets and mends the dash
  assert.equal(fixLine("dash", "Modifiers:\n- Speed - fast", "Модифікатори:\n- Швидкість - висока", policy), "Модифікатори:\n- Швидкість — висока");
  assert.equal(fixLine("dash", "Who? I am.", "- Хто? Я.", policy), "— Хто? Я.");
});

test("an abbreviation's dot ends no sentence: «(увімк./вимк.)», «макс.» (Windblown, 2026-12-12)", () => {
  const kinds = (s, t) => checkLine(s, t, { lang: "uk", policy: POLICY_UK }).map((x) => x.kind);
  assert.ok(!kinds("<sprite index=1> Details (on/off)", "<sprite index=1> Подробиці (увімк./вимк.)").includes("punct"));
  assert.ok(!kinds("Level max", "Рівень макс.").includes("punct"));
  assert.ok(kinds("Start", "Пуск.").includes("punct"));                        // a short word's dot still is one
});

test("a line of markup alone is not untranslated: a construct's syntax is no word (Windblown, 2026-12-12)", () => {
  const kinds = (s, t) => checkLine(s, t, { lang: "uk", policy: POLICY_UK }).map((x) => x.kind);
  const s = "{Comp.Name}{Comp.HasDifficulty: {Comp.DifficultyIcon}|}";
  assert.ok(!kinds(s, "{Comp.Name}{Comp.HasDifficulty: {Comp.DifficultyIcon}||}").includes("untranslated"));
  assert.ok(!kinds(s, s).includes("untranslated"));
  assert.ok(kinds("{0:You have one item|You have {0} items}", "{0:You have one item|You have {0} items}").includes("untranslated"));   // words in the forms still count
  assert.ok(kinds("{ping: Ping is high|}", "{ping: Ping is high|}").includes("untranslated"));
});
