// Built-in server services registered on the registry: translation providers (Google, Ollama, and with the user's own
// key Gemini, DeepL, Claude, GPT), per-engine
// extractors (Unity, Unreal), and per-engine installers (Unity runtime overlay, Unreal override pak). The
// routes dispatch through getProvider/getExtractor/getInstaller, so a plugin adding an engine or provider
// registers the same shapes. The real workers are unchanged — this only wires them into the registry.
import fs from "node:fs";
import path from "node:path";
import * as store from "../../translate/store.mjs";
import { logLine, startJob, writeFileAtomic, runPsScript, runPyScript } from "../../server/util.mjs";
import { gtranslate, gtranslateMany } from "../../translate/gtranslate.mjs";
import { ollamaTranslate, ollamaMany } from "../../translate/ollama.mjs";
import { geminiTranslate, geminiTranslateMany } from "../../translate/gemini.mjs";
import { deeplTranslate, deeplTranslateMany } from "../../translate/deepl.mjs";
import { claudeTranslate, claudeTranslateMany } from "../../translate/claude.mjs";
import { openaiTranslate, openaiTranslateMany } from "../../translate/openai.mjs";
import { getKey } from "../../translate/mtkeys.mjs";
import { startUnityExtract, startUnrealExtract, startGodotExtract, unitySource } from "../../server/extract.mjs";
import { installUnityRuntime, uninstallUnityRuntime, unityRuntimeInstalled, packageUnityRuntime, liveUpdateUnity, liveLookUnity, readOverflowsUnity, installedDoorstop } from "../../install/unity.mjs";
import { readRecord, inUseError } from "../../install/record.mjs";
import { separateLocaleEligibility } from "../../install/locale.mjs";
import { pseudoView } from "../../install/pseudo.mjs";
import { gameFontForms } from "../../fonts/forms.mjs";
import { isStoryKey } from "../../ink/story.mjs";
import { isRussian, NO_RUSSIAN } from "../../translate/russian.mjs";
import { pythonReady } from "../../server/python.mjs";
import { steamBuildId } from "../../detect/steam.mjs";
import { cpp2ilNeed, cpp2ilReady, cpp2ilInstallable } from "../../server/cpp2il.mjs";

/** The text as it goes INTO the game: ʼ (U+02BC, the apostrophe letter Ukrainian orthography prefers) becomes ’
 *  (U+2019) — almost no game font has ʼ (a box in its place), every Cyrillic font has ’. The project keeps ʼ. */
export const forGame = (s) => String(s).replace(/\u02BC/g, "\u2019");
const viewForGame = (view) => ({ ...view, files: view.files.map((f) => ({ ...f, entries: f.entries.map((e) => (e.target ? { ...e, target: forGame(e.target) } : e)) })) });

/** The game's fonts as last scanned (projects/<appid>/fonts.json — a cache of game data, not part of copies). */
const fontsCache = (appid) => path.join(store.paths(appid).dir, "fonts.json");
function readFonts(appid) { try { return JSON.parse(fs.readFileSync(fontsCache(appid), "utf8")); } catch { return null; } }
// An Unreal scan's rows name each font at its engine path (a pak's mount point joined, DEF-61, 2026-12-04): a cache
// written before (no `v`) may name a deep-mounted chunk's font where the engine never looks — it reads as no scan yet.
// a cache's version: 3 = the rows carry the kept font's `id` (the Fonts tab's preview, src/fonts/game.mjs — 2026-12-12)
const UE_FONTS_V = 3, GD_FONTS_V = 1, UNITY_FONTS_V = 1;
const ueFonts = (appid) => { const c = readFonts(appid); return c?.v === UE_FONTS_V ? c : null; };
const versioned = (v) => (appid) => { const c = readFonts(appid); return c?.v === v ? c : null; };
/** The game fonts' Ukrainian letter forms for an IL2CPP game's separate locale (DEF-269): read from the fonts the last
 *  fonts scan kept (`../../fonts/forms.mjs`) — no scan, none (the fonts as they are). The Mono plugin has no GlyphForms yet. */
const unityFontForms = (appid, el) => (el?.il2cpp ? gameFontForms(appid, versioned(UNITY_FONTS_V)(appid)?.rows || []) : []);
/** The replacement files for the fonts the user chose (`b.fonts`: paths) — scanned first when there is no scan yet — and for
 *  the person's own font files (src/fonts/own.mjs), which every install and package takes (`b.noOwnFonts` = none) and
 *  which go before the free donor. An own font whose game font is gone (an update) is refused by name: the scan is read
 *  again first, since the cache may be of another build. */
