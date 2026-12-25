// Checks (roadmap B3): the rules of src/qa/checks.mjs — the editor runs the same module —, the project pass
// (consistency, dismissed issues), the mechanical fixes, the game's settings in the project and its copies, /api/qa*.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { checkLine, checkProject, cleanFormMarks, cleanWordMarks, fixLine, defaultPolicy, POLICY_UK, KINDS } from "../src/qa/checks.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = "_test_qa_8484";
const uk = { lang: "uk" };
const kinds = (s, t, o = uk) => checkLine(s, t, o).map((i) => i.kind);
const issue = (s, t, kind, o = uk) => checkLine(s, t, o).find((i) => i.kind === kind);

test("placeholders and tags: lost or added ones are errors, the order is free", () => {
  assert.deepEqual(issue("Deal {0} damage to {target}", "Завдай {target} {0} шкоди", "placeholders"), undefined);
  const p = issue("You have {0} coins, %s", "У тебе є монети", "placeholders");
  assert.equal(p.sev, "error");
  assert.deepEqual([p.missing, p.extra], [["{0}", "%s"], []]);
  assert.deepEqual(issue("Hi", "Привіт {name}", "placeholders").extra, ["{name}"]);
  assert.deepEqual(issue("<b>Warning</b>: [E] to use", "Увага: [E] — використати", "tags").missing, ["<b>", "</b>"]);
  assert.deepEqual(kinds("{count, plural, one {# item} other {# items}}", "{count, plural, one {# предмет} other {# предметів}}"), [], "ICU branches are text");
  assert.deepEqual(kinds("[Press E]", "[Натисни E]"), [], "bracket text with Cyrillic is text, not a tag");
});

test("a mark that stands for a word (policy.wordMarks) may be written as the word; everything else about marks stays", () => {
  const o = { lang: "uk", policy: { ...POLICY_UK, wordMarks: ["{Rep_"] } };
  const s = "{Rep_PartnerName_IOF}: Ask {Rep_PartnerName_ASN}, {HeroName}!";
  assert.deepEqual(kinds(s, "{Rep_PartnerName_IOF}: Спитай Асуну, {HeroName}!", o), []);
  assert.deepEqual(kinds(s, "{Rep_PartnerName_IOF}: Спитай Асуну, {HeroName}!"), ["placeholders"], "no such setting: an error, as before");
  assert.deepEqual(issue(s, "Спитай Асуну!", "placeholders", o).missing, ["{HeroName}"], "another placeholder is still lost");
  assert.deepEqual(issue("Ask her!", "Спитай {Rep_PartnerName_ASN}!", "placeholders", o).extra, ["{Rep_PartnerName_ASN}"], "one the source lacks is still added");
  assert.deepEqual(checkLine("{Rep_ItemName_1}", "", { ...o, blank: true }).map((i) => i.kind), ["placeholders"], "a blank line wrote no word instead");
  assert.deepEqual(cleanWordMarks(["{Rep_", "{Rep_", "{", "{}", "Rep_", "<b", 5, null, "{a b"]), ["{Rep_"]);
  assert.deepEqual(cleanWordMarks("{Rep_"), []);
});

test("an argument the game gives every text (policy.formMarks) may be added, with its forms only", () => {
  const o = { lang: "uk", policy: { ...POLICY_UK, wordMarks: ["{Rep_"], formMarks: ["{Gender}"] } };
  assert.deepEqual(kinds("You came back!", "Ти {Gender}|gender(повернувся,повернулася)!", o), []);
  assert.deepEqual(kinds("You came back!", "Ти {Gender}|gender(повернувся,повернулася)!"), ["placeholders"], "no such setting: an error, as before");
  assert.deepEqual(issue("You came back!", "Ти {Gender} повернувся!", "placeholders", o).extra, ["{Gender}"], "alone it would print its value");
  assert.deepEqual(kinds("You saw {0}, {HeroName}.", "Ти {Gender}|gender(бачив,бачила) {0}, {HeroName}, {Gender}|gender(сам,сама).", o), []);
  assert.deepEqual(issue("You came back!", "Ти {Gender}|gender({0} був,була)!", "placeholders", o).extra, ["{0}"], "another mark inside a form is still added");
  assert.deepEqual(cleanFormMarks(["{Gender}", "{Gender}", "{Rep_", "Gender", "{a b}", 1]), ["{Gender}"]);
});

test("a word in square brackets is text where the game's policy says so (policy.bracketText, DEF-270); real tags stay", () => {
  const o = { lang: "uk", policy: { ...POLICY_UK, bracketText: true } };
  assert.deepEqual(kinds("Find it. [Explorer]", "Знайди. [Дослідник]", o), []);
  assert.deepEqual(issue("Find it. [Explorer]", "Знайди. [Дослідник]", "tags").missing, ["[Explorer]"], "no such setting: an error, as before");
  assert.deepEqual(issue("[b]Go[/b] [color=red]now[/color] [Guard]", "Іди зараз [Вартовий]", "tags", o).missing, ["[/b]", "[color=red]", "[/color]"], "only a bare word is text");
  assert.deepEqual(checkLine("[Explorer]", "", { ...o, blank: true }).map((i) => i.kind), ["tags"], "never left blank unseen");
  assert.deepEqual(kinds("Go. [Guard]", "<b>Іди</b>. [Вартовий]", o), ["tags"], "an added tag is still an error");
});

