// The API keys of the cloud translation engines (Gemini, DeepL, Claude, GPT) — the user's own, entered in Settings →
// Translation & AI.
// mt-keys.json sits at the app's root beside prefs.json and, like it, outside projects/ ("Clear all data" keeps it) and
// outside git. A key never goes back to the page whole (`keyInfo` gives its last 4 characters) and is never logged.
// LOCAFORGE_MT_KEYS points the file elsewhere (tests).
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../root.mjs";

export const MT_ENGINES = ["gemini", "deepl", "claude", "openai"];
const file = () => process.env.LOCAFORGE_MT_KEYS || path.join(ROOT, "mt-keys.json");

function read() { return readKeys() || {}; }
// null = there is a file and it doesn't read (half written, locked, edited by hand) — not "no keys"
function readKeys() {
  let text;
  try { text = fs.readFileSync(file(), "utf8"); } catch (e) { return e?.code === "ENOENT" ? {} : null; }
  try { const o = JSON.parse(text.replace(/^\uFEFF/, "")); return o && typeof o === "object" && !Array.isArray(o) ? o : null; }
  catch { return null; }
}

/** The key of `name`, or null. */
export function getKey(name) {
  const v = read()[name];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Store (or, with an empty key, remove) the key of `name`. */
export function setKey(name, key) {
  if (!MT_ENGINES.includes(name)) throw new Error(`unknown engine "${name}"`);
  // a key file that doesn't read is not overwritten with this one key: the other engines' keys were lost (inventory 37)
  const all = readKeys(), k = String(key ?? "").trim();
  if (!all) throw new Error(`the key file ${file()} can't be read — fix or delete it, then set the key again`);
  if (k) all[name] = k; else delete all[name];
  const f = file(), tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try { fs.writeFileSync(tmp, JSON.stringify(all, null, 2), "utf8"); fs.renameSync(tmp, f); }
  finally { fs.rmSync(tmp, { force: true }); }                     // a failed rename left a key in plain text beside it
}

/** What the page may know: { gemini: { set, tail? }, deepl: …, claude: …, openai: … }. */
export function keyInfo() {
  const all = read();
  return Object.fromEntries(MT_ENGINES.map((n) => [n, typeof all[n] === "string" && all[n].trim() ? { set: true, tail: all[n].trim().slice(-4) } : { set: false }]));
}
