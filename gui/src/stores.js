import { writable } from "svelte/store";

export const view = writable("browse");   // 'browse' | 'editor' | 'inspector' | 'video' | 'settings' | a plugin tool-page id
export const games = writable([]);
export const gameCount = writable(null);
export const searching = writable(false);
export const demo = writable(false);      // true when no server (browser preview)
export const selected = writable(null);   // { appid, name, path } — chosen game (browse/report)
export const editorCtx = writable(null);  // { appid, name, analysis } — context passed into the editor
export const analysisBump = writable(0);  // bumped by "Refresh all" → forces the report + list to re-analyze
export const enriching = writable(false); // true while the sidebar is (re)checking which games have Ukrainian
export const inspectCurrent = writable(null); // { total, system, sample[], back? } stashed by the editor or the game page (back: "browse") for the Inspector page's "① what we have now" and its Back
export const projects = writable([]);     // [{ appid, name, total, translated, percent, updated }] — games in progress (/api/projects)
export const gameInfo = writable({});     // key (appid|path) → { uk, known, encrypted, backend, ver, installed } — library enrichment
/** The library's install mark of a game (`gameInfo[key].installed`: the row's mark, Home's card), after the game page or
 *  the editor read or changed the install — it was set only by the library's check (start, Refresh all), so an install or
 *  a removal kept the old state until then (DEF-177). Only a game the check already saw: it fills the rest. */
export function setInstalledMark(key, installed) {
  const k = String(key), v = !!installed;
  gameInfo.update((m) => (m[k] && m[k].installed !== v ? { ...m, [k]: { ...m[k], installed: v } } : m));
}

// Background jobs shown in the top bar from any page: id → { label, done, total }. Leaving a page doesn't stop a job.
export const jobs = writable({});
export function jobSet(id, job) { jobs.update((m) => ({ ...m, [id]: { ...(m[id] || {}), ...job } })); }
export function jobEnd(id) { jobs.update((m) => { const n = { ...m }; delete n[id]; return n; }); }
// The library's game states — each game has exactly one (Sidebar `stateOf`): in progress · can be translated · has
// Ukrainian · needs a key · not supported. The filter = the states shown (Steam-style checkboxes) — shared: the library
// home's "Show all" sets it to "can be translated". Persisted by Sidebar (`lf.libFilter`, a JSON array).
export const LIB_STATES = ["work", "can", "ua", "key", "unsupported"];
export const libFilter = writable([...LIB_STATES]);
// Game workspace tab (overview | text | translation | install) — the editor's "Install" jumps to the install tab.
export const gameTab = writable("overview");
// A game to open straight in the editor once its game page has analyzed it (the editor rail switches games this way:
// the editor needs the analysis, and only the game page makes one). Cleared by the game page when it opens.
export const autoEditor = writable(null);
// Settings section (general | translation | plugins | about) — other screens can open a section directly.
export const settingsTab = writable("general");
// The first-run introduction (roadmap F2, Welcome.svelte): App opens it for a new user; Settings → About shows it again.
export const welcomeOpen = writable(false);
// What /api/update said (roadmap F3): App asks at start (once a day, lf.updateCheck), Settings → About on demand; the
// Header shows a dot on Settings while a newer version is out or one is waiting for a restart.
export const updateInfo = writable(null);
// The media project (a video's subtitles) open on the Video page; the editor goes back to it.
export const mediaSel = writable(null);
// "Analyze again" from the library's context menu: { key: appid|path, n } — the game page re-analyzes when that game is
// the one open (the library re-checks its row itself).
export const refreshGame = writable(null);

/** The library home: the games section with no game open (the logo, or the top-bar Games pressed again). */
export function goHome() { selected.set(null); view.set("browse"); }