async function chosenFonts(b, a, keyHex) {
  const { ownFonts, ownFontBytes } = await import("../../fonts/own.mjs");
  const own = b.noOwnFonts === true ? [] : ownFonts(b.appid), ownPaths = new Set(own.map((f) => f.path.toLowerCase()));
  const want = new Set((Array.isArray(b.fonts) ? b.fonts : []).map((p) => String(p).toLowerCase()).filter((p) => !ownPaths.has(p)));
  if (!want.size && !own.length) return [];
  const { scanUnrealFonts, fontReplacementFiles, ownReplacementFiles } = await import("../../unreal/fonts.mjs");
  const at = (rows, p) => rows.find((r) => r.path.toLowerCase() === p.toLowerCase());
  let rows = ueFonts(b.appid)?.rows || scanUnrealFonts(a.root, keyHex);
  if (own.some((f) => !at(rows, f.path))) rows = scanUnrealFonts(a.root, keyHex);
  const gone = own.filter((f) => !at(rows, f.path));
  if (gone.length) throw Object.assign(new Error(`the game no longer has the font your file replaces: ${gone.map((f) => `${f.path} (${f.name})`).join(", ")} — take your font off it`), { code: "own-font-gone" });
  return [...await fontReplacementFiles(rows.filter((r) => want.has(r.path.toLowerCase()))),
    ...ownReplacementFiles(own.map((font) => ({ row: at(rows, font.path), font, bytes: ownFontBytes(b.appid, font) })))];
}

/** Stage E: the project's edited textures as a staging step for the Unity install / package (src/textures/store.mjs —
 *  into XUnity's Texture folder under their XUnity names), or null when none can go in. */
async function unityTextures(appid, target) {
  const { editedTextures, stageTextures } = await import("../../textures/store.mjs");
  return editedTextures(appid).some((t) => !t.dupes) ? (stage) => stageTextures(appid, target, stage) : null;
}

/** Write `data` at `rel` (a "/" path) under `dir`. */
function put(dir, rel, data) { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); }
const posixRel = (from, to) => path.relative(from, to).split(path.sep).join("/");
/** Unreal installs by file and key: { "<target>.locres\0namespace::key": translation } — one map by key alone wrote a
 *  line of Game.locres into Dialogue.locres too when both had "::Start" (the last file won; inventory 23). */
function unrealMap(appid, target) {
  const view = store.buildView(appid, target), map = {};
  for (const f of view?.files || []) for (const e of f.entries) if (e.target) map[`${f.file}\0${e.key}`] = forGame(e.target);
  return map;
}
/** Godot's `.translation` lines: [{ file, key, source, target }], every line translated or not — the install writes each
 *  element of the compiled file by its line's key, and a key the game's file lacks by its text (../../godot/install.mjs
 *  `elementTargets`); `file` = the line's table (ui.csv → the ui.<slot>.translation, 6b #4). Not the ink story's lines (key `ink_` + 12 hex, `isStoryKey` in src/ink/story.mjs; a game's own `ink_pen` is a line): they go in by their key through
 *  `godotStory`, so a story's "Okay" never translates a menu's. `view` = the project's (or the pseudo-translation's). */
function godotLines(view) {
  const lines = [];
  for (const f of view?.files || []) for (const e of f.entries) {
    if (!isStoryKey(e.key)) lines.push({ file: f.file, key: e.key, source: e.source, target: e.target ? forGame(e.target) : "" });
  }
  return lines;
}
/** The ink story's lines: Map("group\0key" → { source, target }) — `view` = the project's (or the pseudo-translation's). */
function godotStory(view) {
  const story = new Map();
  for (const f of view?.files || []) for (const e of f.entries) if (isStoryKey(e.key) && e.target) story.set(`${f.file}\u0000${e.key}`, { source: e.source, target: forGame(e.target) });
  return story;
}
/** The pseudo-translation's map (roadmap B7: the check in the game) — every line with words, translated or not, keyed
 *  the way the engine installs (`keyOf`: Unreal's key; Godot takes the pseudo view's lines, `godotLines`). */
function pseudoMap(appid, target, keyOf) {
  const map = {};
  for (const f of pseudoView(store.buildView(appid, target)).files) for (const e of f.entries) if (e.target) map[keyOf(e, f)] = e.target;
  return map;
}
// A pseudo-translation installed as a check (roadmap B7): Unity says so in its install record (`meta.check`); Unreal and
// Godot keep a marker beside the Godot backup (projects/_installs/<appid>/check.json) — written by a pseudo install,
// removed by a real install or a removal. The install status then answers { check: true } (the game page's warning).
const checkMark = (appid) => path.join(path.dirname(store.paths(appid).dir), "_installs", store.safeSeg(appid), "check.json");
function markCheck(appid, on) {
  if (!on) { try { fs.rmSync(checkMark(appid), { force: true }); } catch { /* */ } return; }
  fs.mkdirSync(path.dirname(checkMark(appid)), { recursive: true });
  writeFileAtomic(checkMark(appid), JSON.stringify({ check: true, at: new Date().toISOString() }));
}
const isCheck = (appid) => !!appid && fs.existsSync(checkMark(appid));

