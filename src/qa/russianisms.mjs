// The Russianism check's SHORT LIST (docs/PLAN-RUSSIANISMS-2026-12.md; the author, 2026-12-14: «пошук русизмів не повинен
// бути прям дуже сильно серйозним»). Only plainly Russian-shaped words and phrases with a plain Ukrainian replacement:
// the slips table of skill/locaforge/references/ukrainian.md, plus «Єсть!» from the Silksong measurement. Not «поломка»
// (taken out 2026-12-14, the author): СУМ-11 has it with no label, and its «поламка» is «розм.» — a disputed word, no slip.
// A dictionary's mark alone (VESUM's :bad, LanguageTool's lists) is never an issue here — measured on Windblown and
// Silksong, it flags ordinary words (доставка, щупальце, перезарядка, -ючий participles, «Схоже,»).
//
// A word that has a normal Ukrainian sense too is flagged only when the SOURCE says the Russian sense («любий» only when
// the English has "any", «вірно» only with "correct", «включити» only with "turn on" / "enable"…): with another source
// language those rules stay quiet. A hit is a question for the person — `to` = replacements for the matched words, the
// editor's «Use»; none = the words around change too, the person rewrites (the note is the GUI's `qa.ru.<id>`).
// Pure: the server, the agent's `problems` and the editor (through `checks.mjs`) run the same list.

const B = "(?<![\\p{L}\\p{M}'’ʼ])", E = "(?![\\p{L}\\p{M}'’ʼ])";
const ADJ = "ий|ого|ому|им|ім|ій|а|ої|у|ою|е|і|их|ими";
const alt = (map) => Object.keys(map).sort((a, b) => b.length - a.length).join("|");
const fromMap = (map) => (m) => [].concat(map[m[0].toLowerCase()] ?? []);

const PRYIMATY = { приймати: "брати", приймаю: "беру", приймаєш: "береш", приймає: "бере", приймаємо: "беремо", приймаєте: "берете",
  приймають: "беруть", приймав: "брав", приймала: "брала", приймало: "брало", приймали: "брали", приймай: "бери", приймайте: "беріть",
  приймаймо: "берімо", приймаючи: "беручи", прийняти: "взяти", прийняв: "взяв", прийняла: "взяла", прийняло: "взяло", прийняли: "взяли",
  прийму: "візьму", приймеш: "візьмеш", прийме: "візьме", приймемо: "візьмемо", приймете: "візьмете", приймуть: "візьмуть",
  прийми: "візьми", прийміть: "візьміть", прийнявши: "взявши" };
const SPIVPADATY = { співпадати: "збігатися", співпадає: "збігається", співпадають: "збігаються", співпадав: "збігався",
  співпадала: "збігалася", співпадало: "збігалося", співпадали: "збігалися", співпадаючи: "збігаючись", співпасти: "збігтися",
  співпав: "збігся", співпала: "збіглася", співпало: "збіглося", співпали: "збіглися", співпаде: "збіжиться", співпадуть: "збіжаться",
  співпадіння: "збіг", співпадінням: "збігом", співпадінню: "збігові" };
const VMYKATY = { включити: "увімкнути", включи: "увімкни", включіть: "увімкніть", включив: "увімкнув", включила: "увімкнула",
  включили: "увімкнули", включено: "увімкнено", включений: "увімкнений", включена: "увімкнена", включене: "увімкнене",
  включені: "увімкнені", включати: "вмикати", включаю: "вмикаю", включає: "вмикає", включають: "вмикають", включайте: "вмикайте",
  включення: "увімкнення", виключити: "вимкнути", виключи: "вимкни", виключіть: "вимкніть", виключив: "вимкнув", виключила: "вимкнула",
  виключили: "вимкнули", виключено: "вимкнено", виключений: "вимкнений", виключена: "вимкнена", виключене: "вимкнене",
  виключені: "вимкнені", виключати: "вимикати", виключаю: "вимикаю", виключає: "вимикає", виключають: "вимикають",
  виключайте: "вимикайте", виключення: "вимкнення" };
const SKASUVATY = { відмінити: "скасувати", відмініть: "скасуйте", відмінив: "скасував", відмінила: "скасувала", відмінили: "скасували",
  відмінено: "скасовано", відмінений: "скасований", відмінена: "скасована", відміню: "скасую", відмінить: "скасує",
  відмінимо: "скасуємо", відмінять: "скасують", відміняти: "скасовувати", відміняю: "скасовую", відміняє: "скасовує",
  відміняють: "скасовують", відміна: "скасування", відміну: "скасування" };
const YAVLIAIETSIA = { являється: "є", являються: "є", являвся: "був", являлася: "була", являлась: "була", являлося: "було",
  являлось: "було", являлися: "були", являлись: "були" };
const NALASHTUVANNIA = { настройки: "налаштування", настройка: "налаштування", настройку: "налаштування", настройок: "налаштувань",
  настройкам: "налаштуванням", настройками: "налаштуваннями", настройках: "налаштуваннях", загрузка: "завантаження",
  загрузки: "завантаження", загрузку: "завантаження", загрузкою: "завантаженням", загрузці: "завантаженні" };

/** The list. `re` (built with the word edges), `to(m)` → replacements of the matched words ([] = rewrite by hand), `when` /
 *  `unless` = the SOURCE must / mustn't say this, `after` = what must follow the match, `notAfter` / `notBefore` = what
 *  mustn't follow / come before it. */
