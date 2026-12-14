// User UI preferences — interface language, theme, favorite games, filters, editor choices — stored HERE,
// server-side, in prefs.json. They used to live only in the page's localStorage, which is keyed by ORIGIN, and
// the origin includes the server port: when the port changes (Windows can reserve 8731 — see port.mjs), every
// preference would silently reset. A file next to the app has no such dependency.
//
// prefs.json sits outside projects/ on purpose: "Clear ALL data" deletes projects/, and that should not reset
// the user's language or favorites. Values are kept as the same strings the page used in localStorage.
import fs from "node:fs";
import path from "node:path";
import { ROOT, writeFileAtomic } from "./util.mjs";
import { readLocalStorage } from "./leveldb.mjs";

export const PREFS_FILE = path.join(ROOT, "prefs.json");
const KEY_RE = /^(lang|lf\.[A-Za-z0-9._-]{1,64})$/;
const MAX_VALUE = 64 * 1024;
const MAX_KEYS = 100;

// What the page writes when the user has chosen nothing (keep in sync with gui/src: i18n.js, theme.js,
// Sidebar.svelte, Editor.svelte). Used only to tell a real choice from a default during the one-time import.
export const PREF_DEFAULTS = {
  lang: "en", "lf.theme": "dark", "lf.engineFilter": "all", "lf.favorites": "[]", "lf.edSettings": "0", "lf.trEngine": "google",
};

/** → { exists, prefs }. Soft: a missing or corrupt file reads as "no prefs yet". */
export function readPrefs(file = PREFS_FILE) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (j && typeof j === "object" && !Array.isArray(j)) return { exists: true, prefs: j };
  } catch { /* missing / corrupt */ }
  return { exists: false, prefs: {} };
}

/** Merge `patch` ({ key: string | null }) into the stored prefs; null removes a key. Throws on bad input. */
export function writePrefs(patch, file = PREFS_FILE) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("prefs: expected an object");
  const prefs = { ...readPrefs(file).prefs };
  for (const [k, v] of Object.entries(patch)) {
    if (!KEY_RE.test(k)) throw new Error("prefs: invalid key " + JSON.stringify(k).slice(0, 80));
    if (v === null) { delete prefs[k]; continue; }
    if (typeof v !== "string") throw new Error("prefs: value of " + k + " must be a string");
    if (v.length > MAX_VALUE) throw new Error("prefs: value of " + k + " is too large");
    prefs[k] = v;
  }
  if (Object.keys(prefs).length > MAX_KEYS) throw new Error("prefs: too many keys");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(prefs, null, 2));
  return prefs;
}

// The app's OWN browser profiles — never the user's personal browser:
//  • the native window (Tauri → WebView2) keeps its profile under %LOCALAPPDATA%\<identifier>
//    (identifier = gui/src-tauri/tauri.conf.json; a test keeps the two in sync),
//  • the Edge/Chrome fallback window uses the dedicated `.browser-data` profile next to the app.
export const TAURI_IDENTIFIER = "ua.locaforge.app";
export function profileDirs() {
  const dirs = [path.join(ROOT, ".browser-data", "Default", "Local Storage", "leveldb")];
  if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, TAURI_IDENTIFIER, "EBWebView", "Default", "Local Storage", "leveldb"));
  return dirs;
}

const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/;

/**
 * One-time migration: recover the prefs the page saved in localStorage under EARLIER origins (other ports),
 * by reading the app's own browser profiles. Every loopback origin is a candidate; the one where the user
 * actually changed the most from the defaults wins (ties → the most recently written), and keys it lacks are
 * filled from the others. Returns { prefs, from } or null when nothing was found.
 */
export function importFromProfiles(dirs = profileDirs()) {
  const origins = new Map();                                   // "dir|origin" → { origin, values, seq, mtime }
  for (const dir of dirs) {
    const { entries, mtime } = readLocalStorage(dir);
    for (const e of entries) {
      if (!LOOPBACK_ORIGIN.test(e.origin) || !KEY_RE.test(e.key) || e.value.length > MAX_VALUE) continue;
      const id = dir + "|" + e.origin;
      const o = origins.get(id) || { origin: e.origin, values: {}, seq: 0, mtime };
      o.values[e.key] = e.value;
      o.seq = Math.max(o.seq, e.seq);
      origins.set(id, o);
    }
  }
  if (!origins.size) return null;
  const choices = (o) => Object.entries(o.values).filter(([k, v]) => k in PREF_DEFAULTS && v !== PREF_DEFAULTS[k]).length;
  const ranked = [...origins.values()].sort((a, b) => choices(b) - choices(a) || b.mtime - a.mtime || b.seq - a.seq);
  const prefs = {};
  for (const o of [...ranked].reverse()) Object.assign(prefs, o.values);   // best origin applied last → wins
  return { prefs, from: ranked[0].origin };
}
