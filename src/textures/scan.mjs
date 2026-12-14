// Stage E: finding a Unity game's textures with text. tools/textures_unity.py lists every Texture2D and draws the
// candidates (a thumbnail + a picture prepared for text recognition), Windows' own OCR (tools/ocr.ps1 -Batch, the
// game's source language) reads those, and the verdict "has English text" is kept per texture in textures.json.
// Exporting the full original (to edit it) is a second, small run of the same tool.
import fs from "node:fs";
import path from "node:path";
import { runPyScript, runPsScript, logLine, writeFileAtomic } from "../server/util.mjs";
import { texPaths, readIndex, writeIndex, origFile, newerFile, getItem, origBuilds, recordOriginals, TEX_ID } from "./store.mjs";

/** The words a recognized picture holds: tokens of 3+ Latin letters with a vowel (OCR reads "Il", "—", "|||" off any
 *  pattern). `english` = one word of 4+ letters, or two words — a texture's lone "Ok" isn't worth a mark. */
export function textWords(lines) {
  const words = [];
  for (const l of lines || []) for (const w of String(l.text || "").match(/[A-Za-z][A-Za-z']{2,}/g) || []) {
    if (/[aeiouy]/i.test(w) && !words.includes(w)) words.push(w);
  }
  return { words, english: words.some((w) => w.replace(/'/g, "").length >= 4) || words.length >= 2 };
}

const OCR_BATCH = 80;

/** Read the scan's OCR pictures in batches → { id: { lines, words, english } }, the recognizer used, how many failed. */
async function recognizeAll(dir, ids, lang, onP) {
  const out = {}; let used = null, failed = 0;
  if (process.platform !== "win32") return { out, used: null, failed: 0, available: false };
  for (let i = 0; i < ids.length; i += OCR_BATCH) {
    const part = ids.slice(i, i + OCR_BATCH), list = path.join(dir, `_batch.txt`);
    fs.writeFileSync(list, part.map((id) => path.join(dir, `${id}.png`)).join("\n"), "utf8");
    const r = await runPsScript("ocr.ps1", ["-Batch", list, ...(lang ? ["-Lang", lang] : [])], { timeout: 15 * 60000 });
    if (r?.error) { failed += part.length; logLine(`textures: OCR failed: ${r.error}`); continue; }
    used ||= r.lang || null;
    for (const x of r.results || []) {
      const id = path.basename(String(x.path || ""), ".png");
      if (x.error) { failed++; continue; }
      const lines = (x.lines || []).map((l) => ({ text: l.text, x: l.x, y: l.y, w: l.w, h: l.h }));
      out[id] = { lines, ...textWords(lines) };
    }
    onP?.(Math.min(ids.length, i + part.length), ids.length);
  }
  return { out, used, failed, available: true };
}

/** Scan a Unity game's textures into the project (a job): the Python pass, then the OCR pass. `max` = how many
 *  candidates are drawn (the best first). → the counts. */
export async function scanUnityTextures(appid, dataDir, { source = "en", buildid = null, max = 1000, onP } = {}) {
  const P = texPaths(appid);
  // The scan draws into `scan.new/` and its pictures replace the last scan's only with its index: the old `thumbs/` was
  // deleted first, so a failed scan left the last index with its pictures gone (DEF-190)
  const work = path.join(P.dir, "scan.new"), workOcr = path.join(work, "ocr");
  for (const d of [work, P.ocr]) fs.rmSync(d, { recursive: true, force: true });   // P.ocr: an older version's
  fs.mkdirSync(work, { recursive: true });
  const t0 = Date.now(), prevBuild = readIndex(appid)?.buildid || null;
  let r, t1, items, ocr, counts;
  try {
    r = await runPyScript("textures_unity.py", ["scan", dataDir, work, "--max", String(max)], (d, t) => onP?.(Math.round((d / (t || 1)) * 70), 100));
    if (r?.error) throw new Error(r.error);
    t1 = Date.now();
    items = r.candidates || [];
    const ocrIds = items.filter((it) => fs.existsSync(path.join(workOcr, `${it.id}.png`))).map((it) => it.id);
    ocr = await recognizeAll(workOcr, ocrIds, source, (d, t) => onP?.(70 + Math.round((d / (t || 1)) * 30), 100));
    for (const it of items) if (ocr.out[it.id]) it.ocr = ocr.out[it.id];
    counts = { textures: r.textures, files: r.files, kinds: r.kinds || {}, candidates: (r.kinds || {}).candidate || 0,
      drawn: items.filter((it) => !it.error).length, capped: r.capped || 0, read: Object.keys(ocr.out).length };
    fs.rmSync(P.thumbs, { recursive: true, force: true });
    if (fs.existsSync(path.join(work, "thumbs"))) fs.renameSync(path.join(work, "thumbs"), P.thumbs);
    writeIndex(appid, { version: 1, at: Date.now(), engine: "Unity", buildid, counts,
      ocr: { available: ocr.available, lang: ocr.used, failed: ocr.failed }, seconds: { scan: Math.round((t1 - t0) / 1000), ocr: Math.round((Date.now() - t1) / 1000) }, items });
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  const withText = items.filter((it) => it.ocr?.english).length;
  let changed = [];                                               // another build: the opened textures' originals compared
  try { changed = (await recheckOriginals(appid, dataDir, { buildid, prevBuild })).changed; }
  catch (e) { logLine(`textures ${appid}: the originals could not be read again: ${e.message}`); }
  logLine(`textures ${appid}: ${r.textures} textures, ${counts.candidates} candidates, ${counts.drawn} drawn, ${withText} with English text (${Math.round((t1 - t0) / 1000)} s + OCR ${Math.round((Date.now() - t1) / 1000)} s)`);
  return { ...counts, withText, changed: changed.length };
}

/** After a scan of ANOTHER game build (the author's call, 2026-12-05): the exported originals — the textures the user
 *  opened — are read again from this build into `textures/recheck/` and compared with the ones the copies were edited
 *  over. The same picture → the build is noted; another → it waits in `newer/<id>.png` (the tile's mark: «Порівняти»,
 *  «Взяти новий оригінал»), the original untouched. Bytes first; files that differ are compared by their PIXELS
 *  (`textures_unity.py same`: another Pillow writes the same picture with other bytes). An original not in this build
 *  (or one that won't read) is left as it was. `prevBuild` = the build of an original exported before builds were noted.
 *  `run` = the Python runner (tests). → { checked, changed: [id] } */
export async function recheckOriginals(appid, dataDir, { buildid = null, prevBuild = null, run = runPyScript } = {}) {
  const P = texPaths(appid), builds = origBuilds(appid), want = [];
  if (!buildid) return { checked: 0, changed: [] };
  let files = [];
  try { files = fs.readdirSync(P.orig); } catch { /* none exported */ }
  for (const f of files) {
    const id = path.basename(f, ".png"), was = builds[id]?.buildid ?? prevBuild;
    if (!TEX_ID.test(id) || !was || String(was) === String(buildid) || builds[id]?.newer === buildid) continue;
    const it = getItem(appid, id);
    if (it && !it.error) want.push({ id, src: it.src, pathId: it.pathId });
  }
  if (!want.length) return { checked: 0, changed: [] };
  const work = P.recheck, list = path.join(work, "_ids.json");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  try {
    fs.writeFileSync(list, JSON.stringify(want), "utf8");
    const r = await run("textures_unity.py", ["export", dataDir, work, list], null);
    if (r?.error) throw new Error(r.error);
    const fresh = (id) => path.join(work, "orig", `${id}.png`);
    const read = (p) => { try { return fs.readFileSync(p); } catch { return null; } };
    const got = (r.exported || []).filter((id) => fs.existsSync(fresh(id)));
    const same = [], ask = [];
    for (const id of got) (read(fresh(id))?.equals(read(origFile(appid, id)) || Buffer.alloc(0)) ? same : ask).push(id);
    let differ = ask;
    if (ask.length) {
      fs.writeFileSync(list, JSON.stringify(ask), "utf8");
      const c = await run("textures_unity.py", ["same", P.orig, path.join(work, "orig"), list], null);
      if (c?.error) throw new Error(c.error);
      same.push(...(c.same || []));
      differ = ask.filter((id) => !(c.same || []).includes(id));
    }
    for (const id of same) fs.rmSync(newerFile(appid, id), { force: true });   // an older build's newer picture is moot
    recordOriginals(appid, same, buildid);
    if (differ.length) {
      fs.mkdirSync(P.newer, { recursive: true });
      for (const id of differ) { fs.rmSync(newerFile(appid, id), { force: true }); fs.renameSync(fresh(id), newerFile(appid, id)); }
      const b = origBuilds(appid);
      for (const id of differ) b[id] = { ...(b[id] || { buildid: prevBuild }), newer: buildid };
      writeFileAtomic(P.builds, JSON.stringify(b, null, 1));
    }
    logLine(`textures ${appid}: build ${buildid} — ${got.length} originals read again, ${differ.length} changed`);
    return { checked: got.length, changed: differ };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

/** Export the full originals of `ids` (marked textures) → { exported: [id], failed: [{id, error}] }. Already exported
 *  ones are not read again. `buildid` = the game build they are read from (noted: a later scan of another build reads
 *  them again — `recheckOriginals`). */
export async function exportUnityOriginals(appid, dataDir, ids, { buildid = null } = {}) {
  const P = texPaths(appid), want = [];
  for (const id of ids) {
    const it = getItem(appid, id);
    if (it && !fs.existsSync(origFile(appid, id))) want.push({ id, src: it.src, pathId: it.pathId });
  }
  if (!want.length) return { exported: [], failed: [] };
  if (!readIndex(appid)) throw new Error("no scan");
  const list = path.join(P.dir, "_export.json");
  fs.writeFileSync(list, JSON.stringify(want), "utf8");
  try {
    const r = await runPyScript("textures_unity.py", ["export", dataDir, P.dir, list], null);
    if (r?.error) throw new Error(r.error);
    recordOriginals(appid, r.exported || [], buildid);
    return { exported: r.exported || [], failed: r.failed || [] };
  } finally { fs.rmSync(list, { force: true }); }
}
