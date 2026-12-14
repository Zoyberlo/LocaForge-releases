// LocaForge never works with Russian — the author's rule (2026-10-10): it never translates FROM Russian or INTO it, and
// never puts a translation in place of a game's Russian. LBK accepts only translations made from the original language,
// and none that replaces Russian. Every place that picks a language — a source (the extraction's, the user's pick, a
// video's speech or subtitle track, a game description's), a target, an install slot — asks here. Pure (no Node
// imports): the server and the GUI (@core) share it.

export const NO_RUSSIAN = "LocaForge doesn't work with Russian: no translation from it, into it or in its place in a game";

/** Is any of these language codes Russian? ru, ru-RU, ru_RU, rus (ISO 639-2 — Sword of the Necromancer's kind of
 *  codes), "Russian" (Steam's name). A game's own slot code may be anything: pass its ISO code too —
 *  `isRussian(code, languages[code])`. Slashes don't hide it: a file name drops them ("ru/", "r/u" → ru.json — DEF-32).
 *  A display name too: "Russian (Russia)", "Русский" (DEF-50) — and its name in other languages a header may use
 *  (Russia, Russe, Russo, Ruso, Russisch, Russkij, Rusia, Rosyjski, Російська), a compact `ruRU` (inventory 20). The same
 *  rule: tools/raw_lang.py `is_russian`. Its name in more languages and scripts (Rusça, Orosz, Ryska, Venäjä, Руски, 俄语,
 *  ロシア語, 러시아어…) and a code cut by "." ":" "@" "+" (ru.RU, Rus.) — a game made in Turkey, China or Korea lists
 *  Russian by its own name (inventory 36). */
const RUSSIAN = /^(?:ru|rus|russian|russia|russe|russo|ruso|rus[aă]|russisch|russisk|russki[jy]?|ruski|rusia|rusça|rusko|ru[sš]tina|rosyjski|orosz|ryska|venäjä|русск\p{L}*|руск\p{L}*|рус|росій\p{L}*|俄[语語文]|ロシア語?|러시아어?)(?:[-_.:@+\s(].*)?$/iu;
export function isRussian(...codes) {
  return codes.some((c) => { const s = String(c ?? "").replace(/[\\/]/g, "").trim(); return RUSSIAN.test(s) || /^ru[A-Z]{2}$/.test(s) || /^ru[-_.]?ru$/i.test(s); });
}

/** The language codes without Russian. */
export const notRussian = (list) => (list || []).filter((c) => !isRussian(c));
