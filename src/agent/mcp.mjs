// The agent entry as an MCP server (roadmap G7): the `locaforge` commands as tools for a chat app (Claude Desktop,
// Cursor, VS Code, Claude Code…) that starts `locaforge mcp` and talks JSON-RPC over stdin / stdout, one message a line.
// Both eras of the protocol: 2026-07-28 (no handshake — `server/discover`, the version in each request's `_meta`) and
// the ones before it (`initialize`). A tool is a command of ./cli.mjs with the same core under it, so the rules an agent
// can't get round stay the core's (./lines.mjs). No SDK: the core has no dependencies, and this is a few hundred lines.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../root.mjs";
import { api as makeApi, findApp, own } from "./client.mjs";
import { jobsRunning } from "../server/util.mjs";
import { callCommand, needsCore, refusal, show, SKILL_DIR } from "./cli.mjs";

export const MODERN = "2026-07-28";
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_KEY = "io.modelcontextprotocol/clientInfo";
const UNSUPPORTED_VERSION = -32022;
// a chat app cuts a tool call after about a minute: a long job is waited for this long, then "call again"
const WAIT_MS = () => Number(process.env.LOCAFORGE_MCP_WAIT_MS) || 45000;
const KIND = { 1: "failed", 2: "asked-wrongly", 3: "person" };

const version = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0"; } catch { return "0"; } };
const SERVER_INFO = { name: "locaforge", title: "LocaForge", version: version() };

// ---- what the model is told: the skill's own files, so the two can't drift apart ----

const PREFACE = `LocaForge's tools are its \`locaforge\` command. In the text below, "locaforge <command> <game> --flag value"
means the tool <command> with the arguments { "game": "<game>", "flag": value } ("glossary <game> add" is the action
"add"); "apply <game> answer.json" means the
tool apply with your translations in its \`items\` argument; "exit code 3" is an answer with "kind": "person" — the
person has to do something first, tell them what it says. Your agent name comes from your app. A long job (extract,
install, package) may answer { "running": true }: call the same tool again with the same arguments, it waits for that
job instead of starting another.`;
const readSkill = (rel) => {
  let t = "";
  try { t = fs.readFileSync(path.join(SKILL_DIR, rel), "utf8"); } catch { /* a missing file is no guide */ }
  // LF whatever the checkout: a CRLF SKILL.md kept its frontmatter and the command's section (DEF-246)
  return (t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t).replace(/\r\n/g, "\n");
};
const asTools = (md) => md.replace(/`references\/([a-z]+)\.md`/g, "the guide tool's topic \"$1\"");
export const TOPICS = ["overview", "workflow", "ukrainian", "engines", "troubleshooting"];

