// The game's own font files, kept on this PC for the Fonts tab's live preview (2026-12-12, the author: «редактор
// шрифтів якийсь …, щоб і аішка могла ним користуватись»). Each engine's font scan (Unreal `.ufont`, Godot `.fontdata`,
// Unity Font assets) hands the bytes of a font it read to `keepFont`, which writes them once under
// `_fontcache/game/<appid>/<id>.font` (id = 16 hex of the bytes' SHA-1) and gives the id to the scan's row; the page
// draws its sample text in that font through `/api/fonts/file`. They are the GAME's files: never in a package, a copy
// of the project, the public code or anything published (`_fontcache/` is gitignored, and the build copies only the app's own folders) —
// decisions.md → "The Fonts tab".
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "../root.mjs";
import { fontCoverage, missingChars } from "./sfnt.mjs";
import { parseFnt } from "./bmfont.mjs";

export const FONT_ID = /^[0-9a-f]{16}$/;
const safe = (appid) => String(appid ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "_") || "_";
/** Where a game's font files are kept (`LOCAFORGE_FONTCACHE` = another root, for tests). */
export function gameFontsDir(appid) {
  return path.join(process.env.LOCAFORGE_FONTCACHE || path.join(ROOT, "_fontcache"), "game", safe(appid));
}
/** Keep one font's bytes → its id (written once; a write that fails leaves no id: the row then has no preview). */
export function keepFont(appid, bytes) {
  if (!bytes?.length) return null;
  const id = crypto.createHash("sha1").update(bytes).digest("hex").slice(0, 16);
  const dir = gameFontsDir(appid), file = path.join(dir, id + ".font");
  try {
    if (!fs.existsSync(file)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + ".tmp", bytes); fs.renameSync(file + ".tmp", file); }
    return id;
  } catch { return null; }
}
/** A kept font's file, or null (an id that isn't one, a file that isn't there). */
export function fontFile(appid, id) {
  if (!FONT_ID.test(String(id || ""))) return null;
  const f = path.join(gameFontsDir(appid), id + ".font");
  return fs.existsSync(f) ? f : null;
}

/** The characters of `text` a kept font lacks: a font file's (sfnt.mjs), or a bitmap font's `.fnt` (bmfont.mjs). */
function lacking(bytes, text) {
  if (bytes.toString("latin1", 0, 5) !== "info ") return missingChars(bytes, text);
  const { chars } = parseFnt(bytes.toString("utf8"));
  return [...new Set(text)].filter((ch) => !chars.has(ch.codePointAt(0)));
}

const verdictOf = (c) => (!c.missingUk.length ? "ok" : c.cyrillic ? "missing" : "none");
/** A Unity game's fonts (`tools/fonts_unity.py`: every Font asset with its file) → rows as the other engines' scans
 *  give them: { path (the asset's name), id, family, style, weight, italic, cyrillic, missingUk, apostrophe, verdict, size }.
 *  `run` = runPyScript (tests pass a stand-in). */
export async function scanUnityFonts(appid, dataDir, { onP, run } = {}) {
  const dir = gameFontsDir(appid);
  fs.mkdirSync(dir, { recursive: true });
  const r = await run("fonts_unity.py", ["scan", dataDir, dir], (d, t) => onP?.(d, t || 1));
  if (!r || r.error) throw new Error(r?.error || "the font scan gave no answer");
  const rows = [];
  for (const f of r.fonts || []) {
    let bytes = null;
    try { bytes = fs.readFileSync(path.join(dir, path.basename(String(f.file || "")))); } catch { /* gone */ }
    const c = bytes && fontCoverage(bytes);
    const id = FONT_ID.test(String(f.sha1 || "")) ? f.sha1 : null;
    rows.push({ path: String(f.name || f.file || ""), ...(id && bytes ? { id } : {}), size: f.size || bytes?.length || 0,
      ...(c ? { ...c, verdict: verdictOf(c) } : { verdict: "unreadable" }) });
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

/** Which characters of the translation each kept font lacks (the Fonts tab and `locaforge fonts`): `rows` = a scan's
 *  rows, `texts` = the translation's lines. → { chars (the distinct characters the texts use, no spaces), lines,
 *  fonts: [{ path, family, style, verdict, id?, lacks: [{ ch, lines }] (most-used first), lines (the lines with one) }] }.
 *  A row without a kept file (a scan from before, an unreadable font) answers `lacks: null` — not checked, not "none".
 *  `fileOf(row)` = where a row's file is, for fonts kept elsewhere (the person's own, ./own.mjs). */
export function fontLetters(appid, rows, texts, fileOf = (r) => (r.id ? fontFile(appid, r.id) : null)) {
  const list = (texts || []).map((t) => String(t || "")).filter(Boolean);
  const all = [...new Set(list.join(""))].filter((ch) => !/[\s\p{Cc}\p{Cf}]/u.test(ch)).join("");
  const fonts = (rows || []).map((r) => {
    const base = { path: r.path, family: r.family || "", style: r.style || "", verdict: r.verdict, ...(r.id ? { id: r.id } : {}) };
    const f = fileOf(r);
    let bytes = null;
    try { bytes = f ? fs.readFileSync(f) : null; } catch { /* gone */ }
    if (!bytes) return { ...base, lacks: null };
    const miss = new Set(lacking(bytes, all));
    if (!miss.size) return { ...base, lacks: [], lines: 0 };
    const count = new Map([...miss].map((ch) => [ch, 0]));
    let lines = 0;
    for (const t of list) {
      let hit = false;
      for (const ch of new Set(t)) if (count.has(ch)) { count.set(ch, count.get(ch) + 1); hit = true; }
      if (hit) lines++;
    }
    return { ...base, lacks: [...count].map(([ch, n]) => ({ ch, lines: n })).sort((a, b) => b.lines - a.lines), lines };
  });
  return { chars: all.length, lines: list.length, fonts };
}
