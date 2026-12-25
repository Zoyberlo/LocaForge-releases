// Install a Ukrainian translation into an Unreal game: rebuild each source `.locres` with the user's
// translations, pack them into an UNCOMPRESSED `_P` patch pak (no Oodle *compress* needed), and drop it in
// the game's Paks folder. UE loads `_P` paks with patch priority. By default we write a new `uk` culture;
// callers can instead overwrite an existing culture slot (e.g. a language the player doesn't need) so the
// text shows up even when the in-game menu has a fixed language list. A new culture is also added to a copy of the
// target's `.locmeta` (its compiled cultures = the languages UE offers) in the same pak. On UE 5.6+ an empty IoStore container
// (`.utoc` + `.ucas`) goes beside the pak — without it the engine doesn't mount the pak at all (iostore.mjs).
import fs from "node:fs";
import path from "node:path";
import { resolveSourceLocres, findPakFiles, locmetaWithCulture, parseLocmeta } from "./pakextract.mjs";
import { applyTranslations, serializeLocres } from "./locres.mjs";
import { writePak, readFooter, readPakFlatLite, readRecordFile } from "./pak.mjs";
import { emptyUtoc, readUtocHeader, TOC_HEADER_SIZE } from "./iostore.mjs";
import { filesInUse, inUseError } from "../install/record.mjs";

const PAK_NAME = "pakchunk99-WindowsClient_LocaForge_P.pak";   // sorts last + `_P` → wins over base paks
const BASE = PAK_NAME.replace(/\.pak$/, "");
const OUR_FILES = [PAK_NAME, `${BASE}.utoc`, `${BASE}.ucas`];

function paksDirOf(gameDir, project) { return path.join(gameDir, String(project ?? ""), "Content", "Paks"); }   // an analysis without `project`: no TypeError

function readSlice(file, from, len) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = from < 0 ? Math.max(0, size + from) : from;
    const buf = Buffer.alloc(Math.min(len, size - start)); fs.readSync(fd, buf, 0, buf.length, start);
    return buf;
  } finally { fs.closeSync(fd); }
}

/** UE 5.6+ (pak v12) with IoStore (the game ships `.utoc` files): the game's TOC header fields our empty container
 *  copies — else null (older engines load a pak without a container, and adding one there is only a new risk). */
export function ioStoreTemplate(paksDir) {
  let names; try { names = fs.readdirSync(paksDir); } catch { return null; }
  const own = (n) => n.startsWith(BASE);
  const utoc = names.find((n) => /\.utoc$/i.test(n) && !own(n));
  if (!utoc) return null;
  let version = 0;                                       // the newest pak format the game ships
  for (const n of names) {
    if (!/\.pak$/i.test(n) || own(n)) continue;
    try { version = Math.max(version, readFooter(readSlice(path.join(paksDir, n), -256, 256)).version); } catch { /* not a pak */ }
  }
  if (version < 12) return null;
  try {
    const head = readUtocHeader(readSlice(path.join(paksDir, utoc), 0, TOC_HEADER_SIZE));
    return head ? { version: head.version, compressionBlockSize: head.compressionBlockSize, name: BASE } : null;
  } catch { return null; }
}

/**
 * A new culture in the game's language list: for each localization target we write (`…/Localization/<T>/<culture>/
 * <T>.locres`), the game's `<T>.locmeta` with `culture` added to its compiled cultures (`locmetaWithCulture`) — the
 * list UE offers as the game's languages and checks a requested culture against when the file has one (v1+). Nothing
 * for a target whose list names the culture already (a slot), has no list (v0: the engine scans the folders, and finds
 * our pak's) or has no `.locmeta`. Read from the game's own paks, its newest patch pak first — not a mod's (as the `.locres`).
 * → [{ path, data }] at the game's own paths, so our `_P.pak` overrides them and taking the pak out restores the list.
 */
export function locmetaFiles(gameDir, keyHex, locresPaths, culture) {
  const want = new Map();                                     // the .locmeta's path, lower case → the target's spelling
  for (const p of locresPaths) {
    const m = String(p).match(/^(.*\/Localization\/([^/]+))\/[^/]+\/\2\.locres$/i);
    if (m) want.set(`${m[1]}/${m[2]}.locmeta`.toLowerCase(), `${m[1]}/${m[2]}.locmeta`);
  }
  if (!want.size || !culture) return [];
  const out = [], done = new Set();
  const rel = (full) => full.replace(/^\/+/, "");
  for (const f of findPakFiles(gameDir, keyHex, (full) => want.has(rel(full).toLowerCase()))) {
    const k = rel(f.full).toLowerCase();
    if (f.mod || done.has(k)) continue;
    let data = null, read = false;
    try { data = locmetaWithCulture(f.read(), culture); read = true; } catch { /* unreadable here: another pak may have it */ }
    if (!read) continue;
    done.add(k);
    if (data) out.push({ path: rel(f.full), data });
  }
  return out;
}

/**
 * The patch for a game, built but not written: our `_P.pak` (+ the empty IoStore pair on UE 5.6+). installUnreal
 * writes it into the game; a player package carries the same files. A culture the game's `.locmeta` doesn't list is
 * added to a copy of it in the same pak (`locmetaFiles`).
 * @param transMap { "namespace::key": "translated" }
 * @returns { paksDir, outputs:[{ name, data }], files, targetCulture, count, ioStore, locmeta:[paths] }
 */
