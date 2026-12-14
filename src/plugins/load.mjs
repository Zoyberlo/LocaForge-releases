// Plugin discovery + lifecycle. Two entry points:
//   ensureBuiltins() — sync, idempotent; registers just the built-in engine detectors so analyze() works on
//                      the CLI and before the server's full load runs. No user plugins, no server services.
//   loadPlugins()    — async; the full (re)build: clear → built-ins (detectors + services) → every enabled +
//                      consented user plugin. Guarded so one bad plugin degrades to "absent", never fatal.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as nodeModule from "node:module";
import { ROOT } from "../root.mjs";
import { registry, clear, bumpVersion, snapshot, restore } from "./registry.mjs";
import { createHost } from "./host.mjs";
import { registerBuiltinDetectors, registerBuiltins, builtins } from "./builtin/index.mjs";
import { validateManifest, validPluginId, declarativeName } from "./manifest.mjs";
import { readDescription } from "../described/describe.mjs";

export const PLUGINS_DIR = path.join(ROOT, "plugins");
const stateFile = (dir) => path.join(dir, "state.json");
// a BOM first (PowerShell 5.1, Notepad): the manifest read as null — installed but never listed; state.json lost every
// consent (inventory 33)
const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } };

let logFn = (m) => { try { console.error("[plugins]", m); } catch { /* */ } };
export function setPluginLogger(fn) { if (typeof fn === "function") logFn = fn; }

/** plugins/state.json → { <id>: { enabled, consentedVersion, consentedHash } } (no prototype: an id like "toString" has
 *  no state of its own until it is given one). `dir` = the plugins folder (tests pass their own). */
export function loadState(dir = PLUGINS_DIR) {
  const s = readJSON(stateFile(dir));
  return Object.assign(Object.create(null), s && typeof s === "object" && !Array.isArray(s) ? s : {});
}

// → whether it was written: a consent that isn't on disk must not be reported as given (inventory 17 #5)
function saveState(state, dir = PLUGINS_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${stateFile(dir)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmp, stateFile(dir));
    return true;
  } catch (e) { logFn("saveState failed: " + (e?.message || e)); return false; }
}

/** Patch one plugin's state ({enabled, consentedVersion, consentedHash}) and persist; an id that isn't one, or a state
 *  that could not be written → null. */
export function setPluginState(id, patch, { dir = PLUGINS_DIR } = {}) {
  if (!validPluginId(id)) return null;
  const s = loadState(dir);
  s[id] = { ...s[id], ...patch };
  return saveState(s, dir) ? s[id] : null;
}
/** Consent + enable a plugin at a specific version AND content: the consent screen approved these files (`hash` =
 *  pluginHash of its folder, computed here when not given). A .lfplugin with other files withdraws it (pack.mjs). */
export function consentPlugin(id, version, { dir = PLUGINS_DIR, hash } = {}) {
  return setPluginState(id, { enabled: true, consentedVersion: version, consentedHash: hash ?? pluginHash(path.join(dir, id)) }, { dir });
}
export function disablePlugin(id, { dir = PLUGINS_DIR } = {}) { return setPluginState(id, { enabled: false }, { dir }); }

// A plugin's content as one SHA-256: every file, sorted by its path ("/" between folders), each as the path's and the
// data's lengths, the path, the data. A .lfplugin's files (pack.mjs) and the folder they were written to hash the same.
const byRel = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function hashEntries(rels, read) {
  const h = crypto.createHash("sha256");
  for (const rel of rels) {
    const name = Buffer.from(rel, "utf8"), data = read(rel), head = Buffer.alloc(12);
    head.writeUInt32LE(name.length, 0);
    head.writeBigUInt64LE(BigInt(data.length), 4);
    h.update(head); h.update(name); h.update(data);
  }
  return h.digest("hex");
}
/** The hash of files [{ rel, data }] — a .lfplugin's, before they are written. */
export function contentHash(files) {
  const sorted = [...files].sort((a, b) => byRel(a.rel, b.rel));
  let i = 0;
  return hashEntries(sorted.map((f) => f.rel), () => sorted[i++].data);
}
/** The hash of a plugin folder's files as they are now — every file, nothing skipped (whatever is there may be loaded);
 *  no such folder → null. */
