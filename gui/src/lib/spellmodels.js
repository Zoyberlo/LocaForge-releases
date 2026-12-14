// Spelling (roadmap B2), the words side: "inflect like…" models, the built-in gaming words, and the glossary's names.
// A new word copies a dictionary word's paradigm (Hunspell addWordWithAffix): «Айнкрад» like «Лондон» → Айнкрада,
// Айнкраду, Айнкрадом, Айнкраді. Every model and slang entry here was checked against dict_uk 6.8.6 (the model is in
// it, the new word's usual forms are accepted). Pure — the editor, the worker's caller and the tests share it.
import { spellTokens } from "./spelltext.js";

/** Model words with sample forms for the "Add to the dictionary" dialog. */
export const MODELS_UK = {
  "Іван": "Івана, Іванові, Іваном, Іване",
  "Андрій": "Андрія, Андрієві, Андрієм, Андрію",
  "Василь": "Василя, Василеві, Василем, Василю",
  "Петро": "Петра, Петрові, Петром, Петре",
  "Микола": "Миколи, Миколі, Миколою, Миколо",
  "Марта": "Марти, Марті, Марту, Мартою",
  "Марія": "Марії, Марію, Марією, Маріє",
  "Наталя": "Наталі, Наталю, Наталею",
  "Лондон": "Лондона, Лондону, Лондоні, Лондоном",
  "Варшава": "Варшави, Варшаві, Варшаву, Варшавою",
  "Італія": "Італії, Італію, Італією",
  "дракон": "дракона, драконові, дракони, драконів",
  "автомат": "автомата, автомати, автоматів, автоматом",
  "дим": "диму, димом, димі",
  "хокей": "хокею, хокеєм, хокеї",
  "меч": "меча, мечем, мечі, мечів",
  "книга": "книги, книзі, книгу, книгою",
  "станція": "станції, станцію, станцією, станцій",
  "місто": "міста, місті, містом, міст",
  "поле": "поля, полю, полем, полів",
  "критичний": "критична, критичне, критичного, критичні",
};

/** How a word would inflect like a model — the model's sample forms with the word's stem: "Айнкрад" like "Лондон" →
 *  "Айнкрада, Айнкраді, Айнкрадом". A preview only (the dictionary does the real work); null when the word doesn't end
 *  like the model. «сага» like «книга» → "саги, сазі, сагу, сагою"; «катсцена» → "катсцени, катсцену, катсценою". */
export function previewForms(word, like) {
  const p = word && paradigms(like).find((x) => word.toLowerCase().endsWith(x.end.toLowerCase()));
  if (!p) return null;
  const base = word.slice(0, word.length - p.end.length);
  return p.endings.map((x) => base + x).join(", ");
}
// A model's paradigms: { end: its own ending, endings: its sample forms' endings } — "Марта" → [{ end: "а", endings:
// [и, і, у, ою] }]. A model whose sample changes its last stem consonant (книга → книзі, г → з) gets a second one, from
// the forms that keep the model up to that consonant (й, ь aside): all its forms give end "га" (саги, сазі — fits only
// words in -га), the rest give end "а" (fits every noun in -а). With the first alone no feminine noun got книга as a
// guess: катсценою got «катсценой» like хокей.
const CONSONANT_AT_END = /[бвгґджзклмнпрстфхцчшщ](?=[^бвгґджзклмнпрстфхцчшщ]*$)/iu;
function paradigms(like) {
  const forms = (MODELS_UK[like] || "").split(", ").filter(Boolean);
  if (!forms.length) return [];
  const head = like.slice(0, like.search(CONSONANT_AT_END) + 1), kept = forms.filter((f) => f.startsWith(head));
  return [forms, ...(kept.length && kept.length < forms.length ? [kept] : [])].map((use) => {
    let stem = like.length;
    for (const f of use) { let i = 0; while (i < stem && f[i] === like[i]) i++; stem = i; }
    return { end: like.slice(stem), endings: use.map((f) => f.slice(stem)) };
  });
}

/** A flagged word is often an inflected form («Айнкрада»): the base forms whose model inflection gives it — [{ base,
 *  like }], best first, at most 2. Offered, never applied: «Тайра» may be a name of its own, not «Тайр» in the genitive. */
export function guessBases(word) {
  const w = String(word || ""), found = [];
  for (const like of Object.keys(MODELS_UK)) for (const { end, endings } of paradigms(like)) {
    for (const fe of endings) {
      if (!fe || !w.endsWith(fe) || w.length - fe.length < 2) continue;
      const base = w.slice(0, w.length - fe.length) + end;
      // the model must be one the dialog offers for that base (a name's model for a name, the right ending)
      const rank = modelsFor(base).indexOf(like);
      if (base !== w && rank >= 0) found.push({ base, like, score: fe.length, added: end.length, rank });
    }
  }
  // the longest matching ending first; then a base that keeps the word's own letters (Айнкраді → Айнкрад, not Айнкрада);
  // per base, the model the dialog itself ranks first
  found.sort((a, b) => b.score - a.score || a.added - b.added || a.rank - b.rank);
  const out = [];
  for (const g of found) if (!out.some((x) => x.base === g.base)) out.push({ base: g.base, like: g.like });
  return out.slice(0, 2);
}