test("Until Then's story markup: pauses, typing marks, commands and the brackets of erased text are tags", () => {
  // real lines of the game (inkcpp story text)
  assert.deepEqual(issue("Well,[.] guess we'll stick with Twinkle Twinkle.", "Ну, гадаю, залишимося на «Зірочці».", "tags").missing, ["[.]"]);
  assert.equal(issue("Uh[..]-oh.", "О[..]-о.", "tags"), undefined);
  assert.deepEqual(issue("[++][..][+++][..]sure", "[++][..]звісно", "tags").missing, ["[+++]", "[..]"]);
  assert.deepEqual(issue("It hasn't really been raining[.][$ play_sound Main][.], has it?", "Насправді ж дощу не було[.][.], правда?", "tags").missing,
    ["[$ play_sound Main]"]);
  assert.deepEqual(issue("[shake rate=8 level=6]Ryan[.] and Louise.[/shake]", "[shake rate=8 level=6]Раян і Луїза.[/shake]", "tags").missing, ["[.]"]);
  // [:typed, then erased] — the words inside are text (translated), only `[:` and its `]` are marks
  assert.deepEqual(kinds("[:Oh shi][:I forgo]No worries pres, finished it yesterday!", "[:Ой бл][:Я забу]Не хвилюйся, голово, вчора доробив!"), []);
  assert.deepEqual(kinds("Hey no problem [:it's [:fine]okay]I respect that", "Без проблем [:усе [:гаразд]норм]Я це поважаю"), [], "nested");
  assert.deepEqual(issue("[:Oh shi]No worries!", "Ой Не хвилюйся!", "tags").missing, ["[:", "]"]);
  assert.deepEqual(issue("[:What][$ F MarkBorja serious]I'm taking care of it", "[:Що][$ F MarkBorja serious]Я цим займаюся", "tags"), undefined);
  // what stays text: a `[:` with no `]` after it, a word in brackets
  assert.deepEqual(kinds("Ok [: no close", "Добре [: без дужки"), []);
  assert.deepEqual(kinds("Press [any key] to continue", "Натисни будь-яку клавішу"), [], "plain words in brackets are not a tag");
});

test("Yarn Spinner's markup: self-closing markers and the escaped brackets of shown brackets are tags", () => {
  // real lines of Dungeons of Hinterberg (the speaker prefix is the line's `speaker`, not in the text)
  assert.deepEqual(issue("[thought/]At least he's not a pushy salesman.", "Принаймні він не нав'язливий продавець.", "tags").missing, ["[thought/]"]);
  assert.equal(issue("[mood=Sad/]Nemo enim ipsam voluptatem, [gesture=ShakeHead/]quia", "[mood=Sad/]Немо, [gesture=ShakeHead/]бо", "tags"), undefined);
  assert.deepEqual(issue("Muesli \\[1 extra HP slot\\]", "Мюслі [1 додаткова комірка HP]", "tags").missing, ["\\[", "\\]"]);
  assert.deepEqual(kinds("Muesli \\[1 extra HP slot\\]", "Мюслі \\[1 додаткова комірка HP\\]"), [], "the words between are text");
  assert.deepEqual(kinds("Ballroom [and/or] Music Room", "Бальна зала [і/або] Музична кімната"), [], "a slash between words is no marker");
});

test("self-closing markers with bare arguments are tags: Windblown's [pause .5/] (bracketed words stay text)", () => {
  // real lines of Windblown's dialogue (its own bracket markup: [s]…[/s], [Held], [player], [pause …/])
  const src = "[pause .5/]Well[pause 1/], [s]no[/s]. Hold [Held], [player]!";
  assert.deepEqual(kinds(src, "[pause .5/]Ну[pause 1/], [s]ні[/s]. Тримай [Held], [player]!"), []);
  assert.deepEqual(issue(src, "Ну[pause 1/], [s]ні[/s]. Тримай [Held], [player]!", "tags").missing, ["[pause .5/]"]);
  assert.deepEqual(issue(src, "[pause .5/]Ну, [s]ні[/s]. Тримай [Held], [player]!", "tags").missing, ["[pause 1/]"]);
  assert.deepEqual(issue(src, "[pause .5/]Ну[pause 1/], [s]ні[/s]. Тримай, [player]!", "tags").missing, ["[Held]"], "single words in brackets: as before");
  assert.deepEqual(issue("[wave size=2 /]Hey", "Гей", "tags").missing, ["[wave size=2 /]"], "a space before the slash");
  assert.deepEqual(kinds("[Topic about the Vortex]", "[Тема про Вихор]"), [], "words in brackets without the closing slash are text");
  assert.equal(issue("Wait[pause .5/]... 1, 2", "Зачекай… 1, 2", "numbers"), undefined, "a marker's argument is not a number of the text");
});

