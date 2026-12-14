// Look up EXISTING Ukrainian localizations for a Steam appid from the community-curated
// configs/known-localizations.json. LocaForge surfaces these so a user can grab a ready-made translation
// (and support its authors) instead of machine-translating something that's already done — we only LINK OUT,
// never re-host. Soft read (missing/corrupt file → []); cached with an mtime check so PR edits are picked up.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./root.mjs";

const FILE = path.join(ROOT, "configs", "known-localizations.json");
let cache = null;
let cacheMtime = 0;

/** The file's text → { appid: [records] }: a BOM (Notepad writes one) is dropped, anything but a plain object is {} — a
 *  file of `null` made every lookup throw, a BOM left the feature dead without a word (inventory 19 #2). */
export function parseKnown(text) {
  let v;
  try { v = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch { return {}; }
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

function load() {
  let mtime;
  try { mtime = fs.statSync(FILE).mtimeMs; } catch { return {}; }
  if (cache && mtime === cacheMtime) return cache;
  let text = "";
  try { text = fs.readFileSync(FILE, "utf8"); } catch { /* soft */ }
  cache = parseKnown(text); cacheMtime = mtime;
  return cache;
}

/** Known Ukrainian localizations for a Steam appid → array of records (or [] if none). */
export function getKnownLocalization(appid) {
  if (appid == null) return [];
  const all = load(), key = String(appid);
  const rec = Object.hasOwn(all, key) ? all[key] : null;
  return Array.isArray(rec) ? rec : [];
}
