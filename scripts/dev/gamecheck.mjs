#!/usr/bin/env node
// gamecheck — a dev-only harness for checks in a real installed game (never shipped: build.ps1 doesn't copy scripts/).
// baseline → install → run → remove → restore → verify, plus scan / members / extract-en / shot. State per game in
// logs/gamecheck/<appid or folder>/ (gitignored, survives reboots). The rules (every launch and download only on the
// author's explicit OK, never Russian, restore proven byte-exact): .claude/skills/game-check/SKILL.md.
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { parseAppInfo, unityUserData, sha1List, diffLists, topCounts, parseVdf, metadataVersion, wanted, loaderUp, hangHit, unityLibsZip, shotRules, dotnetMembers, runtimeMissing, runtimeEntry } from "./gamecheck-lib.mjs";
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const STATE = path.join(ROOT, "logs", "gamecheck");
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const say = (s) => console.log(s);
const fail = (s) => { console.log(s); process.exit(1); };
const readSoft = (f, enc = "utf8") => { try { return fs.readFileSync(f, enc); } catch { return null; } };
const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
const hms = () => new Date().toTimeString().slice(0, 8);

const HELP = {
  baseline: "baseline <game> [--reg <HKCU\\key>|none] [--appdata <dir>|none] [--appid N] [--existing-ok] [--force]\n  SHA-1 list of the game folder, its registry key exported, its LocalLow copied, Steam's remotecache.vdf hashed.\n  Unity: key + LocalLow from <Game>_Data/app.info. Refuses a game with .locaforge/ BepInEx/ MelonLoader/ unless --existing-ok;\n  an existing baseline unless --force.",
  verify: "verify <game> [--appid N]\n  The game folder, the registry key and LocalLow against the baseline → IDENTICAL or the differences (exit 1).",
  restore: "restore <game> [--appid N]\n  The registry key and LocalLow back from the baseline (the game folder: `remove`). Then run `verify`.",
  install: "install <game> [--view <file>] [--pseudo] [--separate-locale] [--no-overlay] [--runtime <dir>] [--allow-download] [--target uk] [--dry-run]\n  LocaForge's own Unity install (check: true, read back). --dry-run = every check (the view, the eligibility, the\n  runtime and what the first start will fetch), nothing installed. The view: --view (e.g. extract-en's view-en.json) or the\n  project's. --no-overlay = XUnity gets no lines. --runtime = BepInEx + XUnity copied from a local folder (no download;\n  only its BepInEx/, dotnet/ and Doorstop's files); without it the install may download them: --allow-download, only with\n  the author's OK. A game whose separate locale goes without XUnity (Team Cherry's: BepInEx 5 + the plugin only) needs\n  no XUnity in the runtime, and any there is left out. An IL2CPP game: the unity-libs\n  zip of its Unity version that remove kept (logs/gamecheck/_runtime/unity-libs/) goes in too (the record), so BepInEx 6\n  doesn't download it. Needs a baseline.",
  remove: "remove <game> [--appid N]\n  Keeps BepInEx's logs, the plugin's state.txt and cfg (and the look's look.tsv / overflows.tsv) in the state folder, then removes by the install record.",
  "extract-en": "extract-en <game> [--appid N]\n  The game's English via tools/extract_unity.py into the state folder (extract-en.json + view-en.json) — the\n  user's project is never touched.",
  run: "run <game> [--appid N] [--attach] [--filter <re>] [--shot-on <re>@<s>]... [--shot-at <s,s>] [--max <s>] [--hang <s>] [--hang-start <s>] [--log <rel>]\n  ONLY with the author's explicit OK for this launch. Launches through Steam (--attach: the author starts it), streams the game log's lines matching\n  --filter (default LocaForge; BepInEx errors and a unity-libs download always), screenshots <s> after a matching line (default\n  \"Ukrainian selected@8\") or <s> after the start, kills the game after --hang (20) s not responding once BepInEx's\n  chainloader is up (before it - Cpp2IL, interop generation - after --hang-start (300) s), closes it after\n  --max (900) s, else waits for the author to close it; kills leftovers.",
  shot: "shot <game> [--name x]\n  A PNG of the running game's window into the state folder.",
  scan: "scan [--json] [--engine unity] [--system ul|i2|ds|yarn] [--il2cpp|--mono]\n  Every installed Steam game: engine, Mono/IL2CPP, metadata version, UL/I2/DS/Yarn, BepInEx/MelonLoader/.locaforge,\n  the LocaForge project (its source) and Steam's languages (uk or not).",
  members: "members <dll> <regex> [-i] [--all]\n  Types (and their members) of a Managed or interop DLL whose names match — read-only. --all keeps interop's Native* noise.",
};