test("Smart String plurals: the forms' {} and their tags are compared form by form — three Ukrainian forms are no error (Windblown)", () => {
  // real lines of Windblown (Unity Localization Smart Strings)
  const lost = "You lost {Asset.Resources:plural:{} resource|{} resources}.";
  assert.deepEqual(kinds(lost, "Ви втратили {Asset.Resources:plural:{} ресурс|{} ресурси|{} ресурсів}."), [], "a third {} is the number again");
  assert.deepEqual(kinds(lost, "Ви втратили {Asset.Resources:plural:{} ресурс|{} ресурси}."), ["plural"], "two forms: only the plural warning");
  assert.deepEqual(kinds(lost, "Ви втратили {Asset.Resources:plural(uk):{} ресурс|{} ресурси|{} ресурсів}."), [], "the rule named");
  const gone = issue(lost, "Ви втратили {Asset.Resources} ресурсів.", "placeholders");
  assert.deepEqual([gone.sev, gone.missing, gone.extra], ["error", ["{Asset.Resources:…}"], ["{Asset.Resources}"]], "the construct lost = the number lost");
  assert.ok(kinds(lost, "Ви втратили ресурси.").includes("plural"));
  // implicit plurals (no formatter named), tags around and inside
  const pearl = "{Asset.Value0:{} pearl upgraded!|{} pearls upgraded!}";
  assert.deepEqual(kinds(pearl, "{Asset.Value0:{} перлину покращено!|{} перлини покращено!|{} перлин покращено!}"), []);
  const boost = "Elite and Boss arenas drop <b><color=green><nobr>{Asset.Value0}</nobr></color></b> <b>{Asset.Value0:Boost|Boosts}</b> when completed.";
  const ok = "Елітні арени й боси дають <b><color=green><nobr>{Asset.Value0}</nobr></color></b> <b>{Asset.Value0:Підсилення|Підсилення|Підсилень}</b>.";
  assert.deepEqual(kinds(boost, ok), [], "a construct without spaces is no longer one placeholder to keep word for word");
  assert.deepEqual(issue(boost, ok.replace("<nobr>{Asset.Value0}</nobr>", "<nobr></nobr>"), "placeholders").missing, ["{Asset.Value0}"], "outside the forms: strict");
  assert.deepEqual(issue(boost, ok.replace(" <b>{", " {").replace("}</b>", "}"), "tags").missing, ["<b>", "</b>"], "tags outside the forms: strict");
  const trinkets = "<b>Trinkets</b> can be used {Asset.Value0:<b><color=green>{}</color></b> more time|<b><color=green>{}</color></b> more times}.";
  const forms = (a, b, c) => `<b>Дрібнички</b> можна використати ще {Asset.Value0:${a} раз|${b} рази|${c} разів}.`;
  const g = "<b><color=green>{}</color></b>";
  assert.deepEqual(kinds(trinkets, forms(g, g, g)), [], "each form keeps the tags: three of each is right");
  assert.deepEqual(issue(trinkets, forms(g, g, "<b>{}</b>"), "tags").missing, ["<color=green>", "</color>"], "a form that lost its tags");
  assert.deepEqual(issue(trinkets, forms(g, g, `<i>${g}</i>`), "tags").extra, ["<i>", "</i>"], "a form with tags of its own");
  // a plural nested in a cond branch, its forms closing a tag opened outside them
  const kills = "{Asset.State:cond:=0?Hungry!|=1?In Production: New <tooltip=pulsorpearl>Pulsor Pearl</tooltip> in <color=green>{Asset.RemainingKills:plural:{}</color> kill|{}</color> kills}.|<tooltip=pulsorpearl>Pulsor Pearl</tooltip> ready!}";
  const uk3 = "{Asset.State:cond:=0?Голодна!|=1?Виробляється: нова <tooltip=pulsorpearl>Пульсарна перлина</tooltip> через <color=green>{Asset.RemainingKills:plural:{}</color> вбивство|{}</color> вбивства|{}</color> вбивств}.|<tooltip=pulsorpearl>Пульсарна перлина</tooltip> готова!}";
  assert.deepEqual(kinds(kills, uk3), []);
  assert.deepEqual(issue(kills, uk3.replace("{}</color> вбивств}", "{} вбивств}"), "tags").missing, ["</color>"]);
  assert.deepEqual(issue(kills, uk3.replace("<color=green>", ""), "tags").missing, ["<color=green>"]);
  // Unreal's ICU forms: the Fix's added forms keep their tags too
  const icu = "Saved {N} {N}|plural(one=<b>minute</b>, other=<b>minutes</b>) ago.";
  const fixed = fixLine("plural", icu, "Збережено {N} {N}|plural(one=<b>хвилину</b>, other=<b>хвилин</b>) тому.", null, "uk");
  assert.match(fixed, /few=<b>хвилин<\/b>, many=<b>хвилин<\/b>/);
  assert.deepEqual(kinds(icu, fixed), []);
});

