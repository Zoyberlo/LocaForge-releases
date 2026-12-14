// The in-memory extension registry — the heart of the plugin system. Built-ins (src/plugins/builtin/*) and
// consented user plugins (plugins/<id>/) all register here at server start via the host SDK (host.mjs), and
// every dispatch site reads from here instead of a hardcoded if/else: engine detection (analyze.mjs +
// steam.mjs), localization, recommendation, translation providers, extract/install, and plugin HTTP
// endpoints. Zero-dep so the CLI (src/index.mjs) can use it too.
//
// Each registration is tagged with its owning `pluginId` for provenance + failure isolation. On enable/
// disable the whole registry is cleared and rebuilt (ESM modules can't be unloaded), and `version` is
// bumped so callers (analysis cache, the frontend contributions fetch) know to refresh.

export const registry = {
  engineDetectors: [],    // {pluginId, name, label, priority, override, detect, detectLocalization, recommend, quickDetect}
  providers: new Map(),   // name        -> {pluginId, translate, translateMany}
  extractors: new Map(),  // engineName  -> {pluginId, fn}
  installers: new Map(),  // engineName  -> {pluginId, install, uninstall, status, package?, fonts?, cachedFonts?, check?}
  endpoints: [],          // {pluginId, method, path, handler}
  pythonTools: new Map(), // name        -> {pluginId, script}   (absolute path to the .py)
  themes: new Map(),      // name        -> {pluginId, css}
  messages: [],           // {pluginId, lang, obj}
  contributions: [],      // {pluginId, kind, spec}   (kind: toolbar|sidebar|settings|toolPage|page)
  version: 0,
};

/** Wipe every registration (used before a rebuild). Does NOT reset `version`. */
export function clear() {
  registry.engineDetectors = [];
  registry.providers.clear();
  registry.extractors.clear();
  registry.installers.clear();
  registry.endpoints = [];
  registry.pythonTools.clear();
  registry.themes.clear();
  registry.messages = [];
  registry.contributions = [];
}

/** A copy of every registration (not `version`) — a plugin that fails half-way is rolled back to it, so a built-in it
 *  replaced (the same key of a Map) comes back too (inventory 17 #2). */
export function snapshot() {
  return Object.fromEntries(Object.entries(registry).filter(([k]) => k !== "version")
    .map(([k, v]) => [k, v instanceof Map ? new Map(v) : [...v]]));
}
export function restore(s) {
  for (const [k, v] of Object.entries(s)) {
    if (registry[k] instanceof Map) { registry[k].clear(); for (const [a, b] of v) registry[k].set(a, b); }
    else registry[k] = [...v];
  }
}

/** Bump the registry version — invalidates the analysis cache + tells the frontend to refetch contributions. */
export function bumpVersion() { registry.version++; return registry.version; }

// Run a registered function defensively — a throwing detector/provider just doesn't participate, it can't
// take the server down. Returns `fallback` on error.
function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { try { console.error("[plugin]", e?.message || e); } catch { /* */ } return fallback; }
}

// ---- engine detection (priority-ordered, supports override) ----
const byPriority = (list) => [...list].sort((a, b) => (b.priority || 0) - (a.priority || 0));

/** Detect the engine at `root`: highest-priority detector whose `detect()` returns a real claim wins. */
export function detectEngine(root) {
  for (const d of byPriority(registry.engineDetectors)) {
    if (typeof d.detect !== "function") continue;
    const claim = safe(() => d.detect(root));
    if (claim && claim.engine && claim.engine.name && claim.engine.name !== "Unknown") return claim;
  }
  return { engine: { name: "Unknown", confidence: "low", evidence: ["engine not recognized"] } };
}

/** Pick the highest-priority detector for `name` that implements `method` (so an override-detect-only
 *  plugin still falls through to the built-in's localization/recommendation). */
function pickDetector(name, method) {
  return byPriority(registry.engineDetectors).find((d) => d.name === name && typeof d[method] === "function") || null;
}

/** Localization for an already-detected engine — delegates to the winning detector's detectLocalization. */
export function localizationFor(name, facts) {
  const d = pickDetector(name, "detectLocalization");
  return d ? safe(() => d.detectLocalization(facts)) : null;
}

/** Structured recommendation (flags/enums, no prose) for the detected engine. */
export function recommendFor(facts) {
  const name = facts?.engine?.name;
  const d = name ? pickDetector(name, "recommend") : null;
  return d ? safe(() => d.recommend(facts), { supported: false, engine: name }) : { supported: false, engine: name || "Unknown" };
}

/** The name to show for an engine: its detector's `label` when it has one (a described game, "plugin:<id>": the game's
 *  real engine, "GameMaker"), else the name itself. */
export function engineLabel(name) {
  const d = registry.engineDetectors.find((x) => x.name === name && x.label);
  return d ? d.label : name;
}

/** Fast file-signature engine tag for the game list — first detector whose quickDetect() claims wins. */
export function quickEngine(dir) {
  for (const d of byPriority(registry.engineDetectors)) {
    if (typeof d.quickDetect !== "function") continue;
    const name = safe(() => d.quickDetect(dir));
    if (name) return name;
  }
  return "Unknown";
}

// ---- providers / extractors / installers ----
export function getProvider(name) { return registry.providers.get(name) || null; }
export function getExtractor(engineName) { return registry.extractors.get(engineName) || null; }
export function getInstaller(engineName) { return registry.installers.get(engineName) || null; }
export function getPythonTool(name) { return registry.pythonTools.get(name) || null; }

// ---- plugin HTTP endpoints ----
/** Find a registered plugin endpoint matching (method, pathname). Exact path match; method "*" = any. */
export function matchEndpoint(method, pathname) {
  return registry.endpoints.find((e) => (e.method === "*" || e.method === method) && e.path === pathname) || null;
}