function args(argv) {
  const o = { _: [], "shot-on": [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) { o._.push(a); continue; }
    const k = a.replace(/^-+/, ""), next = argv[i + 1];
    const flag = ["json", "pseudo", "separate-locale", "no-overlay", "allow-download", "no-baseline", "dry-run", "existing-ok", "force", "attach", "i", "all", "il2cpp", "mono", "help", "h"].includes(k);
    if (flag) o[k] = true; else if (k === "shot-on") { o[k].push(next); i++; } else { o[k] = next; i++; }
  }
  return o;
}

// ── the game: a folder, an appid or a folder name → { dir, appid, id, state, dataDir, user } ──
async function game(o) {
  const arg = o._[1];
  if (!arg) fail("which game? a folder, an appid or the game's folder name");
  const { listInstalledGames } = await imp("src/detect/steam.mjs");
  let dir = null, appid = o.appid || null;
  if (fs.existsSync(arg) && fs.statSync(arg).isDirectory()) dir = path.resolve(arg);
  const all = listInstalledGames();
  const hit = all.find((g) => (dir ? path.resolve(g.path).toLowerCase() === dir.toLowerCase() : g.appid === arg || g.name.toLowerCase() === arg.toLowerCase() || path.basename(g.path).toLowerCase() === arg.toLowerCase()));
  if (!dir && hit) dir = hit.path;
  if (!dir) fail(`no game "${arg}" (a folder, an installed appid or name)`);
  appid = appid || hit?.appid || null;
  const id = appid || path.basename(dir).replace(/[^\w.-]+/g, "_");
  const { findUnityDataDir } = await imp("src/detect/engine.mjs");
  const dataDir = findUnityDataDir(dir);
  const info = dataDir ? parseAppInfo(readSoft(path.join(dataDir, "app.info"))) : null;
  const ud = info ? unityUserData(info, os.homedir()) : { reg: null, appdata: null };
  const pick = (v, d) => (v === "none" ? null : v || d);
  return { dir, appid, id, name: hit?.name || path.basename(dir), state: path.join(STATE, id), dataDir, user: { reg: pick(o.reg, ud.reg), appdata: pick(o.appdata, ud.appdata) } };
}

function remotecache(appid) {
  if (!appid) return [];
  const out = [];
  const steam = spawnSync("reg", ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], { encoding: "utf8" }).stdout?.match(/SteamPath\s+REG_SZ\s+(.+)/i)?.[1]?.trim();
  const ud = steam && path.join(steam, "userdata");
  for (const u of (ud && fs.existsSync(ud) ? fs.readdirSync(ud) : [])) {
    const f = path.join(ud, u, String(appid), "remotecache.vdf"), b = readSoft(f, null);
    if (b) out.push({ file: f, sha1: crypto.createHash("sha1").update(b).digest("hex") });
  }
  return out;
}

const regExport = (key, file) => spawnSync("reg", ["export", key, file, "/y"], { encoding: "utf8" }).status === 0;
const sameFile = (a, b) => { const x = readSoft(a, null), y = readSoft(b, null); return !!x && !!y && x.equals(y); };
const meta = (g) => { const m = readSoft(path.join(g.state, "baseline.json")); return m ? JSON.parse(m) : null; };

async function baseline(o) {
  const g = await game(o);
  if (meta(g) && !o.force) fail(`a baseline exists (${g.state}) — --force replaces it (only when the game is known clean)`);
  const ours = [".locaforge", "BepInEx", "MelonLoader"].filter((d) => fs.existsSync(path.join(g.dir, d)));
  if (ours.length && !o["existing-ok"]) fail(`the game already has ${ours.join(", ")} — the user's own setup or an install of ours; --existing-ok to baseline it as it is`);
  fs.mkdirSync(g.state, { recursive: true });
  const t = Date.now(), list = sha1List(g.dir);
  fs.writeFileSync(path.join(g.state, "game.sha1.txt"), list.lines.join("\n") + "\n");
  const m = { game: g.name, dir: g.dir, appid: g.appid, at: new Date().toISOString(), files: list.files, bytes: list.bytes, existing: ours };
  if (g.user.reg) m.reg = { key: g.user.reg, absent: !regExport(g.user.reg, path.join(g.state, "reg.reg")) };
  if (g.user.appdata) {
    const live = g.user.appdata, copy = path.join(g.state, "appdata");
    fs.rmSync(copy, { recursive: true, force: true });
    m.appdata = { dir: live, absent: !fs.existsSync(live) };
    if (!m.appdata.absent) fs.cpSync(live, copy, { recursive: true });
    fs.writeFileSync(path.join(g.state, "appdata.sha1.txt"), sha1List(live).lines.join("\n") + "\n");
  }
  m.remotecache = remotecache(g.appid);
  fs.writeFileSync(path.join(g.state, "baseline.json"), JSON.stringify(m, null, 1));
  say(`baseline ${g.name} (${g.appid || "no appid"}) → ${g.state}`);
  say(`  game folder: ${list.files} files, ${(list.bytes / 1e9).toFixed(2)} GB (${((Date.now() - t) / 1000).toFixed(0)} s)${ours.length ? ` — already has ${ours.join(", ")}` : ""}`);
  say(`  registry: ${m.reg ? `${m.reg.key}${m.reg.absent ? " (absent)" : " exported"}` : "none"}`);
  say(`  LocalLow: ${m.appdata ? `${m.appdata.dir}${m.appdata.absent ? " (absent)" : " copied"}` : "none"}`);
  say(`  Steam remotecache.vdf: ${m.remotecache.length ? m.remotecache.map((r) => r.sha1.slice(0, 12)).join(", ") : "none"}`);
}