/** The instructions an app gives the model: SKILL.md without its frontmatter and its section on running the command. */
export function instructions() {
  const body = readSkill("SKILL.md").replace(/^---[\s\S]*?\n---\s*\n/, "").replace(/\n## The command\n[\s\S]*?(?=\n## )/, "\n");
  return PREFACE + "\n\n" + asTools(body).trim() + "\n";
}
function guide(topic) {
  if (topic === "overview" || !topic) return instructions();
  if (!TOPICS.includes(topic)) return null;
  return "(The commands here are the tools of the same name — see the topic \"overview\".)\n\n" + asTools(readSkill(path.join("references", topic + ".md")));
}

// ---- the tools ----

const GAME = { type: "string", description: "The game: its Steam appid, its name (or a part of it that matches one game), or its folder (then also appid)" };
const APPID = { type: "string", description: "Only with a folder that is not one of the listed games: an id for its project" };
const LOCALE = { type: "string", description: "The target language, default uk. Never Russian." };
const schema = (props, required = []) => ({ type: "object", properties: { ...props, locale: LOCALE }, ...(required.length ? { required } : {}), additionalProperties: false });
const gameSchema = (props = {}, required = []) => schema({ game: GAME, appid: APPID, ...props }, ["game", ...required]);
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const GAME_FILES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const AGAIN = "When the answer is { \"running\": true }, call it again with the same arguments: it waits for the same job.";
// roadmap U3: the slots tool says whether a game can have it (`separateLocale.eligible`, else its `reason`)
const SEPARATE = "Unity: the game's own language menu gets «Українська» through LocaForge's plugin while English stays English (left Alt+L switches back) — only when the slots tool says separateLocale.eligible, and only if the person chose it; new, checked in three games so far (Haste, Morbid Metal, Windblown)";

// install / package: which of the game's fonts are replaced (only where LocaForge replaces fonts — the fonts tool's `replaceable`)
const FONT_ARGS = { font: { type: "array", items: { type: "string" }, description: "The game fonts to replace (paths as the fonts tool lists them) instead of the scan's own choice" },
  noFonts: { type: "boolean", description: "Replace none of the game's fonts, the person's own files (ownfont) included" } };
export const TOOLS = [
  { name: "games", title: "Games", annotations: READ, inputSchema: schema({ filter: { type: "string", description: "A part of the name" } }),
    description: "Start here. The installed games LocaForge can read, with their engine and the project's progress. If your app didn't show LocaForge's instructions, read the guide tool, topic \"overview\", first." },
  { name: "analyze", title: "Analyze a game", annotations: READ, inputSchema: gameSchema(),
    description: "A game's engine, localization system and languages, whether it already has Ukrainian (localization.ukrainianPresent or knownLoc — then tell the person before going on) and where a translation can go (slots)." },
  { name: "extract", title: "Read the game's text", annotations: WRITE,
    inputSchema: gameSchema({ fresh: { type: "boolean", description: "Read it again after a game update (translations are kept)" } }),
    description: "Read the game's text into a LocaForge project (once). A big game takes minutes. " + AGAIN },
  { name: "status", title: "Status", annotations: READ, inputSchema: gameSchema(),
    description: "Progress by block, what the checks find, whether the translation is installed, whether the game was updated." },
  { name: "lines", title: "Next lines to translate", annotations: READ,
    inputSchema: gameSchema({
      block: { type: "string", enum: ["ui", "dialogue", "items", "quests", "tutorial", "names", "other"], description: "Only this block; the interface (ui) first" },
      group: { type: "string", description: "Only this group (a file or table of the game)" },
      state: { type: "string", enum: ["empty", "machine", "stale", "todo", "all"], description: "Which lines: empty (default), machine (yours, to improve), stale, todo, all" },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Lines in the batch (default 40)" },
      chars: { type: "integer", minimum: 100, description: "At most this many characters of source text" },
      after: { type: "string", description: "Continue after this line id" },
      repeats: { type: "boolean", description: "false = every line on its own, also a repeat of a longer text (default: a text of 3+ words said again is given once)" } }),
    description: "The next batch of lines to translate, with what the game says about each line (speaker and their gender, listener, scene, the developer's note, a length limit max, marks) and the glossary's terms. Translate every line, then call apply." },
  { name: "apply", title: "Save translations", annotations: WRITE,
    inputSchema: gameSchema({
      items: { type: "array", description: "One object per line of the batch (may be empty with copyTechnical)",
        items: { type: "object", properties: { id: { type: "string" }, text: { type: "string", description: "The translation" },
          blank: { type: "boolean", description: "true (and no text) = left blank on purpose: a piece Ukrainian has no word for, such as an article \"The\" on its own" },
          question: { type: "string", description: "A question for the person about this line" },
          variants: { type: "array", items: { type: "string" }, maxItems: 3, description: "Up to 3 other translations for the person to choose from (a name, a pun, the tone, ти / ви) — with a question that says what they differ in; checked as the line is" } }, required: ["id"], additionalProperties: false } },
      overwrite: { type: "boolean", description: "Replace lines a person wrote or proofread — only when the person asked for it" },
      repeats: { type: "boolean", description: "false = fill no other line (default: a line of 3+ words also fills the game's empty lines with the same text and speakers)" },
      copyTechnical: { type: "boolean", description: "true = every empty line with no letters (\"...\", \"-\", \"{0}\", identifiers) is saved as it is; with group, only that group's" },
      group: { type: "string", description: "With copyTechnical: only this group" } }),
    description: "Save your translations of a batch. Every mark in a line's marks goes into the text exactly as written, as many times; use the glossary's translations; stay within max. Your lines are saved as Machine translation — a person reviews them in LocaForge's editor. The answer lists the lines rejected (fix them and apply again) and warnings on saved lines." },
  { name: "problems", title: "Problems", annotations: READ,
    inputSchema: gameSchema({ kind: { type: "string", description: "Only this kind of finding" }, limit: { type: "integer", minimum: 1 } }),
    description: "What the checks find, as lines to fix (fix a line by applying it again)." },
  { name: "glossary", title: "Glossary", annotations: WRITE,
    inputSchema: gameSchema({
      action: { type: "string", enum: ["add", "remove"], description: "None = list the terms" },
      term: { type: "string" }, translation: { type: "string" },
      type: { type: "string", enum: ["character", "term", "place"] },
      gender: { type: "string", enum: ["male", "female", "neuter"], description: "A character's: it decides the verb forms" },
      note: { type: "string" },
      variant: { type: "array", items: { type: "string" }, maxItems: 3, description: "Up to 3 other translations of the term for the person to choose from (given = all its variants)" } }),
    description: "The game's glossary: list it, add a term or remove one. Agree names and key terms with the person first." },
  { name: "slots", title: "Where a translation can go", annotations: READ, inputSchema: gameSchema(),
    description: "Where a translation can go in this game. Some games take it in place of one of their languages: the person chooses which. `newLanguage` = the game can take it as a language of its own (the default: it replaces none). A Unity game also says whether it can have the separate locale (separateLocale: eligible, or the reason it can't)." },
  { name: "install", title: "Install into the game", annotations: GAME_FILES,
    inputSchema: gameSchema({ slot: { type: "string", description: "The language code the translation replaces (from slots)" },
      pseudo: { type: "boolean", description: "A pseudo-translation, to see whether the game's fonts show ї є ґ і and whether lines fit" },
      separateLocale: { type: "boolean", description: SEPARATE }, ...FONT_ARGS }),
    description: "Put the translation into the game — ask the person first, and let them choose the slot. It is read back from the game's files after writing; uninstall takes it out. Never launch the game. " + AGAIN },
  { name: "uninstall", title: "Remove from the game", annotations: GAME_FILES, inputSchema: gameSchema(),
    description: "Take the translation out of the game again — ask the person first. The game's files are as they were." },
  { name: "package", title: "Package for players", annotations: { ...WRITE, idempotentHint: false },
    inputSchema: gameSchema({ out: { type: "string", description: "The folder the archive is saved in (it must exist)" },
      slot: { type: "string" }, version: { type: "string" }, authors: { type: "string" }, notes: { type: "string" },
      lbk: { type: "boolean", description: "Also an archive for the LBK launcher" }, separateLocale: { type: "boolean", description: SEPARATE }, ...FONT_ARGS }, ["out"]),
    description: "Build an archive for other players — ask the person first, and never publish or send it anywhere. It is labelled machine translation while any line is Machine. " + AGAIN },
  { name: "look", title: "The look in the game", annotations: WRITE,
    inputSchema: gameSchema({
      scale: { type: "number", minimum: 0.5, maximum: 1.5, description: "Every translated text's size, as a share of its own (1 = the game's own sizes)" },
      fit: { type: "boolean", description: "Make a text that runs past the screen smaller (on by default)" },
      min: { type: "number", minimum: 0.3, maximum: 1, description: "The smallest size the fit gives a text, as a share of its own (default 0.55)" },
      weight: { type: "number", minimum: -0.5, maximum: 0.5, description: "The Ukrainian letters' weight: thicker above 0, thinner below (0 = the game's own; about 0.2 evens out a font whose Cyrillic is thinner than its Latin)" },
      override: { type: "array", items: { type: "string" }, description: "One text's own size: \"<group>|<key>=0.8\" (its line) or \"<object path>=0.8\" (its place in the game, as overflows lists it); \",wrap\" or \",nowrap\" after the number sets its line wrap. overflows gives each text's fix in this form" },
      remove: { type: "array", items: { type: "string" }, description: "Overrides to remove: \"<group>|<key>\" or \"<object path>\"" } }),
    description: "The look in the game of the separate locale's texts (Team Cherry's games so far): their size, the fit that shrinks a text past the screen, the letters' weight, one text's own size. No change given = show them (and game.live: whether the installed game takes a change). A change is saved in the project and, when LocaForge's install with the separate locale is in the game, written into it at once — the game takes it within a second, even while it runs. A text that doesn't fit is fixed here, with the fix overflows gives — never by asking for code." },
  { name: "overflows", title: "Texts that don't fit", annotations: READ, inputSchema: gameSchema(),
    description: "The texts that ran past the screen in the game's last run, as the separate locale's plugin listed them while the game ran: each with its place (path), its line (group, key) when known, its own size, the look's size for it, the size it fits at, and fix — the look tool's override that makes it fit. Empty before the game's first run with the install." },
  { name: "fonts", title: "The game's fonts", annotations: READ,
    inputSchema: gameSchema({ fresh: { type: "boolean", description: "Read the game's fonts again (after a game update)" },
      text: { type: "string", description: "Check this text instead of the translation" } }),
    description: "The game's own fonts: which Ukrainian letters (і ї є ґ) each lacks, which characters of the translation (or of `text`) it can't draw and in how many lines (`lacking`: \"ґ 12\" = 12 lines use ґ), its apostrophe, and — where LocaForge replaces fonts (replaceable: Unreal) — which ones an install replaces (`replaced`). A font that lacks letters the translation uses shows boxes or another font there: tell the person; choose others with install's `font`, or avoid the character only when the person agrees. The first call reads the game (a minute or two). `inline` = fonts inside the game's packages (Unreal): shown, never replaced." },
  { name: "ownfont", title: "The person's own font", annotations: WRITE,
    inputSchema: gameSchema({ for: { type: "string", description: "The game font to stand in for: its path as the fonts tool lists it, or its file's name" },
      file: { type: "string", description: "The person's font file on this PC (.ttf or .otf), its full path" },
      off: { type: "string", description: "Take the own font off this game font (instead of for + file)" } }),
    description: "The person's own font file in the place of one of the game's fonts (Unreal games: the fonts tool's `replaceable`). Nothing given = the ones set. Kept in the project: every install and package takes it until `off`; the game shows it after the next install. `lacks` = the translation's characters the file has no letter for. Only a file the person named. A package gives the font to other players, so ask the person whether its licence allows that." },
  { name: "guide", title: "LocaForge's instructions", annotations: READ,
    inputSchema: schema({ topic: { type: "string", enum: TOPICS, description: "overview = the rules and the steps (read it first); ukrainian = read before translating" } }, ["topic"]),
    description: "LocaForge's instructions for this work: overview (the rules and the steps), workflow, ukrainian (read before you translate), engines (how the person sees the translation in the game), troubleshooting." },
];
const TOOL = new Map(TOOLS.map((t) => [t.name, t]));
const LONG = new Set(["extract", "install", "package", "fonts", "ownfont"]);

/** A tool's arguments → the command's own (`_` = the command, the game, the glossary's action). Only the arguments its
 *  schema lists: a read-only tool's arguments must never reach a command's other flags (`_`, `out` — DEF-22). */
export function commandArgs(name, a = {}) {
  const lead = name === "games" ? ["filter"] : name === "glossary" ? ["game", "action"] : name === "guide" ? [] : ["game"];
  const known = TOOL.get(name)?.inputSchema.properties || {};
  const args = { _: [name] };
  for (const k of lead) if (a[k] != null && a[k] !== "") args._.push(String(a[k]));
  for (const [k, v] of Object.entries(a)) if (Object.hasOwn(known, k) && !lead.includes(k) && v != null) args[k] = typeof v === "number" ? String(v) : v;
  return args;
}
/** The arguments a tool's schema doesn't list (it says additionalProperties: false; a client may not check it). */
export const unknownArgs = (tool, a) => Object.keys(a).filter((k) => !Object.hasOwn(tool.inputSchema.properties, k));

/** The arguments whose JSON type is not the schema's (boolean / integer / number / string / array; an enum's value must be one of
 *  its list): "false" for a boolean is truthy in the command, so it is refused, not coerced (DEF-170). → [{ name, expected }] */
export function wrongTypes(tool, a) {
  const bad = [];
  for (const [k, v] of Object.entries(a)) {
    const sch = tool.inputSchema.properties[k];
    if (!sch || v == null) continue;
    const t = sch.type;
    const ok = t === "boolean" ? typeof v === "boolean" : t === "integer" ? Number.isInteger(v) : t === "number" ? typeof v === "number" && Number.isFinite(v)
      : t === "string" ? typeof v === "string" : t === "array" ? Array.isArray(v) : true;
    if (!ok || (sch.enum && !sch.enum.includes(v))) bad.push({ name: k, expected: sch.enum ? "one of " + sch.enum.join(", ") : t });
  }
  return bad;
}

/** What a running job is remembered under: the tool and ALL its arguments (sorted), so a call with other arguments never
 *  joins it (DEF-172). */
export const jobKey = (name, a = {}) => name + String.fromCharCode(0) + JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]]));
const PENDING_MS = 10 * 60 * 1000;                  // a job nobody asked about for this long is forgotten

