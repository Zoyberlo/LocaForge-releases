// Installing a game's translation (docs/PLAN-GAME-PAGE-2026-12.md step 2). The work page's «Гра» tab (`GamePane.svelte`)
// installs with the choices on it; the game page reinstalls with the choices KEPT for the game (game.json `install` —
// `/api/install-prefs`, read back as `/api/progress` `installPrefs`), so a game update that broke an installed
// translation is put right with one click (the author's call, 2026-12-12). One flow for both, so they word an install,
// its warnings and a removal the same way. A job is the game's (`lib/gamejobs.js`): it shows and ends on either page.
import { get } from "svelte/store";
import { t, langName } from "./i18n.js";
import { getJson, postJson } from "./api.js";
import { runInstall, runUninstall, changedText, fetchGodotSlots, isNewLanguage } from "./gameActions.js";
import { removalMessage } from "./removal.js";
import { begin, finished, forGame, shown } from "./gamejobs.js";
import { toast, notifyError, confirmDialog } from "./notify.js";
import { askPython } from "./python.js";

const tr = (k, v) => get(t)(k, v);
const fmt = (n) => Number(n || 0).toLocaleString(tr("num.locale"));

/** The installer a game takes: unreal / godot / described (a plugin's description) / unity. */
export const kindOf = (a) => (a?.engine?.name === "Unreal" ? "unreal" : a?.engine?.name === "Godot" ? "godot" : a?.described ? "described" : "unity");
export const slotNameOf = (d, c) => `${langName(d?.languages?.[c] || c)} (${c})`;

// ── the words ──
export const slWhy = (reason) => tr(`gp.sep.no.${reason}`);
/** A refusal from the server ("separate-locale: <reason>") in the interface language; anything else as it is. */
export const sepError = (msg) => { const m = /^separate-locale: ([a-z0-9-]+)$/.exec(String(msg || "")); return m ? tr("gp.sep.refused", { why: slWhy(m[1]) }) : msg; };
/** An install / removal refused because another install of the game still runs (409 `install-running`). */
export const instError = (e) => (e?.code === "install-running" ? tr("gp.inst.running") : sepError(e?.message));
/** An install JOB's failure: the game holding the files it writes (`in-use`, DEF-176), its own files of the language we
 *  would add (`has-language`), its bitmap fonts that couldn't be read (`fonts-failed`), else the reason. */
export const jobFail = (s) => (s?.code === "in-use" ? tr("ed.installInUse") : s?.code === "has-language" ? tr("gp.inst.hasLanguage") : s?.code === "fonts-failed" ? tr("gp.inst.fontsFailed", { error: s.error }) : /^own-font-(lost|gone)$/.test(s?.code || "") ? tr(`gp.inst.${s.code}`) : sepError(s?.error));
// A Unity game that ships its own MonoMod (Haste): what the install did with Doorstop's DLL search path override
// (tools/install_runtime.py → the record's `meta.doorstop`, `/api/install-status` `info.doorstop`; DEF-12). "written" =
// ours points BepInEx at its own libraries first; "game-has" = the BepInEx already in the game does that itself;
// "not-ours" = another mod's BepInEx without it, left alone (a warning); "kept" / "no-key" = no place for it (a warning).
const MONO_KEY = { written: "gp.inst.ownMonoMod", "game-has": "gp.inst.ownMonoModHas", "not-ours": "gp.inst.ownMonoModNotOurs" };
export const monoKey = (state) => (!state ? "gp.inst.ownMonoMod" : MONO_KEY[state] || "gp.inst.ownMonoModNotSet");
export const monoBad = (state) => !!state && state !== "written" && state !== "game-has";
/** The install's own result: a warning at once when the override couldn't be written (null when nothing to say). */
export const monoWarn = (r) => (monoBad(r?.doorstopOverride?.override) ? tr(monoKey(r.doorstopOverride.override)) : null);
/** The player's own XUnity config was set to another language: the install set ours in its copy (inventory 20 #2). */
export function sayXunity(appid, nm, r) {
  const set = Object.entries(r?.xunityLanguage?.set || {});               // only the keys it changed
  if (set.length) toast(forGame(appid, nm, tr("gp.inst.xunityLang", { keys: set.map(([k, v]) => `${k}=${v}`).join(", "), restore: tr("gp.inst.restore") })), "info", 15000);
}

