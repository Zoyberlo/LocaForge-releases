// Game-action network flows shared by GamePage.svelte and Editor.svelte (install / uninstall / diagnose /
// reset / install-status / Unreal slot options). These were copy-pasted in both big components and drifted;
// keeping the sequences here means one place to fix. Each helper does only the network work and returns the
// result — the caller owns its own busy/notify/UI state (which differs between the two components).
import { postJson, pollJob } from "./api.js";
import { isRussian } from "@core/translate/russian.mjs";

const q = (s) => encodeURIComponent(s ?? "");
// A translation never goes in Russian's place (@core/translate/russian.mjs) — the server refuses it too.

/** Install status: BepInEx (Unity), the LocaForge _P.pak (Unreal), the saved backup (Godot), or the install record of a
 *  game a plugin describes (`described` + its `engine` and `root`). → { installed, info? } (`info` = what the installer
 *  says about it: a described game's { slot, lines, check }). Never throws. */
export async function fetchInstallStatus({ appid, unreal, godot, described, engine, root, paksDir, dataDir }) {
  const query = described ? `engine=${q(engine)}&root=${q(root)}` : godot ? "pck=1" : unreal ? `paks=${q(paksDir)}` : `data=${q(dataDir)}`;
  try { const s = await (await fetch(`/api/install-status?appid=${q(appid)}&${query}`)).json(); return { installed: !!s.installed, info: s.info || null }; }
  catch { return { installed: false, info: null }; }
}
export async function fetchInstalled(o) { return (await fetchInstallStatus(o)).installed; }

/** Is `code` the language a described game's translation ADDS (its description's `newLanguage`), not one it replaces? */
export const isNewLanguage = (described, code) => !!code && described?.newLanguage?.code === code;
/** A described game's slot choices: a language of its own when the game can take one (first), then the game's language
 *  codes, over which the translation goes (`languages` = code → ISO). */
export function describedSlotOptions(described, t, langName) {
  return (described?.slots || []).filter((c) => !isRussian(c, described.languages?.[c]))
    .map((c) => ({ value: c, label: isNewLanguage(described, c) ? t("ed.slotNew") : t("ed.slotOver", { c: `${langName(described.languages?.[c] || c)} (${c})` }) }));
}

/** Unreal install-slot choices: a NEW "uk" culture, or overwrite an existing culture slot. */
/** Unreal's cultures to offer: the detected ones and the project's — an encrypted game's detection reads none, its
 *  extraction with the key knows them all (`/api/progress` `locales`, DEF-57). */
export const unrealSlotLocales = (analysis, prog) => [...new Set([...(analysis?.localization?.locales || []), ...(prog?.locales || [])])];
export function slotOptions(locales, t, langName) {
  return [{ value: "uk", label: t("ed.slotNew") },
    ...((locales || []).filter((c) => !isRussian(c)).map((c) => ({ value: c, label: t("ed.slotOver", { c: `${langName(c)} (${c})` }) })))];
}

/** Godot install-slot choices: only OVERRIDE an existing locale (a new locale needs project.binary registration). */
export function godotSlotOptions(slots, t, langName) {
  return (slots || []).filter((c) => !isRussian(c)).map((c) => ({ value: c, label: t("ed.slotOver", { c: `${langName(c)} (${c})` }) }));
}

/** Fetch the Godot locales whose .translation slot can be overridden. */
export async function fetchGodotSlots(godot) {
  try { const r = await (await fetch(`/api/godot-slots?godot=${q(JSON.stringify(godot))}`)).json(); return r.slots || []; }
  catch { return []; }
}

/** Run the install job (Unity runtime / Unreal pak / Godot or described-game slot override) to completion. Returns the
 *  job status, or the raw response when no job started — {needKey}/{error} (Unreal), {needPython} (Unity, roadmap F1) —
 *  so the caller can surface it. `onPct` receives 0..100 and the job's status (a status with no `total` = the server
 *  has no such job: it restarted — the game page then stops polling). */
export async function runInstall({ appid, analysis, target = "uk", unreal, godot, described, slot = "uk", fonts = [], pseudo = false, separateLocale = false, onPct, signal }) {
  // `pseudo` = the check in the game (roadmap B7): every line's pseudo-translation instead of the translation;
  // `separateLocale` = Unity's separate locale (roadmap U3): the game's own menu gets «Українська» through our plugin
  if (unreal) {
    const resp = await postJson("/api/install-unreal", { appid, analysis, target, slot, fonts, ...(pseudo ? { pseudo } : {}) });
    if (resp.needKey || resp.error) return resp;
    return pollJob(`/api/install-progress?appid=${q(appid)}`, (x) => onPct?.(x.percent || 0, x), { signal });
  }
  const resp = await postJson("/api/install-runtime", { appid, analysis, target, ...(godot || described ? { slot } : {}), ...(pseudo ? { pseudo } : {}),
    ...(described && Array.isArray(fonts) ? { fonts } : {}),          // the bitmap fonts that get letters; not given = the server's own choice
    ...(separateLocale ? { separateLocale: true } : {}) });
  if (resp.needPython || resp.needKey || resp.error) return resp;
  return pollJob(`/api/install-progress?appid=${q(appid)}`, (x) => onPct?.(x.percent || 0, x), { signal });
}

/** Remove the installed mod (Unity runtime files / Unreal _P.pak / Godot slot restore / a described game's install
 *  record — /api/uninstall-runtime dispatches on the analysis' engine). */
export function runUninstall({ appid, analysis, unreal }) {
  return postJson(unreal ? "/api/uninstall-unreal" : "/api/uninstall-runtime", { appid, analysis });
}

/** What a removal left because the game changed it since the install (an update) → "a, b, c, …" or "" (DEF-44). A
 *  recorded install answers the files (`changed: [...]`); Godot's own install `changed: true` = its .pck. */
export function changedText(r, analysis) {
  const ch = Array.isArray(r?.changed) ? r.changed : r?.changed ? [String(analysis?.godot?.pck || ".pck").split(/[\\/]/).pop()] : [];
  return ch.slice(0, 3).join(", ") + (ch.length > 3 ? ", …" : "");
}

/** ⚙ diagnose: write a game extraction config, then wait for the job. */
export async function runDiagnose({ appid, analysis, signal }) {
  await postJson("/api/diagnose", { appid, analysis });
  return pollJob(`/api/diagnose-progress?appid=${q(appid)}`, undefined, { signal });
}

/** Wipe a game's stored data (source + translations + config). */
export function clearGame(appid) { return postJson("/api/clear", { appid }); }
