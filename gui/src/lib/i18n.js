import { writable, derived, get } from "svelte/store";
import en from "../../i18n/en.json";
import uk from "../../i18n/uk.json";
import { getPref, setPref } from "./prefs.js";
import { fill } from "./fill.js";

// The dictionaries are a STORE (not a const) so plugins can merge message packs at runtime via
// registerMessages(lang, obj) — fed from /api/contributions at boot. Built-in en/uk seed it.
export const dicts = writable({ en, uk });

/** Merge a plugin's messages into a language (plugin keys never clobber a built-in key with the same name). */
export function registerMessages(lang, obj) {
  if (!lang || !obj || typeof obj !== "object") return;
  dicts.update((d) => ({ ...d, [lang]: { ...(obj), ...(d[lang] || {}) } }));
}

/** Every enabled plugin's message packs at once (`reloadContributions`): the dictionaries become the built-ins + these, so
 *  a plugin disabled or removed takes its words — and its interface language — with it, and an updated one brings its
 *  new words (`registerMessages` only adds, and what was there wins: they stayed until a restart, inventory 6a code-only).
 *  The interface on a language that left falls back to English. */
export function setPluginMessages(list) {
  const d = { en, uk };
  for (const m of list || []) if (m?.lang && m.obj && typeof m.obj === "object") d[m.lang] = { ...m.obj, ...(d[m.lang] || {}) };
  dicts.set(d);
  packsLoaded = true;
  if (!d[get(lang)]) lang.set("en");
}
let packsLoaded = false;   // the plugins' packs came once: a language set after that must be one of the dictionaries

/** Available language codes (built-in + any plugin-contributed). */
export const languages = derived(dicts, ($d) => Object.keys($d));

// Localized human name for a culture/language code (e.g. "ru" → "російська"/"Russian"). Falls back to the code.
export function langName(code) {
  try { const n = new Intl.DisplayNames([get(lang) || "en"], { type: "language" }).of(code); return n && n !== code ? n : code; } catch { return code; }
}

// Persisted via prefs.js (server-side, port-independent); main.js re-applies the server value before mount.
export const lang = writable(getPref("lang", "en"));
lang.subscribe((c) => setPref("lang", c));
// main.js sets the saved language once the prefs come — maybe after the packs did: a plugin's language that left by then
// (disabled, removed) falls back to English here too, or the window showed raw keys (the GUI review of the fixes)
lang.subscribe((c) => { if (packsLoaded && !get(dicts)[c]) queueMicrotask(() => lang.set("en")); });

// $t("key", {n: 3}) — reactive: re-runs when the language OR the dictionaries change.
export const t = derived([lang, dicts], ([$lang, $dicts]) => {
  const d = $dicts[$lang] || $dicts.en || {};   // a plugin's language before its pack came: English, not raw keys
  return (key, vars) => {
    return fill(d[key] ?? key, vars);                    // the values as they are (DEF-180)
  };
});

// $fmtNum(1234) → "1,234" / "1 234" in the interface language — a store, so a template re-renders on a language switch
// (a plain helper calling $t hides that dependency from Svelte).
export const fmtNum = derived(t, ($t) => (n) => Number(n || 0).toLocaleString($t("num.locale")));

export function toggleLang() { lang.update((c) => (c === "en" ? "uk" : "en")); }
