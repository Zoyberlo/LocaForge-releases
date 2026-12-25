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
import { readRecord } from "../install/record.mjs";
import { keepFont } from "../fonts/game.mjs";
import { writePng } from "../fonts/png.mjs";
import { writeFileAtomic } from "../server/util.mjs";

export const describedEngine = (id) => `plugin:${id}`;
const BITMAP_V = 1, fontsFile = (appid) => path.join(store.paths(appid).dir, "fonts.json");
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
  // `newLanguage` = a language the translation adds ({ code, iso }, first in `slots`) — until the game has files of it that
  // aren't ours (`taken`): then it is no slot, and the game counts as having that language
  const nl = g.newLanguage || null;
  const ours = (root) => { const r = readRecord(root); return r?.by === by ? r.created : []; };
  const taken = (root) => (nl ? g.taken(root, ours(root)) : []);
  const describedAt = (root) => {
    const has = taken(root);
    return { plugin: id, pluginName: host.plugin?.name || id, pluginVersion: host.plugin?.version || null,
      name: g.name, engine: g.engine, source: g.source, slots: has.length ? g.slots.filter((c) => c !== nl.code) : g.slots,
      languages: nl ? { ...g.languages, [nl.code]: nl.iso } : g.languages, formats: g.formats, builds: g.builds || [], ...(g.fonts ? { fonts: true } : {}),
      ...(nl ? { newLanguage: { ...nl, ...(has.length ? { taken: has.slice(0, 3) } : {}) } } : {}) };
  };
  const localesOf = (d) => (d?.newLanguage?.taken ? [...isos, nl.iso] : isos);
  const has = (root) => { try { return g.matches(root); } catch { return false; } };

  host.registerEngineDetector({
    name: engine, label, priority: 50,                            // above the built-ins: a plugin game is about ONE game
    detect: (root) => (has(root)
      ? { engine: { name: engine, label, confidence: "high", evidence: [`${g.name} (plugin ${id}): ${g.matchFiles.join(", ")}`] }, described: describedAt(root) }
      : null),
    detectLocalization: (facts) => ({ system: `plugin: ${g.name}`, locales: localesOf(facts?.described), ukrainianPresent: localesOf(facts?.described).some(isUk), source: g.languages[g.source] }),
    recommend: (facts) => ({ supported: true, described: true, engine, label, plugin: id, name: g.name, alreadyHas: localesOf(facts?.described).some(isUk) }),
    quickDetect: (dir) => (has(dir) ? engine : null),
  });

  host.registerExtractor(engine, ({ appid, name, analysis }) => {
    const root = analysis?.root;
    if (!root || !has(root)) return null;
    startJob("extract:" + appid, async (onP) => {
      onP(10, 100);
      const ex = g.extract(root);
      if (taken(root).length) ex.locales = [...ex.locales, nl.iso];   // the project's languages stand for the game's in the analysis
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
        const r = installSlot(g, root, slot, tr, { by, meta: { appid: String(b.appid) }, ...(Array.isArray(b.fonts) ? { fonts: b.fonts.map(String) } : {}) });
        logLine(`${engine} install: slot ${slot} (${r.count} of ${r.lines} lines, ${r.files} file(s)${r.fonts ? `, letters added to ${r.fonts} font(s)` : ""})`);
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
      const built = g.build(root, slot, tr, { ours: ours(root) });
      for (const f of built.files) {
        const p = path.join(stageDir, "files", ...f.rel.split("/"));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, f.data);
      }
      const added = nl?.code === slot;
      // the new language's own folders ("i18n/uk-UA"): what a player without the installer deletes (src/package/build.mjs)
      const ownDirs = !added ? [] : [...new Set(built.files.map((f) => f.rel.split("/")).map((s) => s.slice(0, s.slice(0, -1).findIndex((x) => x.toLowerCase() === slot.toLowerCase()) + 1).join("/")).filter(Boolean))];
      // the letters added to the game's bitmap fonts stay on this PC: their loose copies hold the game's own art (step 5)
      return { ownDirs, ...(g.fonts ? { warnings: ["bitmapFonts"] } : {}), count: built.count, slot: (added ? nl.iso : g.languages[slot]) || slot, play: added ? "language" : "slot", check: g.matchFiles, checkCreated: true };   // DEF-40
    },
    // the game's bitmap fonts: which letters each lacks and gets (fonts.mjs) → fonts.json, as the other engines' scans; the
    // preview draws from the kept `.fnt` (`id`) and the font's part of the picture (`pic`), letters already in
    ...(g.fonts ? {
      async fonts(b, { onP } = {}) {
        const root = rootOf(b);
        if (!root) return notHere;
        onP?.(10, 100);
        const keep = (row, fnt, picture) => { row.id = keepFont(b.appid, Buffer.from(fnt, "utf8")); row.pic = picture && keepFont(b.appid, writePng(picture)); };
        const { rows } = g.fonts(root, { onFont: keep });
        const result = { v: BITMAP_V, key: g.fontsKey, kind: "bitmap", at: Date.now(), buildid: store.getGame(b.appid)?.buildid || null, rows, defaults: rows.filter((r) => r.added.length).map((r) => r.path) };
        if (store.getGame(b.appid)) writeFileAtomic(fontsFile(b.appid), JSON.stringify(result));
        return result;
      },
      cachedFonts({ appid }) {                                       // another version of the plugin may name other fonts
        try { const c = JSON.parse(fs.readFileSync(fontsFile(appid), "utf8")); return c.v === BITMAP_V && c.key === g.fontsKey ? c : null; } catch { return null; }
      },
    } : {}),
    // the one-click check (check.mjs): a pseudo-translation in and out of the real game; `keep` leaves it in
    check(b, { onP } = {}) { return checkDescribed(g, b.analysis?.root, { slot: slotOf(b), by, keep: !!b.keep, onP }); },
  });
}