test("Russian letters (ы э ъ ё) in a Ukrainian line: a warning, outside the markup, only for Ukrainian", () => {
  assert.deepEqual(issue("Exit", "Выход", "russian"), { kind: "russian", sev: "warn", found: ["ы"] });
  assert.deepEqual(issue("I'm ready, the hedgehog", "Я готовый, ёжик Эдик", "russian").found, ["ы", "ё", "Э"]);
  assert.equal(issue("Big", "Объём", "russian").found.join(""), "ъё");
  assert.equal(issue("Exit", "Вихід", "russian"), undefined);
  assert.equal(issue("<color=ыэ>Exit</color>", "<color=ыэ>Вихід</color>", "russian"), undefined, "inside the game's markup");
  assert.deepEqual(issue("[:Exit]Leave", "[:Выход]Вийти", "russian").found, ["ы"], "erased text is shown, so it is text");
  assert.equal(issue("Exit", "Выход", "russian", { lang: "be" }), undefined, "another language");
  assert.equal(issue("Exit", "Выход", "russian", { lang: "uk-UA" }).sev, "warn");
  assert.ok(KINDS.includes("russian") && fixLine("russian", "Exit", "Выход", POLICY_UK) === null, "a person rewrites it");
});

test("line breaks, numbers, the length limit", () => {
  assert.deepEqual(issue("One\nTwo", "Один два", "newlines"), { kind: "newlines", sev: "warn", src: 1, tgt: 0 });
  assert.equal(issue("A\\nB", "А\\nБ", "newlines"), undefined, "an escaped \\n counts as one too");
  assert.deepEqual(issue("Get 5 coins and 1,000 XP", "Отримай п'ять монет і 1 000 досвіду", "numbers").missing, ["5"]);
  assert.equal(issue("Deal {0} damage", "Завдай {0} шкоди", "numbers"), undefined, "a placeholder is not a number");
  assert.equal(issue("3.5 seconds", "3,5 секунди", "numbers"), undefined);
  // a list the source writes without spaces is the target's single numbers (DEF-49); a changed number still counts
  assert.equal(issue("Choose 1,2 or 3", "Оберіть 1, 2 або 3", "numbers"), undefined);
  assert.equal(issue("Choose 1, 2 or 3", "Оберіть 1,2 або 3", "numbers"), undefined);
  assert.deepEqual(issue("Choose 1,2 or 3", "Оберіть 1, 4 або 3", "numbers").missing, ["12"]);
  assert.deepEqual(issue("Get 12 coins", "Отримай 21 монету", "numbers").missing, ["12"]);
  assert.deepEqual(issue("Back", "Повернутися назад", "length", { ...uk, max: 10 }), { kind: "length", sev: "warn", len: 17, max: 10 });
});

test("untranslated: a copy of the source, or Latin words only in a Cyrillic target; codes and an empty line are fine", () => {
  assert.equal(issue("Continue the game", "Continue the game", "untranslated").same, true);
  assert.equal(issue("Continue the game", "Continue game now", "untranslated").same, false);
  assert.deepEqual(kinds("HP", "HP"), [], "a code, not words");
  assert.deepEqual(kinds("Continue", ""), [], "an empty translation is not checked");
  assert.deepEqual(kinds("Continue the game", "Continue the game", { lang: "de" }).filter((k) => k === "untranslated"), ["untranslated"]);
});

test("the glossary: a term in the source whose translation's root is missing from the line", () => {
  const glossary = [{ term: "Aincrad", translation: "Айнкрад" }, { term: "Mana", translation: "мана" }];
  assert.equal(issue("Welcome to Aincrad", "Ласкаво просимо до Айнкраду", "glossary", { ...uk, glossary }), undefined, "an inflected form");
  assert.deepEqual(issue("Welcome to Aincrad", "Ласкаво просимо до Замку", "glossary", { ...uk, glossary }).terms, [{ term: "Aincrad", translation: "Айнкрад" }]);
});