export function pluginHash(dir) {
  const rels = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) rels.push(r);
    }
  };
  try {
    walk(dir, "");
    return hashEntries(rels.sort(byRel), (r) => fs.readFileSync(path.join(dir, ...r.split("/"))));
  } catch { return null; }
}

/** The consent screen's "Enable": approve plugin `id` as it is on disk now — its version and its files. `hash` = the
 *  content the screen was opened for (the .lfplugin just installed): other files there now → { changed: true } and
 *  nothing is approved, so a second file dropped while the first one's dialog was open can't ride on its approval.
 *  → { ok, id, version } | { error } | { changed } */
export function approvePlugin(id, { hash, dir = PLUGINS_DIR } = {}) {
  const p = discoverPlugins({ dir }).find((d) => d.manifest?.id === id);
  if (!p || !p.ok) return { error: "unknown or invalid plugin" };
  const now = pluginHash(p.dir);
  if (hash && hash !== now) return { changed: true };
  if (!consentPlugin(p.manifest.id, p.manifest.version, { dir, hash: now })) return { error: "the plugins' state (plugins/state.json) could not be saved" };
  return { ok: true, id: p.manifest.id, version: p.manifest.version };
}

// The last lines each plugin logged (host.log, its registration and load errors) — Settings → Plugins → Log, for a plugin
// author in development (roadmap D2). The server log has them too.
const pluginLogs = new Map();
function remember(id, line) {
  const a = pluginLogs.get(id) || [];
  a.push(`${new Date().toISOString().slice(11, 19)} ${line}`);
  if (a.length > 200) a.splice(0, a.length - 200);
  pluginLogs.set(id, a);
}
export function pluginLog(id) { return pluginLogs.get(String(id)) || []; }

const TEMPLATES = path.join(path.dirname(fileURLToPath(import.meta.url)), "templates");

/** Scaffold a new plugin folder under plugins/<id>: `kind: "game"` = a working game plugin with code (roadmap D2,
 *  templates/game — registerGame with read / write to adapt); otherwise a manifest + a stub index.mjs. The in-app
 *  creator seed — the user then edits + enables it. Returns { ok, id } or { ok:false, errors }. */
export function scaffoldPlugin({ id, name, description = "", author = "", kind = "", dir: root = PLUGINS_DIR } = {}) {
  if (!validPluginId(id)) return { ok: false, errors: ["id must be simple: letters, digits, - and _, starting with a letter or a digit (at most 64)"] };
  const safe = id;
  const dir = path.join(root, safe);
  if (fs.existsSync(dir)) return { ok: false, errors: ["a plugin with this id already exists"] };
  // the name goes into a // comment and a string of the new index.mjs: on one line (a new line made the rest code), and
  // given by a function — a string replacement reads "$&" / "$'" in it as patterns (inventory 17, unconfirmed)
  const oneLine = String(name || safe).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim() || safe;
  if (kind === "game") {
    try {
      const fill = (t) => t.replaceAll("__ID__", safe).replaceAll("__NAME__", () => oneLine.replace(/["\\]/g, ""));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "index.mjs"), fill(fs.readFileSync(path.join(TEMPLATES, "game", "index.mjs"), "utf8")), "utf8");
      fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
        id: safe, name: name || safe, version: "0.1.0", apiVersion: 1, author,
        description: description || "A game plugin with code: read finds the game's text, write builds the files a translation goes into.",
        main: "index.mjs", engines: [], contributes: {}, capabilities: ["server-js", "filesystem"],
      }, null, 2), "utf8");
      return { ok: true, id: safe };
    } catch (e) { return { ok: false, errors: [String(e?.message || e)] }; }
  }
  const manifest = {
    id: safe, name: name || safe, version: "0.1.0", apiVersion: 1, author, description,
    main: "index.mjs", engines: [], contributes: {}, capabilities: ["server-js", "filesystem"],
  };
  const stub = `// ${oneLine} — a LocaForge plugin. Implement register(host) to contribute an engine,\n` +
    `// a translation provider, an extractor/installer, an endpoint, a theme, i18n, or declarative UI.\n` +
    `// SDK reference: src/plugins/CLAUDE.md.\nexport function register(host) {\n  host.log("loaded");\n` +
    `  // e.g. host.registerEngineDetector({ name: "MyEngine", detect(root) { /* return a claim or null */ } });\n}\n`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
    fs.writeFileSync(path.join(dir, "index.mjs"), stub, "utf8");
    return { ok: true, id: safe };
  } catch (e) { return { ok: false, errors: [String(e?.message || e)] }; }
}