export function buildUnrealPatch(gameDir, keyHex, transMap, { targetCulture = "uk", sourceCulture, paksDir, extraFiles = [] } = {}) {
  const src = resolveSourceLocres(gameDir, keyHex, { sourceCulture });
  const files = []; let count = 0;
  for (const f of src.files) {
    // the map's keys: "<target>.locres\0ns::key" (each file its own lines — the store's files), or a bare "ns::key" (any file)
    const own = {}, pre = `${f.target}.locres\0`;
    for (const [k, v] of Object.entries(transMap)) {
      const z = k.indexOf("\0");
      if (z < 0) own[k] ??= v; else if (k.startsWith(pre)) own[k.slice(pre.length)] = v;
    }
    for (const ns of f.parsed.namespaces) for (const k of ns.keys) if (own[ns.name + "::" + k.name]) count++;
    applyTranslations(f.parsed, own);
    const data = serializeLocres(f.parsed);
    const outPath = f.path.replace(new RegExp(`/${src.source}/([^/]+\\.locres)$`), `/${targetCulture}/$1`);
    files.push({ path: outPath, data });
  }
  if (!files.length) throw new Error("no source .locres to build from");
  const metas = locmetaFiles(gameDir, keyHex, files.map((f) => f.path), targetCulture);
  for (const m of metas) files.push(m);
  for (const f of extraFiles) files.push({ path: f.path, data: f.data });   // replacement fonts (unreal/fonts.mjs), same paths
  paksDir = paksDir || paksDirOf(gameDir, src.project);
  // mounted at the engine's root: every path above is engine-relative (the game pak's mount joined — pak.mjs enginePath)
  const outputs = [{ name: PAK_NAME, data: writePak(files, { mountPoint: "../../../" }) }];
  const tpl = ioStoreTemplate(paksDir);
  if (tpl) outputs.push({ name: `${BASE}.utoc`, data: emptyUtoc(tpl) }, { name: `${BASE}.ucas`, data: Buffer.alloc(0) });
  return { paksDir, outputs, files: files.map((f) => f.path), targetCulture, count, ioStore: !!tpl, fonts: extraFiles.length,
    locmeta: metas.map((m) => m.path) };
}

/** Build + write into the game's Paks, then read the pak back: every rebuilt `.locres` must be in its index, and every
 *  `.locmeta` copy must read back listing the target culture. */
export function installUnreal(gameDir, keyHex, transMap, opts = {}) {
  const p = buildUnrealPatch(gameDir, keyHex, transMap, opts);
  fs.mkdirSync(p.paksDir, { recursive: true });
  // all or nothing, as the removal: an earlier set the game holds open (it is running) is left whole — a write over it
  // failed at the first file, and the clean-up below then took the rest of it, half a set for the game to load (DEF-133)
  const busy = filesInUse(p.paksDir, { created: OUR_FILES, replaced: [] });
  if (busy.length) throw Object.assign(new Error(inUseError({ failed: busy, inUse: true }).error), { code: "in-use", failed: busy });
  const outPak = path.join(p.paksDir, PAK_NAME);
  let records;
  try {
    for (const o of p.outputs) fs.writeFileSync(path.join(p.paksDir, o.name), o.data);
    records = readPakFlatLite(outPak).records || [];
  } catch (e) {                                                // a failed or truncated write (a full disk) must not stay as "installed" (DEF-133)
    for (const name of OUR_FILES) { try { fs.rmSync(path.join(p.paksDir, name), { force: true }); } catch { /* the next install overwrites it */ } }
    throw e;
  }
  const back = new Set(records.map((r) => r.path));
  const missing = p.files.filter((f) => !back.has(f));
  const culture = String(p.targetCulture).toLowerCase();
  const badMeta = p.locmeta.filter((m) => {
    const rec = records.find((r) => r.path === m);
    try { return !parseLocmeta(readRecordFile(outPak, rec))?.compiledCultures.some((c) => c.toLowerCase() === culture); } catch { return true; }
  });
  if (missing.length || badMeta.length) {
    uninstallUnreal(null, null, p.paksDir);
    throw new Error(`the written pak does not read back (${missing.length} file(s) missing, ${badMeta.length} .locmeta without "${p.targetCulture}")`);
  }
  return { pak: outPak, files: p.files, targetCulture: p.targetCulture, count: p.count, ioStore: p.ioStore, fonts: p.fonts, locmeta: p.locmeta };
}

export function unrealPakPath(gameDir, project, paksDir) { return path.join(paksDir || paksDirOf(gameDir, project), PAK_NAME); }
export function isInstalledUnreal(gameDir, project, paksDir) { try { return fs.existsSync(unrealPakPath(gameDir, project, paksDir)); } catch { return false; } }
/** Remove our pak and its IoStore pair → { removed: the pak was there and is gone, failed: [our files in use, or still
 *  there after a delete failed] } — a running game holds its paks open, so a removal then fails (DEF-56: it used to say
 *  "removed"). All or nothing: every file of the set is first opened for writing (record.mjs `filesInUse`, the same
 *  rule: a read-only file isn't "in use"); one busy → none removed, so the game never loads half a set (the `.utoc` /
 *  `.ucas` gone and the `_P.pak` left, or the reverse) until a retry. */
export function removeUnrealPak(gameDir, project, paksDir) {
  const dir = path.dirname(unrealPakPath(gameDir, project, paksDir));
  const busy = filesInUse(dir, { created: OUR_FILES, replaced: [] });
  if (busy.length) return { removed: false, failed: busy };
  let removed = false;
  const failed = [];
  for (const name of OUR_FILES) {
    const p = path.join(dir, name);
    try { if (fs.existsSync(p)) { fs.unlinkSync(p); if (name === PAK_NAME) removed = true; } }
    catch { if (fs.existsSync(p)) failed.push(name); }
  }
  return { removed, failed };
}
/** Remove our pak and its IoStore pair. True when the pak was there and is gone. */
export function uninstallUnreal(gameDir, project, paksDir) { return removeUnrealPak(gameDir, project, paksDir).removed; }