// ---- the server ----

const rpcError = (id, code, message, data) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const text = (o) => ({ content: [{ type: "text", text: typeof o === "string" ? o : show(o) }] });

/**
 * One server: `handle(message)` for each message that came in; answers go to `send(message)`. `connection()` is the way
 * to the core for one call — a LocaForge window that answers (one writer), else the route table served here, started
 * once and kept. → { handle, close }.
 */
export function createServer({ send, env = process.env } = {}) {
  let ownConn = null, client = null;
  const inFlight = new Map();                       // request id → { controller, cancelled, done }
  const pending = new Map();                        // tool + arguments → the connection a job that answered "running" runs on
  const connection = async () => (await findApp(env)) || (ownConn ||= own().catch((e) => { ownConn = null; throw e; }));

  async function callTool(params, meta, signal) {
    const tool = TOOL.get(params?.name);
    if (!tool) return { error: [-32602, `Unknown tool: ${params?.name}`] };
    const a = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    const unknown = unknownArgs(tool, a);
    if (unknown.length) {                                   // refused, not dropped: the agent learns what it asked wrongly
      return { result: { ...text({ error: `${tool.name} takes no argument ${unknown.map((k) => `"${k}"`).join(", ")}`,
        arguments: Object.keys(tool.inputSchema.properties), kind: KIND[2] }), isError: true } };
    }
    const wrong = wrongTypes(tool, a);
    if (wrong.length) {
      return { result: { ...text({ error: `${tool.name}: ${wrong.map((w) => `"${w.name}" must be ${w.expected}`).join("; ")}`, kind: KIND[2] }), isError: true } };
    }
    if (tool.name === "guide") {
      const g = guide(a.topic);
      return g == null ? { result: { ...text({ error: `no topic "${a.topic}"`, topics: TOPICS, kind: KIND[2] }), isError: true } } : { result: text(g) };
    }
    const args = commandArgs(tool.name, a);
    if (tool.name === "apply") args.agent = meta?.[CLIENT_KEY]?.name || client?.name || "mcp-client";
    const key = jobKey(tool.name, a);
    for (const [k, v] of pending) if (Date.now() - v.at > PENDING_MS) pending.delete(k);
    let conn = null;
    if (LONG.has(tool.name)) {
      args.waitMs = WAIT_MS();
      args.signal = signal;
      const token = meta?.progressToken;
      if (token != null) {
        let last = -1;
        args.onProgress = (s) => {
          if (!(s.done > last)) return;
          last = s.done;
          send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: s.done, total: s.total, message: `${tool.name}: ${s.percent ?? 0}%` } });
        };
      }
      if (pending.has(key)) { conn = pending.get(key).conn; args.resume = true; }
    }
    try {
      if (needsCore(tool.name)) conn ||= await connection();
      const answer = await callCommand(conn ? makeApi(await conn) : null, args);
      pending.delete(key);
      return { result: text(answer) };
    } catch (e) {
      if (e.code === "RUNNING") {
        pending.set(key, { conn, at: Date.now() });
        const s = e.job || {};
        return { result: text({ running: true, percent: s.percent ?? 0, done: s.done, total: s.total,
          again: `Still working. Call ${tool.name} again with the same arguments: it waits for this job instead of starting another.` }) };
      }
      pending.delete(key);
      const r = refusal(e);
      return { result: { ...text({ ...r.body, kind: KIND[r.code] || KIND[1] }), isError: true } };
    }
  }

  async function request(m) {
    const { id, method } = m;
    const params = m.params && typeof m.params === "object" ? m.params : {};
    const meta = params._meta && typeof params._meta === "object" ? params._meta : null;
    const asked = meta?.[VERSION_KEY];
    const modern = asked != null;
    if (modern && asked !== MODERN) {
      return rpcError(id, UNSUPPORTED_VERSION, "Unsupported protocol version", { supported: [MODERN, ...LEGACY], requested: asked });
    }
    const ok = (result) => ({ jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...result } : result });
    switch (method) {
      case "initialize": {
        const v = LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0];
        client = params.clientInfo || null;
        return { jsonrpc: "2.0", id, result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: instructions() } };
      }
      case "server/discover":
        return ok({ supportedVersions: [MODERN], capabilities: { tools: {} }, instructions: instructions(), ttlMs: 3600000, cacheScope: "public",
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO } });
      case "ping": return ok({});
      case "tools/list": return ok({ tools: TOOLS, ...(modern ? { ttlMs: 3600000, cacheScope: "public" } : {}) });
      case "tools/call": {
        const controller = new AbortController();
        const entry = { controller, cancelled: false };
        inFlight.set(id, entry);
        try {
          const r = await callTool(params, meta, controller.signal);
          if (entry.cancelled) return null;          // a cancelled request gets no answer
          return r.error ? rpcError(id, r.error[0], r.error[1]) : ok(r.result);
        } finally { inFlight.delete(id); }
      }
      default: return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  function notification(m) {
    if (m.method === "notifications/cancelled") {
      const entry = inFlight.get(m.params?.requestId);
      if (entry) { entry.cancelled = true; entry.controller.abort(); }
    }
    // notifications/initialized and the rest need nothing
  }

  const running = new Set();
  /** One message (already parsed) — a request is answered, a notification acted on, an answer (we ask nothing) ignored. */
  async function handle(m) {
    if (Array.isArray(m)) {                          // a JSON-RPC batch (2025-03-26 allowed them)
      if (!m.length) { send(rpcError(null, -32600, "Invalid request: an empty batch")); return; }   // JSON-RPC: one error, not silence (inventory 31)
      const answers = (await Promise.all(m.map((x) => one(x)))).filter(Boolean);
      if (answers.length) send(answers);
      return;
    }
    const a = await one(m);
    if (a) send(a);
  }
  async function one(m) {
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return rpcError(m?.id, -32600, "Invalid request");
    if (typeof m.method !== "string") return null;   // an answer or an error from the client: nothing was asked
    if (m.id === undefined) { notification(m); return null; }
    const p = request(m).catch((e) => rpcError(m.id, -32603, e?.message || "Internal error"));
    running.add(p);
    try { return await p; } finally { running.delete(p); }
  }

  return {
    handle,
    /** stdin ended: stop waiting on jobs (they go on in the core), let the calls answer, close the route table served here.
     *  Served here, the core is this process: a job still running (an install, a package) is waited for — the process
     *  ended 3 s later and cut it mid-write (inventory 31); at most an hour, as a call's own wait. */
    async close() {
      for (const e of inFlight.values()) e.controller.abort();
      await Promise.allSettled([...running]);
      if (ownConn) for (const end = Date.now() + 3600000; jobsRunning("") && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 500));
      if (ownConn) await (await ownConn).close().catch(() => {});
    },
  };
}