export function ensureBuiltins() {
  if (registry.engineDetectors.length) return;
  try { registerBuiltinDetectors(createHost("builtin", { builtins, log: logFn })); }
  catch (e) { logFn("builtin detectors failed: " + (e?.stack || e)); }
}

/** Scan each plugins/<id>/manifest.json → validated descriptors (bad manifests kept with errors, never thrown). */
export function discoverPlugins({ dir: root = PLUGINS_DIR } = {}) {
  let names;
  // a junction / link to a folder too (an author's working copy, mklink /J — inventory 33)
  const folder = (e) => e.isDirectory() || (e.isSymbolicLink() && (() => { try { return fs.statSync(path.join(root, e.name)).isDirectory(); } catch { return false; } })());
  try { names = fs.readdirSync(root, { withFileTypes: true }).filter(folder).map((e) => e.name); }
  catch { return []; }
  const out = [];
  for (const name of names) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const dir = path.join(root, name);
    const raw = readJSON(path.join(dir, "manifest.json"));
    if (!raw) {
      // a manifest that doesn't read is shown with its error, not dropped without a word (inventory 33)
      if (fs.existsSync(path.join(dir, "manifest.json"))) out.push({ dir, name, ok: false, errors: ["manifest.json is not valid JSON"], manifest: null, game: null });
      continue;
    }
    const { ok, errors, manifest } = validateManifest(raw, name);
    // a game description (roadmap D1) is checked with the manifest, so a broken one shows in the plugin list
    const game = ok && manifest.contributes.game !== undefined ? readDescription(dir, manifest.contributes.game) : null;
    if (game && !game.ok) errors.push(...game.errors.map((e) => `${manifest.contributes.game}: ${e}`));
    out.push({ dir, name, ok: ok && (!game || game.ok), errors, manifest: manifest || null, game: game?.desc || null });
  }
  return out;
}

let loadSeq = 0;   // cache-buster for re-import() on rebuild (ESM modules can't be hot-unloaded)

// A plugin's main is imported as `index.mjs?v=N`, but a module it imports (`./english.mjs`) would resolve without the
// query and stay the first one loaded until the app restarts. A resolve hook passes the importer's `?v=N` on to every
// file inside a plugin's own folder — never to a module outside it (a core module twice would be two of its state).
// Node ≥ 22.15 / 23.5 (`module.registerHooks`, in-thread); an older Node keeps the old behaviour.
const pluginRoots = new Set();
let hooked = false;
// "..x.mjs" is a file of the plugin, not a way out of it (inventory 17, unconfirmed: Reload kept its old copy)
const inside = (p, root) => { const r = path.relative(root, p); return !!r && r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r); };
function hookPluginImports() {
  if (hooked || typeof nodeModule.registerHooks !== "function") return;
  hooked = true;
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      const v = /\?v=\d+$/.exec(context.parentURL || "")?.[0];
      if (!v || !r?.url?.startsWith("file:") || r.url.includes("?")) return r;
      let p;
      try { p = fileURLToPath(r.url); } catch { return r; }
      for (const root of pluginRoots) if (inside(p, root)) return { ...r, url: r.url + v };
      return r;
    },
  });
}

