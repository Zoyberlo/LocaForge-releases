// The `locaforge` command for agents (roadmap G): every step from an installed game to an installed, checked
// translation, through the same routes the window uses (./client.mjs). JSON on stdout, nothing else; a refusal is
// `{ "error": … }` with a non-zero exit code: 1 = failed, 2 = asked wrongly, 3 = a person has to do something first
// (Python, a key, a slot to choose). The rules an agent can't get round are the core's (./lines.mjs), not this file's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../root.mjs";
import { connect, api as makeApi, running } from "./client.mjs";
import { machineLabel, MAX_LINES, MAX_CHARS } from "./lines.mjs";
import { KINDS } from "../qa/checks.mjs";
import { isRussian } from "../translate/russian.mjs";
import { lookNumber, parseOverrideArg, parseOverrideRef, LOOK_LIMITS } from "../install/look.mjs";

export const COMMANDS = ["games", "analyze", "extract", "status", "lines", "apply", "problems", "glossary", "slots",
  "install", "uninstall", "package", "look", "overflows", "fonts", "ownfont", "skill", "mcp", "help"];
const BOOL = new Set(["all", "fresh", "pseudo", "overwrite", "lbk", "separate-locale", "help", "no-repeats", "copy-technical", "no-fonts"]);
// the flags that take a value: any other is refused — a misspelled one (--limt 5) took the next word silently (inventory 31)
const VALUE = new Set(["after", "agent", "appid", "authors", "block", "chars", "dir", "gender", "group", "kind", "limit", "locale", "name",
  "note", "notes", "out", "for", "file", "off", "slot", "state", "term", "translation", "type", "variant", "version", "set", "fit", "min", "weight", "override", "remove",
  "font", "text"]);
// the flags that may be given more than once: each value kept, in order (`look --override a=0.8 --override b=0.9`)
const MANY = new Set(["set", "override", "remove", "font", "variant"]);
export const SKILL_DIR = path.join(ROOT, "skill", "locaforge");

const HELP = `locaforge <command> [game] [options]      (game = its Steam appid, its name, or its folder with --appid <id>)

  games [text]                 the installed games LocaForge can read (engine, project progress)
  analyze <game>               engine, localization system, languages, what is possible
  extract <game> [--fresh]     read the game's text into a project (--fresh = read it again after a game update)
  status <game>                progress by block, what the checks find, installed or not, a newer game build
  lines <game> [--block ui|dialogue|items|quests|tutorial|names|other] [--group <name>]
        [--state empty|machine|stale|todo|all] [--limit 40] [--chars 12000] [--after <id>] [--no-repeats] [--out <file>]
                               the next batch of lines to translate, with their context and the glossary's terms
                               (--no-repeats: every line on its own, also a repeat of a longer text)
  apply <game> <file|->  [--agent <name>] [--overwrite] [--no-repeats] [--copy-technical [--group <name>]]
                               your translations: a JSON array of { "id", "text", "question"? }
                               ({ "id", "blank": true } = left blank on purpose: a piece with no Ukrainian word)
                               --no-repeats: fill no other line; --copy-technical: the empty lines with no letters
                               ("...", "-", "{0}") saved as they are (the file may then be left out)
  problems <game> [--kind <kind>] [--limit 50]
                               what the checks find, as lines to fix
  glossary <game> [add --term <t> [--translation <t>] [--type character|term|place] [--gender male|female|neuter] [--note <t>]]
                  [remove --term <t>]
  slots <game>                 where a translation can go in this game (+ whether it can have the separate locale)
  install <game> [--slot <code>] [--pseudo] [--separate-locale] [--font <path>]... [--no-fonts]
                               put the translation into the game (read back after writing); the game fonts replaced
                               are the ones the fonts scan chose (see fonts), or the --font ones, or none (--no-fonts)
  uninstall <game>             take it out again
  package <game> --out <folder> [--slot <code>] [--version 1.0] [--authors <t>] [--notes <t>] [--lbk] [--separate-locale]
          [--font <path>]... [--no-fonts]
                               (--separate-locale: a Unity game's own menu gets «Українська» through LocaForge's plugin)
  look <game> [--set scale=0.9] [--fit on|off] [--min 0.6] [--weight 0.2] [--override "<group>|<key>=0.8"]
              [--override "<path>=0.8,wrap"] [--remove "<group>|<key>"|"<path>"]
                               the look in the game (the separate locale's texts): the sizes, the fit, the letters' weight
                               (-0.5..0.5, 0 = the game's own), one text's own size —
                               shown, or changed (an installed game takes the change at once, even while it runs)
  overflows <game>             the texts that didn't fit in the game's last run, each with the override that would fix it
  fonts <game> [--fresh] [--text <t>]
                               the game's own fonts: which Ukrainian letters each lacks, which characters of the
                               translation (or of --text) it can't draw and in how many lines, which ones an install
                               replaces (replaceable: Unreal); inline = fonts inside the game's packages, which no
                               install replaces — --fresh = read the game's fonts again
  ownfont <game> [--for <game font> --file <your .ttf|.otf>] [--off <game font>]
                               the person's own font file in the place of a game font (Unreal): every install and package
                               takes it until --off; a game font is named by its path (see fonts) or its file's name
  skill install [--agent claude|codex|gemini] [--dir <skills folder>]  ·  skill path
  mcp                          the same commands as an MCP server on stdin / stdout (a chat app starts it)
  mcp config                   how to add that server to Claude Desktop, Claude Code, Cursor or VS Code

  --locale <code>  the target language (default uk)
`;

