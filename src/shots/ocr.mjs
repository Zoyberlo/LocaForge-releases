// Text recognition of a game's screenshot (roadmap B7) with Windows' own OCR — tools/ocr.ps1 (Windows.Media.Ocr, no
// download; the recognizer languages are the ones Windows has: Settings → Time & language → Language). Elsewhere it
// isn't available (deferred-work.md). A screenshot is read once in the game's source language, and once more in a
// Cyrillic recognizer for a Cyrillic target — a screenshot of the translated game then finds its translations.
import { runPsScript } from "../server/util.mjs";

/** `ask` (→ { langs } or { error }) as a list kept once it answered: a failed answer (PowerShell timed out, no answer) is
 *  [] this time and asked again next time — not "no text recognition" until a restart. Two asks at once share one. */
export function cachedLangs(ask) {
  let langs = null, asking = null;
  return () => {
    if (langs) return Promise.resolve(langs);
    asking ||= Promise.resolve().then(ask).then((r) => (Array.isArray(r?.langs) ? (langs = r.langs) : []), () => [])
      .finally(() => { asking = null; });
    return asking;
  };
}
/** The recognizer languages Windows has: ["en-US", "ja", "ru"]; [] when there is no OCR. A good answer is kept. */
export const ocrLanguages = cachedLangs(() => runPsScript("ocr.ps1", ["-List"], { timeout: 30000 }));

const base = (tag) => String(tag || "").toLowerCase().split(/[-_]/)[0];
const CYRILLIC = new Set(["uk", "ru", "be", "bg", "sr", "mk", "kk", "tg", "ky", "tt", "mn", "ba", "cv", "sah", "os", "ce"]);
/** A recognizer for a language: its own tag ("en" → "en-US"), else null. */
export const recognizerFor = (available, lang) => available.find((t) => t.toLowerCase() === String(lang).toLowerCase())
  || available.find((t) => base(t) === base(lang)) || null;

// The languages written in neither Latin nor Cyrillic letters (a recognizer of another script reads garbage off them).
const OTHER_SCRIPT = new Set(["ja", "zh", "ko", "el", "ar", "he", "fa", "ur", "th", "hi", "bn", "ta", "te", "kn", "ml", "mr",
  "gu", "pa", "si", "km", "lo", "my", "ka", "hy", "am"]);
/** A language tag's script: "Latn" | "Cyrl" | "other" — the script subtag first (`sr-Latn`, `sr-Cyrl`), else the language. */
export function scriptOf(tag) {
  const sub = String(tag || "").split(/[-_]/).slice(1).find((x) => x.length === 4)?.toLowerCase();
  if (sub === "latn") return "Latn";
  if (sub === "cyrl") return "Cyrl";
  if (sub) return "other";                                       // Hant, Mong, Arab… (review 7: yue-Hant read as Latin)
  return CYRILLIC.has(base(tag)) ? "Cyrl" : OTHER_SCRIPT.has(base(tag)) ? "other" : "Latn";
}

/** The recognizers for a project: `source` = its source language's (null → the user's own languages), `target` = for a
 *  target in another script than Latin its own recognizer of that script — a Cyrillic one falls back to any Cyrillic one
 *  (Russian: the letters Ukrainian mostly shares) —, when it differs from the source's; for a Latin-script target the
 *  source's reading is matched against the translations too (`latinTarget`). Inventory 17 #9: only a Cyrillic target
 *  got its own — a Japanese, Greek, Arabic or Chinese one was read with the source's engine, and Latin Serbian
 *  (`sr-Latn`) with the Russian one. */
export function pickRecognizers(available, source, target) {
  const s = recognizerFor(available, source), sc = scriptOf(target);
  const same = available.filter((x) => scriptOf(x) === sc);
  let t = null;
  if (sc === "Cyrl") t = recognizerFor(same, target) || same[0] || null;
  else if (sc === "other") t = recognizerFor(same, target);
  if (t && s && base(t) === base(s)) t = null;
  return { source: s, target: t, latinTarget: sc === "Latn" };
}

/** Read `file` (a PNG / JPEG) → { lang, width, height, lines: [{ text, x, y, w, h }] } or { error }. */
export function recognize(file, lang = "") {
  return runPsScript("ocr.ps1", ["-Path", file, ...(lang ? ["-Lang", lang] : [])], { timeout: 60000 });
}
