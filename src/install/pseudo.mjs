// The pseudo-translation — the plugin check's (roadmap D1) and the check in the game (B7): each line framed by Ukrainian
// letters and a third longer (what a Ukrainian line costs in width), placeholders and tags intact. In the game it shows
// which text comes from the installed files (framed), which doesn't (plain), where a line overflows its box and where a
// font lacks a letter. A line without words (a number, an identifier) stays as it is: the game may read it as data.
import { hasWords } from "../qa/checks.mjs";

/** A line of the pseudo-translation: "Ї" + the line + " ґєїі…Є", a third longer. */
export function pseudoText(s) {
  const text = String(s ?? "");
  if (!hasWords(text)) return text;
  const n = Math.max(2, Math.round(text.length * 0.3));
  return `Ї${text} ${"ґєїі".repeat(Math.ceil(n / 4)).slice(0, n)}Є`;
}

/** A project's view (store.buildView) with every line translated by its pseudo-translation — the untranslated lines
 *  too, the translation in the project untouched; a line without words gets none, nor one marked not for translation
 *  (`skip`: the install never writes it, so the check shows it as the game will — and it may be data; inventory 38). */
export function pseudoView(view) {
  return { ...view, files: (view?.files || []).map((f) => ({ ...f, entries: f.entries.map((e) => {
    if (e.skip) return { ...e, target: "" };
    const p = pseudoText(e.source);
    return { ...e, target: p !== e.source ? p : "" };
  }) })) };
}