test("end punctuation and spaces", () => {
  assert.deepEqual(issue("Done.", "Готово", "punct"), { kind: "punct", sev: "warn", src: ".", tgt: "" });
  assert.equal(issue("Wait...", "Зачекай…", "punct"), undefined);
  assert.equal(issue("Really?!", "Справді?", "punct"), undefined);
  // the Ukrainian norm «Що?..» / «Стій!..» is a question / an exclamation, not a different mark (DEF-34)
  for (const [s, t] of [["What...?", "Що?.."], ["What?..", "Що?…"], ["Stop!", "Стій!.."], ["Well?", "Ну?..."]]) assert.equal(issue(s, t, "punct"), undefined, t);
  assert.deepEqual(issue("Hmm...", "Хм?..", "punct"), { kind: "punct", sev: "warn", src: "…", tgt: "?" });
  assert.equal(issue("Hello, <b>you</b>!", "Привіт, <b>ти</b>!", "punct"), undefined);
  // a Ukrainian abbreviation's own dot is not a sentence's end (DEF-129: Until Then's "%dmo" → "%d міс.")
  for (const [s, t] of [["%dmo", "%d міс."], ["{0} min", "{0} хв."], ["{0}k", "{0} тис."], ["5 pcs", "5 шт."], ["see p. 4", "див. стор."], ["{0} km", "{0} км."]]) assert.equal(issue(s, t, "punct"), undefined, t);
  assert.deepEqual(issue("Start", "Пуск.", "punct"), { kind: "punct", sev: "warn", src: "", tgt: "." }, "a word's dot is still one");
  // «див» / «см» are words too ("Світ повен див.") — not on the list (DEF-130)
  for (const t of ["Світ повен див.", "Довжина 5 см."]) assert.deepEqual(issue("A world of wonders", t, "punct")?.tgt, ".", t);
  assert.deepEqual(issue("Done.", "Готово, 5 хв", "punct"), { kind: "punct", sev: "warn", src: ".", tgt: "" }, "only an ADDED abbreviation dot");
  assert.deepEqual(issue("Hello world", "Привіт  світ", "spaces").what, ["double"]);
  assert.deepEqual(issue("Hello!", "Привіт !", "spaces").what, ["beforePunct"]);
  assert.equal(issue("Hello{0}!", "Привіт{0}!", "spaces"), undefined, "a placeholder is not a space");
  assert.deepEqual(issue("Name: ", "Ім'я:", "spaces", { ...uk, policy: { ...POLICY_UK, apostrophe: "any" } }).what, ["end"]);
});

test("no space after a mark (ULT's check): a word glued to , ; : ! ?, a full stop only before a capital — not when the source glues one", () => {
  assert.deepEqual(issue("Hello, world", "Привіт,світ", "spaces").what, ["afterPunct"]);
  assert.deepEqual(issue("The end. Start", "Кінець.Початок", "spaces").what, ["afterPunct"]);
  assert.deepEqual(issue("Wait! Now", "Стій!Зараз", "spaces").what, ["afterPunct"]);
  assert.equal(issue("etc.", "і т.д.", "spaces"), undefined, "an abbreviation");
  assert.equal(issue("T. Shevchenko", "Т.Г. Шевченко", "spaces"), undefined, "initials");
  assert.equal(issue("12:30, 3.5", "12:30, 3,5", "spaces"), undefined, "numbers");
  assert.equal(issue("mailto:x", "mailto:x", "spaces"), undefined, "the source has it too");
  assert.equal(issue("{0:N0}, <link=\"a:b\">go</link>", "{0:N0}, <link=\"a:b\">іди</link>", "spaces"), undefined, "the markup is not text");
  // DRG RogueCore's official Ukrainian: the commas between a construct's forms are its syntax, not text (511 lines)
  assert.equal(issue("I am sure, yes", "Я {self}|gender(впевнений,впевнена), так", "spaces"), undefined);
  assert.equal(issue("+{n} Ammo", "+{n} {n}|plural(one=набій,few=набої,many=набоїв,other=набоя).", "spaces"), undefined);
  assert.equal(issue("{0:cond:is here|is not}", "{0:cond:тут є|немає}", "spaces"), undefined, "a Smart String's group");
  assert.deepEqual(issue("I am sure, yes", "Я {self}|gender(впевнений,впевнена),так", "spaces").what, ["afterPunct"], "after the construct it is text");
  assert.deepEqual(issue("Sure", "{self}|gender(Готовий,Готова)!Так", "spaces").what, ["afterPunct"], "inside a form too");
});

test("doubled words and marks (ULT's checks): one line, case aside, outside the markup — not when the source repeats", () => {
  assert.deepEqual(issue("in the box", "в в коробці", "doubled"), { kind: "doubled", sev: "warn", words: ["в"], marks: [] });
  assert.deepEqual(issue("Yes, sure", "Так,, звісно", "doubled").marks, [",,"]);
  assert.deepEqual(issue("You rotgut", "гнила Гнила ти", "doubled").words, ["гнила"]);
  assert.deepEqual(issue("in the box", "в в в коробці в в", "doubled").words, ["в"], "a run once, each word once");
  assert.equal(issue("No no no!", "Ні ні ні!", "doubled"), undefined);
  assert.equal(issue("No, no, no!", "Ні ні ні!", "doubled"), undefined, "a source's repeat counts with marks between");
  assert.equal(issue("so-so", "так-так", "doubled"), undefined, "a hyphen makes one word");
  assert.equal(issue("in in", "<b>в</b> в", "doubled"), undefined, "the markup splits them");
  assert.equal(issue("Line\nline", "Рядок\nрядок", "doubled"), undefined, "not across a line break");
  assert.equal(issue("Wait!! Why??", "Стривай!! Чому??", "doubled"), undefined, "!! ?? are meant");
  assert.equal(issue("std::move", "std::move", "doubled"), undefined);
});

