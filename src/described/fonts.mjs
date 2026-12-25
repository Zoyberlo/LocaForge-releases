// A described game's bitmap fonts (docs/PLAN-GAME-FORMATS-2026-12.md step 3): the description says which archive of the
// game holds them, and the game takes a loose file from its folder before the archive's. The fonts are read from the
// archive, the Ukrainian letters they lack are added (../fonts/bmfont.mjs), and the results are LOOSE files beside the
// game's own — no file of the game changes, and a removal just takes them away.
//
// desc.fonts = { format: "bmfont", archive: "pathway-base.jar" (a zip), files: ["base/ui/pathwayFont*.fnt", …],
//   atlas?: "base/ui/gameui.atlas" (libGDX: a font's picture is the region named like its file; else the page file beside
//   the .fnt), with?: ["base/ui/gameui.json"] (what must lie beside them, copied as it is) }
import fs from "node:fs";
import path from "node:path";
import { readZip } from "../package/zip.mjs";
import { readPng, writePng } from "../fonts/png.mjs";
import { addLetters, atlasPages, atlasRegion, cutRegion, fntCoverage, parseFnt } from "../fonts/bmfont.mjs";
import { patternRe } from "./patterns.mjs";

const dirOf = (rel) => rel.split("/").slice(0, -1).join("/");
const beside = (rel, name) => [dirOf(rel), name].filter(Boolean).join("/");
const nameOf = (rel) => rel.split("/").pop().replace(/\.fnt$/i, "");
const fail = (e, what) => { throw Object.assign(new Error(`${what}: ${e.message}`, { cause: e }), { code: "fonts-failed" }); };

/** Everything the description names, read from the archive: Map(rel → bytes). */
function readFontFiles(desc, root) {
  const f = desc.fonts, want = [...f.files, ...(f.with || []), ...(f.atlas ? [f.atlas] : [])].map(patternRe);
  const dirs = new Set([...f.files, ...(f.atlas ? [f.atlas] : [])].map(dirOf));   // the pictures lie beside the fonts / the atlas
  const only = (n) => want.some((re) => re.test(n)) || (/\.png$/i.test(n) && dirs.has(dirOf(n)));
  return new Map(readZip(path.join(root, ...f.archive.split("/")), { only }).map((e) => [e.name, e.data]));
}

/**
 * The game's fonts with the letters added → { rows, files }.
 * `rows` = what a fonts scan lists: { path, family, bitmap: true, verdict ("ok" · "missing" = Cyrillic without some
 * Ukrainian letters · "none" = no Cyrillic · "unreadable" + `why`), cyrillic, missingUk, cjk, added, left }.
 * `files` = [{ rel, data }] the loose files, or [] when no font gets a letter. `pick` = only these fonts (paths) get
 * letters — the others still go beside them as they are, the game looks for all of them in one place.
 * `onFont(row, fnt, picture)` = each readable font as it will be, for the preview.
 */