async function verify(o) {
  const g = await game(o), m = meta(g);
  if (!m) fail(`no baseline for ${g.name} — run baseline first`);
  let ok = true;
  const show = (label, d, n) => {
    if (d.same) return say(`${label}: IDENTICAL${n ? ` (${n})` : ""}`);
    ok = false; say(`${label}: DIFFERS — ${d.gone.length} baseline lines missing, ${d.added.length} new`);
    for (const [sign, ls] of [["-", d.gone], ["+", d.added]]) {
      if (ls.length > 12) say(`  ${sign} by top folder: ${Object.entries(topCounts(ls)).map(([k, n]) => `${k} ${n}`).join(", ")}`);
      for (const l of [...ls.filter((x) => x.startsWith("F ")), ...ls.filter((x) => !x.startsWith("F "))].slice(0, 12)) say(`  ${sign} ${l}`);
    }
  };
  const base = (f) => (readSoft(path.join(g.state, f)) || "").split("\n").filter(Boolean);
  const now = sha1List(g.dir);
  show("game folder", diffLists(base("game.sha1.txt"), now.lines), `${now.files} files`);
  if (m.reg) {
    const tmp = path.join(g.state, "reg.now.reg");
    const there = regExport(m.reg.key, tmp);
    const same = m.reg.absent ? !there : there && sameFile(tmp, path.join(g.state, "reg.reg"));
    fs.rmSync(tmp, { force: true });
    if (!same) ok = false;
    say(`registry ${m.reg.key}: ${same ? (m.reg.absent ? "absent, as in the baseline" : "IDENTICAL (byte for byte)") : "DIFFERS"}`);
  }
  if (m.appdata) show(`LocalLow ${m.appdata.dir}`, diffLists(base("appdata.sha1.txt"), sha1List(m.appdata.dir).lines));
  const rc = remotecache(m.appid);
  for (const r of rc) { const b = m.remotecache.find((x) => x.file === r.file); say(`Steam remotecache.vdf: ${b?.sha1 === r.sha1 ? "unchanged" : "changed (Steam's own file; not restored)"}`); }
  say(ok ? "IDENTICAL" : "NOT IDENTICAL");
  process.exitCode = ok ? 0 : 1;
}

async function restore(o) {
  const g = await game(o), m = meta(g);
  if (!m) fail(`no baseline for ${g.name}`);
  if (m.reg) {
    spawnSync("reg", ["delete", m.reg.key, "/f"], { encoding: "utf8" });
    if (!m.reg.absent && spawnSync("reg", ["import", path.join(g.state, "reg.reg")], { encoding: "utf8" }).status !== 0) say(`registry: the import FAILED`);
    say(`registry ${m.reg.key}: ${m.reg.absent ? "removed (absent in the baseline)" : "put back"}`);
  }
  if (m.appdata) {
    const live = m.appdata.dir;
    // The saves made during the check are the author's progress: keep them before the baseline replaces them
    // (2026-12-11: Silksong played 20 min, its LocalLow rolled back with no copy — Steam Cloud alone had the new save).
    if (fs.existsSync(live)) {
      const keep = path.join(g.state, `kept-${stamp()}-appdata`);
      fs.cpSync(live, keep, { recursive: true });
      say(`LocalLow as it was before the restore (the saves made during the check) kept in ${keep}`);
    }
    for (let i = 0; i < 10 && fs.existsSync(live); i++) {
      try { fs.rmSync(live, { recursive: true, force: true }); } catch (e) { say(`  LocalLow busy (${e.code}) — again in 3 s`); sleep(3000); }
    }
    if (fs.existsSync(live)) fail(`LocalLow: could not remove ${live} — not restored`);
    if (!m.appdata.absent) fs.cpSync(path.join(g.state, "appdata"), live, { recursive: true });
    say(`LocalLow ${live}: ${m.appdata.absent ? "removed (absent in the baseline)" : "put back"}`);
  }
  say("now: gamecheck verify");
}

