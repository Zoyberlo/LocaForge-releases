// Extraction + install helpers shared by the route table (routes.mjs) and the built-in service
// registrations (src/plugins/builtin/services.mjs). The per-engine extract/install logic lives here (not
// inline in routes) so it can be registered in the plugin registry — a plugin adding an engine registers
// the same shape. The real workers (extract_unity.py via runPyScript, pakextract/pakinstall) are unchanged.
import fs from "node:fs";
import path from "node:path";
import * as store from "../translate/store.mjs";
import { resolveConfigPath } from "../translate/config.mjs";
import { notRussian, isRussian } from "../translate/russian.mjs";
import { startJob, runPyScript, logLine } from "./util.mjs";
import { steamBuildId } from "../detect/steam.mjs";
import { inkJsonFiles } from "../ink/json.mjs";
import { teamCherryFiles } from "../teamcherry/sheets.mjs";
import { cpp2ilNeed, needsCpp2il, dummyDlls, rememberBundledFailed, DUMMY_DLLS_ENV } from "./cpp2il.mjs";

/** Soft JSON read (missing/corrupt → null). */
export const readJsonSoft = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };

/** Minimal placeholder stored when nothing is auto-extracted (explains the situation instead of fake data). */
export function sampleEx(analysis) {
  const t = (analysis?.localization?.stringTables || [])[0] || "Strings";
  return { source: "en", locales: [], system: null, files: [{ file: t, entries: [{ key: "_note", source: "(no strings auto-extracted — use the ⚙ button to configure extraction)", target: "" }] }] };
}

/** Drop the re-extractable base so the next open re-extracts with the current config; locales/ kept. */
export function dropBase(appid) {
  const P = store.paths(appid);
  try { fs.rmSync(P.source, { force: true }); fs.rmSync(P.game, { force: true }); fs.rmSync(path.join(P.dir, "extract.json"), { force: true }); } catch { /* ignore */ }
}

/** The source language to extract a Unity game in: English whenever the game has it — detected in any form (en,
 *  en-US, English) or listed by Steam — because structured readers (I2, Dialogue System) take exactly the column we
 *  name, and detection can be partial: Moonlighter was detected as just ["zh"], and its Chinese I2 column became the
 *  "source". Otherwise the first detected locale that isn't Russian (a game with no English; LocaForge never translates
 *  from Russian — russian.mjs), else "en". */
export const pickSource = (locales, steamLocales = []) => {
  const isEn = (l) => /^en([-_]|$)/i.test(String(l)) || /^english\b/i.test(String(l));
  return locales.some(isEn) || steamLocales.some(isEn) ? "en" : (notRussian(locales)[0] || "en");
};

/** The source language a Unity tool runs with — the extraction, ⚙ diagnose, the Inspector and its preview alike (they
 *  used `locales.includes("en") ? "en" : locales[0]`: Morbid Metal got "DE", a Russian-first game "ru"): the user's pick
 *  (game.json `sourceOverride`, never Russian), else `pickSource` over the detected locales and Steam's cached list.
 *  `auto` = the server's guess, not the user's: the extractor then takes English wherever a reader has it
 *  (`extract_unity.py --auto-source`) — what detection missed (Moonlighter's only hit was a video's name). */
export function unitySource(appid, locales = []) {
  const own = store.getGame(appid)?.sourceOverride;
  if (own && !isRussian(own)) return { source: own, auto: false };
  return { source: pickSource(locales || [], store.getSteamLangs(appid)?.locales || []), auto: true };
}

/** Store a finished extraction. A RE-extraction first copies the project aside (store.snapshot): the new source
 *  re-keys translations (migrateLocales), and that copy is the way back. Records the Steam build the text came from
 *  (a different installed build later = "the game was updated"). Returns what changed (added / changed / removed). */
export function saveSource(appid, name, ex) {
  if (store.hasReal(appid)) store.snapshot(appid, "re-extract");
  return store.setSource(appid, name, { ...ex, buildid: steamBuildId(appid) });
}
/** An extraction that found no text: a first look gets the sample; a project with real text is KEPT as it is (DEF-30: a
 *  game update the readers can't read yet — a new AES key, an encrypted pck — turned it into the sample, with no copy,
 *  out of the library, and "Reset game data" then deleted its translations with nothing in `_backups`). → kept */
export function nothingFound(appid, name, a) {
  if (store.hasReal(appid)) { logLine(`extract ${appid}: no text found, the project is kept as it was`); return true; }
  store.setSample(appid, name, sampleEx(a));
  return false;
}

/** The dummy DLLs an extraction hands the generator (`cpp2il` = this IL2CPP game needs them and they are cached or
 *  Cpp2IL is here — cpp2il.mjs) → the tool's environment; a Cpp2IL that fails costs the layouts, never the extraction. */
async function generatorEnv(dataDir, cpp2il) {
  if (!cpp2il) return {};
  try { return { [DUMMY_DLLS_ENV]: await dummyDlls(dataDir) }; }
  catch (e) { logLine(`cpp2il: ${e.message}`); return {}; }
}