test("typography: the project's apostrophe, quotes and dash (defaults ’ «» — for Ukrainian, nothing elsewhere)", () => {
  assert.deepEqual(defaultPolicy("uk-UA"), POLICY_UK);
  assert.deepEqual(issue("Five", "П'ять", "apostrophe"), { kind: "apostrophe", sev: "warn", found: ["'"], want: "’" });
  assert.equal(issue("Five", "П’ять", "apostrophe"), undefined);
  assert.equal(issue("Five", "П'ять", "apostrophe", { lang: "uk", policy: { ...POLICY_UK, apostrophe: "'" } }), undefined);
  assert.equal(issue("Five", "П'ять", "apostrophe", { lang: "pl" }), undefined, "no policy for another language");
  assert.ok(issue("He said \"yes\"", "Він сказав \"так\"", "quotes"));
  assert.equal(issue("He said \"yes\"", "Він сказав «так»", "quotes"), undefined);
  assert.equal(issue("\"A 'b'\"", "«А „б“»", "quotes"), undefined, "the nested „…“ inside «»");
  assert.equal(issue("<color=\"red\">Red</color>", "<color=\"red\">Червоний</color>", "quotes"), undefined, "quotes in a tag are markup");
  assert.ok(issue("Wait - no", "Стривай - ні", "dash"));
  assert.ok(issue("- Hi!", "- Привіт!", "dash"), "a dialogue dash at the start");
  assert.equal(issue("any-one", "будь-який", "dash"), undefined);
});

test("mechanical fixes: apostrophe, dash, quotes, spaces; none for what a person decides", () => {
  assert.equal(fixLine("apostrophe", "", "П'ять і сімʼя", POLICY_UK), "П’ять і сім’я");
  assert.equal(fixLine("dash", "", "Стривай - ні – так", POLICY_UK), "Стривай — ні — так");
  assert.equal(fixLine("quotes", "", "Він сказав \"так\" і “ні”", POLICY_UK), "Він сказав «так» і «ні»");
  assert.equal(fixLine("spaces", " Hi! ", "Привіт  світ !", POLICY_UK), " Привіт світ! ");
  assert.equal(fixLine("placeholders", "{0}", "x", POLICY_UK), null);
});

test("the fixes of a glued mark and a doubled word / mark leave the markup and the constructs' syntax alone — the check accepts them", () => {
  const fix = (kind, s, t) => {
    const f = fixLine(kind, s, t, POLICY_UK);
    assert.equal(issue(s, f, kind), undefined, `the check accepts ${f}`);
    return f;
  };
  assert.equal(fix("spaces", "Hi, you. We {0}", "Привіт,ти.Ми {0:N0},<b>тут</b>"), "Привіт, ти. Ми {0:N0},<b>тут</b>");
  assert.equal(fix("spaces", "I am sure, yes", "Я {self}|gender(впевнений,впевнена),так {0:cond:a:b|c}"),
    "Я {self}|gender(впевнений,впевнена), так {0:cond:a:b|c}");
  assert.equal(fix("spaces", "mailto:x, yes", "mailto:x,так"), "mailto:x,так", "a source that glues a mark turns the rule off for its line");
  assert.equal(fix("doubled", "in the box, yes", "в в в коробці,, Так так"), "в коробці, Так");
  assert.equal(fix("doubled", "No no, yes", "Ні ні,, так"), "Ні ні, так", "the source's repeat stays, the mark goes");
  assert.equal(fix("doubled", "in", "<b>в в</b> {0:cond:a,,b|c}"), "<b>в</b> {0:cond:a,,b|c}", "a Smart String's group is not touched");
  assert.equal(fix("doubled", "{0:one|many}", "{0:раз,, два|разів}"), "{0:раз, два|разів}", "a plural's form is text");
});

