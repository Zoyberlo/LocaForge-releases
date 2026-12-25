// The HTTP API: the full /api/* route table + its helpers. serve.mjs (the launcher) owns process
// lifecycle (listen, port reclaim, opening the desktop window, the heartbeat watchdog) and hands this a
// `ctx` for the few launcher-owned bits: { version, onBeat(), onQuit(), onRestart() } (tests may add `steamBuildId(appid)`,
// a stand-in for Steam's appmanifest). Split out so serve.mjs stays a
// small launcher and this stays the single, greppable route table.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { analyze } from "../analyze.mjs";
import { listInstalledGames, findGameImagePath, findLibraryFolders, steamBuildId } from "../detect/steam.mjs";
import { findCsc } from "../unreal/csc.mjs";
import { fetchSteamLanguages } from "../steam-langs.mjs";
import * as store from "../translate/store.mjs";
import { gameConfigPath } from "../translate/config.mjs";
import { ollamaModels } from "../translate/ollama.mjs";
import { genderFix, genderFixMany } from "../translate/genderfix.mjs";
import { ollamaReviewMany, cloudReviewMany } from "../translate/review.mjs";
import { mergeReview } from "../translate/reviewmerge.mjs";
import { buildGlossary, genderOfName } from "../translate/glossary.mjs";
import { askVariants, ollamaAsk } from "../translate/variants.mjs";
import { ollamaStatus, startServer as ollamaStart, installOllama, pullModel, deleteModel, RECOMMENDED } from "../translate/ollama-manage.mjs";
import { getKey, setKey, keyInfo, MT_ENGINES } from "../translate/mtkeys.mjs";
import { geminiModels, GEMINI_DEFAULT } from "../translate/gemini.mjs";
import { claudeModels, CLAUDE_DEFAULT } from "../translate/claude.mjs";
import { openaiModels, OPENAI_DEFAULT } from "../translate/openai.mjs";
import { parseEngine, isCloudEngine, askJson } from "../translate/ai.mjs";
import { deeplUsage, isFreeKey } from "../translate/deepl.mjs";
import { tmMatch, tmExact, tmSearch } from "../translate/tm.mjs";
import { BLOCKS, blockOf, effectiveRules } from "../translate/blocks.mjs";
import { lineHistory, ORIGIN } from "../translate/history.mjs";
import { appendEvent, readEvents, changes, sincePackage } from "../translate/changes.mjs";
import { packLines, applyLines, listProblems, badFilter } from "../agent/lines.mjs";
import * as shots from "../shots/store.mjs";
import * as textures from "../textures/store.mjs";
import { openInEditor, revealFile } from "../textures/open.mjs";
import * as team from "../team/team.mjs";
import { ocrLanguages, pickRecognizers, recognize } from "../shots/ocr.mjs";
import { matchShot } from "../shots/match.mjs";
import { ROOT, logLine, sendJson, streamImage, streamFile, serveStatic, startJob, cancelJob, jobStatus, jobRunning, jobsRunning, runPyScript, onJobEnd, readBody as readBodyRaw, guardOrigin, writeFileAtomic, spawnDetached } from "./util.mjs";
import { getProvider, getExtractor, getInstaller, matchEndpoint } from "../plugins/registry.mjs";
import { loadPlugins, pluginList, approvePlugin, disablePlugin, scaffoldPlugin, pluginLog } from "../plugins/load.mjs";
import { packPlugin, installPluginFile } from "../plugins/pack.mjs";
import { buildBundle } from "../plugins/contributions.mjs";
import { readJsonSoft, sampleEx, dropBase, saveSource, unitySource } from "./extract.mjs";
import { installUnityRuntime, readXunityLine } from "../install/unity.mjs";
import { changeLook, lookDefault, overrideFor, shrinkScale, LOOK_LIMITS } from "../install/look.mjs";
import { LOCALE_SYSTEMS } from "../install/locale.mjs";
import { installDumper } from "./dumper.mjs";
import { dictFor, dictInfo, dictFile, downloadDict } from "../spell/dicts.mjs";
import { guardMarks } from "../translate/mask.mjs";
import { checkProject, cleanFormMarks, cleanWordMarks, defaultPolicy, policyFor, POLICY_CHOICES, KINDS } from "../qa/checks.mjs";
import { isKeyName, keepKeyNames } from "../qa/keynames.mjs";
import { hintOpts, HINTS_FILE } from "../qa/hintdata.mjs";
import { FORMATS, formatOf } from "../exchange/formats.mjs";
import { exportRows, previewImport, importOverlay } from "../exchange/rows.mjs";
import { getKnownLocalization } from "../known-loc.mjs";
import { aboutInfo } from "./about.mjs";
import { pythonStatus, installPython, removePython } from "./python.mjs";
import { cpp2ilStatus, installCpp2il, removeCpp2il, dummyDllsEnv } from "./cpp2il.mjs";
import { checkUpdate, downloadUpdate, pendingUpdate, applyUpdate, canApply } from "./update.mjs";
import * as mediaTools from "../media/tools.mjs";
import * as media from "../media/project.mjs";
import { isRussian, NO_RUSSIAN } from "../translate/russian.mjs";

// LocaForge never works with Russian (russian.mjs): a source, a target or an install slot in Russian → 400. The store
// refuses a Russian translation file as well; this answers first, with the reason.
const russian = (res, ...codes) => (isRussian(...codes) ? (sendJson(res, 400, { error: NO_RUSSIAN, russian: true }), true) : false);

// Recognize Ukrainian by language code OR native/English name (extractor reports CSV header names).
function isUkrainian(name) {
  const s = String(name || "").trim().toLowerCase();
  return s === "uk" || s === "uk-ua" || s.startsWith("ukrain") || s.includes("українськ") || s.includes("украї");
}

// The language scan's cached result (langs.json) counts only when made by the current scanner: v1 took every
// language name in any table — Cuphead "had" Ukrainian (decisions.md → "The language scan counts names only where a
// language list lives"). An older result is ignored, so the game page scans again.
const LANG_SCAN_V = 2;
function scannedLangs(appid) {
  const lg = store.getLangs(appid);
  return lg && lg.v === LANG_SCAN_V ? lg : null;
}

/** The folder a reset of `appid` may delete — projects/<appid>/ — or null when it is no game's: no appid; "." / ".."
 *  (projects/ itself); a name Windows would change (it drops trailing dots and spaces: "_backups." IS "_backups"); a
 *  "_" folder that holds no project — the copies (_backups), the Godot install's undo data (_installs), every game's
 *  spelling words (_spelling). A game's appid never starts with "_" (only the tests' own `_test_…` projects do). */
export function gameDataDir(appid) {
  const seg = store.safeSeg(appid);
  if (!seg || seg !== seg.replace(/[. ]+$/, "")) return null;
  const dir = store.paths(appid).dir;
  if (path.dirname(dir) !== path.join(ROOT, "projects")) return null;
  if (seg.startsWith("_") && !fs.existsSync(path.join(dir, "game.json"))) return null;
  return dir;
}

/** A line's context from the game (roadmap B1: speaker, listener, scene, note, max) for an LLM provider, with the
 *  characters' genders from the glossary `names` — looked up even when the glossary isn't sent as terminology. */
function contextForModel(c, names) {
  if (!c || typeof c !== "object") return null;
  const x = store.lineContext(c);
  return { ...x, speakerGender: genderOfName(names, x.speaker), listenerGender: genderOfName(names, x.listener) };
}

/** A line is ticked at the locale's last stage (what removing that stage takes away). */
function lastStageTicked(loc) {
  const last = (loc?.meta?.proofRounds || 0) - 1;
  if (last < 0) return false;
  for (const f of Object.values(loc.proof || {})) for (const ticks of Object.values(f || {})) if (Array.isArray(ticks) && ticks[last]) return true;
  return false;
}

/** A finished AI review merged into its group's saved one (reviewmerge.mjs) by the server itself: the editor that
 *  started it may be closed by then — its result lived only in the job, and a reopened editor didn't take a finished
 *  job (inventory 7 #1). A line whose translation changed while the review read it gets no verdict from it. An editor
 *  still following the review saves its own merge after this one (the flags the translator handled meanwhile). */
function saveReviewRun(appid, locale, file, items, r) {
  if (!file || !r || !Array.isArray(r.reviewed)) return;
  try {
    const view = store.buildView(appid, locale);
    const now = new Map((view?.files.find((x) => x.file === file)?.entries || []).map((e) => [e.key, e.target || ""]));
    const drop = items.filter((it) => now.get(it.key) !== it.target).map((it) => it.key);
    const merged = mergeReview(store.getReviews(appid, locale)[file] || {}, r, { drop });
    store.setReviewFile(appid, locale, file, { ...merged, reason: r.reason || "done" });
  } catch (e) { logLine(`review: the result of ${appid} / ${file} not saved: ${e.message}`); }
}

/** What Settings shows for a cloud engine's key, asked of its service for free: the models (Gemini, Claude, GPT — only
 *  what the page needs) or this month's use (DeepL). Throws the service's refusal (a wrong key). */
async function engineInfo(name, key) {
  const models = (list) => list.map(({ id, label, deprecated }) => ({ id, label, ...(deprecated ? { deprecated } : {}) }));
  if (name === "deepl") return { usage: await deeplUsage(key), free: isFreeKey(key) };
  if (name === "claude") return { models: models(await claudeModels(key)), defaultModel: CLAUDE_DEFAULT };
  if (name === "openai") return { models: models(await openaiModels(key)), defaultModel: OPENAI_DEFAULT };
  return { models: models(await geminiModels(key)), defaultModel: GEMINI_DEFAULT };
}