export function registerBuiltinServices(host) {
  // ---- translation providers (uniform (text/texts, from, to, {model, glossary, context/contexts, concurrency})) ----
  host.registerTranslationProvider("google", {
    translate: (text, from, to) => gtranslate(text, from, to),
    translateMany: (texts, from, to) => gtranslateMany(texts, from, to),
  });
  host.registerTranslationProvider("ollama", {
    translate: (text, from, to, { model, glossary, context } = {}) => ollamaTranslate(text, from, to, model, { glossary, context }),
    translateMany: (texts, from, to, { model, glossary, contexts, concurrency = 2 } = {}) => ollamaMany(texts, from, to, model, concurrency, { glossary, contexts }),
  });
  // cloud engines with the user's own key (roadmap B8; Settings → Translation & AI keeps it in mt-keys.json)
  const keyOf = (name, label) => { const k = getKey(name); if (!k) throw new Error(`${label}: no API key — add it in Settings → Translation & AI`); return k; };
  host.registerTranslationProvider("gemini", {
    translate: (text, from, to, { model, glossary, context } = {}) => geminiTranslate(text, from, to, { key: keyOf("gemini", "Gemini"), model: model || undefined, glossary, context }),
    translateMany: (texts, from, to, { model, glossary, contexts } = {}) => geminiTranslateMany(texts, from, to, { key: keyOf("gemini", "Gemini"), model: model || undefined, glossary, contexts }),
  });
  host.registerTranslationProvider("deepl", {
    translate: (text, from, to, { glossary, context } = {}) => deeplTranslate(text, from, to, { key: keyOf("deepl", "DeepL"), glossary, context }),
    translateMany: (texts, from, to, { glossary, contexts } = {}) => deeplTranslateMany(texts, from, to, { key: keyOf("deepl", "DeepL"), glossary, contexts }),
  });
  host.registerTranslationProvider("claude", {
    translate: (text, from, to, { model, glossary, context } = {}) => claudeTranslate(text, from, to, { key: keyOf("claude", "Claude"), model: model || undefined, glossary, context }),
    translateMany: (texts, from, to, { model, glossary, contexts } = {}) => claudeTranslateMany(texts, from, to, { key: keyOf("claude", "Claude"), model: model || undefined, glossary, contexts }),
  });
  host.registerTranslationProvider("openai", {
    translate: (text, from, to, { model, glossary, context } = {}) => openaiTranslate(text, from, to, { key: keyOf("openai", "GPT"), model: model || undefined, glossary, context }),
    translateMany: (texts, from, to, { model, glossary, contexts } = {}) => openaiTranslateMany(texts, from, to, { key: keyOf("openai", "GPT"), model: model || undefined, glossary, contexts }),
  });

  // ---- extractors: start the engine's extraction job. Return {extracting} | {needKey} | null (can't). ----
  host.registerExtractor("Unity", async ({ appid, name, analysis, noCpp2il }) => {
    const dataDir = analysis?.unity?.dataDir;
    if (!dataDir) return null;                                            // no data dir → caller shows a sample
    if (!(await pythonReady())) return { needPython: true };             // installed on demand (src/server/python.mjs)
    // Unity 6000.3+ IL2CPP (metadata v39): the generator's own Cpp2IL can't read it — a newer one on demand (cpp2il.mjs),
    // asked once; `noCpp2il` = the user went on without it (the extraction runs, without the script classes' layouts)
    const c2 = cpp2ilNeed(dataDir);
    const have = c2.need && (!!c2.cached || cpp2ilReady());
    if (c2.need && !have && !noCpp2il && cpp2ilInstallable()) return { needCpp2il: true, metadata: c2.version };
    // the user's choice (Text tab) wins — never Russian —, else the guess from the detected locales and Steam's list
    const { source, auto } = unitySource(appid, analysis.localization?.locales || []);
    startUnityExtract(appid, name, dataDir, source, analysis, { cpp2il: have, auto });
    return { extracting: true };
  });
  host.registerExtractor("Unreal", ({ appid, name, analysis }) => {
    const keyData = store.getAesKey(appid);
    if (analysis?.localization?.encrypted && !keyData?.key) return { needKey: true };
    startUnrealExtract(appid, name, analysis.root, keyData?.key, analysis);
    return { extracting: true };
  });
  host.registerExtractor("Godot", ({ appid, name, analysis }) => {
    const godot = analysis?.godot;
    if (!godot?.pck) return null;                                         // embedded/no pck → caller shows a sample
    // our install's undo data while it is in: the extraction reads the game's own bytes, never our text in the source
    // language's slot as the game's source (6b #3)
    startGodotExtract(appid, name, { ...godot, installed: godotInstalled(appid, godot) }, analysis);
    return { extracting: true };
  });

  // ---- installers: {install(b), uninstall(b), status({dataDir|paksDir})}. b = request body (with analysis). ----
  host.registerInstaller("Unity", {
    async install(b) {
      if (!(await pythonReady())) return { needPython: true };           // install_runtime.py needs it
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      const target = b.target || "uk";
      const view = store.buildView(b.appid, target);
      if (!gd || !view) return { error: "no game dir or project" };
      // `pseudo` = the check in the game (roadmap B7): every line's pseudo-translation, the record marked `check`
      const installView = b.pseudo ? pseudoView(view) : viewForGame(view);
      // `separateLocale` (roadmap U3): the game's own menu gets "Українська" through our plugin — refused up front
      // (nothing touched) when this game can't have it; the overlay install without it is unchanged. A game whose
      // systems all want no XUnity (Team Cherry's — `required`) gets it unasked: the overlay shows it nothing (DEF-255)
      let locale = null;
      const el = separateLocaleEligibility({ dataDir: b.analysis.unity.dataDir, view: installView, gameSystem: store.getGame(b.appid)?.system,
        steamLocales: store.getSteamLangs(b.appid)?.locales, target });
      if (b.separateLocale || el.required) {
        if (!el.eligible) return { error: `separate-locale: ${el.reason}`, separateLocale: el };
        // the look in the game: the project's sizes go in with the plugin (look.tsv) — the pseudo-translation's too
        locale = { dataDir: b.analysis.unity.dataDir, view: installView, groups: el.groups, look: store.getLook(b.appid, target), forms: unityFontForms(b.appid, el) };
      }
      const installFile = path.join(store.paths(b.appid).dir, "_install.json");
      writeFileAtomic(installFile, JSON.stringify(installView));
      const textures = b.pseudo ? null : await unityTextures(b.appid, target);    // stage E: the edited pictures go in too
      startJob("install:" + b.appid, (onP) => installUnityRuntime(gd, installFile, target, { onP, check: !!b.pseudo, textures, locale }));
      return { installing: true };
    },
    // roadmap U3: can this game's own language menu get "Українська"? (`/api/separate-locale`; the install and the
    // package take `separateLocale: true`; `forPackage` = asked for a package) → { eligible, reason?, systems, lines, tables }
    separateLocale(b) {
      const target = b.target || "uk";
      const view = store.buildView(b.appid, target);
      const el = separateLocaleEligibility({ dataDir: b.analysis?.unity?.dataDir, view: view && viewForGame(view), gameSystem: store.getGame(b.appid)?.system,
        steamLocales: store.getSteamLangs(b.appid)?.locales, target, forPackage: !!b.forPackage });
      delete el.groups;
      return el;
    },
    uninstall(b) {
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      if (!gd) return { error: "no game dir" };
      return uninstallUnityRuntime(gd);
    },
    status({ dataDir }) {
      const gd = dataDir ? path.dirname(dataDir) : null;
      if (!gd) return false;
      const meta = readRecord(gd)?.meta, doorstop = installedDoorstop(meta);   // the game's own MonoMod: the override's fate (DEF-12)
      if (meta?.check || meta?.separateLocale || doorstop) return { ...(meta.check ? { check: true } : {}), ...(meta.separateLocale ? { separateLocale: meta.separateLocale } : {}), ...(doorstop ? { doorstop } : {}) };
      return unityRuntimeInstalled(gd);
    },
    // the live update (roadmap B7): the installed translation file rewritten from the project while the game runs —
    // XUnity reads it again on Alt+R; `reload` presses Alt+R in the running game (on the user's click). `look: true` = the
    // look in the game's settings instead (the project's, into the plugin's look.tsv — the plugin reads it again itself)
    live(b) {
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      const target = b.target || "uk";
      if (b.look) return gd ? liveLookUnity(gd, target, store.getLook(b.appid, target), { write: !b.probe }) : { live: false, reason: "no-game" };
      const view = store.buildView(b.appid, target);
      if (!gd || !view) return { live: false, reason: "no-project" };
      return liveUpdateUnity(gd, target, viewForGame(view), { write: !b.probe });   // `probe` = could it, nothing written
    },
    async reload(b) {
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      if (!gd) return { sent: false, reason: "no-game" };
      return runPsScript("xunity-reload.ps1", ["-Dir", gd], { timeout: 15000 });
    },
    // the look in the game: the texts that didn't fit in the game's last run, as the installed plugin listed them
    overflows(b) {
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      if (!gd) return { installed: false, reason: "no-game", entries: [] };
      return readOverflowsUnity(gd, b.target || "uk");
    },
    // stage E — textures with text: the scan (a job "textures:<appid>": every Texture2D, the candidates drawn, Windows'
    // text recognition), then the full originals of the textures the user opens to edit
    async textures(b) {
      if (!(await pythonReady())) return { needPython: true };           // textures_unity.py needs it
      const dataDir = b.analysis?.unity?.dataDir;
      if (!dataDir) return { error: "no game data folder" };
      const { scanUnityTextures } = await import("../../textures/scan.mjs");
      const g = store.getGame(b.appid) || {};
      // the build installed NOW (the extraction's may be older): a scan of another build reads the opened originals again
      const buildid = steamBuildId(b.appid) || g.buildid || null;
      startJob("textures:" + b.appid, (onP) => scanUnityTextures(b.appid, dataDir, { source: g.source || "en", buildid, onP }));
      return { scanning: true };
    },
    // the game's fonts (the Fonts tab, 2026-12-12): every Font asset with its file (tools/fonts_unity.py) — listed with
    // the Ukrainian letters each lacks and kept for the preview; nothing replaced (`replace: false`): a Unity install's
    // missing letters come from XUnity's fallback font or the separate locale's own letters
    async fonts(b, { onP } = {}) {
      if (!(await pythonReady())) return { needPython: true };
      const dataDir = b.analysis?.unity?.dataDir;
      if (!dataDir) return { error: "no game data folder" };
      const { scanUnityFonts } = await import("../../fonts/game.mjs");
      const rows = await scanUnityFonts(b.appid, dataDir, { onP, run: runPyScript });
      const result = { v: UNITY_FONTS_V, at: Date.now(), buildid: store.getGame(b.appid)?.buildid || null, rows, defaults: [], replace: false };
      if (store.getGame(b.appid)) writeFileAtomic(fontsCache(b.appid), JSON.stringify(result));
      return result;
    },
    cachedFonts: ({ appid }) => versioned(UNITY_FONTS_V)(appid),
    async textureOriginals(b) {
      if (!(await pythonReady())) return { needPython: true };
      const dataDir = b.analysis?.unity?.dataDir;
      if (!dataDir) return { error: "no game data folder" };
      const { exportUnityOriginals } = await import("../../textures/scan.mjs");
      const buildid = steamBuildId(b.appid) || store.getGame(b.appid)?.buildid || null;
      return exportUnityOriginals(b.appid, dataDir, Array.isArray(b.ids) ? b.ids.map(String) : [], { buildid });
    },
    // the player package: the full BepInEx + XUnity + config + translation set (not what this PC's game has), no
    // arialuni font — the package's installer downloads it on the player's PC (Arial Unicode may not be shipped).
    // `separateLocale` (roadmap U3): our plugin too, compiled here against this copy of the game — refused up front when
    // the game can't have it (this PC's BepInEx 6 doesn't count: the package brings its own BepInEx 5)
    async package(b, { stageDir, onP }) {
      if (!(await pythonReady())) return { needPython: true };           // install_runtime.py stages the package
      const dataDir = b.analysis?.unity?.dataDir;
      const target = b.target || "uk";
      const view = store.buildView(b.appid, target);
      if (!dataDir || !view) return { error: "no game dir or project" };
      const gameView = viewForGame(view);
      let locale = null;
      const el = separateLocaleEligibility({ dataDir, view: gameView, gameSystem: store.getGame(b.appid)?.system,
        steamLocales: store.getSteamLangs(b.appid)?.locales, target, forPackage: true });
      if (b.separateLocale || el.required) {                              // `required`: Team Cherry's, as for the install (DEF-255)
        if (!el.eligible) return { error: `separate-locale: ${el.reason}` };
        locale = { view: gameView, groups: el.groups, look: store.getLook(b.appid, target), forms: unityFontForms(b.appid, el) };   // the look's sizes go to the player too
      }
      const viewFile = path.join(stageDir, "view.json");
      writeFileAtomic(viewFile, JSON.stringify(gameView));
      const textures = await unityTextures(b.appid, target);                // stage E: only the edited pictures
      try { return await packageUnityRuntime(dataDir, viewFile, target, stageDir, { textures, locale, onP }); }
      finally { fs.rmSync(viewFile, { force: true }); }
    },
  });
  host.registerInstaller("Unreal", {
    async install(b) {
      const a = b.analysis || {};
      const target = b.target || "uk";
      const slot = b.slot || target;
      if (isRussian(target, slot)) return { error: NO_RUSSIAN };                    // never in Russian's place (russian.mjs)
      const keyData = store.getAesKey(b.appid);
      if (a?.localization?.encrypted && !keyData?.key) return { needKey: true };   // key only needed for encrypted paks
      if (!store.buildView(b.appid, target)) return { error: "no project" };
      const map = b.pseudo ? pseudoMap(b.appid, target, (e, f) => `${f.file}\0${e.key}`) : unrealMap(b.appid, target);
      if (!Object.keys(map).length) return { error: "nothing translated yet" };
      startJob("install:" + b.appid, async () => {
        const { installUnreal } = await import("../../unreal/pakinstall.mjs");
        const extraFiles = await chosenFonts(b, a, keyData?.key || "");     // fonts without Ukrainian letters → Noto Sans
        // The same source culture the extraction used (it may be the user's choice) — its .locres keys are the base.
        const r = installUnreal(a.root, keyData?.key || "", map, { targetCulture: slot, paksDir: a.unreal?.paksDir, sourceCulture: store.getGame(b.appid)?.source, extraFiles });
        markCheck(b.appid, !!b.pseudo);
        logLine(`install: ${r.pak} (${r.count} strings, culture ${r.targetCulture}${r.locmeta?.length ? `, added to ${r.locmeta.length} .locmeta` : ""}${r.fonts ? `, ${r.fonts} font(s) replaced` : ""}${b.pseudo ? ", pseudo-translation" : ""})`);
        const own = extraFiles.filter((f) => f.own).map((f) => ({ font: f.path, file: f.donor }));
        return own.length ? { ...r, ownFonts: own } : r;
      });
      return { installing: true };
    },
    ownFonts: true,                                                      // a person's own font file may stand for a game font
    async uninstall(b) {
      const a = b.analysis || {};
      const { removeUnrealPak } = await import("../../unreal/pakinstall.mjs");
      const r = removeUnrealPak(a.root, a.unreal?.project, a.unreal?.paksDir);
      // the game running holds its paks open: said as Unity's removal says it, and the pseudo-translation mark kept (DEF-56)
      if (r.failed.length) return inUseError({ failed: r.failed });
      markCheck(b.appid, false);
      return { uninstalled: r.removed };
    },
    async status({ paksDir, appid }) {
      const { isInstalledUnreal } = await import("../../unreal/pakinstall.mjs");
      const installed = isInstalledUnreal(null, null, paksDir);
      return installed && isCheck(appid) ? { check: true } : installed;
    },
    // the game's fonts: which can show Ukrainian (unreal/fonts.mjs) → cached in fonts.json with today's build
    async fonts(b, { onP } = {}) {
      const a = b.analysis || {};
      const keyData = store.getAesKey(b.appid);
      if (a?.localization?.encrypted && !keyData?.key) return { needKey: true };
      const { scanUnrealFonts, scanInlineFonts, defaultReplacements } = await import("../../unreal/fonts.mjs");
      const { keepFont } = await import("../../fonts/game.mjs");
      const keep = (bytes) => keepFont(b.appid, bytes), half = (from) => (i, n) => onP?.(from + (n ? i / n : 1) * 50, 100);
      const rows = scanUnrealFonts(a.root, keyData?.key || "", { onP: half(0), keep });
      // the fonts inside the game's packages (DEF-282): a list of their own — shown, never replaced
      const inl = scanInlineFonts(a.root, keyData?.key || "", { onP: half(50), keep });
      const result = { v: UE_FONTS_V, at: Date.now(), buildid: store.getGame(b.appid)?.buildid || null, rows, inline: inl.fonts, unread: inl.unread, locked: inl.locked, defaults: defaultReplacements(rows) };
      if (store.getGame(b.appid)) writeFileAtomic(fontsCache(b.appid), JSON.stringify(result));
      return result;
    },
    // `old` = a scan from before the packages' own fonts were read (2026-12-23): still good for an install, read again to show
    cachedFonts({ appid }) { const c = ueFonts(appid); return c && !c.inline ? { ...c, old: true } : c; },
    // the player package: our _P.pak (+ the empty IoStore pair on UE 5.6+) at its place under the game folder
    async package(b, { stageDir }) {
      const a = b.analysis || {};
      const target = b.target || "uk", slot = b.slot || target;
      if (isRussian(target, slot)) return { error: NO_RUSSIAN };
      const keyData = store.getAesKey(b.appid);
      if (a?.localization?.encrypted && !keyData?.key) return { needKey: true };
      const map = unrealMap(b.appid, target);
      if (!Object.keys(map).length) return { error: "nothing translated yet" };
      const { buildUnrealPatch } = await import("../../unreal/pakinstall.mjs");
      const fonts = await chosenFonts(b, a, keyData?.key || "");
      const p = buildUnrealPatch(a.root, keyData?.key || "", map, { targetCulture: slot, paksDir: a.unreal?.paksDir, sourceCulture: store.getGame(b.appid)?.source, extraFiles: fonts });
      const relPaks = posixRel(a.root, p.paksDir);
      for (const o of p.outputs) put(path.join(stageDir, "files"), `${relPaks}/${o.name}`, o.data);
      const { DONOR, donorLicense } = await import("../../fonts/donors.mjs");
      // an own font's rights: what its file says of them goes along; the right to share it is the person's to know
      const { ownFonts, ownFontBytes, fontRights } = await import("../../fonts/own.mjs");
      const own = ownFonts(b.appid).filter((f) => fonts.some((x) => x.own && x.path.toLowerCase() === f.path.toLowerCase()));
      const rights = new Map(own.map((f) => [f.id, { name: f.name, text: fontRights(ownFontBytes(b.appid, f), f.name) }]));
      const safe = (s) => s.replace(/[\\/:*?"<>|]+/g, "_");
      return { count: p.count, slot: p.targetCulture, play: /^uk([-_]|$)/i.test(p.targetCulture) ? "culture" : "slot", check: [relPaks],
        fontsReplaced: fonts.map((f) => ({ was: f.was, donor: f.own ? f.donor : DONOR.family, ...(f.own ? { own: true } : {}) })),
        notices: [...(fonts.some((f) => !f.own) ? [{ name: `licenses/${DONOR.family} — OFL.txt`, data: await donorLicense() }] : []),
          ...[...rights].filter(([, r]) => r.text).map(([id, r]) => ({ name: `licenses/${safe(r.name)} (${id.slice(0, 6)}).txt`, data: Buffer.from("\uFEFF" + r.text, "utf8") }))] };
    },
  });
  // The Godot install's undo data (the slot's original bytes) lives OUTSIDE projects/<appid>/: "Reset game data" deletes
  // that folder, and with it the only way to put the .pck back. projects/<appid>/godot-install.json is still read
  // (installs made before 2026-10-05). Since 2026-12-04 it also names the .pck (`pck`), and is written before the .pck
  // is touched, `unfinished` until the patch is complete (6b #2).
  const godotBackup = (appid) => path.join(path.dirname(store.paths(appid).dir), "_installs", store.safeSeg(appid), "godot-install.json");
  const godotBackupOld = (appid) => path.join(store.paths(appid).dir, "godot-install.json");
  /** → { path, data } (data null = unreadable) or null when there is none. */
  const readGodotBackup = (appid) => {
    const p = [godotBackup(appid), godotBackupOld(appid)].find((f) => fs.existsSync(f));
    if (!p) return null;
    try { return { path: p, data: JSON.parse(fs.readFileSync(p, "utf8")) }; } catch { return { path: p, data: null }; }
  };
  // The undo data keeps the .pck's absolute path. A game folder that moved (a Steam library move, another drive letter)
  // or a path spelled in another case is still that .pck: the same path (case aside on Windows), or — the saved one gone —
  // the same file name (the review of the uncommitted fixes, #3).
  const samePath = (a, b) => { const x = path.resolve(a), y = path.resolve(b); return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y; };
  const movedTo = (saved, current) => !!current && !fs.existsSync(saved) && path.basename(saved).toLowerCase() === path.basename(current).toLowerCase();
  /** The undo data of OUR install in this .pck, while it is in — for reading the game's own bytes (pck.mjs asShipped). */
  const godotInstalled = (appid, godot) => {
    const d = readGodotBackup(appid)?.data;
    if (!d?.patches || !godot?.pck) return null;
    return !d.pck || samePath(d.pck, godot.pck) || movedTo(d.pck, godot.pck) ? d : null;
  };
  /** Is the .pck still the one the undo data patched? (its size: ours = newTotal; a cut-off run's = within the patch)
   *  `root` = the game folder now: the saved .pck gone, the same name there is looked at. */
  const stillPatched = (d, root) => {
    if (!d?.pck || d.newTotal == null) return true;
    let pck = d.pck;
    if (!fs.existsSync(pck) && root && fs.existsSync(path.join(root, path.basename(pck)))) pck = path.join(root, path.basename(pck));
    let size; try { size = fs.statSync(pck).size; } catch { return false; }   // the .pck is gone (the game uninstalled)
    return d.unfinished ? size >= d.origSize && size <= d.newTotal : size === d.newTotal;
  };
  /** A failed restore → the route's answer: the .pck held (the game running, a scan, Steam) = `inUseError` (code "in-use",
   *  "nothing was changed" — restoreEntries opens it before it writes), else the error with "the undo data is kept". */
  const godotRemoveError = (r, b, godot) => {
    const rel = b.analysis?.root ? path.relative(b.analysis.root, godot.pck).split(path.sep).join("/") : path.basename(godot.pck);
    if (["EBUSY", "EPERM", "EACCES"].includes(r.code)) return inUseError({ failed: [rel], inUse: true });
    return { error: `${rel} could not be put back (${r.error}) — the undo data is kept: try again` };
  };
  host.registerInstaller("Godot", {
    install(b) {
      const godot = b.analysis?.godot;
      const target = b.target || "uk";
      if (!godot?.pck || !store.buildView(b.appid, target)) return { error: "no .pck or project" };
      const view = b.pseudo ? pseudoView(store.buildView(b.appid, target)) : store.buildView(b.appid, target);
      const lines = godotLines(view), story = godotStory(view);                 // both by key
      if (!lines.some((l) => l.target) && !story.size) return { error: "nothing translated yet" };
      startJob("install:" + b.appid, async () => {
        const { installGodot, uninstallGodot } = await import("../../godot/install.mjs");
        // an update ("Update the translation"): our previous install comes out first. Installed over it, the new backup
        // would hold OUR entry, and "Restore the original" would bring the old translation back instead of the game's
        // (the old backup, the only copy of the original slot, was overwritten too). Undo data that can't be read is not
        // installed over either (6b #2): it is the only way back.
        const prev = readGodotBackup(b.appid);
        if (prev) {
          if (!prev.data) throw new Error(`the previous install's undo data can't be read (${prev.path}): LocaForge won't install over an install it can't take out`);
          const u = uninstallGodot(godot, prev.data);
          if (u.error) throw new Error(`the previous install could not be removed: ${godotRemoveError(u, b, godot).error}`);
          fs.rmSync(prev.path, { force: true });
        }
        // the undo data first, marked unfinished, then the .pck (6b #2, as DEF-42 for the player installer): an install
        // cut off midway is still removable, and one whose undo data can't be written never touches the game
        const bk = godotBackup(b.appid);
        const save = (backup) => { fs.mkdirSync(path.dirname(bk), { recursive: true }); writeFileAtomic(bk, JSON.stringify({ ...backup, pck: godot.pck })); };
        const r = installGodot(godot, lines, { slot: b.slot, story, beforeWrite: (backup) => save({ ...backup, unfinished: true }) });
        if (r.error) {
          // the patch failed after its undo data was written: appendFiles pointed the entries back; the undo data
          // finishes whatever it left, and goes once the .pck is the game's again
          if (fs.existsSync(bk)) {
            let left = null; try { left = JSON.parse(fs.readFileSync(bk, "utf8")); } catch { /* kept: Remove tries again */ }
            if (left && !uninstallGodot(godot, left).error) fs.rmSync(bk, { force: true });
          }
          throw new Error(r.error);
        }
        try { save(r.backup); } catch (e) { logLine(`godot install: the undo data stays marked unfinished (${e.message}) — removal still works`); }
        markCheck(b.appid, !!b.pseudo);
        logLine(`godot install: slot ${r.slot} (${r.count} strings${r.byText ? `, ${r.byText} of them by text` : ""}${r.tables > 1 ? ` in ${r.tables} tables` : ""}${r.skipped?.length ? `; left as they are: ${r.skipped.join(", ")}` : ""}${r.stories ? `, ${r.storyCount} story lines in ${r.stories} story files` : ""}${b.pseudo ? ", pseudo-translation" : ""}) → ${path.basename(godot.pck)}`);
        return { slot: r.slot, count: r.count + (r.storyCount || 0), ...(r.stories ? { stories: r.stories, storyCount: r.storyCount } : {}) };
      });
      return { installing: true };
    },
    // A removal that can't put the .pck back keeps the undo data — the only copy of the slot's original entry (6b #1, as
    // DEF-39 / DEF-56): the game holding the .pck → "close the game" (`inUseError`), anything else said as it is.
    async uninstall(b) {
      const godot = b.analysis?.godot;
      if (!godot?.pck) return { error: "no .pck" };
      const prev = readGodotBackup(b.appid);
      if (!prev) return { uninstalled: false, missing: true };
      if (!prev.data) return { error: `the install's undo data can't be read (${prev.path}) — nothing was changed` };
      const { uninstallGodot } = await import("../../godot/install.mjs");
      const r = uninstallGodot(godot, prev.data);
      if (r.error) {
        // stopped midway: some entries may be back already — the next try puts back whatever they hold (unfinished)
        if (r.partial && !prev.data.unfinished) { try { writeFileAtomic(prev.path, JSON.stringify({ ...prev.data, unfinished: true })); } catch { /* */ } }
        return godotRemoveError(r, b, godot);
      }
      try { fs.rmSync(prev.path, { force: true }); } catch { /* */ }
      markCheck(b.appid, false);
      return { uninstalled: true, ...(r.changed ? { changed: true } : {}) };   // changed: a game update replaced the .pck (DEF-44)
    },
    // installed = the undo data is there AND the .pck is still the one it patched: a game update or Steam's "verify
    // files" writes the game's own .pck, and the translation is gone with it (6b #6). Undo data without the .pck's path
    // (installs before 2026-12-04) is taken at its word.
    status({ appid, root }) {
      const prev = readGodotBackup(appid);
      const installed = !!prev && stillPatched(prev.data, root);
      return installed && isCheck(appid) ? { check: true } : installed;
    },
    // the game's fonts (Godot 4, beta item 7): which can show Ukrainian — listed, not replaced (`replace: false`): Godot 4
    // draws a letter its font lacks with a system font. Cached in fonts.json with today's build, as Unreal's
    async fonts(b, { onP } = {}) {
      const godot = b.analysis?.godot;
      if (!godot?.pck) return { error: "no .pck" };
      const { scanGodotFonts } = await import("../../godot/fonts.mjs");
      const { keepFont } = await import("../../fonts/game.mjs");
      const rows = scanGodotFonts(godot, { onP, keep: (bytes) => keepFont(b.appid, bytes) });
      const result = { v: GD_FONTS_V, at: Date.now(), buildid: store.getGame(b.appid)?.buildid || null, rows, defaults: [], replace: false };
      if (store.getGame(b.appid)) writeFileAtomic(fontsCache(b.appid), JSON.stringify(result));
      return result;
    },
    cachedFonts: ({ appid }) => versioned(GD_FONTS_V)(appid),
    // the player package: the slot's new .translation; the package's installer splices it into the player's .pck
    async package(b, { stageDir }) {
      const godot = b.analysis?.godot;
      const target = b.target || "uk";
      if (!godot?.pck) return { error: "no .pck" };
      const view = store.buildView(b.appid, target), lines = godotLines(view), story = godotStory(view);
      if (!lines.some((l) => l.target) && !story.size) return { error: "nothing translated yet" };
      const { buildGodotPatch } = await import("../../godot/install.mjs");
      // built from the game's own bytes, also while our install is in (6b #3: in the source language's slot it would
      // otherwise clone our text as the source)
      const r = buildGodotPatch(godot, lines, { slot: b.slot, story, installed: godotInstalled(b.appid, godot) });
      if (r.error) return r;
      const relPck = posixRel(b.analysis.root || path.dirname(godot.pck), godot.pck);
      // one .translation per table (6b #4): patch/<its name>, or patch/translation/<its path> when two share a name
      const names = r.files.map((f) => path.posix.basename(f.path.replace(/^res:\/\//, "")));
      const trPatches = r.files.map((f, i) => {
        const data = names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? `patch/${names[i]}` : `patch/translation/${f.path.replace(/^res:\/\//, "")}`;
        put(stageDir, data, f.buffer);
        return { kind: "godot-pck-entry", pck: relPck, entry: f.path, data };
      });
      // the story files keep their paths under patch/story/ (many share a name: $.inkb, 1d.inkb)
      const storyPatches = r.stories.map((s) => {
        const d = `patch/story/${s.path.replace(/^res:\/\//, "")}`;
        put(stageDir, d, s.buffer);
        return { kind: "godot-pck-entry", pck: relPck, entry: s.path, data: d };
      });
      return { count: r.count + (r.storyCount || 0), slot: r.slot, play: "slot", check: [relPck],
        patches: [...trPatches, ...storyPatches] };
    },
  });
}