// ── the checks before the translation goes into the game (roadmap B3, stage E): warn, never block ──
export async function qaSummary(appid) {
  try { return await getJson(`/api/qa/summary?appid=${encodeURIComponent(appid)}&locale=uk`); } catch { return null; }
}
/** Broken placeholders / tags (`key` = the confirm's words), then edited textures over pictures the update changed. */
export async function checksOk(appid, key) {
  const sum = await qaSummary(appid);
  if (sum?.errorLines && !(await confirmDialog(tr(key, { n: sum.errorLines })))) return false;
  let n = 0;
  try { n = ((await getJson(`/api/textures?appid=${encodeURIComponent(appid)}`)).items || []).filter((x) => x.edited && x.changed).length; }
  catch { /* no textures */ }
  return !n || confirmDialog(tr("gp.tex.changedConfirm", { n }));
}

// ── the kept choices ──
/** Keep a game's install choices (a key left out stays; null clears it). Quiet: a failed save keeps the page's choice. */
export function keepChoices(appid, patch) { return postJson("/api/install-prefs", { appid, ...patch }).catch(() => null); }
/** The separate locale's answer for this PC's game, or for a player package (`forPackage`: the package brings its own
 *  BepInEx 5, so this PC's other-mod BepInEx 6 doesn't count — DEF-13). null = not a Unity game / no answer. */
export function askSeparateLocale(appid, a, forPackage = false) {
  return postJson("/api/separate-locale", { appid, analysis: a, target: "uk", ...(forPackage ? { forPackage: true } : {}) })
    .then((r) => (r.supported ? r : null), () => null);
}
/** What the next install (or, with `forPackage`, the player package) uses when no one picks anew: the kept choices,
 *  else what the «Гра» tab would preselect — the installed slot, the fonts scan's defaults, the separate locale as
 *  installed or packaged before. The separate locale only where this game can have it (as the tab's tick). */
export async function keptChoices({ appid, analysis: a, prog, installInfo, forPackage = false }) {
  const kind = kindOf(a), kept = prog?.installPrefs || {};
  let slot = kept.slot || installInfo?.slot || null, slotGuessed = false;
  if (!slot) {
    // a guess: the first slot the tab would offer. Godot's install record keeps no slot, so an install made before the
    // choices were kept (2026-12-12) may sit in another one — `slotGuessed` lets the one-click reinstall ask instead
    if (kind === "godot") { const s = await fetchGodotSlots(a.godot).catch(() => []); slot = s[0] || ""; slotGuessed = s.length > 1; }
    else if (kind === "described") { slot = a.described?.slots?.[0] || ""; slotGuessed = (a.described?.slots?.length || 0) > 1 && !isNewLanguage(a.described, slot); }   // a new language takes no one's place: no guess
    else slot = "uk";
  }
  let fonts = kept.fonts;
  if (!Array.isArray(fonts)) {
    fonts = kind === "described" ? null : [];              // null = the installer's own choice: every bitmap font it can complete
    if (kind !== "described") {
      try { fonts = (await getJson(`/api/fonts?appid=${encodeURIComponent(appid)}&engine=${encodeURIComponent(a?.engine?.name || "")}`)).fonts?.defaults || []; }
      catch { /* no scan */ }
    }
  }
  let separateLocale = false, il2cpp = false;
  if (kind === "unity") {
    const tick = kept.separateLocale ?? !!(installInfo?.separateLocale || prog?.package?.separateLocale);
    const r = await askSeparateLocale(appid, a, false);
    const p = forPackage && r && !r.eligible ? await askSeparateLocale(appid, a, true) : r;
    const ans = forPackage ? p : r;
    separateLocale = !!ans?.eligible && (tick || !!(r?.required || p?.required));
    il2cpp = !!ans?.il2cpp;                               // the separate locale's plugin is the prebuilt BepInEx 6 one
  }
  return { slot, slotGuessed, fonts, ownFonts: kind === "unreal" ? await fetchOwnFonts(appid) : [], separateLocale, il2cpp };
}
/** The person's own font files standing for the game's (src/fonts/own.mjs): the server puts them into every install and
 *  package by itself; the pages only show them. */
export async function fetchOwnFonts(appid) {
  try { return (await getJson(`/api/fonts/own?appid=${encodeURIComponent(appid)}`)).fonts || []; } catch { return []; }
}
/** Before a package: the own fonts go to other players — may they? (the author's call, 2026-12-23: remind, don't block) */
export async function ownFontsOk(appid) {
  const fonts = await fetchOwnFonts(appid);
  if (!fonts.length) return true;
  return confirmDialog(tr("gp.pkg.ownFonts", { names: [...new Set(fonts.map((f) => f.name))].join(", ") }));
}

// ── install / remove ──
/** What the busy line says while a translation goes in, by the game's kind: BepInEx is Unity's only (DEF-283). */
export const installingKey = (a) => ({ unreal: "ed.installingUE", godot: "ed.installingGodot", described: "ed.installingSlot" })[kindOf(a)] || "ed.installing";
/** Install the translation (or `pseudo`, the pseudo-translation — roadmap B7). The caller asked its confirms already.
 *  Python on the way → asked, then the same install again. → true when the job ended well. */