test("the apostrophe, dash and spaces fixes leave a tag's attributes alone, fix the text around them — the check accepts them (DEF-08)", () => {
  const fix = (kind, s, t, policy = POLICY_UK) => {
    const f = fixLine(kind, s, t, policy);
    assert.equal(issue(s, f, kind, { lang: "uk", policy }), undefined, `the check accepts ${f}`);
    for (const k of ["tags", "placeholders"]) assert.deepEqual(issue(s, f, k), issue(s, t, k), `the markup of ${f} as it was`);
    return f;
  };
  // before: <sprite name="a — b"> — one click turned a warning into a tags error
  assert.equal(fix("dash", "a - b", "а - б <sprite name=\"a - b\">"), "а — б <sprite name=\"a - b\">");
  assert.equal(fix("dash", "a - b", "а – б <sprite name=\"a — b\">", { ...POLICY_UK, dash: "–" }), "а – б <sprite name=\"a — b\">", "the policy's own dash, a tag's kept");
  assert.equal(fix("dash", "- Hi <b>x</b> - y", "- Привіт <b>ну</b> - так"), "— Привіт <b>ну</b> — так", "at the start, and after a tag");
  assert.equal(fix("apostrophe", "five", "п'ять <link=\"п'ять\">п'ять</link>"), "п’ять <link=\"п'ять\">п’ять</link>");
  assert.equal(fix("apostrophe", "five", "п'ять {п'ять} [color=п'ять]сім'я[/color]"), "п’ять {п'ять} [color=п'ять]сім’я[/color]", "a placeholder's and a bracket tag's too");
  assert.equal(fix("spaces", "Hello world!", "Привіт  <link=\"a  b\">світ</link> !"), "Привіт <link=\"a  b\">світ</link>!");
  assert.equal(fix("spaces", "Oh no", "[shake rate=8  level=6]Ой  лишенько[/shake]"), "[shake rate=8  level=6]Ой лишенько[/shake]");
  assert.equal(fix("spaces", "Hi, you", "<sprite name=\"a , b\">Привіт ,ти"), "<sprite name=\"a , b\">Привіт, ти", "a space before a mark, and a mark glued");
  // double spaces inside a tag are the game's: not a warning (the Fix couldn't touch them)
  assert.equal(issue("Hello world", "<link=\"a  b\">Привіт світ</link>", "spaces"), undefined);
  assert.deepEqual(issue("<link=\"a  b\">Hello world</link>", "<link=\"a  b\">Привіт  світ</link>", "spaces").what, ["double"], "the source's tag doesn't hide the text's");
});

test("the quotes fix follows nesting (outside «», inside „“) and leaves the markup's quotes alone — the check accepts its result", () => {
  const fix = (t, policy = POLICY_UK) => {
    const f = fixLine("quotes", "", t, policy);
    assert.equal(issue("", f, "quotes", { lang: "uk", policy }), undefined, `the check accepts ${f}`);
    return f;
  };
  assert.equal(fix("«Він сказав „привіт“ і \"бувай\"»"), "«Він сказав „привіт“ і „бувай“»", "the nested „…“ stays, a new inner pair joins it");
  assert.equal(fix("\"Він сказав \"привіт\" мені\""), "«Він сказав „привіт“ мені»", "straight quotes in straight quotes");
  assert.equal(fix("“Він сказав “привіт””"), "«Він сказав „привіт“»", "English quotes in English quotes");
  assert.equal(fix("\"\"Привіт\"\""), "«„Привіт“»");
  assert.equal(fix("«Читав „Кобзар“» і \"Енеїду\""), "«Читав „Кобзар“» і «Енеїду»");
  assert.equal(fix("\"Так\", — сказав він. \"Ходімо!\""), "«Так», — сказав він. «Ходімо!»", "two quotes side by side are not nested");
  assert.equal(fix("”Привіт”"), "«Привіт»", "a mark typed the wrong way goes by its neighbours");
  assert.equal(fix("<color=\"red\">\"Привіт\"</color>"), "<color=\"red\">«Привіт»</color>", "a tag's quotes are markup");
  assert.equal(fix("[url=\"x\"]\"Сайт\"[/url] і \"{0}\""), "[url=\"x\"]«Сайт»[/url] і «{0}»", "a placeholder is text, a tag is looked past");
  assert.equal(fix("Слово \"<b>жирне</b>\" тут"), "Слово «<b>жирне</b>» тут");
  assert.equal(fix("привіт\" — сказав він"), "привіт» — сказав він", "a line that starts inside a quote");
  const en = { ...POLICY_UK, quotes: "“”" };
  assert.equal(fix("«Він сказав „привіт“ і \"бувай\"»", en), "“Він сказав “привіт” і “бувай””", "“” at every level");
  assert.equal(fixLine("quotes", "", "«Так»", { ...POLICY_UK, quotes: "\"\"" }), null, "straight quotes: a person decides");
});

test("the project pass: the same source translated differently, dismissed issues, line counts", () => {
  const files = [{ file: "UI", entries: [
    { key: "a", source: "Back", target: "Назад" },
    { key: "b", source: "Back", target: "Повернутися" },
    { key: "c", source: "You got {0} gold", target: "Ти отримав золото" },
    { key: "d", source: "Hello", target: "Привіт !" },
    { key: "e", source: "Skip me", target: "", skip: true },
  ] }];
  const r = checkProject(files, { lang: "uk" });
  assert.deepEqual(r.issues.get("UI\u0000a").map((i) => i.kind), ["consistency"]);
  assert.equal(r.issues.get("UI\u0000b").find((i) => i.kind === "consistency").variants, 2);
  assert.ok(r.issues.get("UI\u0000c").some((i) => i.kind === "placeholders" && i.sev === "error"));
  assert.deepEqual([r.errorLines, r.warnLines], [1, 3]);
  assert.equal(r.counts.consistency, 2);
  const off = checkProject(files, { lang: "uk", ignore: { "UI|c": ["placeholders"], "UI|b": ["consistency"] } });
  assert.equal(off.errorLines, 0, "a dismissed error is gone");
  assert.equal(off.counts.consistency, undefined, "a line out of the comparison leaves one variant");
  assert.ok(KINDS.includes("placeholders") && KINDS.indexOf("placeholders") < KINDS.indexOf("dash"), "errors first");
});

