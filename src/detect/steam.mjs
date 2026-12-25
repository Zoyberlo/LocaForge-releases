// Find Steam, its libraries and installed games (so the GUI shows a list instead of a folder picker).
import fs from "node:fs";
import os from "node:os";
import { execSync } from "node:child_process";
import { exists, isDir, listDir, readJson, path } from "./util.mjs";
import { findUnityDataDir } from "./engine.mjs";
import { ensureBuiltins } from "../plugins/load.mjs";
import { quickEngine as registryQuickEngine, engineLabel } from "../plugins/registry.mjs";

/** Find Steam root folders (from the registry on Windows + common paths). */
export function findSteamRoots() {
  const roots = [];
  if (process.platform === "win32") {
    try {
      const out = execSync('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath', { encoding: "utf8" });
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
      if (m) roots.push(m[1].trim().replace(/\//g, "\\"));
    } catch { /* registry may be missing */ }
    for (const p of ["C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam"]) {
      if (exists(p)) roots.push(p);
    }
  } else {
    const home = os.homedir();
    const candidates = process.platform === "darwin"
      ? [`${home}/Library/Application Support/Steam`]
      : [`${home}/.steam/steam`, `${home}/.local/share/Steam`, `${home}/.steam/root`, `${home}/.var/app/com.valvesoftware.Steam/.local/share/Steam`];
    for (const p of candidates) if (exists(p)) roots.push(p);
  }
  return [...new Set(roots)];
}

// Steam's VDF / ACF files are UTF-8 text with KeyValues escapes (\\ \" \n \t). Read as latin1 once, a Cyrillic library
// path or a non-ASCII installdir came out mojibake and its library / game was dropped (inventory 18 #1).
const readText = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
const VDF_STR = String.raw`"((?:[^"\\]|\\.)*)"`;
// only the doubled backslash and the escaped quote — Steam's own; a hand-edited `D:\Steam\new` stays as written (review 8)
const unescapeVdf = (s) => s.replace(/\\([\\"])/g, "$1");

/** The library paths a libraryfolders.vdf names: `"path" "…"` (2021+), or the old format's numbered keys `"1" "D:\\Lib"`
 *  (a number's value that is a path — not a size or an app id) — inventory 18 #12. */
export function libraryPathsOf(txt) {
  const out = [];
  for (const [, k, v] of String(txt || "").matchAll(new RegExp(`"(path|\\d+)"\\s+${VDF_STR}`, "gi"))) {
    const p = unescapeVdf(v);
    if (k === "path" || /[\\/:]/.test(p)) out.push(p);
  }
  return out;
}

/** All Steam libraries (from each root's libraryfolders.vdf). */
export function findLibraryFolders() {
  const libs = new Set();
  for (const root of findSteamRoots()) {
    libs.add(root);
    for (const vdf of [
      path.join(root, "steamapps", "libraryfolders.vdf"),
      path.join(root, "config", "libraryfolders.vdf"),
    ]) {
      for (const p of libraryPathsOf(readText(vdf))) libs.add(p);
    }
  }
  // Case-insensitive dedup (Windows paths are case-insensitive) so one library
  // is not listed twice (a:\ vs A:\).
  const seen = new Map();
  for (const p of libs) {
    if (!isDir(p)) continue;
    const key = process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
    if (!seen.has(key)) seen.set(key, path.resolve(p));
  }
  return [...seen.values()];
}

/** Parse appmanifest_*.acf → { appid, name, installDir, buildid }. `buildid` changes with every Steam update of the
 *  game — what "the game was updated since the text was extracted" is measured by. */
function parseAcf(file) {
  return parseAcfText(readText(file));
}

/** An appmanifest's text → { appid, name, installDir, buildid } or null. Read as UTF-8 (a non-ASCII installdir is the
 *  folder's real name — inventory 18 #1), its strings unescaped (`The \"Best\" Game` — #8). */
export function parseAcfText(txt) {
  if (!txt) return null;
  const get = (k) => { const m = txt.match(new RegExp(`"${k}"\\s+${VDF_STR}`, "i")); return m ? unescapeVdf(m[1]) : undefined; };
  const appid = get("appid");
  const name = get("name");
  const installdir = get("installdir");
  if (!appid || !installdir) return null;
  return { appid, name: name || installdir, installDir: installdir, buildid: get("buildid") || null };
}

/** The installed Steam build of a game (its appmanifest's `buildid`), or null — not a Steam game / not installed. */
export function steamBuildId(appid) {
  if (!/^\d+$/.test(String(appid || ""))) return null;
  for (const lib of findLibraryFolders()) {
    const acf = parseAcf(path.join(lib, "steamapps", `appmanifest_${appid}.acf`));
    if (acf) return acf.buildid;
  }
  return null;
}

/** Quick localization recognizability tag for a Unity game (assemblies only — fast, no catalog).
 *  "yes" = Unity Localization / I2 package present; "maybe" = Unity but unknown system (CSV/custom). */
function locTag(gameDir) {
  const data = findUnityDataDir(gameDir);                // the analysis's pick, not the first by name (inventory 18 #9)
  if (!data) return "";
  let asm = [];
  const managed = path.join(data, "Managed");
  if (isDir(managed)) asm = listDir(managed).filter((f) => f.endsWith(".dll"));
  else { const j = readJson(path.join(data, "ScriptingAssemblies.json")); if (j && j.names) asm = j.names; }
  const has = (n) => asm.some((a) => a.toLowerCase().includes(n.toLowerCase()));
  if (has("Unity.Localization") || has("I2Localization") || has("I2.Loc")) return "yes";
  return "maybe";
}

/** List installed Steam games (recognized engines only — the UI filters by engine). */
export function listInstalledGames() {
  ensureBuiltins();                              // engine tags come from the plugin registry (built-ins + any plugin)
  const quickEngine = registryQuickEngine;
  const games = [];
  for (const lib of findLibraryFolders()) {
    const steamapps = path.join(lib, "steamapps");
    for (const f of listDir(steamapps)) {
      if (!/^appmanifest_\d+\.acf$/.test(f)) continue;
      const acf = parseAcf(path.join(steamapps, f));
      if (!acf) continue;
      const dir = path.join(steamapps, "common", acf.installDir);
      if (!isDir(dir)) continue;
      const engine = quickEngine(dir);
      if (engine === "Unknown") continue;                 // skip non-game / unrecognized folders
      // Unity → assembly probe (yes/maybe); Unreal + Godot are fully supported engines → "yes" (per-game
      // extractability caveats show on the report page). "" (unrecognized) no longer happens here.
      const loc = engine === "Unity" ? locTag(dir) : "yes";
      const label = engineLabel(engine);                    // a described game ("plugin:<id>"): its real engine
      games.push({ appid: acf.appid, name: acf.name, path: dir, engine, ...(label !== engine ? { engineLabel: label } : {}), loc, buildid: acf.buildid });
    }
  }
  // Drop Steam's internal entries (Steamworks Common Redistributables, etc.)
  return games
    .filter((g) => g.appid !== "228980")
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Old flat-layout filenames per kind (some Steam installs still use these).
const FLAT_NAMES = {
  icon: ["{a}_icon.jpg", "{a}_icon.png", "{a}_logo.png"],
  banner: ["{a}_library_hero.jpg", "{a}_header.jpg", "{a}_capsule_616x353.jpg", "{a}_library_600x900.jpg"],
  logo: ["{a}_logo.png"],
};

/** Read width/height + type from a JPEG/PNG/ICO file header (no deps). Returns {type,w,h} or null. */
function imageInfo(p) {
  let buf;
  try {
    const fd = fs.openSync(p, "r");
    buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, 65536, 0);
    fs.closeSync(fd);
    buf = buf.subarray(0, n);
  } catch { return null; }
  if (buf.length < 4) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    return { type: "png", w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // ICO
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) {
    return { type: "ico", w: buf[6] || 32, h: buf[7] || 32 };
  }
  // JPEG: scan SOF markers for dimensions
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xFF) { off++; continue; }
      const m = buf[off + 1];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        return { type: "jpg", h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) };
      }
      off += 2 + buf.readUInt16BE(off + 2);
    }
    return { type: "jpg", w: 0, h: 0 };
  }
  return null;
}