export class CliError extends Error {
  constructor(message, code = 1, extra = {}) { super(message); this.code = code; this.extra = extra; }
}
const usage = (m, extra) => new CliError(m, 2, extra);
const human = (m, extra) => new CliError(m, 3, extra);

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") args.help = true;
    else if (a.startsWith("--")) {
      // --name=value too: "--locale=ru" was a flag named "locale=ru" that swallowed the next word, and the request went on
      // as Ukrainian (inventory 31)
      const eq = a.indexOf("="), name = eq > 2 ? a.slice(2, eq) : a.slice(2);
      if (!BOOL.has(name) && !VALUE.has(name)) throw usage(`--${name} is not a flag of this command`, { flags: [...VALUE, ...BOOL].map((f) => "--" + f) });
      if (BOOL.has(name)) args[name] = eq > 2 ? !/^(false|0|no)$/i.test(a.slice(eq + 1)) : true;
      else {
        let v;
        if (eq > 2) v = a.slice(eq + 1);
        else {
          // the next word a flag of the command is no value: "--limit --no-repeats" lost the second flag (inventory 39)
          const next = argv[i + 1], nextName = typeof next === "string" && next.startsWith("--") ? next.slice(2).split("=")[0] : null;
          if (i + 1 >= argv.length || (nextName && (BOOL.has(nextName) || VALUE.has(nextName)))) throw usage(`--${name} needs a value`);
          v = argv[++i];
        }
        if (MANY.has(name)) (args[name] ||= []).push(v); else args[name] = v;
      }
    } else args._.push(a);
  }
  return args;
}