/** An IL2CPP game whose generator could not be made with no dummy DLLs given, TypeTreeGeneratorAPI being there (so the
 *  bundled Cpp2IL failed on a version it should read): remembered, so this build's next extraction asks for Cpp2IL
 *  (`needCpp2il`). A game that needs it anyway (v39) or that no Cpp2IL reads is not written down. */
function noteGenerator(dataDir, r, env) {
  const g = r?.generator;
  if (g?.code !== "il2cpp" || g.from || g.api === false || env[DUMMY_DLLS_ENV]) return;
  const c = cpp2ilNeed(dataDir);
  if (c.key && !c.need && needsCpp2il(c.version, true)) rememberBundledFailed(c.key, path.dirname(path.resolve(dataDir)));
}

/** Start the Unity extraction job: run extract_unity.py → store the source, or a sample when nothing found. `cpp2il` =
 *  make / take this IL2CPP game's dummy DLLs first (the extractor decided it needs them — services.mjs). `auto` = `src`
 *  is the server's guess (`unitySource`), not the user's pick → `--auto-source`. */
export function startUnityExtract(appid, name, dataDir, src, a, { cpp2il = false, auto = false } = {}) {
  const extractOut = path.join(store.paths(appid).dir, "extract.json");
  const cfgArg = resolveConfigPath(appid, a);   // game-specific plugin → general plugin → "" (auto)
  return startJob("extract:" + appid, async (onP) => {
    const env = await generatorEnv(dataDir, cpp2il);
    let r = await runPyScript("extract_unity.py", [dataDir, src, extractOut, cfgArg, ...(auto ? ["--auto-source"] : [])], onP, { env });
    noteGenerator(dataDir, r, env);
    const ex = readJsonSoft(extractOut) || { files: [] };
    // Team Cherry's sheets (Hollow Knight: Silksong), handed over still encrypted: decrypted and read here
    if (ex.teamcherry) {
      const tc = teamCherryFiles(ex.teamcherry);
      ex.files = [...(ex.files || []), ...tc.files];
      if (tc.bad || tc.dup) logLine(`extract ${appid}: Team Cherry sheets — ${tc.bad} did not open, ${tc.dup} keys twice in a sheet`);
      // the lines to translate: a title card's empty piece (an optional line, `optionalPiece`) isn't one
      if (r) r = { ...r, files: tc.files.length, entries: tc.files.reduce((n, f) => n + f.entries.filter((e) => !e.optional).length, 0) };
    }
    delete ex.teamcherry;
    // the game's compiled ink stories (TextAssets), handed over by the extractor: their lines join the rest (src/ink/json.mjs)
    if (Array.isArray(ex.ink) && ex.ink.length) {
      const st = inkJsonFiles(ex.ink);
      if (st.files.length) {
        ex.files = [...(ex.files || []), ...st.files];
        ex.system = (ex.system && ex.system !== "Unknown" ? `${ex.system} + ` : "") + `ink stories (${st.files.length})`;
      }
    }
    delete ex.ink;
    const total = (ex.files || []).reduce((n, f) => n + f.entries.length, 0);
    let diff = null, kept = false;
    if (total > 0) diff = saveSource(appid, name, ex);
    else kept = nothingFound(appid, name, a);
    return diff || kept ? { ...(r || {}), ...(diff ? { diff } : {}), ...(kept ? { kept } : {}) } : r;
  });
}

/** Start the Unreal .locres extraction job (decrypt the paks with the recovered AES key). The source culture is the
 *  user's choice when there is one (game.json `sourceOverride`), else `chooseSource` (English → native → a guess). */
export function startUnrealExtract(appid, name, root, key, a) {
  return startJob("extract:" + appid, async () => {
    const { extractGameLocres } = await import("../unreal/pakextract.mjs");
    const r = extractGameLocres(root, key || "", { sourceCulture: store.getGame(appid)?.sourceOverride });
    const total = r.files.reduce((n, f) => n + f.entries.length, 0);
    let diff = null, kept = false;
    if (total > 0) diff = saveSource(appid, name, { source: r.source, locales: r.cultures, system: "Unreal .locres", files: r.files, sourceGuessed: r.sourceGuessed });
    else kept = nothingFound(appid, name, a);
    // `reason` explains an empty result (typically Oodle needing Wine on Linux) — the UI shows it instead
    // of a bare "0 strings". Also logged so it's visible in the server output.
    if (!total && r.reason) logLine("unreal extract: " + r.reason);
    return { total, reason: total ? null : (r.reason || null), diff, ...(kept ? { kept } : {}) };
  });
}

/** Start the Godot extraction job: read the .pck → source CSV/PO or decoded .translation → store the source. */
export function startGodotExtract(appid, name, godot, a) {
  return startJob("extract:" + appid, async (onP) => {
    onP(5, 100);
    const { extractGodotText } = await import("../godot/extract.mjs");
    const r = extractGodotText(godot);
    const total = (r.files || []).reduce((n, f) => n + f.entries.length, 0);
    let diff = null, kept = false;
    if (total > 0) diff = saveSource(appid, name, { source: r.source, locales: r.locales, system: r.system, files: r.files });
    else kept = nothingFound(appid, name, a);
    onP(100, 100);
    return { total, error: r.error, encrypted: r.encrypted, diff, ...(kept ? { kept } : {}) };
  });
}