async function viewFor(g, o) {
  if (o.view) return JSON.parse(fs.readFileSync(o.view, "utf8"));
  const store = await imp("src/translate/store.mjs");
  const v = g.appid ? store.buildView(g.appid, o.target || "uk") : null;
  if (!v) fail("no view: pass --view <file> (extract-en writes view-en.json) or extract a LocaForge project first");
  return v;
}

async function install(o) {
  const target = o.target || "uk";
  const { isRussian } = await imp("src/translate/russian.mjs");
  if (isRussian(target)) fail("never Russian (src/translate/russian.mjs)");
  const g = await game(o);
  if (!g.dataDir) fail("install: Unity games only (LocaForge's own Unity install); other engines go through the app");
  if (!meta(g) && !o["no-baseline"]) fail("no baseline — run `baseline` first");
  if (!o.runtime && !o["allow-download"]) fail("without --runtime <dir> the install may download BepInEx / XUnity: pass --runtime, or --allow-download with the author's OK");
  const { installUnityRuntime, isOverlayPath } = await imp("src/install/unity.mjs");
  const { pseudoView } = await imp("src/install/pseudo.mjs");
  let view = await viewFor(g, o);
  if (o.pseudo) view = pseudoView(view);
  let locale = null, overlay = true;                 // overlay: XUnity goes in (not with Team Cherry's separate locale)
  if (o["separate-locale"]) {
    const { separateLocaleEligibility, LOCALE_SYSTEMS } = await imp("src/install/locale.mjs");
    const steam = JSON.parse(readSoft(path.join(ROOT, "projects", String(g.appid), "steamlangs.json")) || "{}");
    const proj = JSON.parse(readSoft(path.join(ROOT, "projects", String(g.appid), "game.json")) || "{}");
    const el = separateLocaleEligibility({ dataDir: g.dataDir, view, gameSystem: view.system || proj.system, steamLocales: steam.locales || [], target });
    if (!el.eligible) fail(`separate locale: not eligible — ${el.reason}`);
    locale = { dataDir: g.dataDir, view, groups: el.groups };
    overlay = el.overlay !== false;
    say(`separate locale: eligible — ${el.systems.join("+")}, ${el.lines} lines, ${el.tables} tables${el.il2cpp ? ", IL2CPP" : ""}`);
    if (!overlay) say(`separate locale: no XUnity (${el.systems.map((s) => LOCALE_SYSTEMS[s]?.label || s).join(", ")}) — BepInEx and the plugin only`);
  }
  let seed = null;                                   // the kept unity-libs zip for this game's Unity version
  if (o.runtime) {                                   // the local runtime fits the game, and what its first start will fetch
    const rt = path.resolve(o.runtime), il2 = fs.existsSync(path.join(g.dir, "GameAssembly.dll"));
    const has = (f) => fs.existsSync(path.join(rt, f));
    const missing = runtimeMissing({ has, il2cpp: il2, overlay });
    if (missing) fail(`--runtime ${rt}: ${missing}`);
    const left = fs.readdirSync(rt).filter((n) => !runtimeEntry(n, { dir: fs.statSync(path.join(rt, n)).isDirectory() }));
    if (left.length) say(`runtime: not the runtime, left out: ${left.join(", ")}`);
    if (!overlay && has("BepInEx/plugins/XUnity.AutoTranslator")) say("runtime: its XUnity is left out — this game's separate locale goes without it");
    say(`runtime: ${rt} — BepInEx ${il2 ? "6 (IL2CPP)" : "5"}${overlay ? " + XUnity" : ""}`);
    if (il2) {
      // BepInEx 6 (be.755) fetches https://unity.bepinex.dev/libraries/{VERSION}.zip into BepInEx/unity-libs/ - unless a
      // zip of that file name is already there (its UnityBaseLibrariesSource description: "it will be used instead of
      // downloading a new copy"). remove keeps it in _runtime/unity-libs/; it goes back in here, by the Unity version.
      const { unityClaim } = await imp("src/detect/engine.mjs");
      const version = unityClaim(g.dir)?.unity?.version || null, zip = unityLibsZip(version);
      let libs = [];
      try { libs = fs.readdirSync(path.join(rt, "BepInEx", "unity-libs")).filter((f) => /\.zip$/i.test(f)); } catch { /* none */ }
      const kept = zip ? path.join(STATE, "_runtime", "unity-libs", zip) : null;
      if (zip && libs.some((f) => f.toLowerCase() === zip.toLowerCase())) say(`runtime: unity-libs ${zip} in the runtime (Unity ${version}) — goes in with the install, out with remove; BepInEx uses it instead of downloading`);
      else if (kept && fs.existsSync(kept)) {
        seed = kept;
        say(`runtime: unity-libs ${zip} seeded from ${path.relative(ROOT, kept)} (Unity ${version}, ${fs.statSync(kept).size} bytes) — goes in with the install (the record), out with remove; BepInEx uses it instead of downloading`);
      } else say(`runtime: no unity-libs ${zip || "<unity version>.zip"} for Unity ${version || "?"} — BepInEx 6 downloads it on the first start (~2-3 MB, unity.bepinex.dev): part of the launch's OK`);
    }
  }
  const lines = view.files.reduce((n, f) => n + f.entries.filter((e) => e.target).length, 0);
  if (o["dry-run"]) return say(`dry run: ${lines} translated lines in the view; would install BepInEx ${overlay ? `+ XUnity (${o["no-overlay"] ? "no lines" : "the view's lines"})` : "(no XUnity)"}${locale ? " + the separate locale's plugin" : ""}${o.pseudo ? " — the pseudo-translation" : ""}; nothing installed, the game untouched`);
  fs.mkdirSync(g.state, { recursive: true });
  const viewFile = o["no-overlay"] || !overlay ? "-" : path.join(g.state, "install-view.json");
  if (viewFile !== "-") fs.writeFileSync(viewFile, JSON.stringify(view));
  let stageRuntime;
  if (o.runtime) {
    const { runPyScript } = await imp("src/server/util.mjs");
    stageRuntime = async (gd, vf, tg, { capture = false, overlay: xu = true, onP } = {}) => {
      const stage = fs.mkdtempSync(path.join(os.tmpdir(), "locaforge-gamecheck-"));
      const rt = path.resolve(o.runtime);                // only the runtime's own files; without the overlay, none of XUnity's
      fs.cpSync(rt, stage, { recursive: true, filter: (src) => runtimeEntry(path.relative(rt, src).split(path.sep).join("/"),
        { dir: fs.statSync(src).isDirectory(), overlay: xu, overlayPath: isOverlayPath }) });
      if (seed) { const to = path.join(stage, "BepInEx", "unity-libs", path.basename(seed)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(seed, to); }
      const result = await runPyScript("install_runtime.py", [gd, vf, tg, "--stage", stage, "--no-download", ...(capture ? ["--capture"] : []), ...(xu ? [] : ["--no-xunity"])], onP);
      result.bepinex = ["BepInEx/core/BepInEx.Unity.IL2CPP.dll", "BepInEx/core/BepInEx.dll", "BepInEx/core/BepInEx.Unity.Mono.dll"].some((f) => fs.existsSync(path.join(stage, f)));
      result.xuat = fs.existsSync(path.join(stage, "BepInEx/plugins/XUnity.AutoTranslator"));
      return { stage, result };
    };
  }
  const t = Date.now();
  const r = await installUnityRuntime(path.dirname(g.dataDir), viewFile, target, { check: true, locale, ...(stageRuntime ? { stageRuntime } : {}) });
  const { readRecord } = await imp("src/install/record.mjs");
  const rec = readRecord(path.dirname(g.dataDir));
  say(`installed into ${g.name} in ${((Date.now() - t) / 1000).toFixed(1)} s: ${r.added} files added, ${r.replaced} replaced; owned ${rec?.owned?.join(", ") || "-"}; overlay ${r.overlay === false ? "none (no XUnity)" : viewFile === "-" ? "no lines" : `${r.translations ?? "?"} lines`}`);
  if (r.separateLocale) say(`separate locale: ${r.separateLocale.lines} lines, ${r.separateLocale.tables} tables${r.separateLocale.il2cpp ? ", IL2CPP" : ""}, read back ${r.separateLocale.readBack?.ok ? "OK" : "FAILED"}`);
  if (seed) {
    const rel = `BepInEx/unity-libs/${path.basename(seed)}`;
    say(`unity-libs: ${rel} ${fs.existsSync(path.join(path.dirname(g.dataDir), rel)) ? "in the game" : "NOT in the game"}, ${rec?.created?.includes(rel) ? "in the record (remove takes it)" : "NOT in the record"}`);
  }
  if (r.errors?.length) say(`errors: ${r.errors.join("; ")}`);
}

async function remove(o) {
  const g = await game(o);
  const { readRecord, removeRecorded } = await imp("src/install/record.mjs");
  const { LOCALE_STATE, LOCALE_CONFIG, LOCALE_LOOK, LOCALE_OVERFLOWS } = await imp("src/install/locale.mjs");
  const gameDir = g.dataDir ? path.dirname(g.dataDir) : g.dir;
  if (!readRecord(gameDir)) fail(`no install record in ${gameDir} — nothing removed`);
  const keep = path.join(g.state, `kept-${stamp()}`);
  fs.mkdirSync(keep, { recursive: true });
  const kept = [];
  // (the look in the game: its settings and the texts that didn't fit in the run - the plugin wrote that list as the game ran)
  for (const f of ["BepInEx/LogOutput.log", "BepInEx/ErrorLog.log", LOCALE_STATE, LOCALE_CONFIG, LOCALE_LOOK, LOCALE_OVERFLOWS, "BepInEx/config/AutoTranslatorConfig.ini", "MelonLoader/Latest.log"]) {
    const p = path.join(gameDir, f);
    if (fs.existsSync(p)) { fs.copyFileSync(p, path.join(keep, path.basename(f))); kept.push(path.basename(f)); }
  }
  // BepInEx 6's download of the Unity base libraries (an IL2CPP game's first start): kept for the next check -
  // logs/gamecheck/_runtime/unity-libs/, which `install` seeds back by the Unity version (BepInEx then uses it)
  const libs = path.join(gameDir, "BepInEx", "unity-libs");
  for (const f of (fs.existsSync(libs) ? fs.readdirSync(libs) : []).filter((x) => /\.zip$/i.test(x))) {
    const to = path.join(STATE, "_runtime", "unity-libs", f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(libs, f), to); kept.push(`unity-libs/${f} (→ ${path.relative(ROOT, to)})`);
  }
  const r = removeRecorded(gameDir);
  say(`kept ${kept.join(", ") || "nothing"} → ${keep}`);
  say(`removed by the record: ${r?.removed ?? 0} entries, ${r?.restored ?? 0} originals put back${r?.kept?.length ? `, ${r.kept.length} foreign files kept` : ""}`);
}

async function extractEn(o) {
  const g = await game(o);
  if (!g.dataDir) fail("extract-en: Unity games only");
  fs.mkdirSync(g.state, { recursive: true });
  const out = path.join(g.state, "extract-en.json");
  const { runPyScript } = await imp("src/server/util.mjs");
  const t = Date.now();
  await runPyScript("extract_unity.py", [g.dataDir, "EN", out, ""], () => {});
  const ex = JSON.parse(fs.readFileSync(out, "utf8"));
  const view = { appid: g.appid, name: g.name, source: ex.source, target: "uk", locales: ex.locales || [], system: ex.system, files: (ex.files || []).map((f) => ({ file: f.file, ...(f.system ? { system: f.system } : {}), entries: f.entries })) };
  fs.writeFileSync(path.join(g.state, "view-en.json"), JSON.stringify(view));
  const by = {};
  for (const f of view.files) by[f.system || "other"] = (by[f.system || "other"] || 0) + f.entries.length;
  say(`extract-en ${g.name}: source ${ex.source}, ${view.files.length} files (${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(", ")}), ${((Date.now() - t) / 1000).toFixed(0)} s`);
  say(`  → ${path.join(g.state, "view-en.json")} (install --view it; the project is untouched)`);
}

function shotTo(file, { pid, gameDir }) {
  const ps = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, "gamecheck-shot.ps1"), "-File", file, ...(pid ? ["-ProcessId", String(pid)] : ["-GameDir", gameDir])];
  return (spawnSync("powershell", ps, { encoding: "utf8" }).stdout || "").trim();
}