// ---- the game's settings in the project + the routes ----
let server, base;
before(async () => {
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
  store.setSource(APPID, "QA Test", { source: "en", files: [{ file: "UI", entries: [
    { key: "a", source: "You got {0} gold", target: "" }, { key: "b", source: "Five", target: "" }] }] });
  store.setEntry(APPID, "uk", "UI", "a", "Ти отримав золото");
  store.setEntry(APPID, "uk", "UI", "b", "П'ять");
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APPID), { recursive: true, force: true });
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("routes: the policy (defaults, only known choices), dismissing an issue in a line, the summary before an install", async () => {
  let r = await (await fetch(`${base}/api/qa?appid=${APPID}&locale=uk`)).json();
  assert.deepEqual(r.policy, POLICY_UK);
  assert.deepEqual((await (await fetch(`${base}/api/qa?appid=${APPID}&locale=pl`)).json()).policy, defaultPolicy("pl"));
  let s = await (await fetch(`${base}/api/qa/summary?appid=${APPID}&locale=uk`)).json();
  assert.deepEqual([s.errorLines, s.warnLines, s.counts.placeholders, s.counts.apostrophe], [1, 1, 1, 1]);
  assert.deepEqual(s.examples, [{ file: "UI", key: "a", kinds: ["placeholders"] }]);
  r = (await post("/api/qa", { appid: APPID, locale: "uk", policy: { apostrophe: "'", quotes: "<<>>" } })).body;
  assert.deepEqual(r.policy, { ...POLICY_UK, apostrophe: "'" }, "an unknown choice keeps the default");
  r = (await post("/api/qa", { appid: APPID, locale: "uk", dismiss: { file: "UI", key: "a", kind: "placeholders" } })).body;
  assert.deepEqual(r.ignore, { "UI|a": ["placeholders"] });
  s = await (await fetch(`${base}/api/qa/summary?appid=${APPID}&locale=uk`)).json();
  assert.deepEqual([s.errorLines, s.warnLines], [0, 0], "dismissed, and ' is the game's apostrophe now");
  r = (await post("/api/qa", { appid: APPID, locale: "uk", dismiss: { file: "UI", key: "a", kind: "placeholders", on: false } })).body;
  assert.deepEqual(r.ignore, {});
  assert.equal((await post("/api/qa", { locale: "uk" })).status, 400);
});

test("/api/qa keeps the word marks: set, kept when a policy comes without them, taken off with an empty list", async () => {
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "t", onBeat() {}, onQuit() {} }));
  const port = await listenLoopback(server);
  const post = async (policy) => (await (await fetch(`http://127.0.0.1:${port}/api/qa`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ appid: APPID, locale: "uk", policy }) })).json()).policy;
  try {
    assert.deepEqual((await post({ wordMarks: ["{Rep_", "x"] })).wordMarks, ["{Rep_"]);
    const p = await post({ dash: "–" });
    assert.deepEqual([p.dash, p.wordMarks], ["–", ["{Rep_"]]);
    assert.deepEqual((await post({ formMarks: ["{Gender}", "{x"] })).formMarks, ["{Gender}"]);
    assert.deepEqual((await post({})).wordMarks, ["{Rep_"]);
    assert.equal((await post({ bracketText: "yes" })).bracketText, undefined, "only true turns it on");
    assert.equal((await post({ bracketText: true })).bracketText, true);
    assert.equal((await post({ dash: "—" })).bracketText, true);
    assert.deepEqual(await post({ wordMarks: [], formMarks: [], bracketText: false }), POLICY_UK);
  } finally { server.close(); server.closeAllConnections?.(); store.setQa(APPID, "uk", {}); }
});

test("the check settings go into the project's copies", () => {
  store.setQa(APPID, "uk", { policy: { ...POLICY_UK, dash: "–" }, ignore: { "UI|b": ["apostrophe"] } });
  const copy = store.exportProject(APPID);
  assert.deepEqual(copy.files["qa-uk.json"].ignore, { "UI|b": ["apostrophe"] });
  const id = store.snapshot(APPID, "test");
  store.setQa(APPID, "uk", {});
  store.restoreSnapshot(APPID, id);
  assert.equal(store.getQa(APPID, "uk").policy.dash, "–");
});