/** Register a plugin's declarative contributions from its files (themes / i18n / python / UI arrays). */
function applyDeclarative(p, host) {
  const c = p.manifest.contributes || {};
  // only lists — what deriveCapabilities counts (a string isn't one); a theme / language only by a name, never a path (DEF-35)
  const list = (v) => (Array.isArray(v) ? v : []), names = (v) => list(v).filter(declarativeName);
  for (const name of names(c.themes)) {
    try { host.registerTheme(name, fs.readFileSync(path.join(p.dir, "themes", name + ".css"), "utf8")); } catch { /* */ }
  }
  for (const lang of names(c.messages)) {
    const obj = readJSON(path.join(p.dir, "i18n", lang + ".json")); if (obj) host.registerMessages(lang, obj);
  }
  for (const tool of list(c.pythonTools)) host.registerPythonTool(tool, path.join(p.dir, "py", tool));
  const extra = readJSON(path.join(p.dir, "contributions.json")) || {};
  for (const kind of ["toolbar", "sidebar", "settings", "toolPages"]) {
    for (const spec of [...list(c[kind]), ...list(extra[kind])]) host.registerContribution(kind === "toolPages" ? "toolPage" : kind, spec);
  }
}

/** `dir` = the plugins folder (tests pass their own; the app's is PLUGINS_DIR). One load at a time: a Reload and a consent
 *  (or two windows) each cleared the registry and then registered, interleaved — every plugin twice (inventory 17 #4). */
let loading = Promise.resolve();
export function loadPlugins(opts = {}) {
  const run = loading.then(() => loadPluginsNow(opts));
  loading = run.catch(() => {});
  return run;
}
async function loadPluginsNow({ dir = PLUGINS_DIR } = {}) {
  clear();
  loadSeq++;
  try { await registerBuiltins(createHost("builtin", { builtins, log: logFn })); }
  catch (e) { logFn("builtins failed: " + (e?.stack || e)); }

  const state = loadState(dir);
  const disc = discoverPlugins({ dir });
  const loaded = [];
  let described = null;                                    // src/described/plugin.mjs, imported when a plugin needs it
  const games = async () => (described ||= await import("../described/plugin.mjs"));
  for (const p of disc) {
    if (!p.ok) { logFn(`plugin ${p.name}: invalid manifest (${p.errors.join("; ")})`); continue; }
    const st = state[p.manifest.id];
    if (!st || !st.enabled || st.consentedVersion !== p.manifest.version) continue;   // not consented → inactive
    const before = snapshot();                              // a plugin that fails half-way leaves nothing (inventory 17 #2)
    try {
      const registerGame = p.manifest.main ? (await games()).registerCodeGame : null;   // host.registerGame (roadmap D2)
      const plog = (m) => { logFn(m); remember(p.manifest.id, m); };
      const host = createHost(p.manifest.id, { builtins, log: plog, registerGame, plugin: { name: p.manifest.name, version: p.manifest.version } });
      applyDeclarative(p, host);
      if (p.game) (await games()).registerDescribed(host, p.game);   // no code: the core registers the description (src/described/)
      if (p.manifest.main) {
        pluginRoots.add(path.resolve(p.dir));
        hookPluginImports();
        // a real file URL: a hand-built "file://" + path broke on a "#" or "%" in the folder (inventory 17 #1)
        const entry = pathToFileURL(path.join(p.dir, p.manifest.main)).href + "?v=" + loadSeq;
        const mod = await import(entry);
        if (typeof mod.register === "function") await mod.register(host);
      }
      loaded.push(p.manifest.id);
    } catch (e) {
      restore(before);                                     // its theme, messages, endpoints… and a built-in it replaced back
      logFn(`plugin ${p.name} failed to load: ${e?.stack || e}`); remember(p.manifest.id, `failed to load: ${e?.stack || e}`);
    }
  }
  bumpVersion();
  return { loaded, plugins: pluginList(disc, state) };
}

/** UI-facing list of all discovered plugins + their enable/consent state. */
export function pluginList(disc = discoverPlugins(), state = loadState()) {
  return disc.map((d) => ({
    id: d.manifest?.id || d.name, name: d.manifest?.name || d.name, version: d.manifest?.version || "",
    description: d.manifest?.description || "", author: d.manifest?.author || "",
    ok: d.ok, errors: d.errors, capabilities: d.manifest?.capabilities || [],
    enabled: !!state[d.manifest?.id]?.enabled,
    consented: !!d.manifest && state[d.manifest.id]?.consentedVersion === d.manifest.version,
  }));
}
