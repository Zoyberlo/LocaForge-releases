// A plugin in one file (roadmap D2): a .lfplugin is a zip of the plugin's folder, manifest.json at its root (or inside
// one top folder). A programmer saves it from Settings → Plugins; a translator drops it onto the window (or picks it) and
// approves it like any plugin — its consent names what it can do, and a new version asks again (load.mjs).
// Installing checks what a file from someone else needs: a manifest that validates, its id a safe folder name, every
// entry inside the folder (no "..", no absolute path, no drive letter or ":"), no file twice, at most 2 000 files and
// 200 MB unpacked — counted from the zip's directory BEFORE anything is inflated, each entry inflated to at most the size
// it declares (a zip bomb never fills the memory). An update of an installed plugin replaces its folder in one rename.
// Its state stays only while the files are the ones its consent covered (load.mjs records their hash): other files —
// even under the same version — withdraw the consent first, so no code from a file runs before it is approved.
import fs from "node:fs";
import path from "node:path";
import { zipBuffer, readZip } from "../package/zip.mjs";
import { validateManifest } from "./manifest.mjs";
import { PLUGINS_DIR, loadState, setPluginState, contentHash } from "./load.mjs";

export const PLUGIN_EXT = ".lfplugin";
const MB = 1024 * 1024, MAX_FILES = 2000, MAX_BYTES = 200 * MB;
const SKIP = new Set([".git", "node_modules"]);

/** The plugin folder `id` as a .lfplugin → { name: "<id>-<version>.lfplugin", data: Buffer }. */
export function packPlugin(id, { dir = PLUGINS_DIR } = {}) {
  const root = path.join(dir, String(id || ""));
  if (!id || path.basename(root) !== id || !fs.existsSync(path.join(root, "manifest.json"))) throw new Error(`no plugin "${id}"`);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const entries = [];
  const walk = (d, rel = "") => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) entries.push({ name: r, data: fs.readFileSync(path.join(d, e.name)) });
    }
  };
  walk(root);
  return { name: `${id}-${manifest.version || "0"}${PLUGIN_EXT}`, data: zipBuffer(entries) };
}

// inside the folder: relative, "/" only, no "." / ".." part, no ":" (a drive letter; on NTFS a hidden stream of a file)
const safeEntry = (p) => !!p && !p.startsWith("/") && !p.includes(":") && !p.includes("\\") && !p.split("/").some((s) => s === ".." || s === "." || s === "");   // "a//b": hashed as written, on disk as a/b — never approvable (inventory 17 #6)

/** Read a .lfplugin's bytes → { manifest, files: [{ rel, data }] } — or throw saying what is wrong with it. */
export function readPluginFile(buf) {
  let entries;
  try { entries = readZip(buf, { maxFiles: MAX_FILES, maxBytes: MAX_BYTES }); }   // the limits come before any inflating
  catch (e) {
    if (e.code !== "ZIP_LIMIT") throw new Error(`not a .lfplugin (a zip): ${e.message}`);
    throw new Error(e.what === "files" ? `the .lfplugin holds ${e.n} files (at most ${MAX_FILES})`
      : `the .lfplugin unpacks to ${Math.round(e.n / MB)} MB (at most ${MAX_BYTES / MB})`);
  }
  entries = entries.filter((e) => !e.name.endsWith("/"));               // folder entries
  // what a Mac's Finder adds to a zip (a second top folder: "no manifest.json" — inventory 33)
  entries = entries.filter((e) => !e.name.startsWith("__MACOSX/") && !/(^|\/)\._[^/]*$/.test(e.name) && !/(^|\/)\.DS_Store$/.test(e.name));
  if (!entries.length) throw new Error("the .lfplugin is empty");
  const bad = entries.find((e) => !safeEntry(e.name));
  if (bad) throw new Error(`the .lfplugin has a file outside its folder: ${bad.name}`);
  // a part named like a Windows device (nul.css, con, aux/x.txt, COM1.json): Windows writes it to the device — the folder
  // then hashes otherwise and the plugin can never be approved (inventory 17, unconfirmed)
  const device = entries.find((e) => e.name.split("/").some((s) => /^(con|prn|aux|nul|com\d|lpt\d)(\.[^/]*)?$/i.test(s)));
  if (device) throw new Error(`the .lfplugin has a file with a Windows device name: ${device.name}`);
  const seen = new Set();                                                // one file, one entry (Windows ignores case)
  const twice = entries.find((e) => { const k = e.name.toLowerCase(); if (seen.has(k)) return true; seen.add(k); return false; });
  if (twice) throw new Error(`the .lfplugin holds ${twice.name} twice`);
  // manifest.json at the root, or every file inside one top folder that has it
  let prefix = "";
  if (!entries.some((e) => e.name === "manifest.json")) {
    const tops = new Set(entries.map((e) => e.name.split("/")[0]));
    const top = [...tops][0];
    if (tops.size !== 1 || !entries.some((e) => e.name === `${top}/manifest.json`)) throw new Error("the .lfplugin has no manifest.json");
    prefix = `${top}/`;
  }
  let raw;
  try { raw = JSON.parse(entries.find((e) => e.name === `${prefix}manifest.json`).data.toString("utf8").trimStart()); }
  catch { throw new Error("the .lfplugin's manifest.json is not valid JSON"); }
  const { ok, errors, manifest } = validateManifest(raw, raw?.id);
  if (!ok) throw new Error(`the .lfplugin's manifest: ${errors.join("; ")}`);
  const files = entries.map((e) => ({ rel: e.name.slice(prefix.length), data: e.data }));
  return { manifest, files };
}

