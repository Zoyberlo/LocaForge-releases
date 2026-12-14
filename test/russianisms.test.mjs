// The Russianism check's short list (src/qa/russianisms.mjs, docs/PLAN-RUSSIANISMS-2026-12.md): what it flags, what it
// leaves (the homonyms and normal senses Windblown and Silksong showed), the source's say, the glossary, the markup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { russianismsIn, swapRussianism, RUSSIANISMS } from "../src/qa/russianisms.mjs";
import { checkLine, checkProject, fixLine, KINDS, POLICY_UK } from "../src/qa/checks.mjs";

const hit = (t, s = "") => russianismsIn(t, s).map((h) => `${h.word}→${h.to.join("/")}`);

test("the short list flags the plain slips with their Ukrainian", () => {
  assert.deepEqual(hit("Слідуючі предмети:"), ["Слідуючі→Наступні"]);
  assert.deepEqual(hit("на протязі гри"), ["на протязі→протягом"]);
  assert.deepEqual(hit("Він приймав активну участь"), ["приймав→брав"]);
  assert.deepEqual(hit("Ці числа співпадають"), ["співпадають→збігаються"]);
  assert.deepEqual(hit("Це самий кращий меч"), ["самий кращий→найкращий"]);
  assert.deepEqual(hit("Єсть! Сміливиця ти"), ["Єсть→Є/Слухаюсь"]);
  assert.deepEqual(hit("Тож давай швиденько закінчувати справи"), ["давай швиденько закінчувати→"]);
  assert.deepEqual(hit("Давай краще не будемо на цьому зациклюватися"), ["Давай краще не будемо→"]);
  assert.deepEqual(hit("Давай. Я готовий!"), [], "«come on» alone");
  assert.deepEqual(hit("НАСТРОЙКИ"), ["НАСТРОЙКИ→НАЛАШТУВАННЯ"], "the case of the words it replaces");
});

test("a word with a normal Ukrainian sense needs the source's say", () => {
  assert.deepEqual(hit("Візьми любий предмет", "Take any item"), ["любий→будь-який"]);
  assert.deepEqual(hit("Люба сестро!", "Dear sister!"), []);
  assert.deepEqual(hit("Пошукай, люба, глибше", "Look deeper, dear, for anything"), [], "an address, not «any»");
  assert.deepEqual(hit("Вірна відповідь", "The correct answer"), ["Вірна→Правильна"]);
  assert.deepEqual(hit("Невірно!", "Incorrect!"), ["Невірно→Неправильно"]);
  assert.deepEqual(hit("Вірний друг", "A faithful friend"), []);
  assert.deepEqual(hit("Включи світло", "Turn on the lights"), ["Включи→Увімкни"]);
  assert.deepEqual(hit("Включає доповнення", "Includes the DLC"), []);
  assert.deepEqual(hit("Відмінити", "Cancel"), ["Відмінити→Скасувати"]);
  assert.deepEqual(hit("Так як ти прийшов", "Since you came"), ["Так як→Бо/Оскільки"]);
  assert.deepEqual(hit("Роби так як я", "Do it the way I do"), []);
  assert.deepEqual(hit("Мені являється тінь", "A shadow appears to me"), [], "the visions' «являтися» is Ukrainian");
  assert.deepEqual(hit("Він являється героєм", "He is a hero"), ["являється→є"]);
  assert.deepEqual(hit("Візьми любий предмет", "Prends un objet"), [], "another source language: quiet");
});

test("what the measurements showed is left alone", () => {
  for (const t of ["Вона пішла", "Хай щастить", "ти й сама добре знаєш", "Слідуючи за ним", "Схоже, буря", "доставка",
    "щупальце", "перезарядка", "через ту поломку", "Палаючий меч", "Я бачила їх", "відмінна робота", "Вірно служить"]) assert.deepEqual(hit(t, "x"), [], t);
});

test("the glossary's words and the markup are never flagged; a swap keeps the rest", () => {
  assert.deepEqual(russianismsIn("Слідуючий рівень", "", new Set(["слідуючий"])), []);
  const r = checkLine("Took part in {0}", "Приймав участь у {0}", { lang: "uk" }).find((i) => i.kind === "russianism");
  assert.equal(r.found[0].word, "Приймав");
  const t = "<b>Слідуючий</b> рівень", [h] = checkLine("<b>Next</b> level", t, { lang: "uk" }).find((i) => i.kind === "russianism").found;
  assert.equal(swapRussianism(t, h, h.to[0]), "<b>Наступний</b> рівень");
  assert.equal(swapRussianism("Інший текст тепер", h, h.to[0]), null, "the line changed there since");
  const g = checkLine("Next level", "Слідуючий рівень", { lang: "uk", glossary: [{ term: "Next level", translation: "Слідуючий рівень" }] });
  assert.ok(!g.some((i) => i.kind === "russianism"), "a glossary translation is the person's decision");
});

test("a kind of its own: Ukrainian targets only, no mechanical fix, dismissable", () => {
  assert.ok(KINDS.includes("russianism") && RUSSIANISMS.length >= 15 && !RUSSIANISMS.some((r) => r.id === "polomka"));
  assert.ok(!checkLine("Next", "Слідуючий", { lang: "de" }).some((i) => i.kind === "russianism"));
  assert.equal(fixLine("russianism", "Next", "Слідуючий", POLICY_UK), null);
  const files = [{ file: "f", entries: [{ key: "a", source: "Next", target: "Слідуючий" }] }];
  assert.equal(checkProject(files, { lang: "uk" }).counts.russianism, 1);
  assert.equal(checkProject(files, { lang: "uk", ignore: { "f|a": ["russianism"] } }).counts.russianism, undefined);
});
