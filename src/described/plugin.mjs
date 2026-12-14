// A plugin game (roadmap D1 / D2) registered as an engine. A manifest's `contributes.game` (a JSON description, no code)
// and a code plugin's `host.registerGame(spec)` both end here as an adapter (adapter.mjs), and this registers for it an
// engine detector, an extractor and an installer (with the one-click check), under the engine name "plugin:<id>". There
// is one per plugin, since two GameMaker games must not share an installer; the detector's `label` (the game's real
// engine) is what the interface shows. Server-only: imported by load.mjs loadPlugins.
import fs from "node:fs";
import path from "node:path";
import * as store from "../translate/store.mjs";
import { startJob, logLine } from "../server/util.mjs";
import { saveSource, nothingFound } from "../server/extract.mjs";
import { forGame } from "../plugins/builtin/services.mjs";
import { descriptionAdapter } from "./adapter.mjs";
import { codeAdapter } from "./code.mjs";
import { installSlot, removeSlot, installedBy } from "./install.mjs";
import { checkDescribed } from "./check.mjs";

export const describedEngine = (id) => `plugin:${id}`;
const isUk = (c) => /^uk([-_]|$)/i.test(c);

/** A JSON description (D1). */
export function registerDescribed(host, desc) { return registerGameAdapter(host, descriptionAdapter(desc)); }

/** A code plugin's game (D2): `spec` from `host.registerGame` (code.mjs checks it; its errors throw). */
export function registerCodeGame(host, spec) { return registerGameAdapter(host, codeAdapter(spec, { log: host.log })); }

export function registerGameAdapter(host, g) {
  const id = host.pluginId, engine = describedEngine(id), by = engine;
  const label = g.engine || g.name;
  const isos = [...new Set(Object.values(g.languages))];
  // what the game page needs to know (the slots and their languages), in the analysis as `described`
  // `pluginName` / `pluginVersion` = the manifest's: the library and the game page say which plugin supports the game (D2)
  const described = { plugin: id, pluginName: host.plugin?.name || id, pluginVersion: host.plugin?.version || null,
    name: g.name, engine: g.engine, source: g.source, slots: g.slots, languages: g.languages, formats: g.formats, builds: g.builds || [] };
  const has = (root) => { try { return g.matches(root); } catch { return false; } };

  host.registerEngineDetector({
    name: engine, label, priority: 50,                            // above the built-ins: a plugin game is about ONE game
    detect: (root) => (has(root)
      ? { engine: { name: engine, label, confidence: "high", evidence: [`${g.name} (plugin ${id}): ${g.matchFiles.join(", ")}`] }, described }
      : null),
    detectLocalization: () => ({ system: `plugin: ${g.name}`, locales: isos, ukrainianPresent: isos.some(isUk), source: g.languages[g.source] }),
    recommend: () => ({ supported: true, described: true, engine, label, plugin: id, name: g.name, alreadyHas: isos.some(isUk) }),
    quickDetect: (dir) => (has(dir) ? engine : null),
  });

  host.registerExtractor(engine, ({ appid, name, analysis }) => {
    const root = analysis?.root;
    if (!root || !has(root)) return null;
    startJob("extract:" + appid, async (onP) => {
      onP(10, 100);
      const ex = g.extract(root);
      const total = ex.files.reduce((n, f) => n + f.entries.length, 0);
      let diff = null, kept = false;
      if (total) diff = saveSource(appid, name, ex);
      else kept = nothingFound(appid, name, analysis);       // a project with text is kept (DEF-30)
      onP(100, 100);
      return { total, diff, ...(kept ? { kept } : {}) };
    });
    return { extracting: true };
  });

  // the project's translation keyed as the plugin's lines are ("group\0key"), as the text goes into the game
  const translations = (appid, target) => {
    const tr = new Map();
    for (const f of store.buildView(appid, target)?.files || []) for (const e of f.entries) if (e.target) tr.set(`${f.file}\u0000${e.key}`, forGame(e.target));
    return tr;
  };
  const slotOf = (b) => (g.slots.includes(b.slot) ? b.slot : g.slots[0]);
  const rootOf = (b) => { const r = b.analysis?.root; return r && has(r) ? r : null; };
  const notHere = { error: `this folder is not ${g.name}` };

  host.registerInstaller(engine, {
    install(b) {
      const root = rootOf(b), slot = slotOf(b), tr = translations(b.appid, b.target || "uk");
      if (!root) return notHere;
      if (!tr.size) return { error: "nothing translated yet" };
      startJob("install:" + b.appid, async (onP) => {
        onP(10, 100);
        const r = installSlot(g, root, slot, tr, { by, meta: { appid: String(b.appid) } });
        logLine(`${engine} install: slot ${slot} (${r.count} of ${r.lines} lines, ${r.files} file(s))`);
        onP(100, 100);
        return r;
      });
      return { installing: true };
    },
    uninstall(b) { const root = rootOf(b); return root ? removeSlot(root, by) : notHere; },
    // what is installed ({ slot, lines, check?, at }) or null: the game page shows the slot, and the check's pseudo-translation as such
    status({ root }) { return root && has(root) ? installedBy(root, by) : null; },
    // the player package: the slot's files laid out like the game folder (the package's installer backs up what they replace)
    async package(b, { stageDir }) {
      const root = rootOf(b), slot = slotOf(b), tr = translations(b.appid, b.target || "uk");
      if (!root) return notHere;
      if (!tr.size) return { error: "nothing translated yet" };
      const built = g.build(root, slot, tr);
      for (const f of built.files) {
        const p = path.join(stageDir, "files", ...f.rel.split("/"));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, f.data);
      }
      return { count: built.count, slot: g.languages[slot] || slot, play: "slot", check: g.matchFiles, checkCreated: true };   // DEF-40
    },
    // the one-click check (check.mjs): a pseudo-translation in and out of the real game; `keep` leaves it in
    check(b, { onP } = {}) { return checkDescribed(g, b.analysis?.root, { slot: slotOf(b), by, keep: !!b.keep, onP }); },
  });
}