export async function installGame({ appid, name, analysis: a, slot, fonts = [], separateLocale = false, pseudo = false }) {
  const kind = kindOf(a), unreal = kind === "unreal", godot = kind === "godot", described = kind === "described";
  if (godot && !slot) { notifyError(tr("ed.godotNoSlots")); return false; }
  appid = String(appid);
  const job = begin({ kind: "install", appid, name, key: pseudo ? "gp.pseudo.running" : installingKey(a), label: pseudo ? "gp.job.pseudo" : "gp.job.install" });
  let again = false, ok = false;
  try {
    const s = await runInstall(pseudo
      ? { appid, analysis: a, target: "uk", unreal, godot, slot, pseudo: true, separateLocale, onPct: (p, x) => job.tick(x), signal: job.signal }
      : { appid, analysis: a, target: "uk", unreal, godot, described, slot, fonts, separateLocale, onPct: (p, x) => job.tick(x), signal: job.signal });
    if (s.needPython) { job.end(); again = await askPython(); }
    else if (s.needKey) notifyError(forGame(appid, name, tr("ed.needKey")));
    else if (s.error) notifyError(forGame(appid, name, jobFail(s)));
    else {
      ok = true;
      const r = s.result || {}, say = (msg, ms) => toast(forGame(appid, name, msg), "success", ms);
      const warns = [...(r.errors || []), ...(monoWarn(r) ? [monoWarn(r)] : [])];
      if (pseudo) {
        say(tr("gp.pseudo.done", { n: fmt(r.count ?? r.translations ?? 0) }), 8000);
        if (warns.length) notifyError(forGame(appid, name, "⚠ " + warns.join("\n")));
      }
      else if (unreal) say(tr("ed.installedUE", { n: r.count ?? 0, c: r.targetCulture || slot }));
      else if (godot) say(tr("ed.installedGodot", { n: r.count ?? 0, c: `${langName(r.slot || slot)} (${r.slot || slot})` }));
      else if (described) say(tr(isNewLanguage(a.described, r.slot || slot) ? "ed.installedNew" : "ed.installedSlot", { n: fmt(r.count ?? 0), c: slotNameOf(a.described, r.slot || slot) }) + (r.fonts ? ` ${tr("gp.inst.fontsAdded", { n: r.fonts })}` : ""), 7000);
      else if (warns.length) {                                        // installed, with something the user must know
        const head = r.separateLocale ? tr("gp.sep.done", { lines: fmt(r.separateLocale.lines) }) : tr("ed.installed", { n: r.translations ?? 0 });
        notifyError(forGame(appid, name, head + "\n\n⚠ " + warns.join("\n")));
      }
      else if (r.separateLocale) say(tr("gp.sep.done", { lines: fmt(r.separateLocale.lines) }), 9000);
      else say(tr("ed.installed", { n: r.translations ?? 0 }));
      if (pseudo || kind === "unity") sayXunity(appid, name, r);
    }
  } catch (e) { if (e?.name !== "AbortError") notifyError(forGame(appid, name, instError(e))); }
  finally { job.end(); }
  if (again) return shown(appid) ? installGame({ appid, name, analysis: a, slot, fonts, separateLocale, pseudo }) : false;
  finished("install", appid, null);
  return ok;
}
/** «Restore the original», after its confirm. What it says comes from the route's answer (`lib/removal.js`). The page
 *  showing the game re-reads its install state (`finished` → `ended`). */
export async function removeGame({ appid, analysis: a }) {
  const kind = kindOf(a);
  const ask = kind === "unreal" ? "ed.restoreConfirmUE" : kind === "godot" ? "ed.restoreConfirmGodot" : kind === "described" ? "ed.restoreConfirmSlot" : "ed.restoreConfirm";
  if (!(await confirmDialog(tr(ask)))) return false;
  try {
    const r = await runUninstall({ appid, analysis: a, unreal: kind === "unreal" });
    // nothing there to remove, a missing backup — said, not "removed" (inventory 6a #8); what the game changed since the
    // install (an update) stays: said, not "as they were" (DEF-44)
    const m = removalMessage(r, kind, changedText(r, a));
    if (m.type === "error") notifyError(tr(m.key, m.vars));
    else toast(tr(m.key, m.vars), m.type, m.type === "success" ? 4000 : 9000);
  }
  catch (e) { notifyError(e.code === "in-use" ? tr("ed.restoreInUse") : instError(e)); }   // the game running (DEF-39)
  finished("remove", String(appid), null);
  return true;
}