/** Install a .lfplugin's bytes into the plugins folder → { id, name, version, replaced, files, hash, approved }: `hash` =
 *  the files' content hash (the consent screen sends it back — load.mjs approvePlugin), `approved` = the consent still
 *  stands (exactly the files it covered, re-installed). */
export function installPluginFile(buf, { dir = PLUGINS_DIR } = {}) {
  const { manifest, files } = readPluginFile(buf);
  const id = manifest.id, target = path.join(dir, id), hash = contentHash(files);
  // an id that differs from an installed one only in letter case is the same folder on Windows: it replaced that plugin
  // and left its consent behind (inventory 33)
  let near = null;
  try { near = fs.readdirSync(dir).find((n) => n !== id && n.toLowerCase() === id.toLowerCase() && !n.startsWith(".")); } catch { /* no folder yet */ }
  if (near) throw new Error(`a plugin "${near}" is installed already: "${id}" differs from it only in letter case`);
  const fresh = path.join(dir, `.${id}.new`), old = path.join(dir, `.${id}.old`);
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  let withdrawn = null, swapped = false;                                  // the state as it was, when its consent goes
  try {
    for (const f of files) {
      const p = path.join(fresh, ...f.rel.split("/"));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, f.data);
    }
    // The consent covers the files it was given for: any other files — the same version or not — wait for a new one. It
    // is withdrawn BEFORE they land, so a crash between the two never leaves new code approved.
    const st = loadState(dir)[id];
    const approved = !!st && st.consentedHash === hash && st.consentedVersion === manifest.version;
    if (st && !approved && (st.consentedVersion != null || st.consentedHash != null)) {
      withdrawn = st;
      setPluginState(id, { consentedVersion: null, consentedHash: null }, { dir });
      if (loadState(dir)[id]?.consentedVersion != null) throw new Error("the plugin's consent could not be withdrawn (plugins/state.json) — nothing was installed");
    }
    const replaced = fs.existsSync(target);
    if (replaced) fs.renameSync(target, old);
    try { fs.renameSync(fresh, target); }
    catch (e) { if (replaced) fs.renameSync(old, target); throw e; }   // the old version back
    swapped = true;
    try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* removed by the next install; discovery skips it */ }
    return { id, name: manifest.name, version: manifest.version, replaced, files: files.length, hash, approved };
  } catch (e) {
    fs.rmSync(fresh, { recursive: true, force: true });
    if (withdrawn && !swapped) {                                          // the old files are still there: so is their consent
      setPluginState(id, { consentedVersion: withdrawn.consentedVersion ?? null, consentedHash: withdrawn.consentedHash ?? null }, { dir });
    }
    throw e;
  }
}