async function shot(o) {
  const g = await game(o);
  fs.mkdirSync(g.state, { recursive: true });
  say(shotTo(path.join(g.state, `${o.name || `shot-${stamp()}`}.png`), { gameDir: g.dir }));
}

async function run(o) {
  const g = await game(o);
  if (!g.appid && !o.attach) fail("run: no Steam appid — pass --appid (or --attach to a game the author started)");
  say(o.attach ? "--attach: nothing is launched — watching the game's process once the author starts it."
    : "REMINDER: every launch needs the author's explicit OK for THIS launch (and for whatever its first start downloads).");
  const dir = path.join(g.state, `run-${stamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const events = path.join(dir, "events.txt");
  const emit = (s) => { const l = `[${hms()}] ${s}`; console.log(l); fs.appendFileSync(events, l + "\n"); };
  const filter = new RegExp(o.filter || "LocaForge"), rules = shotRules(o["shot-on"].length ? o["shot-on"] : ["Ukrainian selected@8"]);
  const at = String(o["shot-at"] || "").split(",").filter(Boolean).map(Number);
  const max = Number(o.max || 900) * 1000, hang = Number(o.hang || 20) * 1000, hangStart = Number(o["hang-start"] || 300) * 1000;
  const logFile = path.join(g.dir, o.log || "BepInEx/LogOutput.log");
  const watch = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, "gamecheck-watch.ps1"), "-GameDir", g.dir], { stdio: ["ignore", "pipe", "inherit"] });
  if (o.attach) emit(`waiting for a process under ${g.dir} → ${dir}`);
  else {
    spawn("cmd", ["/c", "start", "", `steam://rungameid/${g.appid}`], { stdio: "ignore", detached: true }).unref();
    emit(`launched steam://rungameid/${g.appid} → ${dir}`);
  }
  // an older run's log is skipped (BepInEx truncates it at the start: a smaller size = the new one, read from 0)
  let pid = null, upAt = null, stuckSince = null, readyAt = null, closing = false, pos = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0, rest = "";
  const t0 = Date.now(), shots = new Set();
  const take = (name) => { const r = shotTo(path.join(dir, `${name}.png`), { pid }); emit(r.startsWith("shot ") && !r.startsWith("shot: ") ? r : `shot ${name}: ${r.replace(/^shot: /, "") || "failed"}`); };
  const timer = setInterval(() => {
    const now = Date.now();
    try {                                                            // the log: Node opens it shared, BepInEx keeps writing
      const size = fs.statSync(logFile).size;
      if (size < pos) pos = 0;
      if (size > pos) {
        const fd = fs.openSync(logFile, "r"), buf = Buffer.alloc(size - pos);
        fs.readSync(fd, buf, 0, buf.length, pos); fs.closeSync(fd); pos = size;
        const lines = (rest + buf.toString("utf8")).split(/\r?\n/); rest = lines.pop();
        for (const l of lines) {
          rules.see(l, now);
          if (wanted(l, filter)) emit(l.slice(0, 400));
          if (readyAt == null && loaderUp(l)) { readyAt = now; emit(`BepInEx's chainloader is up — "not responding" counts from here (--hang ${hang / 1000} s)`); }
        }
      }
    } catch { /* no log yet */ }
    if (!pid) return;
    for (const s of rules.due(now)) take(s);
    for (const s of at) if (!shots.has(s) && now - upAt >= s * 1000) { shots.add(s); take(`at-${s}s`); }
    const hit = closing ? 0 : hangHit({ stuckSince, readyAt, now, hang, hangStart });
    if (hit) { closing = true; emit(`KILL: not responding for ${hit / 1000} s${readyAt == null ? " (before BepInEx's chainloader)" : ""}`); spawnSync("taskkill", ["/PID", String(pid), "/F"]); }
    if (!closing && now - upAt >= max) {
      closing = true; emit(`${max / 1000} s since the start — closing`); take("before-close");
      spawnSync("taskkill", ["/PID", String(pid)]);
      setTimeout(() => spawnSync("taskkill", ["/PID", String(pid), "/F"]), 20000).unref();
    }
  }, 1000);
  for await (const line of createInterface({ input: watch.stdout })) {
    const [kind, a, b] = line.trim().split(/\s+/);
    if (kind === "up") { pid = Number(a); upAt = Date.now(); emit(`process up: ${b} pid ${pid} after ${((upAt - t0) / 1000).toFixed(0)} s`); }
    else if (kind === "tick") {
      if (a === "0" && !stuckSince) { stuckSince = Date.now(); emit("NOT RESPONDING"); }
      if (a === "1" && stuckSince) { emit(`responding again after ${((Date.now() - stuckSince) / 1000).toFixed(0)} s`); stuckSince = null; }
    } else if (kind === "noprocess") emit("no process of the game after 240 s");
    else if (kind === "exited") emit(`the game exited (${((Date.now() - t0) / 1000).toFixed(0)} s in all)`);
    else if (kind === "leftover") emit(`left over: ${a} ${b} — killed`);
    else if (kind === "end") emit("END: no process of the game left");
  }
  clearInterval(timer);
}