const q = encodeURIComponent;
// a character's gender: words for an agent (as a batch gives them), letters in the glossary's file
const GENDER_OUT = { m: "male", f: "female", n: "neuter" }, GENDER_IN = { m: "m", f: "f", n: "n", male: "m", female: "f", neuter: "n" };
const GLOSS_TYPES = ["character", "term", "place"];
/** A count flag (--limit, --chars): a whole number from 1 up to `max`, else asked wrongly — "abc" became 40 quietly. */
function count(v, flag, max) {
  if (v == null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw usage(`${flag} is a whole number from 1 to ${max}`);
  return n;
}
const low = (s) => String(s ?? "").toLowerCase();
const samePath = (a, b) => (process.platform === "win32" ? low(path.resolve(a)) === low(path.resolve(b)) : path.resolve(a) === path.resolve(b));
const brief = (g) => ({ appid: String(g.appid), name: g.name });

/** A game by its appid, its name (whole, else a part of it — one match only) or its folder. */
async function findGame(api, ref, args) {
  if (!ref) throw usage("which game? give its appid, its name, or its folder with --appid");
  const games = await api.get("/api/games");
  let dir = false; try { dir = fs.statSync(ref).isDirectory(); } catch { /* not a folder */ }
  let folderNote = null;
  if (dir) {
    const g = games.find((x) => x.path && samePath(x.path, ref));
    if (g) return g;
    if (args.appid) return { appid: String(args.appid), name: args.name || path.basename(path.resolve(ref)), path: path.resolve(ref) };
    // a folder here that only shares the game's name (run from where "Haste" is a folder of notes): the name still
    // finds the game — the folder's refusal only when nothing else does (inventory 3, 2026-12-04)
    folderNote = "this folder is not one of the games LocaForge lists: add --appid <an id for its project>";
  }
  const pick = (list) => {
    let hit = list.filter((x) => String(x.appid) === String(ref));
    if (!hit.length) hit = list.filter((x) => low(x.name) === low(ref));
    if (!hit.length) hit = list.filter((x) => low(x.name).includes(low(ref)));
    return hit;
  };
  let hit = pick(games);
  if (!hit.length) hit = pick(await api.get(`/api/projects?target=${q(args.locale || "uk")}`)).map((p) => ({ appid: p.appid, name: p.name, path: null }));
  if (hit.length === 1) return hit[0];
  if (hit.length > 1) throw usage(`several games match "${ref}"`, { games: hit.slice(0, 10).map(brief) });
  if (folderNote) throw usage(folderNote);
  throw new CliError(`no game "${ref}" — see: locaforge games`);
}
const needPath = (g) => { if (!g.path) throw new CliError(`"${g.name}" has a project, but the game isn't installed here`); return g; };
const analysisOf = (api, g) => api.get(`/api/analyze?path=${q(needPath(g).path)}&appid=${q(g.appid)}`);

/** Where a translation can go — the same reading of the analysis as the window's (gui/src/lib/gameActions.js): a described
 *  game's new language where it can take one (the default: it replaces none — `newLanguage`) and its own slots, a Godot game's locales that can be overridden, Unreal's new "uk" culture or an existing one — the
 *  detected cultures and the project's (an encrypted game's detection reads none; its extraction with the key does —
 *  DEF-57). */
async function slotChoices(api, a, g) {
  const ok = (list) => (list || []).filter((c) => !isRussian(c));
  if (a.described?.slots) {
    const slots = a.described.slots.filter((c) => !isRussian(c, a.described.languages?.[c])), added = a.described.newLanguage?.code;
    return slots.includes(added) ? { needed: false, default: added, newLanguage: added, slots } : { needed: true, slots };
  }
  if (a.godot) return { needed: true, slots: ok((await api.get(`/api/godot-slots?godot=${q(JSON.stringify(a.godot))}`)).slots) };
  if (a.unreal) {
    const project = g?.appid ? await api.get(`/api/progress?appid=${q(g.appid)}&target=uk`).then((p) => p?.locales || [], () => []) : [];
    return { needed: false, default: "uk", slots: ["uk", ...ok([...new Set([...(a.localization?.locales || []), ...project])]).filter((c) => c !== "uk")] };
  }
  return { needed: false, slots: [] };
}
const installed = async (api, g, a) => {
  const s = await api.get(`/api/install-status?appid=${q(g.appid)}&engine=${q(a.engine?.name || "")}&root=${q(a.root || g.path)}`
    + `&data=${q(a.unity?.dataDir || "")}&paks=${q(a.unreal?.paksDir || "")}`);
  return { installed: !!s.installed, ...(s.info ? { info: s.info } : {}) };
};
// the separate locale (roadmap U3, Unity): `--separate-locale` on the command line, `separateLocale` from an MCP tool
const wantsSeparate = (args) => !!(args["separate-locale"] || args.separateLocale);
// the game fonts an install / package replaces: --font <path>… (as the fonts scan lists them), none with --no-fonts, else
// the scan's own choice (its `defaults`, as the Install tab ticks them) — undefined when there is no scan: nothing replaced
const noFonts = (args) => !!(args["no-fonts"] || args.noFonts);           // none at all: not the person's own files either
async function fontChoice(api, g, a, args) {
  if (noFonts(args)) return [];
  const want = (Array.isArray(args.font) ? args.font : args.font != null ? [args.font] : []).map(String).filter(Boolean);
  const engine = a?.engine?.name || "";
  let readErr = null;
  const c = await api.get(`/api/fonts?appid=${q(g.appid)}&engine=${q(engine)}`).catch((e) => { readErr = e; return null; });
  if (want.length) {
    if (readErr) throw new CliError(`the game's fonts could not be read: ${readErr.message}`);   // not "not replaced" (inventory 39)
    if (!c?.supported || c.fonts?.replace === false) throw usage("this game's fonts are not replaced by LocaForge (only listed): drop --font");
    const rows = c.fonts?.rows || [];
    if (!rows.length) throw human("the game's fonts were not read yet: run locaforge fonts <game> first");
    const byPath = new Map(rows.map((r) => [r.path.toLowerCase(), r.path]));
    const bad = want.filter((p) => !byPath.has(p.toLowerCase()));
    if (bad.length) throw usage(`not a font of this game: ${bad.join(", ")}`, { fonts: rows.map((r) => r.path) });
    return want.map((p) => byPath.get(p.toLowerCase()));
  }
  return c?.supported && c.fonts?.replace !== false && c.fonts?.defaults?.length ? c.fonts.defaults : undefined;
}
// the fonts scan: the cached one when it is of the build installed now (as the Install tab), else a new one (a job)
async function fontsScan(api, g, a, args) {
  const engine = a?.engine?.name || "";
  const c = await api.get(`/api/fonts?appid=${q(g.appid)}&engine=${q(engine)}`);
  if (!c.supported) return { supported: false };
  const p = await api.get(`/api/progress?appid=${q(g.appid)}&target=${q(args.locale)}`).catch(() => null);
  const build = p?.buildid || null;
  if (c.fonts && !c.fonts.old && !args.fresh && (c.fonts.buildid || null) === build) return { fonts: c.fonts };
  const progress = `/api/fonts-progress?appid=${q(g.appid)}`;
  let job;
  if (await joinable(api, progress, args)) job = await api.job(progress, wait(args));
  else {
    const r = await api.post("/api/fonts-scan", { appid: g.appid, analysis: a });
    if (r.supported === false) return { supported: false };
    job = await api.job(progress, wait(args));
  }
  const res = job.result || {};
  if (res.needPython) throw human("Unity games need Python: open LocaForge once and accept its Python install", { needPython: true });
  if (res.needKey) throw human("the game's archives are encrypted: extract the game first (locaforge extract)", { needKey: true });
  if (res.error || job.error) throw new CliError(`the fonts scan failed: ${res.error || job.error}`);
  return { fonts: res, fresh: true };
}
/** Can the game's own menu get the language through LocaForge's plugin? → { separateLocale: {eligible, reason?, …,
 *  package: {eligible, reason?}} } for an installer that knows (Unity), else nothing. `eligible` = an install here;
 *  `package` = a player package, which brings its own BepInEx 5, so this PC's other-mod BepInEx 6 doesn't count — asked
 *  (`forPackage`) only when the install's answer is no: it can only lift a refusal (DEF-13, as the Install tab asks). */
async function separateLocale(api, g, a, locale) {
  const ask = (forPackage) => api.post("/api/separate-locale", { appid: g.appid, analysis: a, target: locale, ...(forPackage ? { forPackage: true } : {}) }).catch(() => null);
  const r = await ask(false);
  if (!r?.supported) return {};
  const { supported: _s, ...el } = r;
  const p = el.eligible ? el : await ask(true);
  el.package = p?.eligible ? { eligible: true } : { eligible: false, ...(p?.reason ? { reason: p.reason } : {}) };
  return { separateLocale: el };
}
async function summary(api, g, locale) {
  const p = await api.get(`/api/progress?appid=${q(g.appid)}&target=${q(locale)}`);
  if (!p.total || p.sample) return { ...brief(g), extracted: false };
  const b = await api.get(`/api/blocks?appid=${q(g.appid)}&locale=${q(locale)}`).catch(() => ({ progress: [] }));
  return { ...brief(g), extracted: true, source: p.source, target: locale, lines: p.total, translated: p.translated, percent: p.percent,
    machine: p.machine || 0, ...(p.skipped ? { skipped: p.skipped } : {}), blocks: b.progress || [], ...(p.diff ? { lastChange: p.diff } : {}),
    // the order `lines` gives (DEF-266): the game's, or key order for the groups the game stores scrambled — neighbours are context
    ...(p.order?.byKey ? { order: { byKey: p.order.byKey, groups: p.order.groups, series: p.order.series, out: p.order.out } } : {}) };
}
// how long a job is waited for and who hears its progress — the MCP server's (./mcp.mjs); the command waits to the end
const wait = (args) => ({ waitMs: args.waitMs, onProgress: args.onProgress, signal: args.signal });
/** A job of this game that is under way — or, with `resume` (the MCP server asking again after "still running"), one
 *  that ended meanwhile — is joined instead of starting another. */
const joinable = async (api, p, args) => { const s = await api.get(p); return running(s) || (!!args.resume && s.done != null); };

/** Start reading a game's text (or reading it again after an update) and wait for it → the re-extraction's diff or null. */
async function startExtract(api, g, args, before) {
  const a = await analysisOf(api, g);
  const body = { appid: g.appid, name: g.name, target: args.locale, analysis: a };
  const start = () => api.post(args.fresh && before.extracted ? "/api/refresh" : "/api/project", body);
  let r = await start();
  if (r.needKey) {                                              // an encrypted Unreal game: the exe scan, never a launch
    const k = await api.post("/api/find-aes-key", { appid: g.appid, gameDir: g.path, staticOnly: true }).catch(() => null);
    if (k?.key) r = await start();
    if (r.needKey) throw human("the game's archives are encrypted and the key isn't in its exe: open LocaForge → the game → Text, it finds the key in the running game", { needKey: true });
  }
  if (r.needPython) throw human("Unity games need Python: open LocaForge once and accept its Python install (one click, about 60 MB)", { needPython: true });
  // a newer Unity IL2CPP game wants Cpp2IL (a download only the user accepts, in the window): read it without — the
  // text tables still come out, only the script classes' layouts are missing
  if (r.needCpp2il) r = await api.post(args.fresh && before.extracted ? "/api/refresh" : "/api/project", { ...body, noCpp2il: true });
  if (!(r.extracting || r.refreshing)) return null;
  return (await api.job(`/api/extract-progress?appid=${q(g.appid)}`, wait(args))).result?.diff || null;
}

/** The look's flags → the change for /api/look, or null when none was given. A number: 0.9 or 90%. */
function lookChange(args) {
  const many = (v) => [].concat(v ?? []);
  const number = (v, flag, range) => {
    const n = lookNumber(v, [-Infinity, Infinity], null);
    if (n == null) throw usage(`${flag} is a number: 0.9 or 90%`);
    if (n < range[0] || n > range[1]) throw usage(`${flag} is between ${range[0]} and ${range[1]}`);
    return n;
  };
  const onOff = (v, flag) => {
    if (/^(on|true|1|yes)$/i.test(String(v))) return true;
    if (/^(off|false|0|no)$/i.test(String(v))) return false;
    throw usage(`${flag} is on or off`);
  };
  const c = {};
  for (const kv of many(args.set)) {
    const m = /^\s*(scale|fit|min|weight)\s*=\s*(.+?)\s*$/i.exec(String(kv));
    if (!m) throw usage("--set takes scale=<number>, fit=on|off, min=<number> or weight=<number>");
    const k = m[1].toLowerCase();
    if (k === "fit") c.fit = onOff(m[2], "--set fit"); else c[k] = number(m[2], `--set ${k}`, LOOK_LIMITS[k]);
  }
  if (args.scale != null) c.scale = number(args.scale, "--scale", LOOK_LIMITS.scale);      // the MCP tool's
  if (args.fit != null) c.fit = typeof args.fit === "boolean" ? args.fit : onOff(args.fit, "--fit");
  if (args.min != null) c.min = number(args.min, "--min", LOOK_LIMITS.min);
  if (args.weight != null) c.weight = number(args.weight, "--weight", LOOK_LIMITS.weight);
  const add = many(args.override).map((x) => {
    const o = typeof x === "string" ? parseOverrideArg(x) : null;
    // a scale out of the range is refused, not clamped (as --set's): the agent learns the range
    const raw = o ? lookNumber(String(x).slice(String(x).lastIndexOf("=") + 1).split(",")[0], [-Infinity, Infinity], null) : null;
    if (!o || raw < LOOK_LIMITS.override[0] || raw > LOOK_LIMITS.override[1]) throw usage(`--override "${x}": "<group>|<key>=0.8" or "<path>=0.8" (a scale between ${LOOK_LIMITS.override[0]} and ${LOOK_LIMITS.override[1]}; ",wrap" / ",nowrap" after it)`);
    return o;
  });
  const remove = many(args.remove).map((x) => {
    const o = typeof x === "string" ? parseOverrideRef(x) : null;
    if (!o) throw usage(`--remove "${x}": "<group>|<key>" or "<path>"`);
    return o;
  });
  if (add.length) c.add = add;
  if (remove.length) c.remove = remove;
  return Object.keys(c).length ? c : null;
}
/** The game's analysis when it is installed here (the look's change reaches it at once), else null. */
const analysisIfHere = (api, g) => (g.path ? analysisOf(api, g).catch(() => null) : Promise.resolve(null));

const readJsonArg = (file) => {
  let buf;
  try { buf = fs.readFileSync(file === "-" ? 0 : file); }
  catch (e) { throw usage(`${file}: ${e.code === "ENOENT" ? "no such file" : e.code === "EISDIR" ? "a folder, not a file" : e.message}`); }
  // UTF-16 with its BOM — what Windows PowerShell 5.1's `>` and Out-File write (inventory 39) — and UTF-8 with or without one
  const text = buf[0] === 0xFF && buf[1] === 0xFE ? buf.subarray(2).toString("utf16le")
    : buf[0] === 0xFE && buf[1] === 0xFF ? Buffer.from(buf.subarray(2)).swap16().toString("utf16le") : buf.toString("utf8").replace(/^\uFEFF/, "");
  try { return JSON.parse(text); } catch (e) { throw usage(`${file === "-" ? "the input" : file} is not JSON: ${e.message}`); }
};

const commands = {
  async games(api, args) {
    const want = low(args._[1]);
    const [games, projects] = await Promise.all([api.get("/api/games"), api.get(`/api/projects?target=${q(args.locale)}`)]);
    const byId = new Map(projects.map((p) => [String(p.appid), p]));
    return { games: games.filter((g) => !want || low(g.name).includes(want)).map((g) => {
      const p = byId.get(String(g.appid));
      return { appid: String(g.appid), name: g.name, engine: g.engineLabel || g.engine || null,
        ...(p ? { lines: p.total, translated: p.translated } : {}) };
    }) };
  },
  async analyze(api, args) {
    const g = await findGame(api, args._[1], args), a = await analysisOf(api, g);
    return { ...brief(g), path: g.path, ...a, slots: await slotChoices(api, a, g) };
  },
  async extract(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale;
    const progress = `/api/extract-progress?appid=${q(g.appid)}`;
    let diff;
    if (await joinable(api, progress, args)) diff = (await api.job(progress, wait(args))).result?.diff || null;
    else {
      const before = await summary(api, g, locale);
      if (before.extracted && !args.fresh) return { ...before, already: true };
      diff = await startExtract(api, g, args, before);
    }
    const after = await summary(api, g, locale);
    if (!after.extracted) throw new CliError("no text was found offline in this game (it may only appear while the game runs)", 1, brief(g));
    return { ...after, ...(diff ? { diff } : {}) };
  },
  async status(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale;
    const s = await summary(api, g, locale);
    if (!s.extracted) return s;
    const qa = await api.get(`/api/qa/summary?appid=${q(g.appid)}&locale=${q(locale)}`);
    const out = { ...s, problems: { errorLines: qa.errorLines, warnLines: qa.warnLines, counts: qa.counts } };
    if (g.path) {
      const a = await analysisOf(api, g);
      Object.assign(out, await installed(api, g, a), a.update ? { gameUpdated: a.update } : {});
    }
    return out;
  },
  async lines(api, args) {
    const g = await findGame(api, args._[1], args);
    const r = await api.post("/api/agent/lines", { appid: g.appid, locale: args.locale, block: args.block, group: args.group,
      state: args.state, limit: count(args.limit, "--limit", MAX_LINES), chars: count(args.chars, "--chars", MAX_CHARS), after: args.after, ...(args["no-repeats"] || args.repeats === false ? { repeats: false } : {}) });
    if (!args.out) return r;
    fs.writeFileSync(args.out, show(r) + "\n", "utf8");
    return { written: path.resolve(args.out), lines: r.lines.length, left: r.left, total: r.total };
  },
  async apply(api, args) {
    const g = await findGame(api, args._[1], args);
    const copyTechnical = !!(args["copy-technical"] || args.copyTechnical);
    if (!args.items && !args._[2] && !copyTechnical) throw usage("apply <game> <file|->: a JSON array of { id, text }");
    const j = args.items ?? (args._[2] ? readJsonArg(args._[2]) : []);   // the MCP server passes them as they came
    const items = Array.isArray(j) ? j : j?.items || j?.lines;
    if (!Array.isArray(items)) throw usage("expected a JSON array of { id, text } (or { \"items\": [...] })");
    return api.post("/api/agent/apply", { appid: g.appid, locale: args.locale, agent: args.agent, overwrite: !!args.overwrite, items,
      ...(args["no-repeats"] || args.repeats === false ? { repeats: false } : {}), ...(copyTechnical ? { copyTechnical: true, group: args.group } : {}) });
  },
  async problems(api, args) {
    // an unknown kind answered "no lines" beside non-zero counts (inventory 39)
    if (args.kind != null && !KINDS.includes(args.kind)) throw usage(`--kind is one of: ${KINDS.join(", ")}`);
    const limit = count(args.limit, "--limit", 100000);
    const g = await findGame(api, args._[1], args);
    return api.get(`/api/agent/problems?appid=${q(g.appid)}&locale=${q(args.locale)}${args.kind ? `&kind=${q(args.kind)}` : ""}${limit ? `&limit=${limit}` : ""}`);
  },
  async glossary(api, args) {
    const g = await findGame(api, args._[1], args), op = args._[2];
    // a term's flags without add: the list came back, exit 0, and the agent took the term for saved (inventory 39)
    if (!op && ["term", "translation", "type", "gender", "note", "variant"].some((k) => args[k] != null)) throw usage("glossary <game> add|remove --term <text> …");
    if (args.type != null && !GLOSS_TYPES.includes(args.type)) throw usage(`--type is ${GLOSS_TYPES.join(", ")}`);
    const { terms } = await api.get(`/api/glossary?appid=${q(g.appid)}`);
    if (!op) return { ...brief(g), terms: terms.map(({ gender, ...t }) => ({ ...t, ...(GENDER_OUT[gender] ? { gender: GENDER_OUT[gender] } : {}) })) };
    if (!["add", "remove"].includes(op) || !args.term) throw usage("glossary <game> add|remove --term <text> …");
    // one term: the exact spelling, else the first that differs only by case; other case variants stay (DEF-173)
    const exact = terms.findIndex((t) => t.term === args.term), at = exact >= 0 ? exact : terms.findIndex((t) => low(t.term) === low(args.term));
    const rest = terms.filter((_, i) => i !== at);
    if (op === "add") {
      const gender = Object.hasOwn(GENDER_IN, low(args.gender)) ? GENDER_IN[low(args.gender)] : null;   // "constructor" was one
      if (args.gender && !gender) throw usage("--gender is male, female or neuter");
      // a term that is there already changes only in what was given: its gender, type, translation and note stay (DEF-23)
      const str = (v) => (typeof v === "string" ? v : null);
      const entry = { ...(at >= 0 ? terms[at] : { type: "term", gender: "?", translation: "", note: "" }), term: String(args.term),
        ...(str(args.type) ? { type: args.type } : {}), ...(gender ? { gender } : {}),
        ...(str(args.translation) != null ? { translation: args.translation } : {}), ...(str(args.note) != null ? { note: args.note } : {}),
        // roadmap B12: other translations for the person to choose from (the Glossary tab's buttons); given = all of them
        ...(args.variant != null ? { variants: [].concat(args.variant).map(String) } : {}) };
      if (entry.variants && entry.variants.filter((v) => v.trim() && v !== entry.translation).length > 3) throw usage("--variant: at most 3");
      rest.splice(at >= 0 ? at : rest.length, 0, entry);                  // in its place (the terms before it are all kept)
    } else if (at < 0) throw new CliError(`no term "${args.term}" in the glossary`);
    await api.post("/api/glossary-save", { appid: g.appid, terms: rest });
    return { ...brief(g), terms: rest.length, [op === "add" ? "added" : "removed"]: args.term };
  },
  async slots(api, args) {
    const g = await findGame(api, args._[1], args), a = await analysisOf(api, g);
    return { ...brief(g), ...(await slotChoices(api, a, g)), ...(await separateLocale(api, g, a, args.locale)) };
  },
  async install(api, args) {
    const g = await findGame(api, args._[1], args), a = await analysisOf(api, g), locale = args.locale, sep = wantsSeparate(args);
    const s = await slotChoices(api, a, g), slot = args.slot || s.default, fonts = await fontChoice(api, g, a, args);
    if (s.needed && !slot) throw human("this game takes a translation in place of one of its languages: choose --slot", { slots: s.slots });
    if (slot && s.slots.length && !s.slots.includes(slot)) throw usage(`"${slot}" is not a slot of this game`, { slots: s.slots });
    const progress = `/api/install-progress?appid=${q(g.appid)}`;
    let job;
    if (await joinable(api, progress, args)) job = await api.job(progress, wait(args));
    else {
      const r = await api.post("/api/install-runtime", { appid: g.appid, analysis: a, target: locale, ...(slot ? { slot } : {}), ...(args.pseudo ? { pseudo: true } : {}),
        ...(sep ? { separateLocale: true } : {}), ...(fonts ? { fonts } : {}), ...(noFonts(args) ? { noOwnFonts: true } : {}) });
      if (r.needPython) throw human("Unity games need Python: open LocaForge once and accept its Python install", { needPython: true });
      if (r.needKey) throw human("the game's archives are encrypted: extract the game first (locaforge extract)", { needKey: true });
      job = r.installing ? await api.job(progress, wait(args)) : { result: r };
    }
    return { ...brief(g), ...(slot ? { slot } : {}), ...(args.pseudo ? { pseudo: true } : {}), ...(sep ? { separateLocale: true } : {}), ...(fonts?.length ? { fonts } : {}),
      result: job.result, ...(await installed(api, g, a)) };
  },
  async uninstall(api, args) {
    const g = await findGame(api, args._[1], args), a = await analysisOf(api, g);
    const r = await api.post("/api/uninstall-runtime", { appid: g.appid, analysis: a });
    return { ...brief(g), result: r, ...(await installed(api, g, a)) };
  },
  async package(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale;
    if (!args.out) throw usage("package <game> --out <folder>");
    const outDir = path.resolve(args.out);
    if (!fs.existsSync(outDir)) throw usage(`no such folder: ${outDir}`);
    if (!fs.statSync(outDir).isDirectory()) throw usage(`not a folder: ${outDir}`);
    const a = await analysisOf(api, g), s = await slotChoices(api, a, g), slot = args.slot || s.default, fonts = await fontChoice(api, g, a, args);
    if (s.needed && !slot) throw human("choose the slot the package installs into: --slot", { slots: s.slots });
    const p = await api.get(`/api/progress?appid=${q(g.appid)}&target=${q(locale)}`);
    const machine = machineLabel(p, p.package?.machine);            // never better than the lines are (./lines.mjs)
    const progress = `/api/package-progress?appid=${q(g.appid)}`;
    if (!(await joinable(api, progress, args))) {
      await api.post("/api/package", { appid: g.appid, name: g.name, analysis: a, target: locale, ...(slot ? { slot } : {}), outDir, machine,
        version: args.version || p.package?.version || "1.0", authors: args.authors ?? p.package?.authors ?? "", notes: args.notes ?? p.package?.notes ?? "", lbk: !!args.lbk,
        ...(wantsSeparate(args) ? { separateLocale: true } : {}), ...(fonts ? { fonts } : {}), ...(noFonts(args) ? { noOwnFonts: true } : {}) });
    }
    const job = await api.job(progress, wait(args));
    // a described game's bitmap fonts get their letters in the install only: a package says it lacks them (`warnings`)
    return { ...brief(g), machine, ...(fonts?.length && !a.described ? { fonts } : {}), ...job.result };
  },
  // the look in the game (src/install/look.mjs): shown, or changed — saved in the project and, when the game has
  // LocaForge's install with the separate locale, written into it at once (the plugin reads it again while the game runs)
  async look(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale, change = lookChange(args);
    const a = await analysisIfHere(api, g);
    let r, game;
    if (change) {
      r = await api.post("/api/look", { appid: g.appid, locale, ...change, ...(a ? { analysis: a } : {}) });
      game = r.game;
    } else {
      r = await api.get(`/api/look?appid=${q(g.appid)}&locale=${q(locale)}`);
      if (a) {                                     // would a change reach the game? (nothing written)
        const p = await api.post("/api/install-live", { appid: g.appid, analysis: a, target: locale, look: true, probe: true }).catch(() => null);
        if (p) game = p.supported === false ? { live: false, reason: "not-supported" } : { live: !!p.live, ...(p.reason ? { reason: p.reason } : {}) };
      }
    }
    return { ...brief(g), locale, ...(change ? { changed: true } : {}), look: r.look, ...(r.limits ? { limits: r.limits } : {}), ...(game ? { game } : {}) };
  },
  // the texts that didn't fit in the game's last run, as the installed plugin listed them, with the fix for each
  async overflows(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale, a = await analysisOf(api, g);
    const r = await api.post("/api/look/overflows", { appid: g.appid, analysis: a, target: locale });
    const entries = (r.entries || []).map((e) => ({ ...e,
      ...(e.suggest != null ? { fix: `${e.group != null ? `${e.group}|${e.key}` : e.path}=${e.suggest}` } : {}) }));   // look --override <fix>
    return { ...brief(g), locale, supported: r.supported !== false, ...(r.installed != null ? { installed: r.installed } : {}),
      ...(r.reason ? { reason: r.reason } : {}), run: r.at ?? null, ...(r.incomplete ? { incomplete: true } : {}), texts: entries.length, entries };
  },
  // the game's own fonts (src/fonts/game.mjs — the Fonts tab's data): scanned once per build, then which characters of
  // the translation each can't draw. Read-only: what an install replaces is chosen on install / package (--font)
  async fonts(api, args) {
    const g = await findGame(api, args._[1], args), locale = args.locale, a = await analysisOf(api, g), engine = a?.engine?.name || "";
    const text = args.text != null ? String(args.text).slice(0, 4000) : null;
    const scan = await fontsScan(api, g, a, args);
    if (scan.supported === false) return { ...brief(g), engine, supported: false };
    const r = await api.get(`/api/fonts/letters?appid=${q(g.appid)}&engine=${q(engine)}&locale=${q(locale)}${text != null ? `&text=${q(text)}` : ""}`);
    const defaults = new Set((scan.fonts?.defaults || []).map((p) => p.toLowerCase()));
    const rows = new Map([...(scan.fonts?.rows || []), ...(scan.fonts?.inline || [])].map((x) => [x.path, x]));
    const shown = (f) => {
      const row = rows.get(f.path) || {};
      return { path: f.path, family: f.family, ...(f.style ? { style: f.style } : {}), ...(row.weight ? { weight: row.weight } : {}), verdict: f.verdict,
        ...(row.missingUk?.length ? { missingUk: row.missingUk.join("") } : {}),
        ...(row.apostrophe ? { apostrophe: row.apostrophe.right ? "’" : row.apostrophe.modifier ? "ʼ" : "none" } : {}),
        ...(row.bitmap ? { adds: (row.added || []).join("") } : r.replace && !row.inline ? { replaced: defaults.has(f.path.toLowerCase()) } : {}),
        lacks: f.lacks == null ? null : f.lacks.map((x) => x.ch).join(""),
        ...(f.lacks?.length ? { lacking: f.lacks.slice(0, 12).map((x) => `${x.ch} ${x.lines}`), lines: f.lines } : {}) };
    };
    const fonts = (r.fonts || []).map(shown), inline = (r.inline || []).map(shown), { unread = 0, locked = 0 } = scan.fonts || {};
    return { ...brief(g), engine, locale, replaceable: !!r.replace, scanned: scan.fresh ? "now" : "before",
      checked: text != null ? "text" : "translation", chars: r.chars, ...(text == null ? { translated: r.lines } : {}), fonts,
      // inside the game's own packages (Unreal, DEF-282): shown, never replaced; `unread` packages / `locked` archives weren't checked
      ...(inline.length ? { inline } : {}), ...(unread ? { unread } : {}), ...(locked ? { locked } : {}),
      // the person's own files standing for game fonts (`ownfont`): what the next install / package puts there
      ...(r.own?.length ? { own: (await api.get(`/api/fonts/own?appid=${q(g.appid)}`)).fonts.map((f) => ownRow(f, r.own)) } : {}) };
  },
  // the person's own font file in the place of a game font (src/fonts/own.mjs): shown, put in, taken off
  async ownfont(api, args) {
    const g = await findGame(api, args._[1], args), a = await analysisOf(api, g), engine = a?.engine?.name || "";
    if (args.off != null && (args.for != null || args.file != null)) throw usage("ownfont: --for with --file, or --off — not both");
    if ((args.for == null) !== (args.file == null)) throw usage("ownfont <game> --for <game font> --file <your .ttf or .otf>");
    const list = async (own) => {
      const l = await api.get(`/api/fonts/letters?appid=${q(g.appid)}&engine=${q(engine)}&locale=${q(args.locale)}`).catch(() => null);
      return own.map((f) => ownRow(f, l?.own));
    };
    const now = (await api.get(`/api/fonts/own?appid=${q(g.appid)}`)).fonts;
    if (args.for == null && args.off == null) return { ...brief(g), engine, own: await list(now) };
    const pick = (rows, name) => {                                     // a game font by its path, else its file's name when only one has it
      const n = String(name).toLowerCase(), base = (p) => p.split("/").pop().toLowerCase();
      const hit = rows.filter((r) => r.path.toLowerCase() === n), some = hit.length ? hit : rows.filter((r) => base(r.path) === n || base(r.path).replace(/\.[^.]+$/, "") === n);
      if (some.length !== 1) throw usage(some.length ? `several game fonts are called ${name}: give the path` : `not a font of this game: ${name}`, { fonts: (some.length ? some : rows).map((r) => r.path) });
      return some[0].path;
    };
    if (args.off != null) {
      if (!now.length) throw new CliError("no own font is set in this game");
      const from = pick(now, args.off), r = await api.post("/api/fonts/own", { appid: g.appid, engine, path: from, remove: true });
      return { ...brief(g), off: from, own: await list(r.fonts), next: "install again: the game has the old font until then" };
    }
    const file = path.resolve(String(args.file));
    let bytes;
    try { bytes = fs.readFileSync(file); } catch { throw usage(`no such file: ${file}`); }
    const scan = await fontsScan(api, g, a, args);
    if (scan.supported === false || scan.fonts?.replace === false) throw usage("this game's fonts are not replaced by LocaForge (only listed)");
    const at = pick(scan.fonts?.rows || [], args.for);
    const r = await api.post("/api/fonts/own", { appid: g.appid, engine, path: at, name: path.basename(file), data: bytes.toString("base64") });
    return { ...brief(g), for: at, own: await list(r.fonts), next: "install again: the game has the old font until then" };
  },
  async skill(_api, args) {
    const op = args._[1];
    if (op === "path") return { skill: SKILL_DIR };
    if (op !== "install") throw usage("skill install [--agent claude|codex|gemini] [--dir <skills folder>]  ·  skill path");
    if (!fs.existsSync(path.join(SKILL_DIR, "SKILL.md"))) throw new CliError("the skill's folder is missing from this LocaForge: " + SKILL_DIR);
    const agent = args.agent || "claude";
    if (!["claude", "codex", "gemini"].includes(agent)) throw usage("--agent is claude, codex or gemini");
    const skills = args.dir ? path.resolve(args.dir) : path.join(os.homedir(), agent === "claude" ? ".claude" : ".agents", "skills");
    const to = path.join(skills, "locaforge");
    // Only our own folder is replaced (DEF-29): never one that holds LocaForge's skill (on Windows `--dir A:/Projects`
    // names A:/Projects/LocaForge — the app itself), and never a folder that isn't a LocaForge skill.
    const inside = path.relative(to, SKILL_DIR);
    if (!inside || (!inside.startsWith("..") && !path.isAbsolute(inside))) throw usage(`${to} is LocaForge's own folder: give another --dir`);
    const ours = () => { try { return /^---\r?\nname: locaforge\r?\n/.test(fs.readFileSync(path.join(to, "SKILL.md"), "utf8")); } catch { return false; } };
    if (fs.existsSync(to) && !ours()) {
      throw usage(`${to} is there and isn't a LocaForge skill: give another --dir`);
    }
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(SKILL_DIR, to, { recursive: true });
    fs.writeFileSync(path.join(to, "COMMAND.md"), `# The LocaForge command on this computer\n\nRun it exactly like this (the quotes included):\n\n    ${commandLine()}\n`, "utf8");
    return { installed: to, agent, command: commandLine() };
  },
};
commands.skill.offline = true;

/** How this LocaForge's command is run here: the packaged build's `locaforge-cli.cmd` / `locaforge-cli.sh`, else Node on the entry file. */
export function commandLine() {
  const wrap = path.join(ROOT, process.platform === "win32" ? "locaforge-cli.cmd" : "locaforge-cli.sh");
  if (fs.existsSync(wrap)) return `"${wrap}"`;
  return `node "${path.join(ROOT, "src", "index.mjs")}"`;
}

/** An answer as JSON an agent reads cheaply: a key a line, and a list of objects (lines, games, problems) an object a
 *  line — a batch of 40 lines is 40 rows, not 400. */
export function show(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return JSON.stringify(o);
  const rows = Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => {
    const head = `  ${JSON.stringify(k)}: `;
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object")) return `${head}[\n${v.map((x) => "    " + JSON.stringify(x)).join(",\n")}\n  ]`;
    return head + JSON.stringify(v);
  });
  return `{\n${rows.join(",\n")}\n}`;
}