const HUSHING = /[чшжщ]$/;
/** The models that fit a word, best first (by its ending and capital letter); [] = it doesn't inflect like any. */
export function modelsFor(word) {
  const w = String(word || ""), low = w.toLowerCase(), name = w !== low;
  if (/ія$/.test(low)) return name ? ["Марія", "Італія"] : ["станція"];
  if (/я$/.test(low)) return name ? ["Наталя"] : [];
  if (/а$/.test(low)) return name ? ["Марта", "Микола", "Варшава"] : ["книга"];
  if (/о$/.test(low)) return name ? [] : ["місто"];      // a foreign name in -о doesn't decline (Токіо, Отто, Сато)
  if (/е$/.test(low)) return name ? [] : ["поле"];
  if (/(ий)$/.test(low) && !name) return ["критичний"];
  if (/й$/.test(low)) return name ? ["Андрій"] : ["хокей"];
  if (/ь$/.test(low)) return name ? ["Василь"] : [];
  if (/[бвгґджзклмнпрстфхцчшщ]$/.test(low)) {
    if (name) return ["Іван", "Лондон"];
    return HUSHING.test(low) ? ["меч", "автомат", "дракон", "дим"] : ["автомат", "дим", "дракон"];
  }
  return [];
}

/** Gaming words dict_uk lacks (established in Ukrainian game media and translations; russianisms like «урон» are
 *  deliberately absent) — added for every game. */
export const SLANG_UK = [
  { w: "геймплей", like: "хокей" }, { w: "ігролад", like: "дим" }, { w: "лут", like: "дим" }, { w: "лутбокс", like: "автомат" },
  { w: "катсцена", like: "книга" }, { w: "чекпоінт", like: "автомат" }, { w: "кулдаун", like: "дим" }, { w: "дебаф", like: "баф" },
  { w: "нерф", like: "дим" }, { w: "крафтинг", like: "маркетинг" }, { w: "крафтити", like: "платити" },
  { w: "скрафтити", like: "заплатити" }, { w: "хітбокс", like: "автомат" }, { w: "респавн", like: "дим" },
  { w: "спавн", like: "дим" }, { w: "моб", like: "дракон" }, { w: "мультиплеєр", like: "плеєр" }, { w: "синглплеєр", like: "плеєр" },
  { w: "апгрейд", like: "дим" }, { w: "патч", like: "меч" }, { w: "моддер", like: "геймер" }, { w: "пінг", like: "дим" },
  { w: "скріншот", like: "автомат" }, { w: "спідран", like: "дим" }, { w: "спідранер", like: "геймер" },
  { w: "рогалайк", like: "автомат" }, { w: "соулслайк", like: "автомат" }, { w: "метроїдванія", like: "станція" },
  { w: "шутер", like: "платформер" }, { w: "стелс", like: "дим" }, { w: "хардкорний", like: "критичний" },
  { w: "кастомізація", like: "станція" }, { w: "кастомізувати", like: "організувати" }, { w: "фарм", like: "дим" },
  { w: "фармити", like: "громити" }, { w: "інді" },
];

const NAME_KINDS = new Set(["character", "place", "faction"]);
/** The glossary's names (characters, places, factions) as dictionary words with a model chosen by gender and ending.
 *  Other kinds stay out: an AI-built glossary holds calques ("Розчавлюючий") that must not become "correct". The
 *  worker adds a name's word only when the dictionary doesn't know it (`auto`). */
export function glossaryWords(glossary) {
  const out = new Map();
  for (const g of glossary || []) {
    if (!NAME_KINDS.has(g.type)) continue;
    const text = /\p{Script=Cyrillic}/u.test(g.translation || "") ? g.translation : g.term;
    for (const { w, mixed } of spellTokens(text || "")) {
      if (mixed || out.has(w)) continue;
      out.set(w, { w, like: nameModel(w, g.type, g.gender), auto: true });
    }
  }
  return [...out.values()].map((x) => (x.like ? x : { w: x.w, auto: true }));
}
function nameModel(w, type, gender) {
  const low = w.toLowerCase();
  if (type === "character") {
    if (/а$/.test(low)) return "Марта";              // -а: masculine and feminine names decline alike (Микола, Марта)
    if (/ія$/.test(low)) return "Марія";
    if (/я$/.test(low)) return gender === "m" ? "" : "Наталя";
    if (gender === "f") return "";                    // a woman's name on a consonant doesn't decline (Кармен)
    if (/й$/.test(low)) return "Андрій";
    if (/ь$/.test(low)) return "Василь";
    return /[бвгґджзклмнпрстфхцчшщ]$/.test(low) ? "Іван" : "";    // -о (Кіріто, Сато): a foreign name, doesn't decline
  }
  if (/ія$/.test(low)) return "Італія";
  if (/а$/.test(low)) return "Варшава";
  return /[бвгґджзклмнпрстфхцчшщ]$/.test(low) ? "Лондон" : "";   // -о / -е / -і names (Осло, Токіо) don't decline
}