const MARKS = { ul: "UnityEngine.Localization.Settings", i2: "I2.Loc", ds: "PixelCrushers.DialogueSystem", yarn: "Yarn.Unity" };
async function scan(o) {
  const { listInstalledGames } = await imp("src/detect/steam.mjs");
  const { findUnityDataDir } = await imp("src/detect/engine.mjs");
  const rows = [];
  for (const g of listInstalledGames()) {
    const r = { appid: g.appid, name: g.name, engine: g.engineLabel || g.engine, runtime: "", metadata: null, systems: [], mods: [], project: null, steamUk: null };
    const dd = g.engine === "Unity" ? findUnityDataDir(g.path) : null;
    if (dd) {
      const meta = path.join(dd, "il2cpp_data", "Metadata", "global-metadata.dat");
      const il2 = fs.existsSync(path.join(g.path, "GameAssembly.dll")) || fs.existsSync(meta);
      r.runtime = il2 ? "IL2CPP" : "Mono";
      const bufs = [];
      if (il2) { const b = readSoft(meta, null); if (b) { r.metadata = metadataVersion(b); bufs.push(b); } }
      else {
        const m = path.join(dd, "Managed");
        for (const f of (fs.existsSync(m) ? fs.readdirSync(m) : []).filter((x) => /^(Assembly-CSharp.*|Unity\.Localization|PixelCrushers.*|I2.*|DialogueSystem.*|Yarn.*)\.dll$/i.test(x))) bufs.push(readSoft(path.join(m, f), null));
      }
      r.systems = Object.entries(MARKS).filter(([, s]) => bufs.some((b) => b && b.indexOf(Buffer.from(s, "latin1")) >= 0)).map(([k]) => k);
    }
    for (const [d, n] of [["BepInEx", "bepinex"], ["MelonLoader", "melon"], [".locaforge", "locaforge"]]) if (fs.existsSync(path.join(g.path, d))) r.mods.push(n);
    const pj = JSON.parse(readSoft(path.join(ROOT, "projects", g.appid, "game.json")) || "null");
    if (pj) r.project = `${pj.source || "?"}${pj.sample ? " (sample)" : ""}`;
    const sl = JSON.parse(readSoft(path.join(ROOT, "projects", g.appid, "steamlangs.json")) || "null");
    if (sl) r.steamUk = !!(sl.ukrainianPresent || (sl.locales || []).some((l) => /^uk/i.test(l)));
    // the language Steam runs the game in (its appmanifest's UserConfig) — what a game that follows Steam starts in
    r.steamLanguage = parseVdf(readSoft(path.join(g.path, "..", "..", `appmanifest_${g.appid}.acf`))).AppState?.UserConfig?.language || null;
    rows.push(r);
  }
  const keep = rows.filter((r) => (!o.engine || r.engine.toLowerCase() === o.engine.toLowerCase()) && (!o.system || r.systems.includes(o.system))
    && (!o.il2cpp || r.runtime === "IL2CPP") && (!o.mono || r.runtime === "Mono"));
  if (o.json) return say(`[\n${keep.map((r) => JSON.stringify(r)).join(",\n")}\n]`);         // valid JSON, a game a line
  for (const r of keep) say([r.appid, r.name.slice(0, 32), r.engine, r.runtime + (r.metadata ? ` v${r.metadata}` : ""), r.systems.join("+") || "-", r.mods.join(",") || "-", r.project ? `project ${r.project}` : "-", [r.steamUk === null ? "" : r.steamUk ? "steam has uk" : "steam no uk", r.steamLanguage ? `runs ${r.steamLanguage}` : ""].filter(Boolean).join(", ")].join(" | "));
  say(`${keep.length} of ${rows.length} installed games`);
}