export const RUSSIANISMS = [
  { id: "uchast", re: `(?:${alt(PRYIMATY)})${E}(?=(?:\\s+\\p{L}+)?\\s+участ)`, to: fromMap(PRYIMATY) },
  { id: "slid", re: `слідуюч(${ADJ})`, to: (m) => ["наступн" + m[1]] },
  { id: "protiazi", re: "на\\s+протязі", to: () => ["протягом"] },
  // «люба подруго», «Мій любий Кодексе» (Silksong, Windblown): an address — the next word a vocative (-о / -е / -ю / -у,
  // пані / пане), or «мій / наш» before it
  { id: "liubyi", re: `люб(${ADJ})`, to: (m) => ["будь-як" + m[1]], when: /\bany(?:one|body|thing|where|time|way|how)?\b/i, after: /^\s+\p{L}/u,
    notAfter: /^\s+(?:\p{L}+[оеюу]|пані|пане)(?!\p{L})/u, notBefore: /(?:^|[^\p{L}])(?:мій|моя|моє|мої|наш|наша|наше|наші)\s+$/iu },
  { id: "virno", re: `(не)?вірн(о|${ADJ})`, to: (m) => [(m[1] || "") + "правильн" + m[2]], when: /\b(?:in)?correct(?:ly|ness)?\b/i },   // not "accurate": «вірно» beside it was «loyal» (Silksong)
  { id: "vmykaty", re: alt(VMYKATY), to: fromMap(VMYKATY), when: /\b(?:turn|switch)(?:s|ed|ing)?\s+(?:\w+\s+)?(?:on|off)\b|\b(?:en|dis)abl|\btoggl/i },
  { id: "skasuvaty", re: alt(SKASUVATY), to: fromMap(SKASUVATY), when: /\b(?:cancel|revok|undo|abort|call(?:s|ed|ing)?\s+off)/i },
  { id: "spivpadaty", re: alt(SPIVPADATY), to: fromMap(SPIVPADATY) },
  { id: "yavliaietsia", re: alt(YAVLIAIETSIA), to: fromMap(YAVLIAIETSIA), unless: /\bappear/i },
  { id: "takyak", re: "так\\s+як", to: () => ["бо", "оскільки"], when: /\b(?:because|since)\b/i, notAfter: /^\s+(?:і|й)(?![\p{L}])/u },
  { id: "vyakosti", re: "(?:в|у)\\s+якості", to: () => [], when: /\bas\b/i },
  { id: "miropryiemstvo", re: "міроприємств\\p{L}*", to: () => [] },
  // up to two words between: «Давай краще не будемо…» (Windblown, kept by the author)
  { id: "davai", re: "давай(?:те)?(?:\\s+\\p{L}+){0,2}?\\s+\\p{L}+(?:ти|ть|мо)", to: () => [] },
  { id: "nalashtuvannia", re: alt(NALASHTUVANNIA), to: fromMap(NALASHTUVANNIA) },
  { id: "naikrashchyi", re: `сам(?:${ADJ})\\s+((?:кращ|гірш|більш|менш|вищ|нижч|старш|молодш|сильніш|слабш|важч|легш|довш|коротш|ближч|дальш|швидш)\\p{L}*)`,
    to: (m) => ["най" + m[1]] },
  { id: "yest", re: "єсть", to: () => ["є", "слухаюсь"], after: /^\s*!/ },
].map((r) => ({ ...r, re: new RegExp(B + "(?:" + r.re + ")" + E, "giu"), whenAll: r.when && new RegExp(r.when.source, r.when.flags + "g") }));

// A long source's say counts only near the match: a dialogue of several sentences keeps their order, and its "any" two
// sentences away is no reason to read «люба» as «any» (Silksong's «люба подруго» beside "forbidden any such…"). Short
// lines (a button, a menu) always pass.
const NEAR = 0.25, SHORT = 120;
function sourceSays(r, s, t, at) {
  if (!r.when) return true;
  const where = [...s.matchAll(r.whenAll)].map((x) => x.index / s.length);
  return where.length > 0 && (s.length <= SHORT || where.some((p) => Math.abs(p - at / Math.max(1, t.length)) <= NEAR));
}

/** A replacement written in the case of the words it replaces: ALL CAPS, a capital first letter, or as it is. */
export function inCase(word, to) {
  if (word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase()) return to.toUpperCase();
  return word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to;
}

/** The short list's hits in a translation: [{id, word, s, e, to}] — `s` / `e` = offsets in `text`, which must keep the
 *  line's length (the caller blanks the markup out to as many characters). `source` decides the rules that need it;
 *  `skip` = lower-case words never flagged (the glossary's translations: the glossary is the person's decision). */
export function russianismsIn(text, source = "", skip = null) {
  const t = String(text ?? ""), s = String(source ?? ""), out = [];
  for (const r of RUSSIANISMS) {
    if ((r.when && !r.when.test(s)) || (r.unless && r.unless.test(s))) continue;
    for (const m of t.matchAll(r.re)) {
      const rest = t.slice(m.index + m[0].length);
      if ((r.after && !r.after.test(rest)) || (r.notAfter && r.notAfter.test(rest))) continue;
      if ((r.notBefore && r.notBefore.test(t.slice(0, m.index))) || !sourceSays(r, s, t, m.index)) continue;
      if (skip?.size && m[0].toLowerCase().split(/\s+/).some((w) => skip.has(w))) continue;
      out.push({ id: r.id, word: m[0], s: m.index, e: m.index + m[0].length, to: [...new Set(r.to(m))].map((x) => inCase(m[0], x)) });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

/** A hit's replacement applied to the line it was found in, or null when the line changed there since. */
export function swapRussianism(target, hit, to) {
  const t = String(target ?? "");
  return t.slice(hit.s, hit.e) === hit.word ? t.slice(0, hit.s) + to + t.slice(hit.e) : null;
}