/** Recursively collect image files under a dir (new layout nests <appid>/<hash>/library_hero.jpg etc.). */
function collectImages(dir, depth, out) {
  if (depth < 0) return;
  for (const f of listDir(dir)) {
    const p = path.join(dir, f);
    if (isDir(p)) { collectImages(p, depth - 1, out); continue; }
    const info = imageInfo(p);
    if (info && info.w > 0 && info.h > 0) out.push({ p, name: f.toLowerCase(), info });
  }
}

/** Every cached Steam picture of a game (appcache/librarycache, both layouts), for a publishing page (LBK's banner,
 *  capsule, logo, thumbnail; a Steam guide's preview) → [{ kind, path, name, w, h }], the largest first per kind.
 *  `kind` from the file name: hero, header, capsule, portrait, logo, icon, else "other". Blurred copies left out. */
export function gameImages(appid) {
  if (!appid) return [];
  const out = [], seen = new Set();
  const kindOf = (n) => /library_hero/.test(n) ? "hero" : /header/.test(n) ? "header" : /capsule/.test(n) ? "capsule"
    : /600x900|portrait/.test(n) ? "portrait" : /logo/.test(n) ? "logo" : /icon/.test(n) ? "icon" : "other";
  for (const root of findSteamRoots()) {
    const cache = path.join(root, "appcache", "librarycache"), imgs = [];
    for (const f of listDir(cache)) {
      if (!f.startsWith(`${appid}_`) && f !== `${appid}.jpg`) continue;
      const p = path.join(cache, f), info = imageInfo(p);
      if (info && info.w > 0 && info.h > 0) imgs.push({ p, name: f.toLowerCase(), info });
    }
    const sub = path.join(cache, String(appid));
    if (isDir(sub)) collectImages(sub, 1, imgs);
    for (const c of imgs) {
      if (/blur/.test(c.name) || seen.has(c.p)) continue;
      seen.add(c.p);
      let kind = kindOf(c.name.replace(new RegExp(`^${appid}_`), ""));
      if (kind === "other" && c.info.w / c.info.h >= 0.8 && c.info.w / c.info.h <= 1.25) kind = "icon";   // the hash-named icon
      out.push({ kind, path: c.p, name: path.basename(c.p), w: c.info.w, h: c.info.h });
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || b.w * b.h - a.w * a.h);
}

/** Find a cached Steam image for a game (appcache/librarycache). kind = "icon" | "banner" | "logo".
 *  Handles the old flat layout AND the new <appid>/<hash>/<name> layout. Banners are matched by
 *  semantic name (library_hero / library_header) with a dimension-based fallback; icons by smallest square;
 *  the logo (transparent title art drawn over the hero) by name only — no fallback, the page shows the name then. */
export function findGameImagePath(appid, kind = "icon") {
  if (!appid) return null;
  for (const root of findSteamRoots()) {
    const cache = path.join(root, "appcache", "librarycache");

    // old flat layout
    for (const tpl of (FLAT_NAMES[kind] || FLAT_NAMES.icon)) {
      const p = path.join(cache, tpl.replace("{a}", appid));
      if (exists(p)) return p;
    }

    // new per-appid layout: walk <appid>/ and its immediate subfolders
    const sub = path.join(cache, String(appid));
    if (isDir(sub)) {
      const imgs = [];
      collectImages(sub, 1, imgs);
      const cands = imgs.filter((x) => !/blur/.test(x.name)); // skip blurred variants
      if (cands.length) {
        if (kind === "banner") {
          for (const key of ["library_hero", "library_header", "header", "hero"]) {
            const m = cands.find((c) => c.name.includes(key));
            if (m) return m.p;
          }
          const land = cands.filter((c) => c.info.w / c.info.h >= 1.6);
          const pool = land.length ? land : cands.filter((c) => c.info.w >= c.info.h);
          (pool.length ? pool : cands).sort((a, b) => b.info.w * b.info.h - a.info.w * a.info.h);
          return (pool.length ? pool : cands)[0].p;
        }
        if (kind === "logo") {                     // the transparent title logo (logo.png), largest variant
          const logos = cands.filter((c) => c.name.includes("logo")).sort((a, b) => b.info.w * b.info.h - a.info.w * a.info.h);
          if (logos.length) return logos[0].p;
          continue;
        }
        // icon: smallest near-square
        const sq = cands.filter((c) => c.info.w / c.info.h >= 0.8 && c.info.w / c.info.h <= 1.25);
        const pool = sq.length ? sq : cands;
        pool.sort((a, b) => a.info.w * a.info.h - b.info.w * b.info.h);
        return pool[0].p;
      }
    }
  }
  return null;
}