function members(o) {
  const [, file, re] = o._;
  if (!file || !re) fail(HELP.members);
  const buf = readSoft(file, null);
  if (!buf) fail(`can't read ${file}`);
  const noise = (n) => !o.all && /^(NativeMethodInfoPtr_|NativeFieldInfoPtr_|NativeClassPtr|MethodInfoStoreGeneric_)/.test(n);
  const hits = dotnetMembers(buf, new RegExp(re, o.i ? "i" : ""));
  let n = 0;
  for (const h of hits) {
    if (n++ >= 200) { say(`… ${hits.length - 200} more types (narrow the regex)`); break; }
    const f = h.fields.filter((x) => !noise(x)), m = [...new Set(h.methods.filter((x) => !noise(x)))];
    say(`${h.type}${f.length ? `\n  fields: ${f.join(", ")}` : ""}${m.length ? `\n  methods: ${m.join(", ")}` : ""}`);
  }
  if (!hits.length) say(`no match in ${path.basename(file)} (or not a .NET DLL)`);
}

const COMMANDS = { baseline, verify, restore, install, remove, "extract-en": extractEn, run, shot, scan, members };
const o = args(process.argv.slice(2)), cmd = o._[0];
if (!cmd || !COMMANDS[cmd]) {
  say("gamecheck — checks in a real game (dev-only). Every launch and download only with the author's explicit OK.\n");
  for (const h of Object.values(HELP)) say("  " + h.split("\n")[0]);
  say("\nnode scripts/dev/gamecheck.mjs <command> --help · rules: .claude/skills/game-check/SKILL.md");
} else if (o.help || o.h) say(HELP[cmd]);
else await COMMANDS[cmd](o);
