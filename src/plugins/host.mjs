// The plugin SDK. `createHost(pluginId)` returns the object a plugin's `register(host)` receives (and that
// the built-ins in builtin/* use too). Every registration is validated, wrapped in try/catch (a malformed
// registration is logged + skipped, never fatal), and stamped with the owning pluginId. Endpoint paths are
// auto-namespaced under /api/x/<id>/ so a plugin can't shadow a core route.
import { registry } from "./registry.mjs";

// `registerGame` = the core's registration of a code plugin's game (src/described/plugin.mjs registerCodeGame), passed
// in by load.mjs so this module stays free of the server (the CLI loads it too).
export function createHost(pluginId, { builtins = {}, log = () => {}, registerGame = null, plugin = null } = {}) {
  const wrap = (label, fn) => { try { fn(); } catch (e) { log(`register error (${label}) in ${pluginId}: ${e?.message || e}`); } };
  // Wrap a plugin handler so a throw is logged with provenance (the route layer still catches + 500s).
  const guardHandler = (handler) => async (...args) => {
    try { return await handler(...args); } catch (e) { log(`handler error in ${pluginId}: ${e?.stack || e}`); throw e; }
  };
  let gameRegistered = false;
  const host = {
    pluginId,
    // the plugin's own name and version from its manifest — the core names the plugin a game is supported by (D2)
    plugin: Object.freeze({ id: pluginId, name: plugin?.name || pluginId, version: plugin?.version || null }),
    builtins,                                   // built-in claim fns, so an override plugin can compose them
    appVersion: 1,
    log: (m) => log(`[${pluginId}] ${m}`),

    registerEngineDetector(def) {
      wrap("engineDetector", () => {
        if (!def || !def.name || typeof def.detect !== "function") throw new Error("needs { name, detect() }");
        registry.engineDetectors.push({
          pluginId, name: def.name, label: def.label ? String(def.label) : "", priority: def.priority || 0, override: !!def.override,
          detect: def.detect, detectLocalization: def.detectLocalization, recommend: def.recommend, quickDetect: def.quickDetect,
        });
      });
    },
    registerTranslationProvider(name, impl) {
      wrap("provider", () => {
        if (!name || typeof impl?.translate !== "function") throw new Error("needs name + translate()");
        registry.providers.set(name, { pluginId, name, translate: impl.translate, translateMany: impl.translateMany || null });
      });
    },
    registerExtractor(engineName, fn) {
      wrap("extractor", () => {
        if (!engineName || typeof fn !== "function") throw new Error("needs engine + fn");
        registry.extractors.set(engineName, { pluginId, fn });
      });
    },
    registerInstaller(engineName, impl) {
      wrap("installer", () => {
        if (!engineName || typeof impl?.install !== "function") throw new Error("needs engine + install()");
        const opt = (k) => (typeof impl[k] === "function" ? impl[k] : null);
        registry.installers.set(engineName, { pluginId, install: impl.install, uninstall: impl.uninstall, status: impl.status,
          package: opt("package"), fonts: opt("fonts"), cachedFonts: opt("cachedFonts"), ownFonts: impl.ownFonts === true, check: opt("check"), live: opt("live"), reload: opt("reload"),
          textures: opt("textures"), textureOriginals: opt("textureOriginals"), separateLocale: opt("separateLocale"), overflows: opt("overflows") });
      });
    },
    registerEndpoint(method, path, handler) {
      wrap("endpoint", () => {
        if (!path || typeof handler !== "function") throw new Error("needs path + handler");
        // only under its own /api/x/<id>/: a path in another plugin's namespace took that plugin's endpoint (the first match
        // serves), and one method + path once (inventory 17 #3)
        const own = `/api/x/${pluginId}/`, p = String(path), m = (method || "GET").toUpperCase();
        const mine = p.startsWith(own) || p === own.slice(0, -1);       // "/api/x/<id>" itself is the plugin's too (review 7)
        if (p.startsWith("/api/x/") && !mine) throw new Error(`${p} is outside the plugin's own ${own}`);
        const ns = mine ? p : own + p.replace(/^\/+/, "");
        if (registry.endpoints.some((e) => e.method === m && e.path === ns)) throw new Error(`${m} ${ns} is registered already`);
        registry.endpoints.push({ pluginId, method: m, path: ns, handler: guardHandler(handler) });
      });
    },
    registerPythonTool(name, scriptPath) {
      wrap("pythonTool", () => { if (!name || !scriptPath) throw new Error("needs name + path"); registry.pythonTools.set(name, { pluginId, script: scriptPath }); });
    },
    registerTheme(name, css) {
      wrap("theme", () => { if (!name || !css) throw new Error("needs name + css"); registry.themes.set(name, { pluginId, css: String(css) }); });
    },
    registerMessages(lang, obj) {
      wrap("messages", () => { if (!lang || !obj || typeof obj !== "object") throw new Error("needs lang + obj"); registry.messages.push({ pluginId, lang, obj }); });
    },
    registerContribution(kind, spec) {
      wrap("contribution", () => { if (!kind || !spec) throw new Error("needs kind + spec"); registry.contributions.push({ pluginId, kind, spec }); });
    },
    // A game with code (roadmap D2): { name, engine?, match, source, languages, slots?, blocks?, read, write, files? } —
    // src/described/code.mjs. The core does the extraction, the install with backups and the read-back, the check, the
    // package and the removal; the engine is "plugin:<id>". One game per plugin.
    registerGame(spec) {
      wrap("game", () => {
        if (typeof registerGame !== "function") throw new Error("a game is registered only by a loaded plugin");
        if (gameRegistered) throw new Error("one game per plugin");
        registerGame(host, spec);
        gameRegistered = true;
      });
    },
  };
  return host;
}