/** `locaforge mcp` (serve on stdin / stdout until stdin ends) and `locaforge mcp config`. → the exit code. */
export async function main(args, { out = (s) => process.stdout.write(s), input = process.stdin } = {}) {
  if (args._[1] === "config") { out(show(config()) + "\n"); return 0; }
  if (args._[1]) { out(show({ error: `unknown: mcp ${args._[1]} — see: locaforge help` }) + "\n"); return 2; }
  const server = createServer({ send: (m) => out(JSON.stringify(m) + "\n") });
  const work = new Set();
  await new Promise((done) => {
    let buf = "";
    const line = (l) => {
      l = l.trim();
      if (!l) return;
      let m;
      try { m = JSON.parse(l); } catch { out(JSON.stringify(rpcError(null, -32700, "Parse error")) + "\n"); return; }
      const p = server.handle(m).finally(() => work.delete(p));
      work.add(p);
    };
    input.setEncoding("utf8");
    input.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0;) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    input.on("end", () => { line(buf); done(); });
    input.on("error", done);
  });
  await server.close();
  await Promise.allSettled([...work]);
  return 0;
}

/** How a chat app starts this server here — the Node that runs now (the packaged build's own) on the entry file — and
 *  what to add to each app's settings. Printed, never written into another program's settings. */
export function config() {
  const server = { command: process.execPath, args: [path.join(ROOT, "src", "index.mjs"), "mcp"] };
  const quote = (s) => (/[\s"]/.test(s) ? `"${s}"` : s);
  const win = process.platform === "win32", mac = process.platform === "darwin";
  return {
    server,
    claudeDesktop: {
      file: win ? path.win32.join("%APPDATA%", "Claude", "claude_desktop_config.json")
        : mac ? "~/Library/Application Support/Claude/claude_desktop_config.json" : "~/.config/Claude/claude_desktop_config.json",
      add: { mcpServers: { locaforge: server } }, then: "restart Claude Desktop",
    },
    claudeCode: `claude mcp add --scope user locaforge -- ${[server.command, ...server.args].map(quote).join(" ")}`,
    cursor: { file: "~/.cursor/mcp.json", add: { mcpServers: { locaforge: server } } },
    vscode: { file: ".vscode/mcp.json in a folder, or the user's own (the command \"MCP: Open User Configuration\")",
      add: { servers: { locaforge: { type: "stdio", ...server } } } },
  };
}