/** One command with its arguments (`_[0]` = its name) → its answer. `api` is null for a command that needs no core
 *  (`offline`). The locale defaults to Ukrainian, and Russian is refused before anything runs. */
export async function callCommand(api, args) {
  args.locale = args.locale || "uk";
  const fn = commands[args._[0]];
  if (!fn) throw usage(`unknown command "${args._[0]}" — see: locaforge help`);
  if (isRussian(args.locale, args.slot)) throw usage("LocaForge doesn't translate into Russian or install in Russian's place");
  return fn(api, args);
}
/** Does this command need the core (a connection)? */
/** An own font as the command shows it; `letters` = the letters route's `own` (the translation's characters it lacks). */
function ownRow(f, letters) {
  const l = (letters || []).find((x) => x.path === f.path);
  return { for: f.path, file: f.name, family: f.family, ...(f.style ? { style: f.style } : {}), weight: f.weight, ...(f.missingUk.length ? { missingUk: f.missingUk.join("") } : {}),
    lacks: l?.lacks ? l.lacks.map((x) => x.ch).join("") : null, ...(l?.lacks?.length ? { lines: l.lines } : {}) };
}
export const needsCore = (name) => !!commands[name] && !commands[name].offline;

/** A refusal as it is answered → { code: 1 failed · 2 asked wrongly · 3 a person must act first, body: { error, … } }. */
export function refusal(e) {
  const code = e instanceof CliError ? e.code : e.code === "APP_OLD" ? 3 : e.status === 400 ? 2 : 1;
  return { code, body: { error: e.message, ...(e instanceof CliError ? e.extra : {}), ...(e.body && typeof e.body === "object" ? { server: e.body } : {}) } };
}

/** Run one command. → the exit code; the answer (or `{ error }`) goes to `out` as JSON. */
export async function run(argv, { out = (s) => process.stdout.write(s) } = {}) {
  const print = (o) => out(show(o) + "\n");
  let conn = null;
  try {
    const args = parseArgs(argv);
    const cmd = args._[0];
    if (!cmd || cmd === "help" || args.help) { out(HELP); return 0; }
    if (cmd === "mcp") return (await import("./mcp.mjs")).main(args, { out });   // a server: answers until stdin ends
    if (needsCore(cmd) && !isRussian(args.locale || "uk", args.slot)) conn = await connect();
    print(await callCommand(conn ? makeApi(conn) : null, args));
    return 0;
  } catch (e) {
    const r = refusal(e);
    print(r.body);
    return r.code;
  } finally {
    await conn?.close().catch(() => {});
  }
}