export function bitmapFonts(desc, root, { pick = null, onFont = null } = {}) {
  let src;
  try { src = readFontFiles(desc, root); } catch (e) { fail(e, desc.fonts.archive); }
  const res = desc.fonts.files.map(patternRe), names = [...src.keys()].filter((n) => res.some((re) => re.test(n))).sort();
  if (!names.length) fail(new Error("no font of the description in it"), desc.fonts.archive);
  const atlas = desc.fonts.atlas ? src.get(desc.fonts.atlas)?.toString("utf8") : null;
  if (desc.fonts.atlas && atlas == null) fail(new Error(`no ${desc.fonts.atlas} in it`), desc.fonts.archive);
  const pics = new Map(), changed = new Set(), rows = [], out = new Map();
  const picture = (rel) => {
    if (!pics.has(rel)) { if (!src.has(rel)) throw new Error(`no picture ${rel}`); pics.set(rel, readPng(src.get(rel))); }
    return pics.get(rel);
  };
  const wanted = pick && new Set(pick.map((p) => String(p).toLowerCase()));
  for (const rel of names) {
    const row = { path: rel, family: nameOf(rel), style: "", bitmap: true };
    try {
      const font = parseFnt(src.get(rel).toString("utf8")), cov = fntCoverage(font);
      const region = atlas ? atlasRegion(atlas, nameOf(rel)) : null, page = region ? beside(desc.fonts.atlas, region.page) : beside(rel, font.pages[0] || "");
      const img = picture(page), place = region || { x: 0, y: 0, w: img.width, h: img.height };
      const on = !wanted || wanted.has(rel.toLowerCase());
      const r = on ? addLetters(font, img, place) : { added: [], left: [], text: null };
      if (r.added.length) { out.set(rel, Buffer.from(r.text, "utf8")); changed.add(page); }
      if (!region) out.set(page, out.get(page) || src.get(page));
      Object.assign(row, cov, { verdict: !cov.cyrillic ? "none" : cov.missingUk.length || r.added.length ? "missing" : "ok", added: r.added, left: r.left.filter((ch) => cov.missingUk.includes(ch)) });
      onFont?.(row, r.text ?? src.get(rel).toString("utf8"), img.channels === 4 ? cutRegion(img, place) : null);
    } catch (e) { Object.assign(row, { verdict: "unreadable", why: e.message, added: [], left: [] }); }
    rows.push(row);
  }
  if (!changed.size) return { rows, files: [] };
  for (const rel of names) if (!out.has(rel)) out.set(rel, src.get(rel));
  if (atlas != null) {
    out.set(desc.fonts.atlas, src.get(desc.fonts.atlas));
    for (const p of atlasPages(atlas)) { const rel = beside(desc.fonts.atlas, p); if (src.has(rel)) out.set(rel, src.get(rel)); }
  }
  for (const rel of desc.fonts.with || []) { if (!src.has(rel)) fail(new Error(`no ${rel} in it`), desc.fonts.archive); out.set(rel, src.get(rel)); }
  for (const rel of changed) out.set(rel, writePng(pics.get(rel)));
  return { rows, files: [...out].map(([rel, data]) => ({ rel, data })).sort((a, b) => a.rel.localeCompare(b.rel)) };
}

/** The loose files the fonts would take the place of, already in the game folder (another mod's): [rel]. */
export function looseFontFiles(desc, root) {
  const f = desc.fonts, out = [];
  const dirs = [...new Set([...f.files, ...(f.with || []), ...(f.atlas ? [f.atlas] : [])].map(dirOf))], res = [...f.files, ...(f.with || []), ...(f.atlas ? [f.atlas] : [])].map(patternRe);
  for (const d of dirs) {
    let list;
    try { list = fs.readdirSync(path.join(root, ...d.split("/").filter(Boolean)), { withFileTypes: true }); } catch { continue; }   // the usual case: no such folder
    for (const e of list) { const rel = d ? `${d}/${e.name}` : e.name; if (e.isFile() && (res.some((re) => re.test(rel)) || /\.png$/i.test(rel))) out.push(rel); }
  }
  return out;
}

/** A description's `fonts`, checked → [error]. `safeRel` = a path that stays inside the game folder. */
export function fontsErrors(f, safeRel) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return [`fonts: { format: "bmfont", archive, files }`];
  const errors = [], rel = (p) => typeof p === "string" && safeRel(p) && !p.includes("\\"), list = (l) => Array.isArray(l) && l.length > 0;
  if (f.format !== "bmfont") errors.push(`fonts.format: "bmfont"`);
  if (!rel(f.archive) || f.archive.includes("*")) errors.push("fonts.archive: the game's zip archive (.jar, .zip) that holds the fonts, a path inside the game folder");
  if (!list(f.files) || !f.files.every((p) => rel(p.replace?.(/\*/g, "x") ?? p) && /\.fnt$/i.test(p))) errors.push("fonts.files: a list of .fnt paths in the archive (* = any part of a name)");
  if (f.atlas !== undefined && (!rel(f.atlas) || f.atlas.includes("*"))) errors.push("fonts.atlas: the .atlas in the archive that holds the fonts' pictures");
  if (f.with !== undefined && (!Array.isArray(f.with) || !f.with.every((p) => rel(p) && !p.includes("*")))) errors.push("fonts.with: a list of paths in the archive");
  return errors;
}
