// The person's own font files (2026-12-23, the author: «навчи програму ставити власні файли теж»): a .ttf / .otf put in
// the place of one of the game's fonts. Kept in the project (projects/<appid>/own-fonts/: own.json + the files, named by
// their content), so every install and package takes them until the person takes them off — an engine that replaces fonts
// says so (`ownFonts: true` on its installer; Unreal, src/unreal/fonts.mjs). An own font goes before the free donor
// (./donors.mjs) and doesn't ask whether the game's font lacks letters: the person chose it for its look.
// Not part of the project's copies (they are JSON) — decisions.md → "A person's own font file".
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "../translate/store.mjs";
import { writeFileAtomic } from "../server/util.mjs";
import { fontCoverage, fontText, isFont } from "./sfnt.mjs";

export const MAX_FONT = 32 * 1024 * 1024;          // a full CJK font is ~20 MB
const FONT_ID = /^[0-9a-f]{40}$/;
const dirOf = (appid) => path.join(store.paths(appid).dir, "own-fonts");
const listFile = (appid) => path.join(dirOf(appid), "own.json");
const keyOf = (p) => String(p ?? "").toLowerCase();
const fail = (code, message) => Object.assign(new Error(message), { code });

/** The own fonts of a game: [{ path (the game's font they stand for), id, ext, name (the file's), family, style, weight,
 *  italic, cyrillic, missingUk, size, at }] in the paths' order; none → []. */
export function ownFonts(appid) {
  try {
    const list = JSON.parse(fs.readFileSync(listFile(appid), "utf8")).fonts;
    return (Array.isArray(list) ? list : []).filter((f) => f && typeof f.path === "string" && FONT_ID.test(f.id) && /^(ttf|otf)$/.test(f.ext));
  } catch { return []; }
}
const save = (appid, fonts) => {
  fs.mkdirSync(dirOf(appid), { recursive: true });
  writeFileAtomic(listFile(appid), JSON.stringify({ version: 1, fonts: fonts.sort((a, b) => a.path.localeCompare(b.path)) }, null, 1));
};

/** The file of an own font by its id, or null. */
export function ownFontFile(appid, id) {
  const f = ownFonts(appid).find((x) => x.id === id);
  const file = f && path.join(dirOf(appid), `${f.id}.${f.ext}`);
  return file && fs.existsSync(file) ? file : null;
}
/** An own font's bytes, checked against its id: a file lost or changed on disk is an error with its name, never a game
 *  quietly left with its old font. */
export function ownFontBytes(appid, f) {
  let b = null;
  try { b = fs.readFileSync(path.join(dirOf(appid), `${f.id}.${f.ext}`)); } catch { /* said below */ }
  if (!b || crypto.createHash("sha1").update(b).digest("hex") !== f.id) throw fail("own-font-lost", `your font file is missing or damaged: ${f.name} — choose it again`);
  return b;
}

/** Put `bytes` (a file called `name`) in the place of the game's font at `gamePath` → its row. Throws with a `code`:
 *  not-a-font, collection (a .ttc holds several fonts: which one?), too-big. */
export function setOwnFont(appid, gamePath, name, bytes) {
  if (!bytes?.length || !isFont(bytes)) throw fail("not-a-font", "not a font file: a .ttf or an .otf is needed");
  if (bytes.length > MAX_FONT) throw fail("too-big", `the font file is over ${MAX_FONT / 1024 / 1024} MB`);
  if (bytes.toString("latin1", 0, 4) === "ttcf") throw fail("collection", "a font collection (.ttc) holds several fonts: save the one you need as a .ttf");
  const c = fontCoverage(bytes);
  if (!c) throw fail("not-a-font", "this font file can't be read");
  const id = crypto.createHash("sha1").update(bytes).digest("hex"), ext = bytes.toString("latin1", 0, 4) === "OTTO" ? "otf" : "ttf";
  const file = path.join(dirOf(appid), `${id}.${ext}`);
  fs.mkdirSync(dirOf(appid), { recursive: true });
  if (!fs.existsSync(file)) writeFileAtomic(file, bytes);
  const row = { path: String(gamePath), id, ext, name: path.basename(String(name || "").replace(/\\/g, "/")).slice(0, 120) || `font.${ext}`, family: c.family, style: c.style,
    weight: c.weight, italic: c.italic, cyrillic: c.cyrillic, missingUk: c.missingUk, size: bytes.length, at: Date.now() };
  save(appid, [...ownFonts(appid).filter((f) => keyOf(f.path) !== keyOf(gamePath)), row]);
  prune(appid);
  return row;
}
/** Take the own font off the game's font at `gamePath` → was there one? */
export function removeOwnFont(appid, gamePath) {
  const all = ownFonts(appid), left = all.filter((f) => keyOf(f.path) !== keyOf(gamePath));
  if (left.length === all.length) return false;
  save(appid, left);
  prune(appid);
  return true;
}
/** The files no game font uses any more go (one file may stand for several of the game's fonts). */
function prune(appid) {
  const used = new Set(ownFonts(appid).map((f) => `${f.id}.${f.ext}`));
  try { for (const n of fs.readdirSync(dirOf(appid))) if (/^[0-9a-f]{40}\.(ttf|otf)$/.test(n) && !used.has(n)) fs.rmSync(path.join(dirOf(appid), n), { force: true }); } catch { /* none */ }
}

/** What the font file itself says of its rights, for a package that carries it: its copyright, licence and the licence's
 *  address (name ids 0, 13, 14) → a text, or null when the file says nothing. */
export function fontRights(bytes, name) {
  const [copyright, license, url] = [0, 13, 14].map((id) => (fontText(bytes, id) || "").trim());
  if (!copyright && !license && !url) return null;
  return [name, "", copyright, license, url].filter((x, i) => x || i === 1).join("\r\n") + "\r\n";
}