// A word of a spelling dictionary (roadmap B2): one token — letters, apostrophes, hyphens —, ≤ 64 chars; `like` = the
// dictionary word whose inflection it copies.
const SPELL_WORD = /^[\p{L}\p{M}'’ʼ`-]{1,64}$/u;
function spellWord(x) {
  const w = String((typeof x === "object" ? x?.w : x) ?? "").trim();
  if (!SPELL_WORD.test(w) || !/\p{L}/u.test(w)) return null;
  const like = String((typeof x === "object" && x?.like) || "").trim();
  return like && SPELL_WORD.test(like) ? { w, like } : { w };
}

// Session-scoped analysis cache (in memory only): speeds up repeat opens but is cleared on every relaunch,
// so it never goes stale after code changes. Keyed by path, target and the installed Steam build (a game updated during
// the session is read anew). Capped so a long browse session can't grow it unbounded.
const analysisCache = new Map();
const ANALYSIS_CACHE_MAX = 300;
function cacheAnalysis(key, result) {
  analysisCache.set(key, result);
  while (analysisCache.size > ANALYSIS_CACHE_MAX) analysisCache.delete(analysisCache.keys().next().value);
  return result;
}
// ── the game's history of changes (docs/PLAN-GAME-PAGE-2026-12.md step 5, ../translate/changes.mjs): what the line
// journal can't say goes into the project's events.jsonl — a job's end (the text found, an install, a package) here, the
// rest where the route does it. An install route says what the job installs (`installMeta`: the job's result doesn't);
// runtime capture's install is not one of the translation's.
const installMeta = new Map();
const eventDir = (appid) => { try { return appid && store.getGame(appid) ? store.paths(appid).dir : null; } catch { return null; } };
const logEvent = (appid, ev) => { const dir = eventDir(appid); if (dir) appendEvent(dir, ev); };
onJobEnd((key, job) => {
  const i = key.indexOf(":"), kind = key.slice(0, i), appid = key.slice(i + 1);
  const meta = kind === "install" ? installMeta.get(appid) : null;
  if (kind === "install") installMeta.delete(appid);
  if (job.error || job.cancelled || !appid) return;
  const r = job.result || {};
  if (kind === "extract" && !r.kept && !r.reason) {
    const g = store.getGame(appid);
    if (g && !g.sample) logEvent(appid, { k: "extract", ...(r.diff ? { diff: { added: r.diff.added, changed: r.diff.changed, removed: r.diff.removed } } : { first: true }),
      ...(g.buildid ? { build: g.buildid } : {}) });
  } else if (kind === "install" && meta && !r.error && r.ok !== false) {
    logEvent(appid, { k: "install", locale: meta.locale, ...(meta.slot && meta.slot !== meta.locale ? { slot: meta.slot } : {}),
      ...(meta.pseudo ? { pseudo: true } : {}), ...(meta.separateLocale ? { separateLocale: true } : {}), ...(Number.isFinite(r.count) ? { lines: r.count } : {}) });
  } else if (kind === "package" && (r.zip || r.lbkZip)) {   // an LBK-only variant has no installer zip
    logEvent(appid, { k: "package", locale: r.locale || "uk", ...(r.version ? { version: r.version } : {}), lines: r.count, file: path.basename(r.zip || r.lbkZip),
      ...(r.variants?.length > 1 ? { variants: r.variants.filter((v) => !v.error).length } : {}) });
  }
});
// One install job per game (`install:<appid>` — the translation, the pseudo-translation, runtime capture). A second
// install while one ran was dropped and its caller polled the first one's result as its own; a removal meanwhile raced
// the install's record (inventory 6b, code-only #3 / #4). Both are refused: 409 `install-running` (the window words it).
function installBusy(res, appid) {
  if (!jobRunning("install:" + appid)) return false;
  sendJson(res, 409, { error: "an install of this game is still running: wait for it to finish", code: "install-running" });
  return true;
}
// A job of the game still running writes its result into the project when it ends: a reset (DEF-153), a restored copy,
// an imported or merged translation meanwhile was written over or brought back (DEF-181) → 409 `job-running` (the
// window words it), nothing changed
const PROJECT_JOBS = ["extract", "review", "glossary", "package", "install", "diagnose", "inspect", "preview"];
function gameJobBusy(res, appid) {
  if (!PROJECT_JOBS.some((k) => jobRunning(k + ":" + appid))) return false;
  sendJson(res, 409, { error: "a job of this game is still running: wait for it to finish (or stop it) first", code: "job-running" });
  return true;
}

const PICK_CS = path.join(ROOT, "tools", "pickfolder.cs");
const PICK_EXE = path.join(ROOT, "tools", "pickfolder.exe");
/** tools/pickfolder.exe, built from its .cs with the .NET Framework csc when missing or stale (like aesscan.cs) —
 *  null when there is no compiler: the caller falls back to the WinForms dialog. */
function pickerExe() {
  try { if (fs.existsSync(PICK_EXE) && fs.statSync(PICK_EXE).mtimeMs >= fs.statSync(PICK_CS).mtimeMs) return PICK_EXE; } catch { /* rebuild */ }
  const csc = findCsc();
  if (!csc) return null;
  try { execFileSync(csc, ["/nologo", "/target:winexe", "/optimize+", "/out:" + PICK_EXE, PICK_CS], { stdio: "ignore", windowsHide: true }); }
  catch (e) { logLine("pickfolder build failed: " + (e?.message || e)); return null; }
  return fs.existsSync(PICK_EXE) ? PICK_EXE : null;
}
/** Where the folder dialog opens the first time: the first Steam library's games folder (the dialog then remembers). */
function steamCommonDir() {
  for (const lib of findLibraryFolders()) { const d = path.join(lib, "steamapps", "common"); if (fs.existsSync(d)) return d; }
  return "";
}

/** Open the OS-native folder picker and resolve to the chosen path (or null if cancelled). On Windows that is the
 *  modern Explorer-style dialog (tools/pickfolder.cs); `title` comes from the UI, in its language. */
function pickFolder(title) {
  return new Promise((resolve, reject) => {
    const caption = String(title || "Select the game folder").replace(/["\p{Cc}]/gu, "").slice(0, 120);
    let cmd, args, exe = null;
    if (process.platform === "win32") {
      exe = pickerExe();
      if (exe) { cmd = exe; args = [caption, steamCommonDir()]; }
      else {
        const ps = "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
          "$o=New-Object System.Windows.Forms.Form; $o.TopMost=$true;" + // bring the dialog to the front
          "$f=New-Object System.Windows.Forms.FolderBrowserDialog;" +
          `$f.Description='${caption.replaceAll("'", "''")}';` +
          "if($f.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Out.Write($f.SelectedPath)};" +
          "$o.Dispose()";
        cmd = "powershell"; args = ["-NoProfile", "-STA", "-Command", ps];
      }
    } else if (process.platform === "darwin") {
      cmd = "osascript"; args = ["-e", `POSIX path of (choose folder with prompt ${JSON.stringify(caption)})`];
    } else {
      // Linux/BSD: zenity (GTK) is the most common; kdialog covers KDE. If neither exists the caller
      // gets a clear message and can still paste a path manually in the UI.
      const kde = !!process.env.KDE_FULL_SESSION || /kde/i.test(process.env.XDG_CURRENT_DESKTOP || "");
      cmd = kde ? "kdialog" : "zenity";
      args = kde ? ["--getexistingdirectory", process.env.HOME || "."]
        : ["--file-selection", "--directory", `--title=${caption}`];
    }
    // The dialog exe must not start hidden: windowsHide = SW_HIDE for its first window (it has no console anyway).
    const cp = spawn(cmd, args, { windowsHide: !exe });
    const out = [];
    cp.stdout.on("data", (d) => out.push(d));
    cp.on("error", (e) => reject(process.platform === "win32" || process.platform === "darwin" ? e
      : new Error(`No folder dialog found (tried ${cmd}). Install zenity or kdialog, or paste the game path manually.`)));
    cp.on("close", () => resolve(Buffer.concat(out).toString("utf8").trim() || null)); // empty = cancelled
  });
}

const VIDEO_FILTER = "*.mp4;*.webm;*.mkv;*.mov;*.avi;*.wmv;*.ogv;*.m4v;*.mpg;*.mpeg;*.bik";
const AUDIO_FILTER = "*.mp3;*.wav;*.ogg;*.flac;*.m4a;*.aac;*.opus";
/** Native "open file" dialog for a video or audio file → its path, or null when cancelled. */
function pickMediaFile() {
  return new Promise((resolve, reject) => {
    let cmd, args;
    if (process.platform === "win32") {
      const ps = "Add-Type -AssemblyName System.Windows.Forms;" +
        "$o=New-Object System.Windows.Forms.Form; $o.TopMost=$true;" +
        "$f=New-Object System.Windows.Forms.OpenFileDialog;" +
        `$f.Filter='Video|${VIDEO_FILTER}|Audio|${AUDIO_FILTER}|*.*|*.*';` +
        "if($f.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Out.Write($f.FileName)};" +
        "$o.Dispose()";
      cmd = "powershell"; args = ["-NoProfile", "-STA", "-Command", ps];
    } else if (process.platform === "darwin") {
      cmd = "osascript"; args = ["-e", "POSIX path of (choose file)"];
    } else {
      const kde = !!process.env.KDE_FULL_SESSION || /kde/i.test(process.env.XDG_CURRENT_DESKTOP || "");
      cmd = kde ? "kdialog" : "zenity";
      args = kde ? ["--getopenfilename", process.env.HOME || "."]
        : ["--file-selection", `--file-filter=Video | ${VIDEO_FILTER.replaceAll(";", " ")}`, `--file-filter=Audio | ${AUDIO_FILTER.replaceAll(";", " ")}`, "--file-filter=* | *"];
    }
    const cp = spawn(cmd, args, { windowsHide: true });
    let out = "";
    cp.stdout.setEncoding("utf8");                          // a picked path with Cyrillic letters (DEF-196)
    cp.stdout.on("data", (d) => (out += d));
    cp.on("error", (e) => reject(process.platform === "win32" || process.platform === "darwin" ? e
      : new Error(`No file dialog found (tried ${cmd}). Install zenity or kdialog.`)));
    cp.on("close", () => resolve(out.trim() || null));
  });
}
/** Run a cancellable media job: `fn(onProgress(pct), shouldStop, signal, job)` — downloads abort, processes are killed
 *  (`job.meta` = what the job says about itself in its status). */
function mediaJob(key, fn) {
  return startJob(key, async (onP, job) => {
    const ac = new AbortController();
    const watch = setInterval(() => { if (job.cancelled) ac.abort(); }, 400);
    try { return await fn((p) => onP(Math.max(0, Math.min(100, p || 0)), 100), () => job.cancelled, ac.signal, job); }
    finally { clearInterval(watch); }
  });
}

/** An appid that names ONE folder under projects/: non-empty, no separators, not "." / ".." (`safeSeg("")` is "" and
 *  `safeSeg("..")` is ".": both are projects/ itself, where a route then wrote glossary.json, qa-uk.json, locales/ —
 *  DEF-157). */
/** An appid was given: an empty or null one is none — a game added from a folder has no appid, and the window asks
 *  `/api/analyze?…&appid=` for it (DEF-157's check refused that: such a game could no longer be opened — DEF-191). */
const givenAppid = (a) => a != null && a !== "";
export function validAppid(a) {
  if (a == null || typeof a === "object") return false;
  const s = String(a);
  return s !== "" && s !== "." && s === store.safeSeg(s);
}
// The routes that work on ONE project and write into its folder: they need a valid appid. Every other route that is sent an
// appid is checked when it has one.
const NEEDS_APPID = new Set(["/api/proof-round", "/api/glossary-save", "/api/spell/words", "/api/qa", "/api/preview-extract",
  "/api/refresh", "/api/diagnose", "/api/inspect", "/api/sources", "/api/save-config", "/api/save", "/api/save-many",
  "/api/replace", "/api/skip", "/api/glossary-build", "/api/review-build", "/api/reviews-save", "/api/look", "/api/look/overflows"]);
const badAppid = () => Object.assign(new Error("a valid appid is required"), { code: "bad-appid" });

/** Handle one HTTP request. `ctx` = launcher-owned bits: { version, onBeat(), onQuit() }. */
export async function handleRequest(req, res, ctx) {
  // a request line no URL reads ("GET http://[::1/x"): it threw outside the try and the request hung (inventory 34)
  let url;
  try { url = new URL(req.url, "http://localhost"); }
  catch { return sendJson(res, 400, { error: "a request URL that can't be read" }); }
  // the body's appid is checked as it is read: present → must be valid; a project route → must be there (→ 400)
  const readBody = async (r, limit) => {
    const b = await readBodyRaw(r, limit);
    if (b && typeof b === "object" && (givenAppid(b.appid) ? !validAppid(b.appid) : NEEDS_APPID.has(url.pathname))) throw badAppid();
    return b;
  };
  try {
    if (!guardOrigin(req, res)) return;
    if (givenAppid(url.searchParams.get("appid")) && !validAppid(url.searchParams.get("appid"))) return sendJson(res, 400, { error: "a valid appid is required" });    // Plugin-registered endpoints (namespaced /api/x/<id>/…) match before the core routes — they can't
    // shadow a core path. A throwing handler is caught by the outer try (→ 500).
    const plug = matchEndpoint(req.method, url.pathname);
    if (plug) return await plug.handler(req, res, { sendJson, readBody, url, startJob, jobStatus, runPyScript, store });
    if (url.pathname === "/api/games") {
      const games = listInstalledGames();       // all recognized-engine games; the UI filters by engine
      for (const g of games) {
        if (store.hasReal(g.appid)) { g.loc = "yes"; g.cached = true; } // only REAL extractions count
      }
      return sendJson(res, 200, games);
    }
    if (url.pathname === "/api/analyze") {
      const p = url.searchParams.get("path");
      if (!p) return sendJson(res, 400, { error: "path is required" });
      const target = url.searchParams.get("target") || "uk";
      if (russian(res, target)) return;                            // never a Russian target, as the CLI (6b code-only #11)
      const appid = url.searchParams.get("appid");
      // `ctx.steamBuildId` = the tests' stand-in for Steam's appmanifest (test/http.test.mjs); serve.mjs passes none.
      const buildOf = ctx?.steamBuildId || steamBuildId;
      // the installed Steam build is part of the key: a game Steam updated during the session is analyzed anew (its pck
      // path, its languages), not served from before the update — inventory 6b, code-only #8
      const key = p + "|" + target + "|" + ((appid && buildOf(appid)) || "");
      if (url.searchParams.get("fresh") === "1") analysisCache.delete(key);   // force a re-detect
      let result = analysisCache.get(key);
      if (!result) result = cacheAnalysis(key, analyze(p, { target }));
      // Enrich with what the extractor actually found: the Node detector can't read CSV/TextAsset
      // language headers, but the Python extractor reports them (stored in game.json). When a game has
      // been extracted, prefer that authoritative language list + a name-aware Ukrainian check.
      const g = appid ? store.getGame(appid) : null;
      if (g && !g.sample && g.locales?.length && result.localization) {
        result = { ...result, localization: { ...result.localization,
          locales: g.locales,
          ukrainianPresent: g.locales.some(isUkrainian),
          system: result.localization.system && result.localization.system !== "Unknown/Custom"
            ? result.localization.system : (g.system || result.localization.system) } };
      } else if (appid && result.localization && !(result.localization.locales || []).length) {
        // Not extracted + no catalog/FS langs → use the on-demand language scan result if we have one.
        const lg = scannedLangs(appid);
        if (lg && lg.locales?.length) {
          result = { ...result, localization: { ...result.localization, locales: lg.locales, ukrainianPresent: !!lg.ukrainianPresent } };
        }
      }
      // A ready-made Ukrainian localization may already exist (community catalog) — surface it so the user
      // can grab it instead of machine-translating. Link-out only (see configs/known-localizations.json).
      if (appid) { const known = getKnownLocalization(appid); if (known.length) result = { ...result, knownLoc: known }; }
      // Steam's language list as last fetched (cache only — no network here): the library marks "has Ukrainian" from
      // the files OR Steam, as the game page does.
      if (appid) { const sl = store.getSteamLangs(appid); if (sl) result = { ...result, steamUk: !!sl.ukrainianPresent }; }
      // Steam updated the game since its text was extracted → `update`; the game page asks for a re-extraction and the
      // library marks the game. A project from before build tracking takes today's build as its baseline (once).
      if (g && !g.sample && g.kind !== "media") {
        const cur = buildOf(appid);
        if (cur && !g.buildid) store.setGameMeta(appid, { buildid: cur });
        else if (cur && g.buildid && cur !== g.buildid) {
          result = { ...result, update: { from: g.buildid, to: cur } };
          const dir = store.paths(appid).dir;
          if (!readEvents(dir).some((e) => e.k === "update" && e.to === cur)) appendEvent(dir, { k: "update", from: g.buildid, to: cur });
        }
      }
      // a plugin game checked on other Steam builds than this one (roadmap D2): the game page asks for the plugin check first
      if (appid && result.described?.builds?.length) {
        const cur = buildOf(appid);
        if (cur && !result.described.builds.includes(cur)) result = { ...result, pluginBuild: { tested: result.described.builds, current: cur } };
      }
      return sendJson(res, 200, result);
    }
    // On-demand language scan (Python) for custom-loc games whose languages the JS detector can't read.
    // Reads language-name strings from assets (low-RAM, small files first), caches to langs.json.
    if (req.method === "POST" && url.pathname === "/api/detect-langs") {
      const b = await readBody(req);
      if (!b.appid || !b.dataDir) return sendJson(res, 400, { error: "appid + dataDir required" });
      const cached = scannedLangs(b.appid);
      if (cached && !b.force) return sendJson(res, 200, cached);
      try {
        const r = await runPyScript("detect_langs.py", [b.dataDir, b.source || "en"]);
        const out = { locales: r.locales || [], ukrainianPresent: !!r.ukrainianPresent, v: LANG_SCAN_V };
        store.setLangs(b.appid, out);
        analysisCache.clear();   // so the next analyze reflects the new languages
        return sendJson(res, 200, out);
      } catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
    }
    // Steam store's official supported-languages list (network, cached). Works even for games whose files
    // we can't read (encrypted / runtime-loaded). Shown alongside file-detected languages.
    if (url.pathname === "/api/steam-langs") {
      const appid = url.searchParams.get("appid");
      if (!appid) return sendJson(res, 400, { error: "appid required" });
      const cached = store.getSteamLangs(appid);
      if (cached && !url.searchParams.get("force")) return sendJson(res, 200, cached);
      const r = await fetchSteamLanguages(appid);
      if (r) { store.setSteamLangs(appid, r); return sendJson(res, 200, r); }   // cache only real results
      return sendJson(res, 200, { locales: [], names: [], ukrainianPresent: false, offline: true });
    }
    // Cache-only lookup of a previously recovered AES key (never launches the game).
    if (req.method === "GET" && url.pathname === "/api/aes-key") {
      const appid = url.searchParams.get("appid");
      if (!appid) return sendJson(res, 400, { error: "appid required" });
      const c = store.getAesKey(appid);
      return sendJson(res, 200, c && c.key ? { key: c.key, keys: c.keys || [c.key], cached: true } : { key: null });
    }
    // Recover an encrypted Unreal game's AES key: launch the game, scan its RAM for the key (validated by
    // decrypting the pak index), then close it. Long-running (~30–120s). Cached to aeskey.json.
    if (req.method === "POST" && url.pathname === "/api/find-aes-key") {
      const b = await readBody(req);
      if (!b.appid || !b.gameDir) return sendJson(res, 400, { error: "appid + gameDir required" });
      const cached = store.getAesKey(b.appid);
      if (cached && cached.key && !b.force) return sendJson(res, 200, { ...cached, cached: true });
      try {
        const { findKeyForGame, findKeyStatic, findShippingExe } = await import("../unreal/findkey.mjs");
        // Fast first pass: scan the exe only (no game launch). UI calls this first.
        if (b.staticOnly) {
          // no game exe found at all: "not in the exe" would be untrue, and the memory scan needs one too (DEF-55)
          if (!b.exePath && !findShippingExe(b.gameDir)) return sendJson(res, 200, { key: null, noExe: true });
          const k = findKeyStatic({ gameDir: b.gameDir, exePath: b.exePath });
          if (k) { const data = { key: k, keys: [k], exe: b.exePath || null, method: "exe" }; store.setAesKey(b.appid, data); logLine(`aes-key: recovered ${k} for ${b.appid} (exe)`); return sendJson(res, 200, { ...data, cached: false }); }
          return sendJson(res, 200, { key: null, needLaunch: true });   // not in exe → UI can offer the memory scan
        }
        logLine(`aes-key: recovering key for ${b.appid}…`);
        const r = await findKeyForGame(
          { appid: b.appid, gameDir: b.gameDir, exePath: b.exePath },
          { onProgress: (m) => logLine(`aes-key[${b.appid}]: ${m}`) },
        );
        if (r.keys && r.keys.length) {
          const data = { key: r.keys[0], keys: r.keys, exe: r.exe, method: r.method || "memory" };
          store.setAesKey(b.appid, data);
          logLine(`aes-key: recovered ${r.keys[0]} for ${b.appid} (${data.method})`);
          return sendJson(res, 200, { ...data, cached: false });
        }
        return sendJson(res, 200, { key: null, keys: [], sawProcess: r.sawProcess,
          reason: r.sawProcess ? "notFound" : "noStart",   // the window words the reason (inventory 6a #10); `error` for logs and agents
          error: r.sawProcess ? "key not found in memory" : "game did not start (is it a Steam game? is Steam running?)" });
      } catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
    }
    // Fallback: save a manually-entered AES key (e.g. from a community key list). Validated against the
    // game's encrypted pak index before saving so a wrong key is rejected instead of silently stored.
    if (req.method === "POST" && url.pathname === "/api/set-aes-key") {
      const b = await readBody(req);
      if (!b.appid || !b.key) return sendJson(res, 400, { error: "appid + key required" });
      const hexRaw = String(b.key).trim().replace(/^0x/i, "");
      if (!/^[0-9a-fA-F]{64}$/.test(hexRaw)) return sendJson(res, 200, { key: null, reason: "badFormat", error: "key must be 64 hex chars (32 bytes)" });
      const hex = "0x" + hexRaw.toUpperCase();
      try {
        const { findEncryptedIndex } = await import("../unreal/findkey.mjs");
        const { verifyKeyFull } = await import("../unreal/keyvalidate.mjs");
        let validated = false;
        if (b.gameDir) {
          const enc = findEncryptedIndex(b.gameDir);
          if (enc) { if (!verifyKeyFull(hex, enc.encIndex)) return sendJson(res, 200, { key: null, reason: "noDecrypt", error: "this key does not decrypt the game's archives" }); validated = true; }
        }
        store.setAesKey(b.appid, { key: hex, keys: [hex], source: "manual", validated });
        logLine(`aes-key: ${validated ? "validated+" : ""}saved manual key for ${b.appid}`);
        return sendJson(res, 200, { key: hex, validated, cached: false });
      } catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
    }
    if (url.pathname === "/api/icon") {
      return streamImage(res, findGameImagePath(url.searchParams.get("appid"), "icon"));
    }
    if (url.pathname === "/api/banner") {
      return streamImage(res, findGameImagePath(url.searchParams.get("appid"), "banner"));
    }
    if (url.pathname === "/api/logo") {                   // transparent title logo drawn over the banner (game page cover)
      return streamImage(res, findGameImagePath(url.searchParams.get("appid"), "logo"));
    }
    if (url.pathname === "/api/heartbeat") {
      ctx.onBeat();
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/version") {
      return sendJson(res, 200, { version: ctx.version });
    }
    if (url.pathname === "/api/about") {                  // Settings → About: versions, port and why, folders
      return sendJson(res, 200, await aboutInfo(ctx));
    }
    // ---- updates (roadmap F3, src/server/update.mjs): the public releases repository; a packaged build updates itself in
    // one click (download + SHA-256 → update/stage → "Restart" copies it over and starts again), a git checkout is told ----
    if (url.pathname === "/api/update") {
      const r = await checkUpdate({ force: url.searchParams.get("force") === "1" });
      return sendJson(res, 200, { ...r, pending: pendingUpdate() });
    }
    if (req.method === "POST" && url.pathname === "/api/update/download") {
      if (!canApply()) return sendJson(res, 400, { error: "this copy of LocaForge is not a packaged build — it doesn't update itself" });
      mediaJob("update-download", (onP, _stopped, signal) => downloadUpdate({ onProgress: onP, signal }));   // cancellable
      return sendJson(res, 200, { downloading: true });
    }
    if (url.pathname === "/api/update/progress") return sendJson(res, 200, jobStatus("update-download", { finished: true, none: true }));
    if (req.method === "POST" && url.pathname === "/api/update/cancel") return sendJson(res, 200, { cancelled: cancelJob("update-download") });
    if (req.method === "POST" && url.pathname === "/api/update/apply") {
      if (!canApply()) return sendJson(res, 400, { error: "this copy of LocaForge is not a packaged build — it doesn't update itself" });
      if (!jobStatus("update-download", { finished: true }).finished) return sendJson(res, 409, { error: "the update is still downloading" });
      let r;
      try { r = applyUpdate(); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      logLine(`update: ${r.version} applied (${r.copied} files; renamed: ${r.renamed.join(", ") || "none"})`);
      sendJson(res, 200, { applied: r.version, restarting: !!ctx.onRestart });
      if (ctx.onRestart) setTimeout(() => ctx.onRestart(), 300);          // after the answer has left
      return;
    }
    // "Report a problem" (roadmap F2, src/server/report.mjs): one zip in logs/reports — the user's words, the facts, the
    // logs; keys masked, the home folder → ~. Nothing is sent: the user sends the file.
    if (req.method === "POST" && url.pathname === "/api/report") {
      const b = await readBody(req);
      const { buildReport } = await import("./report.mjs");
      const plugins = pluginList().map((p) => ({ id: p.id, version: p.version, enabled: p.enabled, consented: p.consented, ok: p.ok }));
      const r = buildReport({ text: b.text, diag: b.diag, about: await aboutInfo(ctx), extra: { python: await pythonStatus(), cpp2il: cpp2ilStatus(), plugins } });
      logLine(`report: ${path.basename(r.file)} (${r.size} bytes)`);
      return sendJson(res, 200, r);
    }
    // ---- Python for Unity games, on demand (roadmap F, src/server/python.mjs): the status, a one-click install (a job:
    // python.org's embeddable Python + UnityPy from PyPI into tools/python), removal ----
    if (url.pathname === "/api/python") return sendJson(res, 200, await pythonStatus());
    if (req.method === "POST" && url.pathname === "/api/python/install") {
      mediaJob("python-install", (onP, _stopped, signal, job) =>
        installPython({ onProgress: (pct, step) => { onP(pct); job.meta = { step }; }, signal }));   // cancellable
      return sendJson(res, 200, { installing: true });
    }
    if (url.pathname === "/api/python/install-progress") return sendJson(res, 200, jobStatus("python-install", { finished: true, none: true }));
    if (req.method === "POST" && url.pathname === "/api/python/cancel") return sendJson(res, 200, { cancelled: cancelJob("python-install") });
    if (req.method === "POST" && url.pathname === "/api/python/remove") {
      if (!jobStatus("python-install", { finished: true }).finished) return sendJson(res, 409, { error: "Python is being installed" });
      try { removePython(); } catch (e) { return sendJson(res, 400, { error: e.message }); }   // in use: a Unity tool is running
      return sendJson(res, 200, await pythonStatus());
    }
    // ---- Cpp2IL for newer Unity IL2CPP games, on demand (roadmap U2, src/server/cpp2il.mjs): the status, the download
    // of the ONE pinned release (a job: size + SHA-256 checked) into tools/cpp2il, removal with the games' cached DLLs ----
    if (url.pathname === "/api/cpp2il") return sendJson(res, 200, cpp2ilStatus());
    if (req.method === "POST" && url.pathname === "/api/cpp2il/install") {
      if (!cpp2ilStatus().installable) return sendJson(res, 400, { error: "Cpp2IL is a Windows program" });
      mediaJob("cpp2il-install", (onP, _stopped, signal) => installCpp2il({ onProgress: onP, signal }));   // cancellable
      return sendJson(res, 200, { installing: true });
    }
    if (url.pathname === "/api/cpp2il/install-progress") return sendJson(res, 200, jobStatus("cpp2il-install", { finished: true, none: true }));
    if (req.method === "POST" && url.pathname === "/api/cpp2il/cancel") return sendJson(res, 200, { cancelled: cancelJob("cpp2il-install") });
    if (req.method === "POST" && url.pathname === "/api/cpp2il/remove") {
      if (!jobStatus("cpp2il-install", { finished: true }).finished) return sendJson(res, 409, { error: "Cpp2IL is being downloaded" });
      try { removeCpp2il(); } catch (e) { return sendJson(res, 400, { error: e.message }); }   // in use: an extraction is running it
      return sendJson(res, 200, cpp2ilStatus());
    }
    // UI preferences (language, theme, favorites, filters…) live server-side so they survive a change of the
    // server port (localStorage is per origin). The first GET imports whatever the app's own browser profiles
    // still hold under earlier ports; if there is nothing, `fresh` asks the page to send its localStorage.
    if (url.pathname === "/api/prefs") {
      const { readPrefs, writePrefs, importFromProfiles } = await import("./prefs.mjs");
      if (req.method === "POST") {
        const b = await readBody(req);
        try { return sendJson(res, 200, { prefs: writePrefs(b.set) }); }
        catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      const { exists, prefs } = readPrefs();
      if (exists) return sendJson(res, 200, { prefs });
      try {
        const imp = importFromProfiles();
        if (imp) {
          logLine(`prefs: imported ${Object.keys(imp.prefs).length} keys from ${imp.from}`);
          return sendJson(res, 200, { prefs: writePrefs(imp.prefs), imported: imp.from });
        }
      } catch (e) { logLine("prefs import failed: " + (e?.message || e)); }
      return sendJson(res, 200, { prefs: {}, fresh: true });
    }
    if (req.method === "POST" && url.pathname === "/api/quit") {
      sendJson(res, 200, { ok: true });
      ctx.onQuit();
      return;
    }
    if (url.pathname === "/api/pick-folder") {
      return pickFolder(url.searchParams.get("title"))
        .then((p) => sendJson(res, 200, p ? { path: p } : { cancelled: true }))
        .catch((e) => sendJson(res, 500, { error: e.message }));
    }
    if (req.method === "POST" && url.pathname === "/api/open-folder") {
      const b = await readBody(req);
      if (!b.dir || !fs.existsSync(b.dir)) return sendJson(res, 400, { error: "no such folder" });
      if (process.platform === "win32") spawnDetached("explorer", [b.dir]);
      else if (process.platform === "darwin") spawnDetached("open", [b.dir]);
      else spawnDetached("xdg-open", [b.dir]);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/open-external") {   // open an https link in the OS browser
      const b = await readBody(req);
      const u = String(b.url || "");
      if (!/^https:\/\/[\w.-]+(?:\/[\w./?=&%#:+~@!$'()*,;-]*)?$/i.test(u)) return sendJson(res, 400, { error: "https url required" });
      if (process.platform === "win32") spawnDetached("explorer", [u]);      // explorer takes the url as one arg → default browser
      else if (process.platform === "darwin") spawnDetached("open", [u]);
      else spawnDetached("xdg-open", [u]);
      return sendJson(res, 200, { ok: true });
    }
    // Reset ONE game's stored data ("Reset game data"): its extraction, translations and generated config — copied into
    // projects/_backups/ first, so "Restore" brings it back. An appid is required: without one this used to delete ALL of
    // projects/ — the copies and the Godot undo data with it — and a game added from a folder has no appid. A name that is
    // no game's folder (gameDataDir) is refused too.
    if (req.method === "POST" && url.pathname === "/api/clear") {
      const b = await readBody(req);
      const dir = gameDataDir(b.appid);
      if (!dir) return sendJson(res, 400, { error: b.appid ? `not a game's data folder: ${b.appid}` : "appid required" });
      if (gameJobBusy(res, b.appid)) return;                // its end would bring the reset project back (DEF-153)
      analysisCache.clear();
      const removed = [];
      const rm = (p) => { try { if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); removed.push(p); } } catch { /* ignore */ } };
      // the copy lives in projects/_backups/ — "Restore" can still bring it back. A project whose game.json is damaged has no
      // game to copy: the raw folder is copied instead, and if even that fails nothing is deleted (DEF-152)
      try { if (!store.snapshot(b.appid, "reset")) store.snapshotRaw(b.appid, "reset"); }
      catch (e) { return sendJson(res, 500, { error: `no copy could be made, nothing was reset: ${e.message}` }); }
      rm(dir);                            // projects/<appid>/ (source, game, locales, extract, install backups)
      rm(gameConfigPath(b.appid));        // its generated config plugin
      logLine(`cleared game ${b.appid} (${removed.length} paths)`);
      return sendJson(res, 200, { ok: true, cleared: removed.length });
    }
    // Drop cached detection/language analysis so every game re-analyzes fresh. SAFE: keeps all
    // extracted text + translations (only the in-memory analysis cache is cleared).
    if (req.method === "POST" && url.pathname === "/api/refresh-all") {
      const n = analysisCache.size;
      analysisCache.clear();
      logLine(`refresh-all: cleared ${n} cached analyses`);
      return sendJson(res, 200, { ok: true, cleared: n });
    }
    // ---- plugins (list / consent+enable / disable) + the frontend contributions bundle ----
    if (url.pathname === "/api/plugins") return sendJson(res, 200, { plugins: pluginList() });
    if (req.method === "POST" && url.pathname === "/api/plugins/consent") {
      const b = await readBody(req);
      // approve THIS version and these files (a later bump, or a .lfplugin with other files, re-gates — src/plugins/pack.mjs);
      // `hash` = the files the dialog was opened for (a just-installed .lfplugin): others on disk now → 409, nothing approved
      const r = approvePlugin(String(b.id || ""), { hash: typeof b.hash === "string" ? b.hash : undefined });
      if (r.error) return sendJson(res, 400, { error: r.error });
      if (r.changed) return sendJson(res, 409, { code: "PLUGIN_CHANGED", error: "the plugin changed after it was installed — look at it again before enabling it" });
      await loadPlugins(); analysisCache.clear();                  // rebuild registry + invalidate cached analyses
      logLine(`plugin enabled: ${r.id}@${r.version}`);
      return sendJson(res, 200, { ok: true, plugins: pluginList() });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/disable") {
      const b = await readBody(req);
      if (!b.id) return sendJson(res, 400, { error: "id required" });
      if (!disablePlugin(b.id)) return sendJson(res, 400, { error: "the plugin could not be disabled (an unknown id, or plugins/state.json could not be saved)" });
      await loadPlugins(); analysisCache.clear();
      logLine(`plugin disabled: ${b.id}`);
      return sendJson(res, 200, { ok: true, plugins: pluginList() });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/scaffold") {
      const b = await readBody(req);
      const r = scaffoldPlugin({ id: b.id, name: b.name, description: b.description, author: b.author, kind: b.kind });
      if (!r.ok) return sendJson(res, 400, { error: (r.errors || []).join("; ") });
      await loadPlugins();
      logLine(`plugin scaffolded: ${r.id}`);
      return sendJson(res, 200, { ok: true, id: r.id, plugins: pluginList() });
    }
    // ---- a plugin in one file (roadmap D2, src/plugins/pack.mjs): save it, install it (then the usual consent), reload
    // every plugin after an edit, a plugin's last log lines ----
    if (url.pathname === "/api/plugins/pack") {
      let p;
      try { p = packPlugin(url.searchParams.get("id")); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": p.data.length,
        "Content-Disposition": `attachment; filename="${p.name}"` });
      return res.end(p.data);
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/install-file") {
      const b = await readBody(req, 100 * 1024 * 1024);
      let r;
      try {
        // `path`: a .lfplugin dropped on the desktop window — the shell hands the page the file's path, not its bytes
        let bytes;
        if (b.path != null) {
          const p = String(b.path);
          if (!/\.lfplugin$/i.test(p) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return sendJson(res, 400, { error: "not a .lfplugin file" });
          if (fs.statSync(p).size > 100 * 1024 * 1024) return sendJson(res, 413, { error: "too large", code: "too-large" });
          bytes = fs.readFileSync(p);
        } else bytes = Buffer.from(String(b.data || ""), "base64");
        r = installPluginFile(bytes);
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
      await loadPlugins(); analysisCache.clear();                  // other files than the approved ones are off until approved again
      logLine(`plugin installed from a file: ${r.id}@${r.version}${r.replaced ? " (an update)" : ""}${r.approved ? " — the same files as approved" : ""}`);
      return sendJson(res, 200, { ok: true, ...r, plugins: pluginList() });
    }
    if (req.method === "POST" && url.pathname === "/api/plugins/reload") {
      await loadPlugins(); analysisCache.clear();
      return sendJson(res, 200, { ok: true, plugins: pluginList() });
    }
    if (url.pathname === "/api/plugins/log") return sendJson(res, 200, { lines: pluginLog(url.searchParams.get("id")) });
    if (url.pathname === "/api/contributions") return sendJson(res, 200, buildBundle());
    // ---- translation editor ----
    if (req.method === "POST" && url.pathname === "/api/project") {
      const b = await readBody(req);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      if (russian(res, b.target)) return;
      // a video's Russian transcript has no lines in the store, on purpose (src/media makeText): never extracted as a game
      if (media.isMediaId(b.appid) && isRussian(media.getMedia(b.appid)?.origin?.lang)) return sendJson(res, 400, { error: NO_RUSSIAN, russian: true });
      const target = b.target || "uk";
      const game = store.getGame(b.appid);
      const a = b.analysis || {};
      // Re-extract a stored SAMPLE only if its config is NEWER than the last attempt (i.e. ⚙ diagnose
      // produced a fresh config). Without this guard a game that yields nothing would re-extract on
      // every open forever → the editor eventually gives up with "no project".
      let sampleStale = false;
      if (game?.sample && fs.existsSync(gameConfigPath(b.appid))) {
        try { sampleStale = fs.statSync(gameConfigPath(b.appid)).mtimeMs > (game.updated || 0); } catch { /* ignore */ }
      }
      // …or a key for the game's archives saved since (a sample an encrypted game got before its key — stored by a
      // `needKey` answer until 2026-12-04 — would else stay forever; an extraction that still finds nothing stores a
      // newer sample, so this can't loop)
      if (game?.sample && (store.getAesKey(b.appid)?.updated || 0) > (game.updated || 0)) sampleStale = true;
      const view = store.getSource(b.appid) ? store.buildView(b.appid, target) : null;
      if (view && !sampleStale) return sendJson(res, 200, { project: view });
      // Dispatch to the engine's registered extractor (built-in or plugin). It returns {extracting} on a
      // started job, {needKey} for an encrypted archive with no key yet, or null when it can't (→ sample).
      const ext = getExtractor(a.engine?.name);
      if (ext) {
        const r = (await ext.fn({ appid: b.appid, name: b.name, analysis: a, noCpp2il: !!b.noCpp2il })) || {};   // may be async (Unity checks Python)
        // no sample stored for either: a stored one is never extracted again (above) — an encrypted game kept it after
        // its key was found (inventory 6a #1) —, and the game would read as "runtime only"
        if (r.needKey) return sendJson(res, 200, { needKey: true, ...(view ? { project: view } : {}) });
        if (r.needPython) return sendJson(res, 200, { needPython: true, ...(view ? { project: view } : {}) });
        // a newer Unity IL2CPP game: Cpp2IL on demand (cpp2il.mjs) — asked, then the same call again (with `noCpp2il` = without it)
        if (r.needCpp2il) return sendJson(res, 200, { needCpp2il: true, metadata: r.metadata, ...(view ? { project: view } : {}) });
        if (r.extracting) return sendJson(res, 200, { extracting: true });
      }
      if (view) return sendJson(res, 200, { project: view });   // can't extract, but we have a stored sample → show it
      store.setSample(b.appid, b.name || String(b.appid), sampleEx(a));
      return sendJson(res, 200, { project: store.buildView(b.appid, target) });
    }
    if (url.pathname === "/api/extract-progress") {
      return sendJson(res, 200, jobStatus("extract:" + url.searchParams.get("appid"), { finished: !!store.getSource(url.searchParams.get("appid")) }));
    }
    if (req.method === "POST" && url.pathname === "/api/refresh") {
      const b = await readBody(req);
      const a = b.analysis || {};
      // Re-extract the source only; locales/ are kept (translations survive re-extract, matched by key).
      const ext = getExtractor(a.engine?.name);
      if (!ext) return sendJson(res, 400, { error: "no extractor for engine " + (a.engine?.name || "?") });
      const r = (await ext.fn({ appid: b.appid, name: b.name, analysis: a, noCpp2il: !!b.noCpp2il })) || {};
      if (r.needKey) return sendJson(res, 200, { needKey: true });
      if (r.needPython) return sendJson(res, 200, { needPython: true });
      if (r.needCpp2il) return sendJson(res, 200, { needCpp2il: true, metadata: r.metadata });
      if (r.extracting) return sendJson(res, 200, { refreshing: true });
      return sendJson(res, 400, { error: "cannot extract (missing data dir / key)" });
    }
    if (req.method === "POST" && url.pathname === "/api/diagnose") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      // Diagnose configures Unity extraction; Unreal needs no config (it's .locres) → no-op, don't crash.
      if (b.analysis?.engine?.name === "Unreal") return sendJson(res, 200, { ok: true, unreal: true });
      if (!dataDir) return sendJson(res, 400, { error: "no dataDir" });
      const { source } = unitySource(b.appid, b.analysis?.localization?.locales);   // the extraction's own rule (extract.mjs)
      const cfgOut = gameConfigPath(b.appid);                       // configs/plugins/games/<appid>.json
      const reportOut = path.join(store.paths(b.appid).dir, "report.json");
      store.snapshot(b.appid, "config");   // the new config replaces the source (dropBase) — keep the old pair restorable
      startJob("diagnose:" + b.appid, (onP) => runPyScript("diagnose_unity.py", [dataDir, source, reportOut, cfgOut], onP, { env: dummyDllsEnv(dataDir) }).then((r) => {
        dropBase(b.appid);   // next open re-extracts with the new config (locales/ kept)
        return r;
      }));
      return sendJson(res, 200, { diagnosing: true });
    }
    if (url.pathname === "/api/diagnose-progress") {
      return sendJson(res, 200, jobStatus("diagnose:" + url.searchParams.get("appid")));
    }
    // Scan an IL2CPP game's metadata + GameAssembly.dll for candidate decryption keys (hardcoded keys are
    // often plaintext string literals). Surfaces crypto usage + rare-hex / high-entropy candidates.
    if (req.method === "POST" && url.pathname === "/api/il2cpp-keys") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      const gd = dataDir ? path.dirname(dataDir) : null;
      if (!gd || !dataDir) return sendJson(res, 400, { error: "no Unity data dir" });
      try { return sendJson(res, 200, await runPyScript("il2cpp_keys.py", [gd, dataDir])); }
      catch (e) { return sendJson(res, 500, { error: String(e.message || e) }); }
    }
    // ── Asset Inspector (interactive "diagnose-constructor") ──────────────────────────────────────────
    // Non-destructive scan: runs diagnose_unity.py to an inventory report + a DRAFT config, WITHOUT
    // overwriting the saved games/<appid>.json. The job result carries the inventory + configs to render.
    if (req.method === "POST" && url.pathname === "/api/inspect") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      if (b.analysis?.engine?.name === "Unreal") return sendJson(res, 200, { error: "Inspector is for Unity games (Unreal uses .locres, no config)." });
      if (!dataDir) return sendJson(res, 400, { error: "no dataDir" });
      const { source } = unitySource(b.appid, b.analysis?.localization?.locales);   // the extraction's own rule (extract.mjs)
      const dir = store.paths(b.appid).dir;
      const reportOut = path.join(dir, "report.json");
      const draftOut = path.join(dir, "config-draft.json");
      // Candidate folders (StreamingAssets subdirs) the user can add to the scan (Inspector block ②/③).
      const folders = [];
      try {
        const walk = (d, rel, depth) => {
          if (depth > 2) return;
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory() && e.name.toLowerCase() !== "aa") {   // aa/ bundles are already scanned by default
              const r = rel ? rel + "/" + e.name : e.name;
              folders.push("StreamingAssets/" + r);
              walk(path.join(d, e.name), r, depth + 1);
            }
          }
        };
        const saDir = path.join(dataDir, "StreamingAssets");
        if (fs.existsSync(saDir)) walk(saDir, "", 0);
      } catch { /* ignore */ }
      startJob("inspect:" + b.appid, (onP) => runPyScript("diagnose_unity.py", [dataDir, source, reportOut, draftOut], onP, { env: dummyDllsEnv(dataDir) }).then(() => ({
        report: readJsonSoft(reportOut) || {}, draft: readJsonSoft(draftOut) || {},
        saved: fs.existsSync(gameConfigPath(b.appid)) ? readJsonSoft(gameConfigPath(b.appid)) : null, source,
        folders: folders.slice(0, 40),
      })));
      return sendJson(res, 200, { inspecting: true });
    }
    if (url.pathname === "/api/inspect-progress") {
      return sendJson(res, 200, jobStatus("inspect:" + url.searchParams.get("appid")));
    }
    // Live preview: extract with an AD-HOC config to a temp file (never touches the saved source). Returns
    // per-file counts + a small text sample so the user sees what a strategy yields before saving it.
    if (req.method === "POST" && url.pathname === "/api/preview-extract") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      if (!dataDir) return sendJson(res, 400, { error: "no dataDir" });
      const cfg = b.config && typeof b.config === "object" ? b.config : {};
      // the extraction's own source (extract.mjs unitySource), so the preview shows what the extraction will give — the
      // config's `source` (written by ⚙ diagnose as a note) is read by neither
      const { source, auto } = unitySource(b.appid, b.analysis?.localization?.locales);
      const dir = store.paths(b.appid).dir;
      fs.mkdirSync(dir, { recursive: true });
      const cfgPath = path.join(dir, "config-preview.json");
      const outPath = path.join(dir, "extract-preview.json");
      writeFileAtomic(cfgPath, JSON.stringify(cfg));
      startJob("preview:" + b.appid, (onP) => runPyScript("extract_unity.py", [dataDir, source, outPath, cfgPath, ...(auto ? ["--auto-source"] : [])], onP, { env: dummyDllsEnv(dataDir) }).then(() => {
        const ex = readJsonSoft(outPath) || { files: [] };
        const files = (ex.files || []).map((f) => ({ file: f.file, count: f.entries.length, sample: f.entries.slice(0, 8).map((e) => ({ key: e.key, source: e.source })) }));
        return { total: files.reduce((n, f) => n + f.count, 0), files, system: ex.system || null, source: ex.source || source, locales: ex.locales || [] };
      }));
      return sendJson(res, 200, { previewing: true });
    }
    if (url.pathname === "/api/preview-progress") {
      return sendJson(res, 200, jobStatus("preview:" + url.searchParams.get("appid")));
    }
    // Save a hand-built config to games/<appid>.json and drop the re-extractable base so the next open
    // re-extracts with it (translations in locales/ survive — they're matched by key, not overwritten).
    // Text sources (game page → Text tab): what the last extraction found per group, plus every Unity field path with
    // its verdict (auto / candidate / …, from extract.json) and the game config's own include/exclude choices.
    if (req.method === "GET" && url.pathname === "/api/sources") {
      const appid = url.searchParams.get("appid");
      const outPath = path.join(store.paths(appid).dir, "extract.json");
      const ex = readJsonSoft(outPath) || {};
      const cfg = readJsonSoft(gameConfigPath(appid)) || {};
      let at = null;
      try { at = fs.statSync(outPath).mtimeMs; } catch { /* never extracted */ }
      return sendJson(res, 200, {
        system: ex.system || null, at, files: (ex.files || []).map((f) => ({ file: f.file, count: (f.entries || []).length })),
        fieldPaths: ex.fieldPaths || [], include: cfg.fieldPaths?.include || [], exclude: cfg.fieldPaths?.exclude || [],
      });
    }
    // Save the user's field-path choices into the game config (other config fields kept); the caller re-extracts.
    if (req.method === "POST" && url.pathname === "/api/sources") {
      const b = await readBody(req);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      const clean = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.length < 500) : []);
      const p = gameConfigPath(b.appid);
      const cfg = readJsonSoft(p) || {};
      cfg.fieldPaths = { include: clean(b.include), exclude: clean(b.exclude) };
      fs.mkdirSync(path.dirname(p), { recursive: true });
      writeFileAtomic(p, JSON.stringify(cfg, null, 2));
      logLine(`sources: ${cfg.fieldPaths.include.length} included / ${cfg.fieldPaths.exclude.length} excluded paths for ${b.appid}`);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/save-config") {
      const b = await readBody(req);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      if (!b.config || typeof b.config !== "object" || Array.isArray(b.config)) return sendJson(res, 400, { error: "config object required" });
      const p = gameConfigPath(b.appid);
      store.snapshot(b.appid, "config");   // the new config replaces the source (dropBase) — keep the old pair restorable
      writeFileAtomic(p, JSON.stringify(b.config, null, 2));
      dropBase(b.appid);
      logLine(`save-config: wrote ${p} for ${b.appid}`);
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/install-progress") {
      return sendJson(res, 200, jobStatus("install:" + url.searchParams.get("appid")));
    }
    if (url.pathname === "/api/install-status") {
      const data = url.searchParams.get("data");
      const paks = url.searchParams.get("paks");
      const appid = url.searchParams.get("appid");
      // `engine` + `root` = any registered installer (a described game); the older params name the built-ins
      const engine = url.searchParams.get("engine") || (url.searchParams.get("pck") ? "Godot" : paks ? "Unreal" : "Unity");
      const inst = getInstaller(engine);
      const installed = inst ? await inst.status({ dataDir: data, paksDir: paks, appid, root: url.searchParams.get("root") }) : false;
      // an installer may say more than yes / no (a described game: { slot, lines, check }) — passed on as `info`
      return sendJson(res, 200, { installed: !!installed, ...(installed && typeof installed === "object" ? { info: installed } : {}) });
    }
    // The installer's own check (a described game, roadmap D1: a pseudo-translation installed, read back and taken out
    // of the real game, the game's files compared) — a job; `keep` leaves the pseudo-translation in to look at it.
    if (req.method === "POST" && url.pathname === "/api/install-check") {
      const b = await readBody(req);
      if (russian(res, b.slot)) return;
      const inst = getInstaller(b.analysis?.engine?.name);
      if (!inst?.check) return sendJson(res, 200, { supported: false });
      startJob("check:" + b.appid, async (onP) => inst.check(b, { onP }));
      return sendJson(res, 200, { checking: true });
    }
    if (url.pathname === "/api/install-check-progress") {
      return sendJson(res, 200, jobStatus("check:" + url.searchParams.get("appid")));
    }
    if (url.pathname === "/api/godot-slots") {         // locales whose .translation slot can be overridden
      const b = JSON.parse(url.searchParams.get("godot") || "null");
      const { godotSlots } = await import("../godot/install.mjs");
      return sendJson(res, 200, { slots: b ? godotSlots(b) : [] });
    }
    // Install / uninstall go through the engine's registered installer (built-in Unity BepInEx overlay /
    // Unreal override pak, or a plugin's). {error} → 400 (caller throws early), {needKey}/{installing} → 200.
    if (req.method === "POST" && (url.pathname === "/api/install-runtime" || url.pathname === "/api/install-unreal")) {
      const b = await readBody(req);
      if (russian(res, b.target, b.slot)) return;                 // never a Russian translation, nor in Russian's place
      const engine = url.pathname === "/api/install-unreal" ? "Unreal" : (b.analysis?.engine?.name || "Unity");
      const inst = getInstaller(engine);
      if (!inst) return sendJson(res, 400, { error: "no installer for engine " + engine });
      if (installBusy(res, b.appid)) return;
      installMeta.set(String(b.appid), { locale: b.target || "uk", slot: b.slot || null, pseudo: !!b.pseudo, separateLocale: !!b.separateLocale });
      const r = await inst.install(b);
      // only an answer that started no job drops it: a plugin game's install ends before this line, and asking whether
      // the job still ran lost its event (DEF-262)
      if (!r?.installing) installMeta.delete(String(b.appid));
      return sendJson(res, r?.error ? 400 : 200, r);
    }
    // The separate locale (roadmap U3): can the game's own language menu get the target language through our plugin? An
    // installer that has `separateLocale` (Unity) answers; the install itself is /api/install-runtime `separateLocale: true`.
    if (req.method === "POST" && url.pathname === "/api/separate-locale") {
      const b = await readBody(req);
      if (russian(res, b.target)) return;
      const inst = getInstaller(b.analysis?.engine?.name || "Unity");
      if (!inst?.separateLocale) return sendJson(res, 200, { supported: false });
      return sendJson(res, 200, { supported: true, ...(await inst.separateLocale(b)) });
    }
    // The live update (roadmap B7): an installer that can (Unity) rewrites the installed translation from the project while
    // the game runs (`live`) and presses the game's reload key on the user's click (`reload`); another → not supported.
    if (req.method === "POST" && (url.pathname === "/api/install-live" || url.pathname === "/api/install-reload")) {
      const b = await readBody(req);
      if (russian(res, b.target)) return;
      const inst = getInstaller(b.analysis?.engine?.name || "Unity");
      const fn = url.pathname === "/api/install-live" ? inst?.live : inst?.reload;
      if (!fn) return sendJson(res, 200, { supported: false });
      try { return sendJson(res, 200, { supported: true, ...(await fn(b)) }); }
      catch (e) { return sendJson(res, 200, { supported: true, live: false, error: e.message }); }
    }
    // The look in the game (src/install/look.mjs): the sizes of the translation's texts in the game, per language — a
    // global scale, the Ukrainian glyphs' weight, the fit on / off and its smallest size, overrides for one text (its
    // line or its place). A change is saved and, given the game's `analysis`, written into an installed plugin at once —
    // the live update's way (the installer's `live` with `look: true`); the plugin reads it again within a second while
    // the game runs.
    if (url.pathname === "/api/look") {
      const b = req.method === "POST" ? await readBody(req) : Object.fromEntries(url.searchParams);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      const locale = b.locale || b.target || "uk";
      if (russian(res, locale)) return;
      if (req.method === "POST") {
        const fit = typeof b.fit === "boolean" ? b.fit : typeof b.fit?.on === "boolean" ? b.fit.on : undefined;
        const next = changeLook(store.getLook(b.appid, locale), { scale: b.scale, weight: b.weight, fit, min: b.min ?? b.fit?.min, add: b.add ?? b.override,
          remove: b.remove, overrides: Array.isArray(b.overrides) ? b.overrides : undefined });
        const look = store.setLook(b.appid, locale, next);
        let game;
        if (b.analysis) {
          const inst = getInstaller(b.analysis?.engine?.name || "Unity");
          if (!inst?.live) game = { live: false, reason: "not-supported" };
          else { try { game = await inst.live({ appid: b.appid, analysis: b.analysis, target: locale, look: true }); } catch (e) { game = { live: false, error: e.message }; } }
        }
        return sendJson(res, 200, { look, ...(game ? { game } : {}) });
      }
      // the systems whose texts the plugin sizes by these settings (LOCALE_SYSTEMS[s].look) — where the editor offers them
      return sendJson(res, 200, { look: store.getLook(b.appid, locale), defaults: lookDefault(), limits: LOOK_LIMITS,
        systems: Object.keys(LOCALE_SYSTEMS).filter((k) => LOCALE_SYSTEMS[k].look === true) });
    }
    // The texts that didn't fit in the game's last run, as the installed plugin listed them (overflows.tsv), each with the
    // override that applies to it now and the one-button shrink's scale (`suggest`).
    if (req.method === "POST" && url.pathname === "/api/look/overflows") {
      const b = await readBody(req);
      const locale = b.locale || b.target || "uk";
      if (russian(res, locale)) return;
      const inst = getInstaller(b.analysis?.engine?.name || "Unity");
      if (!inst?.overflows) return sendJson(res, 200, { supported: false, entries: [] });
      const r = await inst.overflows({ ...b, target: locale });
      const look = store.getLook(b.appid, locale);
      const entries = (r.entries || []).map((e) => { const o = overrideFor(look, e); return { ...e, suggest: shrinkScale(e), ...(o ? { override: o } : {}) }; });
      return sendJson(res, 200, { supported: true, ...r, entries });
    }
    if (req.method === "POST" && (url.pathname === "/api/uninstall-runtime" || url.pathname === "/api/uninstall-unreal")) {
      const b = await readBody(req);
      const engine = url.pathname === "/api/uninstall-unreal" ? "Unreal" : (b.analysis?.engine?.name || "Unity");
      const inst = getInstaller(engine);
      if (!inst) return sendJson(res, 400, { error: "no installer for engine " + engine });
      if (installBusy(res, b.appid)) return;
      const r = await inst.uninstall(b);
      if (!r?.error && r?.uninstalled !== false && !r?.missing) logEvent(b.appid, { k: "remove" });
      return sendJson(res, r?.error ? 400 : 200, r);
    }
    // ---- runtime text capture (works even when text is encrypted: XUAT dumps it AFTER the game decrypts) ----
    // ① install the interceptor in dump-only mode, ② launch the game (BepInEx+XUAT auto-runs), ③ import the dump.
    if (req.method === "POST" && url.pathname === "/api/install-capture") {
      const b = await readBody(req);
      if (russian(res, b.target)) return;                // a capture slot is a language's place too (inventory 36)
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      if (!gd) return sendJson(res, 400, { error: "no game dir" });
      if (installBusy(res, b.appid)) return;
      startJob("install:" + b.appid, (onP) => installUnityRuntime(gd, "-", b.target || "uk", { capture: true, onP }));
      return sendJson(res, 200, { installing: true });
    }
    if (req.method === "POST" && url.pathname === "/api/launch-game") {
      const b = await readBody(req);
      if (b.appid && /^\d+$/.test(String(b.appid))) {   // Steam appid → steam://rungameid (numeric-guarded)
        const uri = `steam://rungameid/${b.appid}`;
        if (process.platform === "win32") spawnDetached("cmd", ["/c", "start", "", uri]);
        else if (process.platform === "darwin") spawnDetached("open", [uri]);
        else spawnDetached("xdg-open", [uri]);
      } else if (b.exe && fs.existsSync(b.exe)) { spawnDetached(b.exe, []); }
      else return sendJson(res, 400, { error: "need a numeric Steam appid or an existing exe path" });
      return sendJson(res, 200, { launched: true });
    }
    if (req.method === "POST" && url.pathname === "/api/capture-import") {
      const b = await readBody(req);
      if (russian(res, b.target)) return;
      const gd = b.analysis?.unity?.dataDir ? path.dirname(b.analysis.unity.dataDir) : null;
      if (!gd) return sendJson(res, 400, { error: "no game dir" });
      const dumpFile = path.join(gd, "BepInEx", "Translation", b.target || "uk", "Text", "_AutoGeneratedTranslations.txt");
      let txt = "";
      try { txt = fs.readFileSync(dumpFile, "utf8"); } catch { return sendJson(res, 200, { imported: 0, missing: true }); }
      const seen = new Set(); const entries = [];
      for (const line of txt.split(/\r?\n/)) {
        // XUnity's own escapes (\= \\ \n \/…): a line split at its first "=" cut "<color\=red>Hi" at the tag (DEF-36)
        const pair = readXunityLine(line);
        if (!pair || !pair[0]) continue;
        if (/^(r|sr):/.test(pair[0])) continue;                    // XUAT regex/split rules, not plain strings
        const src = pair[0].replace(/\r/g, "");
        if (!src.trim() || seen.has(src)) continue;
        seen.add(src); entries.push({ key: src, source: src });    // text-keyed (these games have no stable keys)
      }
      if (!entries.length) return sendJson(res, 200, { imported: 0, missing: false });
      saveSource(b.appid, b.name || String(b.appid), { source: "en", locales: [], system: "Runtime capture (XUnity.AutoTranslator)", files: [{ file: "_captured", entries }] });
      logLine(`capture-import: ${entries.length} strings for ${b.appid}`);
      return sendJson(res, 200, { imported: entries.length });
    }
    // ---- AssetBundle dump hook (Mono): compile+install a BepInEx plugin that dumps DECRYPTED bundles at
    // load time, then import them offline. Defeats custom AssetBundle crypto without finding the key. ----
    if (req.method === "POST" && url.pathname === "/api/install-dumper") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      const gd = dataDir ? path.dirname(dataDir) : null;
      if (!gd || !dataDir) return sendJson(res, 400, { error: "no Unity data dir" });
      const r = installDumper(gd, dataDir);
      return sendJson(res, r.error ? 400 : 200, r);
    }
    if (req.method === "POST" && url.pathname === "/api/import-dumps") {
      const b = await readBody(req);
      const dataDir = b.analysis?.unity?.dataDir;
      const gd = dataDir ? path.dirname(dataDir) : null;
      if (!gd) return sendJson(res, 400, { error: "no game dir" });
      const dumpDir = path.join(gd, "BepInEx", "loca_dump");
      let bundles = [];
      try { bundles = fs.readdirSync(dumpDir).filter((f) => f.endsWith(".bundle")); } catch { /* */ }
      if (!bundles.length) return sendJson(res, 200, { imported: 0, missing: true });
      const cfgFile = path.join(store.paths(b.appid).dir, "dump-config.json");
      const outFile = path.join(store.paths(b.appid).dir, "extract.json");
      writeFileAtomic(cfgFile, JSON.stringify({ files: ["*.bundle", "**/*.bundle"], raw: true }));
      const { source, auto } = unitySource(b.appid, b.analysis?.localization?.locales || []);   // as every Unity extraction (DEF-69)
      startJob("extract:" + b.appid, (onP) => runPyScript("extract_unity.py", [dumpDir, source, outFile, cfgFile, ...(auto ? ["--auto-source"] : [])], onP).then((r) => {
        const ex = readJsonSoft(outFile) || { files: [] };
        const total = (ex.files || []).reduce((n, f) => n + f.entries.length, 0);
        if (total > 0) saveSource(b.appid, b.name, { ...ex, system: ex.system || "Dumped AssetBundles" });
        return r;
      }));
      return sendJson(res, 200, { importing: true, bundles: bundles.length });
    }
    if (req.method === "POST" && url.pathname === "/api/save") {
      const b = await readBody(req);
      if (russian(res, b.locale)) return;
      const locale = b.locale || b.target || "uk";       // new: {locale,value}; legacy: {target} as the value
      // a clear is `value: ""` sent explicitly (the editor does): a request with no value used to clear the line, and a
      // number / object was stored as the translation (DEF-155)
      // blank: true = the line is translated as nothing on purpose (store.setEntry `blank`; value then "" or none)
      const blank = b.blank === true;
      const value = blank ? "" : b.value ?? (b.locale ? undefined : b.target);
      if (typeof value !== "string") return sendJson(res, 400, { error: "value (a string; \"\" clears the line) required" });
      if (blank && typeof b.value === "string" && b.value !== "") return sendJson(res, 400, { error: "blank: true takes no value" });
      if (!store.hasLine(b.appid, b.file, b.key)) return sendJson(res, 404, { error: "no such line", code: "no-line" });
      // mt: machine translation · repeats: the game's untranslated lines with the same source get it too (roadmap B5) ·
      // origin: where the text came from, for the line's history (roadmap B6: own, mt:google, tm, restore…)
      const origin = typeof b.origin === "string" && ORIGIN.test(b.origin) ? b.origin : null;
      // ifEmpty (auto-translate): a line translated meanwhile is left as it is → { ok, kept: { value, mt } } (DEF-51)
      const r = store.setEntry(b.appid, locale, b.file, b.key, value, { mt: !!b.mt, repeats: !!b.repeats, origin, ifEmpty: !!b.ifEmpty, blank });
      return sendJson(res, r ? 200 : 404, r || { error: "not found" });
    }
    // ---- a line's history and its comments (roadmap B6) ----
    if (req.method === "GET" && url.pathname === "/api/history") {   // ?appid&locale&file&key → { versions: [{t, v, o}] } newest first
      const sp = url.searchParams, appid = sp.get("appid");
      if (!store.getGame(appid)) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, { versions: lineHistory(store.paths(appid).dir, sp.get("locale") || "uk", sp.get("file") || "", sp.get("key") || "") });
    }
    // roadmap B12 from the window: the AI helper's variants for one line → a question on it with up to 3 variants (the
    // buttons an agent's question has); none goes into the line — a person's click does (src/translate/variants.mjs)
    if (url.pathname === "/api/variants" && req.method === "POST") {
      const b = await readBody(req), locale = b.locale || "uk";
      if (russian(res, locale)) return;
      const engine = parseEngine(b.engine);
      if (!engine) return sendJson(res, 400, { error: "no AI helper: a local model (Ollama) or a key for Gemini, Claude or GPT", code: "no-ai" });
      const view = b.appid && store.getGame(b.appid) ? store.buildView(b.appid, locale) : null;
      const e = view?.files?.find((x) => x.file === b.file)?.entries.find((x) => x.key === String(b.key));
      if (!e) return sendJson(res, 404, { error: "no such line" });
      if (e.skip) return sendJson(res, 400, { error: "the line is not for translation", code: "skipped" });
      const glossary = store.getGlossary(b.appid), policy = policyFor(store.getQa(b.appid, locale), locale);
      const low = String(e.source).toLowerCase(), terms = glossary.filter((t) => t.term && t.translation && low.includes(String(t.term).toLowerCase())).slice(0, 20);
      const ask = isCloudEngine(engine) ? (system, user, schema) => askJson(engine, { system, user, schema }) : ollamaAsk(engine.model);
      const r = await askVariants({ source: e.source, target: e.target || "", from: view.source || "en", to: locale, ctx: contextForModel(e, glossary),
        terms, max: e.max, policy, glossary }, ask, engine.kind);
      if (!r.variants.length) return sendJson(res, 422, { error: "the AI gave no variant that keeps the line's markup", code: "no-variants", dropped: r.dropped });
      const thread = store.commentLine(b.appid, locale, b.file, String(b.key), { add: { text: r.note || "?", kind: "question",
        author: `AI · ${engine.model || engine.kind}`, variants: r.variants } });
      return sendJson(res, 200, { thread, variants: r.variants, dropped: r.dropped });
    }
    if (url.pathname === "/api/comments") {
      if (req.method === "GET") {
        const appid = url.searchParams.get("appid");
        return sendJson(res, 200, { lines: store.getGame(appid) ? store.getComments(appid, url.searchParams.get("locale") || "uk") : {} });
      }
      if (req.method === "POST") {   // { appid, locale, file, key, add: {text, kind, author} | resolve: id, value? | remove: id }
        const b = await readBody(req);
        if (!b.appid || !store.getGame(b.appid) || typeof b.file !== "string" || b.key == null) return sendJson(res, 400, { error: "appid, file and key required" });
        const thread = store.commentLine(b.appid, b.locale || "uk", b.file, String(b.key), b);
        return sendJson(res, thread ? 200 : 400, thread ? { thread } : { error: "nothing to change" });
      }
    }
    // ---- team work through a shared folder (roadmap B9, src/team/team.mjs): create / join / leave, the sync the editor
    // asks for every few seconds, assignments and the stages' owners ----
    if (req.method === "GET" && url.pathname === "/api/team") return sendJson(res, 200, team.teamView(url.searchParams.get("appid")));
    if (req.method === "POST" && url.pathname.startsWith("/api/team/")) {
      const b = await readBody(req), act = url.pathname.slice("/api/team/".length);
      if (!b.appid || !store.getGame(b.appid)) return sendJson(res, 400, { error: "project" });
      try {
        if (act === "create") return sendJson(res, 200, team.createTeam(b.appid, String(b.folder || ""), { name: b.name, locale: b.locale || "uk" }));
        if (act === "join") return sendJson(res, 200, team.joinTeam(b.appid, String(b.folder || ""), { name: b.name }));
        if (act === "leave") { team.leaveTeam(b.appid); return sendJson(res, 200, { linked: false }); }
        if (act === "sync") return sendJson(res, 200, team.syncTeam(b.appid, { name: b.name }) || { linked: false });
        if (act === "resync") return sendJson(res, 200, team.resyncTeam(b.appid) || { linked: false });
        if (act === "assign") return sendJson(res, 200, team.assignLines(b.appid, Array.isArray(b.lines) ? b.lines.slice(0, 100000) : [], b.to || null) || { linked: false });
        if (act === "stage-owner") return sendJson(res, 200, team.setStageOwner(b.appid, b.round, b.to || null) || { linked: false });
      } catch (e) { return sendJson(res, 400, { error: e.message, ...(e.game ? { game: e.game } : {}) }); }
      return sendJson(res, 404, { error: "unknown" });
    }
    // ---- screenshot → lines (roadmap B7, src/shots/): Windows' text recognition of a game's screenshot matched to its
    // lines; a screenshot attached to lines as their context ----
    if (req.method === "GET" && url.pathname === "/api/shots") {       // the attached ones + whether this PC can read text
      const appid = url.searchParams.get("appid");
      return sendJson(res, 200, { ...(store.getGame(appid) ? shots.getShots(appid) : { shots: {}, lines: {} }), ocr: process.platform === "win32" });
    }
    if (req.method === "GET" && url.pathname === "/api/shots/steam") return sendJson(res, 200, { shots: shots.steamShots(url.searchParams.get("appid")) });
    if (req.method === "GET" && url.pathname === "/api/shots/steam-image") {
      return streamImage(res, shots.steamShotPath(url.searchParams.get("appid"), url.searchParams.get("name"), { thumb: url.searchParams.get("thumb") === "1" }));
    }
    if (req.method === "GET" && url.pathname === "/api/shots/image") return streamImage(res, shots.shotPath(url.searchParams.get("appid"), url.searchParams.get("id")));
    if (req.method === "GET" && url.pathname === "/api/shots/temp-image") return streamImage(res, shots.tempShot(url.searchParams.get("id")));   // the picture being read
    if (req.method === "POST" && url.pathname === "/api/shots/read") {   // { appid, locale, steam: name | image: data URL | path }
      const b = await readBody(req, 64 * 1024 * 1024);                     // a 4K PNG as base64
      const locale = b.locale || "uk", view = b.appid ? store.buildView(b.appid, locale) : null;
      if (!view) return sendJson(res, 400, { error: "no project" });
      let buf = null;
      if (b.steam) { const p = shots.steamShotPath(b.appid, b.steam); if (p) buf = fs.readFileSync(p); }
      // a picture dropped on the desktop window comes as its path (the shell takes drops — DEF-244); only a PNG / JPEG
      // by its bytes is kept (`saveTemp`), so no other file's content is read out this way
      else if (b.path) { try { const p = path.resolve(String(b.path)); if (fs.statSync(p).size <= 64 * 1024 * 1024) buf = fs.readFileSync(p); } catch { /* gone or a folder */ } }
      else { const m = /^data:image\/(?:png|jpe?g);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || "")); if (m) buf = Buffer.from(m[1], "base64"); }
      const tmp = buf ? shots.saveTemp(buf) : null;
      if (!tmp) return sendJson(res, 400, { error: "not a PNG or JPEG picture", code: "not-image" });
      const langs = await ocrLanguages();
      if (!langs.length) return sendJson(res, 200, { id: tmp.id, error: "no-ocr" });
      // read in the source's language (its lines matched; a Latin-script target's too), and in a Cyrillic recognizer for
      // a Cyrillic target (the translations matched) — a screenshot of the original game or of the translated one
      const rec = pickRecognizers(langs, view.source || "en", locale);
      const readings = [await recognize(tmp.file, rec.source || "")];
      if (readings[0].error) return sendJson(res, 200, { id: tmp.id, error: readings[0].error });
      if (rec.target) { const t = await recognize(tmp.file, rec.target); if (!t.error) readings.push(t); }
      const units = [[], []];
      for (const f of view.files) for (const e of f.entries) {
        units[0].push({ file: f.file, key: e.key, text: e.source, via: "source" });
        if (e.target) units[rec.latinTarget || !rec.target ? 0 : 1].push({ file: f.file, key: e.key, text: e.target, via: "target" });
      }
      const best = new Map();
      readings.forEach((r, i) => { for (const m of matchShot(r.lines || [], units[i])) { const k = `${m.file}\u0000${m.key}`; if (!best.has(k) || best.get(k).percent < m.percent) best.set(k, { ...m, reading: i }); } });
      return sendJson(res, 200, { id: tmp.id, width: readings[0].width, height: readings[0].height,
        readings: readings.map((r) => ({ lang: r.lang, lines: r.lines || [] })), matches: [...best.values()].sort((x, y) => y.percent - x.percent) });
    }
    if (req.method === "POST" && url.pathname === "/api/shots/attach") {  // { appid, id (the one read), lines: [{file, key}], width, height }
      const b = await readBody(req);
      const from = shots.tempShot(b.id);
      if (!b.appid || !store.getGame(b.appid) || !from || !Array.isArray(b.lines) || !b.lines.length) return sendJson(res, 400, { error: "appid, the screenshot read and lines required" });
      // only lines the source has: a picture on a removed line would stay for good (DEF-158)
      const lines = b.lines.slice(0, 1000).filter((l) => l && store.hasLine(b.appid, l.file, l.key));
      if (!lines.length) return sendJson(res, 404, { error: "no such line", code: "no-line" });
      return sendJson(res, 200, shots.attachShot(b.appid, from, lines, { w: b.width, h: b.height }));
    }
    if (req.method === "POST" && url.pathname === "/api/shots/detach") {  // { appid, id, file + key } — one line · { appid, id, all: true } — every line
      const b = await readBody(req);
      if (!b.appid || !store.getGame(b.appid) || !shots.SHOT_ID.test(String(b.id))) return sendJson(res, 400, { error: "appid and id required" });
      // a missing `key` used to mean "every line" and deleted the picture: that now needs `all: true` (DEF-158)
      if (typeof b.file === "string" && b.key != null) return sendJson(res, 200, shots.detachShot(b.appid, String(b.id), { file: b.file, key: String(b.key) }));
      if (b.all === true) return sendJson(res, 200, shots.detachShot(b.appid, String(b.id), null));
      return sendJson(res, 400, { error: "file and key (one line) or all: true (every line) required" });
    }
    // ---- blocks of the text (roadmap B10, src/translate/blocks.mjs): the translator's rules + a description's defaults,
    // and the progress per block; the editor classifies the lines itself with the same module (@core) ----
    if (req.method === "GET" && url.pathname === "/api/blocks") {
      const appid = url.searchParams.get("appid"), locale = url.searchParams.get("locale") || "uk";
      const g = store.getGame(appid);
      if (!g) return sendJson(res, 404, { error: "not found" });
      const own = store.getBlocks(appid), rules = effectiveRules(g.blocks, own), guessed = {};
      const counts = store.progressBy(appid, locale, (file, e) => {
        const r = blockOf(file, e, rules);
        if (r.by === "guess") guessed[r.block] = (guessed[r.block] || 0) + 1;
        return r.block;
      }) || {};
      const progress = BLOCKS.filter((b) => counts[b]).map((b) => ({ block: b, ...counts[b], guessed: guessed[b] || 0 }));
      return sendJson(res, 200, { own, defaults: g.blocks || {}, progress });
    }
    if (req.method === "POST" && url.pathname === "/api/blocks") {   // { appid, container | line ("file\0key") | pattern ("STBL_e#"), block | null }
      const b = await readBody(req);
      if (!b.appid || !store.getGame(b.appid)) return sendJson(res, 404, { error: "not found" });
      const block = b.block == null || b.block === "" ? null : String(b.block);
      if (block && !BLOCKS.includes(block)) return sendJson(res, 400, { error: "unknown block" });
      const own = store.getBlocks(b.appid);
      const set = (map, k) => { if (block) map[k] = block; else delete map[k]; };
      if (typeof b.container === "string" && b.container) set(own.containers, b.container);
      else if (typeof b.line === "string" && b.line) set(own.lines, b.line);
      else if (typeof b.pattern === "string" && b.pattern.includes("#") && b.pattern.length <= 300) set(own.patterns, b.pattern);
      else return sendJson(res, 400, { error: "container, line or pattern required" });
      store.setBlocks(b.appid, own);
      return sendJson(res, 200, { own });
    }
    // ---- translation memory (roadmap B5): matches beside a line, exact matches for auto-translate, a search across all
    // games — every project's translated lines (src/translate/tm.mjs) ----
    if (req.method === "POST" && url.pathname === "/api/tm/match") {
      const b = await readBody(req);
      const context = b.context && typeof b.context === "object" ? b.context : null;     // the line's speaker / listener
      const matches = tmMatch(b.text, { target: b.locale || "uk", appid: b.appid, file: b.file, key: b.key, context, limit: Math.min(Number(b.limit) || 5, 20) });
      return sendJson(res, 200, { matches });
    }
    if (req.method === "POST" && url.pathname === "/api/tm/exact") {
      const b = await readBody(req, 64 * 1024 * 1024);
      const contexts = Array.isArray(b.contexts) ? b.contexts : null;
      return sendJson(res, 200, { hits: tmExact(Array.isArray(b.texts) ? b.texts : [], { target: b.locale || "uk", appid: b.appid, contexts }) });
    }
    if (req.method === "POST" && url.pathname === "/api/save-many") {   // auto-translate's memory matches: one write
      const b = await readBody(req, 64 * 1024 * 1024);
      if (!b.appid || !Array.isArray(b.items)) return sendJson(res, 400, { error: "appid and items required" });
      if (russian(res, b.locale)) return;
      const r = store.setEntries(b.appid, b.locale || "uk", b.items, { ifEmpty: !!b.ifEmpty });   // → kept: [{ file, key, value, mt }]
      return sendJson(res, r ? 200 : 404, r || { error: "not found" });
    }
    // ---- the agent entry (roadmap G, src/agent/lines.mjs): a batch of lines out, an agent's translations in (checked
    // line by line — never over a person's line, never without the game's markup), the checks' findings as lines ----
    if (req.method === "POST" && (url.pathname === "/api/agent/lines" || url.pathname === "/api/agent/apply")) {
      const b = await readBody(req, 16 * 1024 * 1024);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      if (russian(res, b.locale)) return;
      if (url.pathname === "/api/agent/apply" && b.copyTechnical === true && b.items == null) b.items = [];   // only the technical lines (DEF-248)
      if (url.pathname === "/api/agent/apply" && !Array.isArray(b.items)) return sendJson(res, 400, { error: "items required" });
      const bad = url.pathname === "/api/agent/lines" && badFilter(b);
      if (bad) return sendJson(res, 400, { error: bad });
      const r = url.pathname === "/api/agent/lines" ? packLines(b.appid, b.locale || "uk", b) : applyLines(b.appid, b.locale || "uk", b);
      return sendJson(res, r ? 200 : 404, r || { error: "nothing extracted for this game yet" });
    }
    if (url.pathname === "/api/agent/problems") {
      const sp = url.searchParams;
      if (!sp.get("appid")) return sendJson(res, 400, { error: "appid required" });
      if (russian(res, sp.get("locale"))) return;
      const r = listProblems(sp.get("appid"), sp.get("locale") || "uk", { kind: sp.get("kind"), limit: sp.get("limit") });
      return sendJson(res, r ? 200 : 404, r || { error: "nothing extracted for this game yet" });
    }
    if (url.pathname === "/api/tm/search") {
      const sp = url.searchParams;
      return sendJson(res, 200, tmSearch(sp.get("q"), { target: sp.get("locale") || "uk", appid: sp.get("appid"),
        where: sp.get("where") || "both", limit: Math.min(Number(sp.get("limit")) || 100, 500) }));
    }
    // Find & replace in translations: the editor sends each line's new text with the text it previewed (`from`); a copy
    // of the project first, then only lines that still read `from` change (store.replaceEntries).
    if (req.method === "POST" && url.pathname === "/api/replace") {
      const b = await readBody(req, 64 * 1024 * 1024);
      if (!b.appid || !Array.isArray(b.items)) return sendJson(res, 400, { error: "appid and items required" });
      if (!b.items.length) return sendJson(res, 200, { replaced: 0, skipped: 0 });
      store.snapshot(b.appid, "replace");
      const r = store.replaceEntries(b.appid, b.locale || "uk", b.items);
      return sendJson(res, r ? 200 : 404, r || { error: "not found" });
    }
    if (req.method === "POST" && url.pathname === "/api/skip") {        // a line is (not) for translation
      const b = await readBody(req);
      const r = store.setSkip(b.appid, b.locale || "uk", b.file, b.key, !!b.value);
      return sendJson(res, r ? 200 : 404, r || { error: "not found" });
    }
    if (req.method === "POST" && url.pathname === "/api/clear-translations") {   // wipe targets (keep source)
      const b = await readBody(req);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      store.snapshot(b.appid, "clear");
      store.clearLocale(b.appid, b.locale || "uk", b.file || null);
      return sendJson(res, 200, { ok: true });
    }
    // ---- import / export / merge locales ----
    if (req.method === "POST" && url.pathname === "/api/locale-export") {
      const b = await readBody(req);
      const data = store.exportLocale(b.appid, b.locale || "uk");
      return sendJson(res, 200, { locale: b.locale || "uk", data });
    }
    if (req.method === "POST" && url.pathname === "/api/locale-import") {
      const b = await readBody(req, 64 * 1024 * 1024);      // a big game's own export is over the 10 MB default (DEF-154)
      if (!b.data) return sendJson(res, 400, { error: "no data" });
      // a .json that isn't a LocaForge translation (no `entries` group map — a source.json, another tool's file) was
      // "imported" as 0 files with a success toast (inventory 6a, code-only); refused, nothing copied or written
      const en = b.data.entries;
      if (!en || typeof en !== "object" || Array.isArray(en)) return sendJson(res, 400, { error: "not a LocaForge translation file: no \"entries\"", code: "no-entries" });
      if (gameJobBusy(res, b.appid)) return;                // DEF-181
      store.snapshot(b.appid, "import");
      const imp = store.importLocale(b.appid, b.locale || "uk", b.data, b.mode || "overlay");
      logEvent(b.appid, { k: "import", locale: b.locale || "uk", ...(Number.isFinite(imp?.files) ? { files: imp.files } : {}) });
      return sendJson(res, 200, imp);
    }
    if (req.method === "POST" && url.pathname === "/api/locale-merge") {
      const b = await readBody(req);
      if (!b.from) return sendJson(res, 400, { error: "no source locale" });
      if (gameJobBusy(res, b.appid)) return;                // DEF-181
      store.snapshot(b.appid, "merge");
      return sendJson(res, 200, store.mergeLocale(b.appid, b.locale || "uk", b.from, b.mode || "fill"));
    }
    // ---- copies of a project (stage A): automatic ones (store.snapshot — before re-extract, import, merge, clear,
    // reset, restore) + a single-file copy the user saves and restores, also on another PC ----
    if (url.pathname === "/api/snapshots") {
      return sendJson(res, 200, { snapshots: store.listSnapshots(url.searchParams.get("appid")) });
    }
    if (req.method === "POST" && url.pathname === "/api/snapshot-restore") {
      const b = await readBody(req);
      if (gameJobBusy(res, b.appid)) return;                // DEF-181
      try { const n = store.restoreSnapshot(b.appid, b.id); analysisCache.clear(); logEvent(b.appid, { k: "restore", copy: String(b.id || "") }); return sendJson(res, 200, { restored: n }); }
      catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (url.pathname === "/api/project-copy") {
      const appid = url.searchParams.get("appid");
      const copy = store.exportProject(appid);
      if (!copy) return sendJson(res, 404, { error: "nothing extracted for this game yet" });
      return sendJson(res, 200, copy);
    }
    if (req.method === "POST" && url.pathname === "/api/project-restore") {
      const b = await readBody(req, 512 * 1024 * 1024);      // a big game's copy is tens of MB
      if (!b.copy) return sendJson(res, 400, { error: "no project copy in the request (or it is over 512 MB)" });
      if (gameJobBusy(res, b.appid)) return;                // DEF-181
      try {
        const n = store.importProject(b.appid, b.copy);
        analysisCache.clear();
        logEvent(b.appid, { k: "restore", file: true });
        return sendJson(res, 200, { restored: n });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    // ---- the player package (stage C, src/package/build.mjs): a zip with our installer, the translation and a README;
    // the engine part comes from the installer registry. The form's values are remembered in game.json `package`. ----
    if (req.method === "POST" && url.pathname === "/api/package") {
      const b = await readBody(req);
      if (!b.appid || !b.analysis) return sendJson(res, 400, { error: "appid and analysis required" });
      if (!store.hasReal(b.appid)) return sendJson(res, 404, { error: "nothing extracted for this game yet" });
      if (!b.outDir || !fs.existsSync(b.outDir)) return sendJson(res, 400, { error: "no folder to save the package into" });
      if (russian(res, b.target, b.slot)) return;
      // variants (docs/PLAN-PUBLISH-VARIANTS-2026-12.md): `variants` [{name, follow, slot, fonts, separateLocale, archive,
      // lbk}], else one from the body's own slot / fonts / separateLocale / lbk — the package as before
      const { variantsFrom, keptVariant, buildVariants } = await import("../package/variants.mjs");
      const variants = variantsFrom(b);
      for (const v of variants) if (russian(res, b.target, v.slot)) return;
      const old = store.getGame(b.appid)?.package || {};
      const form = { version: String(b.version || "1.0").slice(0, 32), authors: String(b.authors || "").slice(0, 200),
        notes: String(b.notes || "").slice(0, 2000), machine: ["none", "edited", "unedited"].includes(b.machine) ? b.machine : "none",
        // the first variant's LBK tick and separate locale stay where an older page / the work page's «Гра» tab read them
        lbk: variants[0].lbk, ...(variants[0].separateLocale ? { separateLocale: true } : {}) };
      // a build without `variants` (the CLI, an agent) leaves the window's saved variants as they are
      store.setGameMeta(b.appid, { package: { ...form, ...(Array.isArray(b.variants) && b.variants.length ? { variants: variants.map(keptVariant) } : old.variants ? { variants: old.variants } : {}),
        ...(old.built ? { built: old.built } : {}), ...(old.links ? { links: old.links } : {}) } });
      startJob("package:" + b.appid, async (onP) => {
        const r = await buildVariants({ version: form.version, authors: form.authors, notes: form.notes, machine: form.machine,
          appid: b.appid, name: store.getGame(b.appid)?.name || b.name, analysis: b.analysis, target: b.target || "uk", outDir: b.outDir }, variants, onP);
        for (const v of r.variants) logLine(v.error ? `package ${v.name}: ${v.error}` : `package: ${v.zip || v.lbkZip} (${v.files} files, ${v.count} lines)${v.zip && v.lbkZip ? " + LBK" : ""}`);
        return { ...r, version: form.version, locale: b.target || "uk" };   // the history's package event reads them
      });
      return sendJson(res, 200, { packaging: true });
    }
    if (url.pathname === "/api/package-progress") {
      return sendJson(res, 200, jobStatus("package:" + url.searchParams.get("appid")));
    }
    // the publishing tabs (LBK, Steam guide): what LBK's form asks for and the guide's text, from the project and the
    // last build (game.json `package.built`, with a freshness check) — src/package/variants.mjs, guide.mjs
    if (req.method === "GET" && url.pathname === "/api/package-publish") {
      const appid = url.searchParams.get("appid"), target = url.searchParams.get("target") || "uk";
      if (!appid || !store.getGame(appid)) return sendJson(res, 404, { error: "no such game" });
      const { publishInfo } = await import("../package/variants.mjs"), { steamGuide } = await import("../package/guide.mjs");
      const info = publishInfo(appid, target);
      return sendJson(res, 200, { ...info, guide: steamGuide({ name: store.getGame(appid).name || appid, info }) });
    }
    // the guide's download links, one per variant (variant name → an http(s) URL; "" clears it)
    if (req.method === "POST" && url.pathname === "/api/package-links") {
      const b = await readBody(req), g = store.getGame(b.appid);
      if (!g) return sendJson(res, 404, { error: "no such game" });
      const links = { ...(g.package?.links || {}) };
      for (const [k, v] of Object.entries(b.links || {}).slice(0, 20)) {
        const u = String(v || "").trim().slice(0, 500);
        if (!u) delete links[String(k).slice(0, 60)];
        else if (/^https?:\/\/[^\s[\]]+$/i.test(u)) links[String(k).slice(0, 60)] = u;
        else return sendJson(res, 400, { error: "a link must be an http(s) address", code: "bad-link" });
      }
      store.setGameMeta(b.appid, { package: { ...(g.package || {}), links } });
      return sendJson(res, 200, { links });
    }
    // ---- the game's fonts (stage C2): which can show Ukrainian — the engine's installer scans (a job), the result is
    // cached in projects/<appid>/fonts.json; install / package then replace the fonts the user chose (`fonts: [paths]`) ----
    if (req.method === "POST" && url.pathname === "/api/fonts-scan") {
      const b = await readBody(req);
      const inst = getInstaller(b.analysis?.engine?.name);
      if (!inst?.fonts) return sendJson(res, 200, { supported: false });
      startJob("fonts:" + b.appid, (onP) => inst.fonts(b, { onP }));
      return sendJson(res, 200, { scanning: true });
    }
    if (url.pathname === "/api/fonts-progress") {
      return sendJson(res, 200, jobStatus("fonts:" + url.searchParams.get("appid")));
    }
    // a kept game font's file for the Fonts tab's preview (src/fonts/game.mjs): only an id a scan kept, served to this PC's page
    if (req.method === "GET" && url.pathname === "/api/fonts/file") {
      const { fontFile } = await import("../fonts/game.mjs");
      const f = fontFile(url.searchParams.get("appid"), url.searchParams.get("id"));
      if (!f) return sendJson(res, 404, { error: "no such font" });
      res.writeHead(200, { "Content-Type": "font/ttf", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return void fs.createReadStream(f).pipe(res);
    }
    // a text drawn in a game's bitmap font (src/fonts/bmfont.mjs), with the letters LocaForge adds tinted — the Fonts view's
    // picture: a page can't load such a font as it loads a .ttf
    if (req.method === "GET" && url.pathname === "/api/fonts/bitmap") {
      const appid = url.searchParams.get("appid"), row = (getInstaller(url.searchParams.get("engine"))?.cachedFonts?.({ appid })?.rows || []).find((r) => r.bitmap && r.path === url.searchParams.get("path"));
      const { fontFile } = await import("../fonts/game.mjs"), fnt = row && fontFile(appid, row.id), pic = row && fontFile(appid, row.pic);
      if (!fnt || !pic) return sendJson(res, 404, { error: "no such font" });
      const { parseFnt, drawText } = await import("../fonts/bmfont.mjs"), { readPng, writePng } = await import("../fonts/png.mjs");
      const scale = Math.min(6, Math.max(1, Number.parseInt(url.searchParams.get("scale"), 10) || 1));
      const png = writePng(drawText(parseFnt(fs.readFileSync(fnt, "utf8")), readPng(fs.readFileSync(pic)), url.searchParams.get("text") || "", { scale, max: Math.round(860 / scale), mark: new Set(row.added || []) }));
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return void res.end(png);
    }
    // which characters of the translation each scanned font lacks (src/fonts/game.mjs fontLetters) — the Fonts tab, `locaforge fonts`
    if (req.method === "GET" && url.pathname === "/api/fonts/letters") {
      const appid = url.searchParams.get("appid"), locale = url.searchParams.get("locale") || "uk";
      if (russian(res, locale)) return;
      const inst = getInstaller(url.searchParams.get("engine"));
      const scan = inst?.cachedFonts?.({ appid }) || null;
      if (!scan) return sendJson(res, 200, { scanned: false, fonts: [] });
      const asked = url.searchParams.get("text");   // a text of the caller's instead of the translation (`locaforge fonts --text`)
      const view = asked != null ? null : store.buildView(appid, locale);
      const texts = asked != null ? [asked.slice(0, 4000)] : view ? view.files.flatMap((f) => f.entries.map((e) => e.target)).filter(Boolean) : [];
      const { fontLetters } = await import("../fonts/game.mjs");
      const { ownFonts, ownFontFile } = await import("../fonts/own.mjs");
      const own = ownFonts(appid), mine = own.length ? fontLetters(appid, own.map((f) => ({ ...f, verdict: "own" })), texts, (r) => ownFontFile(appid, r.id)).fonts : [];
      return sendJson(res, 200, { scanned: true, replace: scan.replace !== false, defaults: scan.defaults || [], ...fontLetters(appid, scan.rows, texts),
        ...(scan.inline?.length ? { inline: fontLetters(appid, scan.inline, texts).fonts } : {}), ...(mine.length ? { own: mine } : {}) });
    }
    // the person's own font files in the place of the game's (src/fonts/own.mjs): GET = the list; POST { path, name, data
    // (base64) } puts one in, { path, remove: true } takes it off. The next install / package carries them
    if (url.pathname === "/api/fonts/own") {
      const own = await import("../fonts/own.mjs");
      if (req.method === "GET") return sendJson(res, 200, { fonts: own.ownFonts(url.searchParams.get("appid")) });
      const b = await readBody(req, 64 * 1024 * 1024), inst = getInstaller(b.engine);
      if (!b.appid || !store.getGame(b.appid)) return sendJson(res, 400, { error: "no such project", code: "no-project" });
      if (b.remove === true) return sendJson(res, 200, { removed: own.removeOwnFont(b.appid, b.path), fonts: own.ownFonts(b.appid) });
      if (!inst?.ownFonts) return sendJson(res, 400, { error: "this game's fonts are not replaced by LocaForge", code: "not-supported" });
      const rows = inst.cachedFonts?.({ appid: b.appid })?.rows || [];
      if (!rows.length) return sendJson(res, 400, { error: "the game's fonts were not read yet", code: "not-scanned" });
      const row = rows.find((r) => r.path.toLowerCase() === String(b.path || "").toLowerCase());
      if (!row) return sendJson(res, 400, { error: `not a font of this game: ${b.path}`, code: "no-such-font" });
      try {
        const font = own.setOwnFont(b.appid, row.path, b.name, Buffer.from(String(b.data || ""), "base64"));
        logLine(`own font: ${font.name} for ${row.path} (${b.appid})`);
        return sendJson(res, 200, { font, fonts: own.ownFonts(b.appid) });
      } catch (e) { return sendJson(res, 400, { error: e.message, code: e.code || "failed" }); }
    }
    if (req.method === "GET" && url.pathname === "/api/fonts/own-file") {   // an own font for the preview
      const { ownFontFile } = await import("../fonts/own.mjs");
      const f = ownFontFile(url.searchParams.get("appid"), url.searchParams.get("id"));
      if (!f) return sendJson(res, 404, { error: "no such font" });
      res.writeHead(200, { "Content-Type": "font/ttf", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return void fs.createReadStream(f).pipe(res);
    }
    if (url.pathname === "/api/fonts") {
      const inst = getInstaller(url.searchParams.get("engine"));
      return sendJson(res, 200, { supported: !!inst?.fonts, fonts: inst?.cachedFonts?.({ appid: url.searchParams.get("appid") }) || null });
    }
    // ---- textures with text (stage E, src/textures/): the engine's installer scans (a job) and exports originals; the
    // gallery, the marks, the user's edited copies are the project's (projects/<appid>/textures/) ----
    if (req.method === "GET" && url.pathname === "/api/textures") {
      const inst = getInstaller(url.searchParams.get("engine"));
      const appid = url.searchParams.get("appid");
      return sendJson(res, 200, { supported: !!inst?.textures, ...(appid ? textures.listTextures(appid) : { scanned: false, items: [] }) });
    }
    if (req.method === "POST" && url.pathname === "/api/textures-scan") {
      const b = await readBody(req);
      const inst = getInstaller(b.analysis?.engine?.name);
      if (!inst?.textures) return sendJson(res, 200, { supported: false });
      const r = await inst.textures(b);
      return sendJson(res, r?.error ? 400 : 200, r);
    }
    if (url.pathname === "/api/textures-progress") {
      return sendJson(res, 200, jobStatus("textures:" + url.searchParams.get("appid")));
    }
    if (req.method === "GET" && url.pathname === "/api/textures/image") {
      return streamImage(res, textures.imagePath(url.searchParams.get("appid"), url.searchParams.get("id"), url.searchParams.get("kind") || "thumbs"));
    }
    if (req.method === "POST" && url.pathname === "/api/textures/mark") {     // { appid, id, translate }
      const b = await readBody(req);
      const st = textures.markTexture(b.appid, String(b.id || ""), !!b.translate);
      return st ? sendJson(res, 200, st) : sendJson(res, 404, { error: "no such texture" });
    }
    // { appid, id, analysis, how: "edit" | "reveal" }: the full original exported when it isn't yet, the user's copy made
    // from it, then opened in the system's image editor or shown in its folder; the texture is marked "translate"
    if (req.method === "POST" && url.pathname === "/api/textures/open") {
      const b = await readBody(req);
      const id = String(b.id || "");
      if (!textures.getItem(b.appid, id)) return sendJson(res, 404, { error: "no such texture" });
      if (!textures.imagePath(b.appid, id, "orig")) {
        const inst = getInstaller(b.analysis?.engine?.name);
        if (!inst?.textureOriginals) return sendJson(res, 200, { supported: false });
        const r = await inst.textureOriginals({ ...b, ids: [id] });
        if (r?.needPython || r?.error) return sendJson(res, r.error ? 400 : 200, r);
        if (!textures.imagePath(b.appid, id, "orig")) return sendJson(res, 400, { error: r?.failed?.[0]?.error || "the picture could not be read from the game" });
      }
      const file = textures.prepareEdit(b.appid, id);
      if (!textures.texState(b.appid, textures.getItem(b.appid, id)).translate) textures.markTexture(b.appid, id, true);
      if (b.how === "reveal") revealFile(file); else if (b.how !== "none") openInEditor(file);
      return sendJson(res, 200, { file, ...textures.texState(b.appid, textures.getItem(b.appid, id)) });
    }
    if (req.method === "POST" && url.pathname === "/api/textures/reset") {    // { appid, id }: the copy back to the original
      const b = await readBody(req);
      const st = textures.resetEdit(b.appid, String(b.id || ""));
      return st ? sendJson(res, 200, st) : sendJson(res, 404, { error: "no such texture" });
    }
    // { appid, id, take }: a texture whose original the updated game changed (a scan of another build) — take: the new
    // picture becomes the original (the user's copy kept aside as .old.png); else the old original stays, the mark goes
    if (req.method === "POST" && url.pathname === "/api/textures/newer") {
      const b = await readBody(req);
      const id = String(b.id || "");
      const st = b.take ? textures.takeNewOriginal(b.appid, id) : textures.keepOldOriginal(b.appid, id);
      return st ? sendJson(res, 200, st) : sendJson(res, 404, { error: "no newer picture for this texture" });
    }
    // The source language the user picked on the Text tab (audit bug #3); the next extraction and install use it.
    if (req.method === "POST" && url.pathname === "/api/source-language") {
      const b = await readBody(req);
      if (russian(res, b.source)) return;                         // never translated FROM Russian
      const g = store.setGameMeta(b.appid, { sourceOverride: b.source ? String(b.source) : undefined });
      if (!g) return sendJson(res, 404, { error: "nothing extracted for this game yet" });
      return sendJson(res, 200, { ok: true, sourceOverride: g.sourceOverride || null });
    }
    // ---- the install choices kept per game (docs/PLAN-GAME-PAGE-2026-12.md step 2): the work page's «Гра» tab sets them,
    // the game page's reinstall and the player package read them — game.json `install` {separateLocale, fonts, slot}. A key
    // the body leaves out stays; null clears it (fonts null = the scan's defaults). What IS installed stays the install's
    // record; these are what the next install / package uses ----
    if (req.method === "POST" && url.pathname === "/api/install-prefs") {
      const b = await readBody(req);
      if (b.slot != null && russian(res, b.slot)) return;
      const g = store.getGame(b.appid);
      if (!g || g.sample) return sendJson(res, 404, { error: "nothing extracted for this game yet" });
      const next = { ...(g.install || {}) };
      if ("separateLocale" in b) { if (b.separateLocale == null) delete next.separateLocale; else next.separateLocale = !!b.separateLocale; }
      if ("fonts" in b) { if (!Array.isArray(b.fonts)) delete next.fonts; else next.fonts = b.fonts.slice(0, 1000).map(String); }
      if ("slot" in b) { if (b.slot == null || b.slot === "") delete next.slot; else next.slot = String(b.slot).slice(0, 64); }
      store.setGameMeta(b.appid, { install: Object.keys(next).length ? next : undefined });
      return sendJson(res, 200, { install: Object.keys(next).length ? next : null });
    }
    if (url.pathname === "/api/locales") {
      return sendJson(res, 200, { locales: store.listLocales(url.searchParams.get("appid")) });
    }
    if (url.pathname === "/api/projects") {              // library: every game in progress (progress + last change)
      return sendJson(res, 200, store.listProjects(url.searchParams.get("target") || "uk"));
    }
    if (url.pathname === "/api/progress") {
      const appid = url.searchParams.get("appid");
      const p = store.progress(appid, url.searchParams.get("target") || "uk");
      // sample = extraction ran but found nothing (the stored source is the explanatory placeholder) — the game page
      // then says "text only appears while playing" instead of "find the text".
      const g = store.getGame(appid);
      const sample = !!g?.sample;
      // the extraction's source language (+ was it a guess, the user's choice), the game's languages, and what the last
      // re-extraction changed — the Text tab and the verdict show them
      const meta = g && !sample ? { source: g.source, locales: g.locales || [], sourceGuessed: !!g.sourceGuessed,
        sourceOverride: g.sourceOverride || null, diff: g.diff || null, package: g.package || null, buildid: g.buildid || null,
        installPrefs: g.install || null, order: store.orderSummary(appid) } : {};   // order = DEF-266
      return sendJson(res, 200, p ? { ...p, sample, ...meta } : { total: 0, translated: 0, percent: 0, rounds: 0, proof: [], sample });
    }
    if (req.method === "POST" && url.pathname === "/api/proof-round") {   // add (name?) · remove · rename: { round, name } (B6)
      const b = await readBody(req), locale = b.locale || "uk";
      if (b.rename) {
        const names = store.renameProofRound(b.appid, locale, Number(b.rename.round), b.rename.name);
        return names ? sendJson(res, 200, { ok: true, names }) : sendJson(res, 400, { error: "no such stage" });
      }
      // removing a stage cuts every line's tick of it (and the "changed after a tick" it leaves without one) — in a team, on
      // every member's PC: a copy first when any line is ticked at it, as before any other bulk change (inventory 7 #2)
      if (b.remove && lastStageTicked(store.getLocale(b.appid, locale))) store.snapshot(b.appid, "stage");
      const rounds = b.remove ? store.removeProofRound(b.appid, locale) : store.addProofRound(b.appid, locale, b.name);
      return sendJson(res, 200, { ok: true, rounds, names: store.getLocale(b.appid, locale).meta?.stageNames || [] });
    }
    // the game's history of changes (step 5): the line journal per day and origin + the events, newest day first;
    // `since` = what changed since the last package of this language (the installer's «Що нового для гравців»)
    if (url.pathname === "/api/changes") {
      const appid = url.searchParams.get("appid"), locale = url.searchParams.get("target") || "uk";
      if (!appid || !store.getGame(appid)) return sendJson(res, 404, { error: "no project for this game" });
      const dir = store.paths(appid).dir, days = Math.max(0, Math.min(3650, parseInt(url.searchParams.get("days"), 10) || 0));
      return sendJson(res, 200, { ...changes(dir, locale, { days }), since: sincePackage(dir, locale) });
    }
    if (req.method === "POST" && url.pathname === "/api/proof") {
      const b = await readBody(req);
      const r = store.setProof(b.appid, b.locale || "uk", b.file, b.key, b.round, b.value);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    // ---- video subtitles (src/media/): tools on demand, media projects, export / burn-in ----
    if (url.pathname === "/api/media/status") return sendJson(res, 200, mediaTools.mediaStatus());
    if (req.method === "POST" && url.pathname === "/api/media/install") {   // ONE download at a time: a tool or a model
      const b = await readBody(req);
      const cur = jobStatus("media-dl");
      if (cur.total != null && !cur.finished) return sendJson(res, 409, { error: "a download is already running" });
      const what = b.tool ? `${b.tool}${b.variant ? ":" + b.variant : ""}` : `model:${b.model}`;
      const job = mediaJob("media-dl", (onP, stop, signal) =>
        b.tool === "ffmpeg" ? mediaTools.installFfmpeg(onP, signal)
          : b.tool === "whisper" ? mediaTools.installWhisper(b.variant, onP, signal)
            : mediaTools.downloadModel(b.model, onP, signal));
      job.meta = { what };
      return sendJson(res, 200, { started: true, what });
    }
    if (url.pathname === "/api/media/dl-progress") return sendJson(res, 200, jobStatus("media-dl"));
    if (req.method === "POST" && url.pathname === "/api/media/remove-tool") {  // { tool } | { model }
      const b = await readBody(req);
      // a download under way would put the tool back, or remove what it is unpacking (DEF-195)
      if (jobRunning("media-dl")) return sendJson(res, 409, { error: "a download is still running: wait for it or cancel it", code: "download-running" });
      // a recognition or a burn-in uses ffmpeg, whisper and the model: removed under it, the job failed and Windows left
      // half the folder behind (the running exe can't be deleted) — DEF-197
      if (["media-text:", "media-burn:", "media-preview:"].some(jobsRunning)) return sendJson(res, 409, { error: "a video is still being processed: wait for it or stop it", code: "media-running" });
      return sendJson(res, 200, b.model ? mediaTools.removeModel(b.model) : mediaTools.removeTool(b.tool));
    }
    if (req.method === "POST" && url.pathname === "/api/media/cancel") {      // media-dl | media-text:<id> | media-burn:<id>
      const b = await readBody(req);
      if (!/^media-(dl|(text|burn|preview):media-[0-9a-f]{12})$/.test(String(b.job || ""))) return sendJson(res, 400, { error: "unknown job" });
      return sendJson(res, 200, { stopping: cancelJob(b.job) });
    }
    if (url.pathname === "/api/media/pick-file") {
      return pickMediaFile().then((p) => sendJson(res, 200, p ? { path: p } : { cancelled: true })).catch((e) => sendJson(res, 500, { error: e.message }));
    }
    if (url.pathname === "/api/media/list") return sendJson(res, 200, { media: media.listMedia(url.searchParams.get("target") || "uk") });
    if (url.pathname === "/api/media/get") {
      const m = media.mediaSummary(url.searchParams.get("id"), url.searchParams.get("target") || "uk");
      return sendJson(res, m ? 200 : 404, m || { error: "no such media project" });
    }
    if (req.method === "POST" && url.pathname === "/api/media/open") {      // register a file (probe it), no text yet
      const b = await readBody(req);
      return sendJson(res, 200, await media.openMedia(b.path));
    }
    if (req.method === "POST" && url.pathname === "/api/media/remove") {
      const b = await readBody(req);
      // its recognition or burn-in still running would write into the removed folder (DEF-194)
      if (["media-text:", "media-burn:", "media-preview:"].some((k) => jobRunning(k + b.id))) return sendJson(res, 409, { error: "a job of this video is still running: stop it first", code: "job-running" });
      return sendJson(res, 200, media.removeMedia(b.id));
    }
    if (req.method === "POST" && url.pathname === "/api/media/text") {      // { id, track } | { id, model, lang, audio }
      const b = await readBody(req);
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      // Russian speech / a Russian track is allowed: it becomes a transcript only, never translatable lines (makeText)
      mediaJob("media-text:" + b.id, (onP, stop) => media.makeText(b.id, b, { onProgress: onP, shouldStop: stop }));
      return sendJson(res, 200, { started: true });
    }
    if (url.pathname === "/api/media/text-progress") return sendJson(res, 200, jobStatus("media-text:" + url.searchParams.get("id")));
    if (req.method === "POST" && url.pathname === "/api/media/export") {    // { id, target, formats[], style }
      const b = await readBody(req);
      if (!media.validTarget(b.target || "uk")) return sendJson(res, 400, { error: "not a language code", code: "bad-target" });   // DEF-185
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      // a refusal with a code (a Russian video's translation → `no-russian`, no lines yet → `no-lines`) is the request's
      // fault, 400 as documented — it fell through to the outer catch as a 500
      try { return sendJson(res, 200, media.exportSubs(b.id, b.target || "uk", { formats: b.formats, style: b.style || {}, which: b.which })); }
      catch (e) { if (e.code) return sendJson(res, 400, { error: e.message, code: e.code }); throw e; }
    }
    if (req.method === "POST" && url.pathname === "/api/media/burn") {
      const b = await readBody(req);
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      if (!media.validTarget(b.target || "uk")) return sendJson(res, 400, { error: "not a language code", code: "bad-target" });   // DEF-185
      // `which` "source" = the transcript; `soft` = a copy with a subtitle track (MKV, no re-encoding) — the same job either way
      mediaJob("media-burn:" + b.id, (onP, stop) => media.burnMedia(b.id, b.target || "uk", b.style || {}, { onProgress: onP, shouldStop: stop, which: b.which, soft: !!b.soft }));
      return sendJson(res, 200, { started: true });
    }
    if (url.pathname === "/api/media/burn-progress") return sendJson(res, 200, jobStatus("media-burn:" + url.searchParams.get("id")));
    if (req.method === "POST" && url.pathname === "/api/media/cue") {
      // { id, index, at, text?, start?, end? } — the user fixed a cue's text / time; { id, index, at, remove: true } — removed it
      const b = await readBody(req);
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      // a recognition under way replaces every cue when it ends: an edit now would be lost, or land on another cue
      if (jobRunning("media-text:" + b.id)) return sendJson(res, 409, { error: "the lines are being made again: wait for it", code: "job-running" });
      try {
        return sendJson(res, 200, b.remove ? media.removeCue(b.id, b.index, b.at)
          : media.editCue(b.id, b.index, { text: b.text, start: b.start, end: b.end, at: b.at }));
      } catch (e) { if (e.code) return sendJson(res, e.code === "cue-moved" ? 409 : 400, { error: e.message, code: e.code }); throw e; }
    }
    if (req.method === "POST" && url.pathname === "/api/media/save-to") {   // { id, file, title } — an export copied where the user picks
      const b = await readBody(req);
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      const dir = await pickFolder(b.title || "Save to");
      if (!dir) return sendJson(res, 200, { cancelled: true });
      try { return sendJson(res, 200, media.copyExport(b.id, b.file, dir)); }
      catch (e) { if (e.code) return sendJson(res, 400, { error: e.message, code: e.code }); throw e; }
    }
    // the Video page's player and subtitle list: the cues with a target's translations, the file in ranges (only a media
    // project's own file — the video, or its preview copy), and the preview copy for a video the window can't play
    if (url.pathname === "/api/media/cues") {
      const t = url.searchParams.get("target") || "uk";
      if (!media.validTarget(t)) return sendJson(res, 400, { error: "not a language code", code: "bad-target" });
      if (russian(res, t)) return;
      const v = media.cuesView(url.searchParams.get("id"), t);
      return sendJson(res, v ? 200 : 404, v || { error: "no such media project" });
    }
    if (req.method === "GET" && url.pathname === "/api/media/thumb") {   // ?id&v= — a frame for the list; 404 = show an icon
      return streamImage(res, await media.thumbFile(url.searchParams.get("id")));
    }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/api/media/stream") {   // ?id&kind=preview
      const f = media.playFile(url.searchParams.get("id"), url.searchParams.get("kind"));
      if (!f) { res.writeHead(404); return res.end(); }
      return streamFile(req, res, f.file, f.type);
    }
    if (req.method === "POST" && url.pathname === "/api/media/preview") {
      const b = await readBody(req);
      if (!media.getMedia(b.id)) return sendJson(res, 404, { error: "no such media project" });
      mediaJob("media-preview:" + b.id, (onP, stop) => media.makePreview(b.id, { onProgress: onP, shouldStop: stop }));   // one per video
      return sendJson(res, 200, { started: true });
    }
    if (url.pathname === "/api/media/preview-progress") return sendJson(res, 200, jobStatus("media-preview:" + url.searchParams.get("id")));
    if (url.pathname === "/api/game-videos") {                              // video files under a game folder
      const dir = url.searchParams.get("dir") || "";
      if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return sendJson(res, 400, { error: "no such folder" });
      return sendJson(res, 200, { videos: media.scanVideos(dir) });
    }
    if (url.pathname === "/api/ollama-models") {
      try { return sendJson(res, 200, { models: await ollamaModels() }); }
      catch (e) { return sendJson(res, 200, { models: [], error: e.message }); }   // soft: Ollama may be off
    }
    // ---- Ollama management (detect / start / install / pull / delete models) ----
    if (url.pathname === "/api/ollama-status") {
      return sendJson(res, 200, { ...(await ollamaStatus()), recommended: RECOMMENDED });
    }
    if (req.method === "POST" && url.pathname === "/api/ollama-start") {
      try { return sendJson(res, 200, { running: await ollamaStart() }); }
      catch (e) { return sendJson(res, 200, { running: false, error: e.message }); }
    }
    if (req.method === "POST" && url.pathname === "/api/ollama-install") {
      startJob("ollama-install", async (onP) => { await installOllama((pct) => onP(pct || 0, 100)); return { ok: true }; });
      return sendJson(res, 200, { installing: true });
    }
    if (url.pathname === "/api/ollama-install-progress") { return sendJson(res, 200, jobStatus("ollama-install")); }
    if (req.method === "POST" && url.pathname === "/api/ollama-pull") {
      const b = await readBody(req);
      if (!b.name) return sendJson(res, 400, { error: "model name required" });
      let last = 0;
      startJob("ollama-pull", async (onP) => { await pullModel(b.name, (pct) => { if (pct != null) last = pct; onP(last, 100); }); return { ok: true, name: b.name }; });
      return sendJson(res, 200, { pulling: true, name: b.name });
    }
    if (url.pathname === "/api/ollama-pull-progress") { return sendJson(res, 200, jobStatus("ollama-pull")); }
    if (req.method === "POST" && url.pathname === "/api/ollama-delete") {
      const b = await readBody(req);
      try { await deleteModel(b.name); return sendJson(res, 200, { ok: true }); }
      catch (e) { return sendJson(res, 502, { error: e.message }); }
    }
    if (url.pathname === "/api/translate") {
      // GET ?text=…&from=… or POST {text, from, to, provider, model, appid, glossary, context} — the editor POSTs: a
      // line's context from the game (a developer's note) can be too long for a URL
      const q = req.method === "POST" ? await readBody(req) : Object.fromEntries(url.searchParams);
      const text = String(q.text || "");
      if (russian(res, q.from, q.to)) return;
      if (isKeyName(text)) return sendJson(res, 200, { text });       // Shift, Space… stay as the game writes them
      const from = q.from || "en";
      const to = q.to || "uk";
      const model = q.model || null;
      const name = q.provider && getProvider(q.provider) ? q.provider : "google";   // google · ollama · gemini · deepl · a plugin's
      const appid = q.appid || null;
      const glossary = [true, 1, "1"].includes(q.glossary) && appid ? store.getGlossary(appid) : null;
      const context = q.context && typeof q.context === "object" ? contextForModel(q.context, appid ? store.getGlossary(appid) : []) : null;
      try {
        const p = getProvider(name) || getProvider("google");
        const guard = guardMarks([text], appid ? store.getGame(appid)?.markup : null);     // the game's own marks (a description's)
        let [out] = guard.back([await p.translate(guard.texts[0], from, to, { model, glossary, context })]);
        // Hybrid: Google words it, the local model fixes gender agreement on the glossaried character lines.
        if (p.name === "google" && glossary?.length && model) out = await genderFix(text, out, glossary, to, model);
        return sendJson(res, 200, { text: out });
      } catch (e) { return sendJson(res, 502, { error: e.message }); }
    }
    if (req.method === "POST" && url.pathname === "/api/translate-batch") {
      const b = await readBody(req);
      const name = b.provider && getProvider(b.provider) ? b.provider : "google";
      if (russian(res, b.from, b.to)) return;
      const from = b.from || "en", to = b.to || "uk";
      const glossary = b.useGlossary && b.appid ? store.getGlossary(b.appid) : null;
      const guard = guardMarks(b.texts || [], b.appid ? store.getGame(b.appid)?.markup : null);
      try {
        const p = getProvider(name) || getProvider("google");
        // contexts[i] = the line's context from the game for LLM providers (contextForModel)
        const names = Array.isArray(b.contexts) && b.appid ? store.getGlossary(b.appid) : [];
        const contexts = Array.isArray(b.contexts) ? b.contexts.map((c) => contextForModel(c, names)) : null;
        let translations = guard.back(await p.translateMany(guard.texts, from, to, { model: b.model, glossary, contexts }));
        // Hybrid gender post-fix over the Google path (see /api/translate).
        if (p.name === "google" && glossary?.length && b.model) translations = await genderFixMany(b.texts || [], translations, glossary, to, b.model);
        return sendJson(res, 200, { translations: keepKeyNames(b.texts || [], translations) });
      } catch (e) { return sendJson(res, 502, { error: e.message, ...(Array.isArray(e.partial) ? { translations: keepKeyNames(b.texts || [], guard.back(e.partial)) } : {}) }); }   // what came before the refusal
    }
    // ---- cloud translation engines with the user's own key (roadmap B8: Gemini, DeepL, Claude, GPT). A key is checked
    // against its service before it is stored (a free request: the models list / this month's use), and never sent
    // back whole (keyInfo: the last 4 characters) ----
    if (req.method === "GET" && url.pathname === "/api/mt-keys") return sendJson(res, 200, keyInfo());
    if (req.method === "POST" && url.pathname === "/api/mt-keys") {
      const b = await readBody(req);
      if (!MT_ENGINES.includes(b.name)) return sendJson(res, 400, { error: "unknown engine" });
      const key = String(b.key || "").trim();
      if (!key) { setKey(b.name, ""); return sendJson(res, 200, { keys: keyInfo() }); }
      try {
        const check = await engineInfo(b.name, key);
        setKey(b.name, key);
        return sendJson(res, 200, { keys: keyInfo(), ...check });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (url.pathname === "/api/mt-engine") {         // ?name=gemini|claude|openai → its models · ?name=deepl → this month's use
      const name = url.searchParams.get("name"), key = MT_ENGINES.includes(name) ? getKey(name) : null;
      if (!key) return sendJson(res, 200, { set: false });
      try { return sendJson(res, 200, { set: true, ...(await engineInfo(name, key)) }); }
      catch (e) { return sendJson(res, 200, { set: true, error: e.message }); }
    }
    // ---- glossary (pre-translation analysis) ----
    if (url.pathname === "/api/glossary") {          // GET current glossary
      return sendJson(res, 200, { terms: store.getGlossary(url.searchParams.get("appid")) });
    }
    if (req.method === "POST" && url.pathname === "/api/glossary-save") {   // save user edits
      const b = await readBody(req);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      const kept = store.setGlossary(b.appid, Array.isArray(b.terms) ? b.terms : []);   // only well-formed entries (DEF-156)
      return sendJson(res, 200, { ok: true, count: kept.length });
    }
    if (url.pathname === "/api/glossary-progress") {
      return sendJson(res, 200, jobStatus("glossary:" + url.searchParams.get("appid")));
    }
    if (req.method === "POST" && url.pathname === "/api/glossary-build") {  // LLM analysis pass (job)
      const b = await readBody(req);
      // `engine` = the AI helper ("ollama:<model>" · "gemini:<model>" · "claude:<model>" · "openai:<model>"); `model` = a
      // local model (before roadmap B8)
      const engine = parseEngine(b.engine) || parseEngine(b.model);
      if (!b.appid || !engine) return sendJson(res, 400, { error: "appid + engine required" });
      if (russian(res, b.to)) return;                              // never Russian glossary translations (DEF-203)
      const source = store.getSource(b.appid);
      if (!source) return sendJson(res, 400, { error: "no extracted source to analyze" });
      const texts = source.files.flatMap((f) => f.entries.map((e) => e.source)).filter(Boolean);
      const cloud = isCloudEngine(engine), chunkSize = cloud ? 120 : 50;   // a cloud model reads more a request: fewer, cheaper requests
      startJob("glossary:" + b.appid, async (onP) => {
        const terms = await buildGlossary(texts, { toLang: b.to || "uk", model: cloud ? undefined : engine.model, chunkSize,
          ask: cloud ? (prompt, schema) => askJson(engine, { user: prompt, schema }) : null,
          want: b.want || ["characters", "items", "terms", "places", "factions"], onProgress: (p) => onP(p.done, p.total) });
        // merged into the game's glossary: the translator's terms and fields stay, a removed term stays out (DEF-94)
        const m = store.mergeGlossary(b.appid, terms);
        return { count: m.terms.length, found: terms.length, added: m.added, filled: m.filled, skipped: m.skipped };
      });
      return sendJson(res, 200, { building: true, chunks: Math.ceil(texts.length / chunkSize) });
    }
    // ---- spelling (roadmap B2): the dictionary is downloaded on demand; the editor's worker does the checking ----
    if (url.pathname === "/api/spell/status") return sendJson(res, 200, dictInfo(url.searchParams.get("lang") || "uk"));
    if (req.method === "POST" && url.pathname === "/api/spell/download") {
      const lang = (await readBody(req)).lang || "uk";
      const d = dictFor(lang);
      if (!d) return sendJson(res, 400, { error: `no spelling dictionary for "${lang}"` });
      // one job per DICTIONARY: "uk" and "uk-UA" at once wrote one zip twice (inventory 17, unconfirmed)
      startJob("spell:" + d.id, (onP) => downloadDict(lang, { onProgress: (got, total) => onP(got, total || d.size) }));
      return sendJson(res, 200, { downloading: true });
    }
    if (url.pathname === "/api/spell/download-progress") { const lang = url.searchParams.get("lang") || "uk"; return sendJson(res, 200, jobStatus("spell:" + (dictFor(lang)?.id || lang))); }
    if (url.pathname === "/api/spell/dict") {        // the .aff / .dic for the editor's spelling worker
      const f = dictFile(url.searchParams.get("lang") || "uk", url.searchParams.get("part") === "aff" ? "aff" : "dic");
      if (!f) return sendJson(res, 404, { error: "the spelling dictionary is not downloaded" });
      // the editor asks with the dictionary's id (?v=), so the browser may keep it: another build is another URL
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, max-age=31536000, immutable" });
      return fs.createReadStream(f).pipe(res);
    }
    if (url.pathname === "/api/spell/words") {       // the game's words + its line ignores, and the words for every game
      const b = req.method === "POST" ? await readBody(req) : Object.fromEntries(url.searchParams);
      const appid = b.appid, lang = b.lang || "uk";
      if (!appid) return sendJson(res, 400, { error: "appid required" });
      if (req.method === "POST") {
        const add = b.add ? spellWord(b.add) : null, rm = b.remove ? String(b.remove) : null;
        if (b.add && !add) return sendJson(res, 400, { error: "not a word" });
        const edit = (list) => [...list.filter((x) => x.w !== add?.w && x.w !== rm), ...(add ? [add] : [])];
        if (b.scope === "user") store.setUserSpelling(lang, edit(store.getUserSpelling(lang)));
        else { const s = store.getSpelling(appid, lang); store.setSpelling(appid, lang, { ...s, words: edit(s.words) }); }
      }
      const s = store.getSpelling(appid, lang);
      return sendJson(res, 200, { game: s.words, ignore: s.ignore, user: store.getUserSpelling(lang) });
    }
    if (req.method === "POST" && url.pathname === "/api/spell/ignore") {   // a word ignored in ONE line (or not any more)
      const b = await readBody(req);
      const word = spellWord(b.word);
      if (!b.appid || b.file == null || b.key == null || !word) return sendJson(res, 400, { error: "appid, file, key and word required" });
      const lang = b.lang || "uk", id = `${b.file}|${b.key}`;
      const s = store.getSpelling(b.appid, lang);
      const list = (s.ignore[id] || []).filter((w) => w !== word.w);
      if (b.on !== false) list.push(word.w);
      if (list.length) s.ignore[id] = list; else delete s.ignore[id];
      store.setSpelling(b.appid, lang, s);
      return sendJson(res, 200, { ignore: s.ignore });
    }
    // ---- checks (roadmap B3): rules over the translation — the editor runs the same module (src/qa/checks.mjs) ----
    if (url.pathname === "/api/qa/ru-hints") {       // the dictionary hints' table (src/qa/ruhints.mjs) for the editor, gzip as stored
      let data;
      try { data = fs.readFileSync(HINTS_FILE); } catch { return sendJson(res, 404, { error: "no hints table" }); }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Encoding": "gzip", "Content-Length": data.length,
        "Cache-Control": "max-age=86400" });
      return res.end(data);
    }
    if (url.pathname === "/api/qa") {                // the game's typography policy + the issues dismissed per line
      const b = req.method === "POST" ? await readBody(req) : Object.fromEntries(url.searchParams);
      if (!b.appid) return sendJson(res, 400, { error: "appid required" });
      const locale = b.locale || "uk", q = store.getQa(b.appid, locale);
      let ru = store.getRuList(locale);              // the person's list, every game: { add, never } (src/qa/ruhints.mjs)
      if (req.method === "POST") {
        if (typeof b.hints === "boolean") q.hints = b.hints;   // the dictionary hints shown for this game
        const r = b.ru;                               // { add | never | remove: lemma } — a lemma is on one list at most
        const w = (x) => typeof x === "string" ? x.trim().toLowerCase().replace(/[’ʼ`]/g, "'") : "";
        if (r && typeof r === "object") {
          const lemma = w(r.add) || w(r.never) || w(r.remove);
          if (lemma) {
            const add = ru.add.filter((x) => x !== lemma), never = ru.never.filter((x) => x !== lemma);
            if (w(r.add)) add.push(lemma); else if (w(r.never)) never.push(lemma);
            store.setRuList(locale, { add, never });
            ru = store.getRuList(locale);
          }
        }
        if (b.policy && typeof b.policy === "object") {
          const p = { ...defaultPolicy(locale) };
          for (const [k, choices] of Object.entries(POLICY_CHOICES)) if (choices.includes(b.policy[k])) p[k] = b.policy[k];
          const marks = cleanWordMarks(b.policy.wordMarks ?? q.policy?.wordMarks);   // not sent = kept (a window from before them)
          if (marks.length) p.wordMarks = marks;
          const forms = cleanFormMarks(b.policy.formMarks ?? q.policy?.formMarks);
          if (forms.length) p.formMarks = forms;
          if ((b.policy.bracketText ?? q.policy?.bracketText) === true) p.bracketText = true;
          q.policy = p;
        }
        const d = b.dismiss;                          // { file, key, kind, on? } — on: false takes it back
        if (d && d.file != null && d.key != null && KINDS.includes(d.kind)) {
          const id = `${d.file}|${d.key}`, kinds = (q.ignore[id] || []).filter((k) => k !== d.kind);
          if (d.on !== false) kinds.push(d.kind);
          if (kinds.length) q.ignore[id] = kinds; else delete q.ignore[id];
        }
        store.setQa(b.appid, locale, q);
      }
      return sendJson(res, 200, { policy: policyFor(q, locale), ignore: q.ignore, choices: POLICY_CHOICES, hints: q.hints, ru });
    }
    if (url.pathname === "/api/qa/summary") {        // before an install / a player package: what the rules find
      const appid = url.searchParams.get("appid"), locale = url.searchParams.get("locale") || "uk";
      const view = appid ? store.buildView(appid, locale) : null;
      if (!view?.files) return sendJson(res, 200, { errorLines: 0, warnLines: 0, counts: {}, examples: [] });
      const q = store.getQa(appid, locale);
      const r = checkProject(view.files, { lang: locale, policy: policyFor(q, locale), glossary: store.getGlossary(appid), ignore: q.ignore,
        ruHints: hintOpts(locale, { hints: false }, store.getRuList(locale)) });   // the person's list counts, the hints never
      const examples = [];
      for (const [id, found] of r.issues) {
        if (examples.length >= 5) break;
        if (found.some((i) => i.sev === "error")) { const [file, key] = id.split("\u0000"); examples.push({ file, key, kinds: found.map((i) => i.kind) }); }
      }
      return sendJson(res, 200, { errorLines: r.errorLines, warnLines: r.warnLines, counts: r.counts, examples });
    }
    // ---- exchange (roadmap B4): tables and translation tools — csv / xlsx / xliff / po (src/exchange/) ----
    if (req.method === "POST" && url.pathname === "/api/exchange/export") {   // → the file itself
      const b = await readBody(req, 64 * 1024 * 1024);
      const fmt = FORMATS[b.format], locale = b.locale || "uk";
      if (russian(res, locale)) return;                              // a clean 400, not the store's throw (inventory 22)
      const view = b.appid ? store.buildView(b.appid, locale) : null;
      if (!fmt || !view?.files) return sendJson(res, 400, { error: "appid with an extracted text and a format (csv, xlsx, xliff, po) required" });
      const q = store.getQa(b.appid, locale);
      const { issues } = checkProject(view.files, { lang: locale, policy: policyFor(q, locale), glossary: store.getGlossary(b.appid), ignore: q.ignore,
        ruHints: hintOpts(locale, { hints: false }, store.getRuList(locale)) });
      const rows = exportRows(view, { ids: Array.isArray(b.ids) ? b.ids : null, issues, labels: b.labels });
      const name = store.getGame(b.appid)?.name || String(b.appid);
      const data = fmt.write(rows, { source: view.source || "en", target: locale, game: name });
      const file = `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || b.appid} — ${locale}.${fmt.ext}`;
      res.writeHead(200, { "Content-Type": fmt.mime, "Content-Length": data.length, "X-Rows": rows.length,
        "Content-Disposition": `attachment; filename="${file.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file)}` });
      return res.end(data);
    }
    if (req.method === "POST" && (url.pathname === "/api/exchange/preview" || url.pathname === "/api/exchange/import")) {
      // the file comes as base64; nothing is kept between the preview and the import — the import reads it again
      const b = await readBody(req, 64 * 1024 * 1024);
      const locale = b.locale || "uk";
      if (russian(res, locale)) return;
      const view = b.appid ? store.buildView(b.appid, locale) : null;
      if (!view?.files || typeof b.data !== "string") return sendJson(res, 400, { error: "appid with an extracted text and the file (data) required" });
      const buf = Buffer.from(b.data, "base64"), format = formatOf(b.name, buf);
      let rows;
      try { rows = FORMATS[format].read(buf, { locale }); } catch (e) { return sendJson(res, 400, { error: e.message, format }); }
      const p = previewImport(view, rows, { lang: locale, policy: policyFor(store.getQa(b.appid, locale), locale) });
      if (url.pathname === "/api/exchange/preview") {
        const cut = (list) => list.slice(0, 2000).map(({ id, group, key, source, current, incoming }) => ({ id, group, key, source, current, incoming }));
        return sendJson(res, 200, { format, rows: p.rows, added: p.added.length, changed: cut(p.changed), changedCount: p.changed.length,
          confirmed: p.confirmed.length, same: p.same, unknown: p.unknown, empty: p.empty, dupes: p.dupes, byText: p.byText, broken: p.broken.length });
      }
      const overlay = importOverlay(p, b.take === "all" ? "all" : new Set(Array.isArray(b.take) ? b.take : []));
      if (overlay.count) {
        store.snapshot(b.appid, "import");
        store.importLocale(b.appid, locale, { entries: overlay.entries, mt: overlay.mt, src: overlay.src }, "overlay", { unskip: true });
      }
      return sendJson(res, 200, { format, imported: overlay.count, replaced: overlay.replaced, added: overlay.count - overlay.replaced - overlay.confirmed,
        confirmed: overlay.confirmed });
    }
    // ---- AI review (QA pass over existing translations) ----
    if (url.pathname === "/api/reviews") {   // GET persisted review results for a locale (per-file map)
      return sendJson(res, 200, { reviews: store.getReviews(url.searchParams.get("appid"), url.searchParams.get("locale") || "uk") });
    }
    if (req.method === "POST" && url.pathname === "/api/reviews-save") {
      const b = await readBody(req, 64 * 1024 * 1024);
      if (!b.appid || !b.file) return sendJson(res, 400, { error: "appid + file required" });
      store.setReviewFile(b.appid, b.locale || "uk", b.file, b.data || {});
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/api/review-progress") {
      return sendJson(res, 200, jobStatus("review:" + url.searchParams.get("appid")));
    }
    if (req.method === "POST" && url.pathname === "/api/review-stop") {   // graceful cancel (current line finishes)
      const b = await readBody(req);
      return sendJson(res, 200, { stopping: cancelJob("review:" + b.appid) });
    }
    if (req.method === "POST" && url.pathname === "/api/review-build") {
      const b = await readBody(req);
      const engine = parseEngine(b.engine) || parseEngine(b.model);           // the AI helper, as for the glossary
      if (!b.appid || !engine) return sendJson(res, 400, { error: "appid + engine required" });
      if (russian(res, b.target)) return;                          // never a review into Russian (DEF-203)
      const view = store.buildView(b.appid, b.target || "uk");
      if (!view) return sendJson(res, 400, { error: "no project" });
      const f = view.files.find((x) => x.file === b.file) || view.files[0];
      const glossary = store.getGlossary(b.appid);   // strong-tier review enforces known term translations
      const items = (f?.entries || []).filter((e) => e.target && String(e.target).trim())
        .map((e) => ({ key: e.key, source: e.source, target: e.target, ctx: contextForModel(e, glossary) }));
      const budgetMs = Number(b.budgetMin) > 0 ? Number(b.budgetMin) * 60000 : 0;
      const job = startJob("review:" + b.appid, async (onP, job) => {
        const opts = { budgetMs, glossary, shouldStop: () => job.cancelled,
          onProgress: (d, t, partial) => { onP(d, t); job.partial = partial; } };   // live flags + reviewed set
        const from = view.source || "en", to = b.target || "uk";
        // a cloud model: 25 lines a request (review.mjs); a local one: a line a prompt, as deep as its size allows
        const r = isCloudEngine(engine)
          ? await cloudReviewMany(items, from, to, (system, user, schema) => askJson(engine, { system, user, schema }), opts)
          : await ollamaReviewMany(items, from, to, engine.model, opts);
        saveReviewRun(b.appid, to, f?.file, items, r);   // kept even when no editor follows the review any more
        return r;
      });
      if (!job.meta) job.meta = { file: f?.file || "", target: b.target || "uk" };   // a reopened editor re-attaches to it
      return sendJson(res, 200, { reviewing: true, total: items.length });
    }
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    // the code goes with it, so the window can word a known refusal (DEF-200, as a job's status does)
    // a body over the route's limit (readBody, DEF-202) → 413 with the limit, which the window words
    const status = e?.code === "bad-appid" ? 400 : e?.code === "too-large" ? 413 : 500;
    // the answer had begun (a stream): no second one — it threw past here and left the connection open (inventory 34)
    if (res.headersSent) { logLine(`${url.pathname}: ${e?.message || e}`); return res.destroy(); }
    return sendJson(res, status, { error: e.message, ...(typeof e?.code === "string" ? { code: e.code } : {}), ...(e?.limitMb ? { limitMb: e.limitMb } : {}) });
  }
}
