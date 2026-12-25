/** The names printed on a keyboard's keys, alone or in a combination ("Left Shift", "Ctrl + S", "[Space]"). They stay as
 *  the game writes them (the author, 2026-12-22): machine translation made «космос» of Morbid's Space key. Only words
 *  that are hardly anything else as a whole line: Enter, Home, End, Delete, Insert, Return and Escape are menu actions
 *  too («Увійти», «Видалити»), so they are left to the translator. Mouse buttons and sticks ("Left mouse button") are
 *  plain words, not a key's print. */
const KEY = /^(?:(?:(?:left|right)[ .-]?|[lr][ .-]?)?(?:shift|ctrl|alt)|(?:left|right) control|space ?bar|space|esc|tab|backspace|(?:caps|num|scroll) ?lock|print ?screen|page ?(?:up|down)|pg ?(?:up|dn|down)|numpad ?[\d+\-*/.])$/i;
const CHAR = /^(?:[A-Z0-9]|F\d{1,2})$/;

export function isKeyName(text) {
  const t = String(text ?? "").replace(/<[^>]*>/g, "").replace(/^[\s[({"'«]+|[\s\])}"'»]+$/g, "");
  if (KEY.test(t)) return true;
  const parts = t.split(/\s*\+\s*/);
  return parts.length > 1 && parts.every((p) => KEY.test(p) || CHAR.test(p)) && parts.some((p) => KEY.test(p));
}

/** Machine translations of `sources` with the key names put back as the game writes them. */
export const keepKeyNames = (sources, translations) =>
  Array.isArray(translations) ? translations.map((t, i) => (isKeyName(sources[i]) ? String(sources[i]) : t)) : translations;
