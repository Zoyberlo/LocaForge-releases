// The MCP server of the agent entry (roadmap G7, src/agent/mcp.mjs), spoken to as a chat app would: `locaforge mcp` as a
// process of its own, JSON-RPC a line on stdin / stdout. Both eras of the protocol (initialize; server/discover with the
// version in `_meta`), the refusals of the protocol, and the whole path on a synthetic Godot game: analyze → extract →
// lines → apply → install with a read-back → uninstall, the game's file byte for byte as before.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { gameConfigPath } from "../src/translate/config.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { decodeTranslation } from "../src/godot/translation.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { api as makeApi, running } from "../src/agent/client.mjs";
import { commandArgs, TOOLS, MODERN, config } from "../src/agent/mcp.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = `_test_mcp_${process.pid}`;
const dir = path.join(os.tmpdir(), `lf-mcp-${process.pid}`);
const pck = path.join(dir, "Game.pck");
const V = "io.modelcontextprotocol/protocolVersion";
const sha = (f) => crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const children = new Set();                          // a failed test must not leave its server running
const deSlot = () => { const p = readPck(pck); return decodeTranslation(extractEntry(pck, p.entries.find((e) => e.path === "loc/text.de.translation"))); };

/** `locaforge mcp` as a child process: `ask(method, params)` → the answer to it; `say(raw)` sends a line as it is. */
function server(env = {}) {
  const cp = spawn(process.execPath, [path.join(ROOT, "src", "index.mjs"), "mcp"],
    { cwd: ROOT, env: { ...process.env, LOCAFORGE_CLI_OWN: "1", ...env }, windowsHide: true });
  children.add(cp);
  cp.on("close", () => children.delete(cp));
  let buf = "", id = 0;
  const lines = [], waiting = new Map(), notes = [];
  cp.stdout.setEncoding("utf8");
  cp.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1);
      lines.push(l);
      const m = JSON.parse(l);                        // every line on stdout is a message — or the test fails here
      if (m.id != null && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } else if (m.method) notes.push(m); else waiting.get("null")?.(m);
    }
  });
  const exited = new Promise((ok) => cp.on("close", (code) => ok(code)));
  return {
    lines, notes, exited,
    ask(method, params) { const n = ++id; cp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, ...(params ? { params } : {}) }) + "\n"); return new Promise((ok) => waiting.set(n, ok)); },
    say(raw) { cp.stdin.write(raw + "\n"); },
    next(key = "null") { return new Promise((ok) => waiting.set(key, ok)); },
    end() { cp.stdin.end(); return exited; },
  };
}
/** A tool's answer → { error, json } (its text is the command's JSON). */
const tool = async (s, name, args, meta) => {
  const r = await s.ask("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
  assert.ok(r.result, JSON.stringify(r));
  let json = null; try { json = JSON.parse(r.result.content[0].text); } catch { /* a guide is text */ }
  return { isError: !!r.result.isError, json, text: r.result.content[0].text, raw: r.result };
};

before(() => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Game.exe"), "MZ");
  fs.writeFileSync(pck, buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello, <b>friend</b>"], ["B", "World"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo, <b>Freund</b>"], ["B", "Welt"]]) },
  ]));
});
after(() => {
  for (const cp of children) cp.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of [store.paths(APPID).dir, path.join(ROOT, "projects", "_backups", APPID), path.join(ROOT, "projects", "_installs", APPID), gameConfigPath(APPID)]) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("a tool's arguments become the command's own", () => {
  assert.deepEqual(commandArgs("glossary", { game: "Stray", action: "add", term: "B-12", gender: "male" }), { _: ["glossary", "Stray", "add"], term: "B-12", gender: "male" });
  assert.deepEqual(commandArgs("games", { filter: "str" }), { _: ["games", "str"] });
  assert.deepEqual(commandArgs("lines", { game: "1", limit: 20, block: "ui" }), { _: ["lines", "1"], limit: "20", block: "ui" });
  // only what the tool's schema lists: never the command itself (`_`) or another command's flag (`out`) — DEF-22
  assert.deepEqual(commandArgs("lines", { game: "1", _: ["skill", "install"], out: "C:/x.txt", dir: "C:/" }), { _: ["lines", "1"] });
  for (const t of TOOLS) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.match(t.name, /^[a-z]+$/);
    assert.ok(t.description.length > 40 && t.annotations, t.name);
  }
});

test("mcp config: this Node on the entry file — never the .cmd — in each app's own shape", () => {
  const c = config();
  assert.deepEqual(c.server, { command: process.execPath, args: [path.join(ROOT, "src", "index.mjs"), "mcp"] });
  assert.deepEqual(c.claudeDesktop.add.mcpServers.locaforge, c.server);
  assert.deepEqual(c.cursor.add.mcpServers.locaforge, c.server);
  assert.equal(c.vscode.add.servers.locaforge.type, "stdio");
  assert.match(c.claudeCode, /^claude mcp add --scope user locaforge -- .+ mcp$/);
});

test("the era before 2026-07-28: initialize, the version agreed, instructions, ping, the tools", async () => {
  const s = server();
  const init = await s.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Test Client", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "locaforge");
  assert.ok(init.result.capabilities.tools);
  assert.match(init.result.instructions, /Never Russian/);
  assert.doesNotMatch(init.result.instructions, /references\/|## The command/);   // the skill, told as tools
  s.say(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  assert.equal((await s.ask("initialize", { protocolVersion: "2099-01-01" })).result.protocolVersion, "2025-11-25");
  assert.deepEqual((await s.ask("ping")).result, {});
  const list = await s.ask("tools/list");
  assert.equal(list.result.resultType, undefined);
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), TOOLS.map((t) => t.name).sort());
  assert.equal(await s.end(), 0);
});

test("2026-07-28: server/discover, the version in every request, a version it doesn't speak refused with the list", async () => {
  const s = server();
  const d = await s.ask("server/discover", { _meta: { [V]: MODERN, "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" } } });
  assert.equal(d.result.resultType, "complete");
  assert.deepEqual(d.result.supportedVersions, [MODERN]);
  assert.ok(d.result.capabilities.tools && d.result.ttlMs > 0 && d.result.cacheScope);
  assert.equal(d.result._meta["io.modelcontextprotocol/serverInfo"].name, "locaforge");
  const list = await s.ask("tools/list", { _meta: { [V]: MODERN } });
  assert.equal(list.result.resultType, "complete");
  assert.equal(list.result.tools.length, TOOLS.length);
  const old = await s.ask("tools/list", { _meta: { [V]: "1900-01-01" } });
  assert.equal(old.error.code, -32022);
  assert.deepEqual([old.error.data.requested, old.error.data.supported.includes(MODERN), old.error.data.supported.includes("2025-11-25")], ["1900-01-01", true, true]);
  const g = await tool(s, "guide", { topic: "ukrainian" }, { [V]: MODERN });
  assert.equal(g.raw.resultType, "complete");
  assert.match(g.text, /Ukrainian|українськ/i);
  await s.end();
});

test("what isn't a request: a broken line, an unknown method, an unknown tool, a Russian target", async () => {
  const s = server();
  const broken = s.next();
  s.say("this is not JSON");
  assert.equal((await broken).error.code, -32700);
  assert.equal((await s.ask("resources/list")).error.code, -32601);
  assert.equal((await s.ask("tools/call", { name: "frobnicate", arguments: {} })).error.code, -32602);
  const ru = await tool(s, "lines", { game: "x", locale: "ru" });
  assert.deepEqual([ru.isError, ru.json.kind], [true, "asked-wrongly"]);
  assert.match(ru.json.error, /Russian/);
  const topic = await tool(s, "guide", { topic: "nope" });
  assert.equal(topic.isError, true);
  // an argument the tool's schema doesn't list is refused (additionalProperties: false), before anything runs — DEF-22
  const swap = await tool(s, "games", { _: ["uninstall", "x"] });
  assert.deepEqual([swap.isError, swap.json.kind], [true, "asked-wrongly"]);
  assert.match(swap.json.error, /"_"/);
  const out = path.join(dir, "written-by-a-read-only-tool.txt");
  const write = await tool(s, "lines", { game: "x", out });
  assert.deepEqual([write.isError, write.json.kind, write.json.arguments.includes("block"), fs.existsSync(out)], [true, "asked-wrongly", true, false]);
  assert.equal(await s.end(), 0);
  assert.ok(s.lines.every((l) => JSON.parse(l)));                                   // nothing but messages on stdout
});

test("the whole path through MCP: analyze → extract → lines → apply → install (read back) → uninstall (byte for byte)", async () => {
  const s = server();
  await s.ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Test Client", version: "1" } });
  const game = { game: dir, appid: APPID };
  const before = sha(pck);
  const a = await tool(s, "analyze", game);
  assert.equal(a.json.engine.name, "Godot");
  const ex = await tool(s, "extract", game, { progressToken: "p1" });
  assert.deepEqual([ex.isError, ex.json.extracted, ex.json.lines], [false, true, 2]);
  assert.equal((await tool(s, "extract", game)).json.already, true);

  const batch = await tool(s, "lines", { ...game, block: "ui" });
  const [hello, world] = batch.json.lines.length === 2 ? batch.json.lines : (await tool(s, "lines", game)).json.lines;
  const r = await tool(s, "apply", { ...game, items: [{ id: hello.id, text: "Привіт, друже" }, { id: world.id, text: "Світ" }] });
  assert.deepEqual([r.json.saved, r.json.rejected.map((x) => x.reason)], [1, ["markup"]]);   // the game's tags are not optional
  assert.equal((await tool(s, "apply", { ...game, items: [{ id: hello.id, text: "Привіт, <b>друже</b>" }] })).json.saved, 1);
  const hist = fs.readdirSync(store.paths(APPID).dir).filter((f) => f.startsWith("history")).map((f) => fs.readFileSync(path.join(store.paths(APPID).dir, f), "utf8")).join("");
  assert.match(hist, /agent:test-client/);                                          // the agent's name came from its app

  const noSlot = await tool(s, "install", game);
  assert.deepEqual([noSlot.isError, noSlot.json.kind, noSlot.json.slots], [true, "person", ["de", "en"]]);
  const ins = await tool(s, "install", { ...game, slot: "de" });
  assert.deepEqual([ins.isError, ins.json.installed], [false, true], JSON.stringify(ins.json));
  assert.deepEqual(deSlot().entries.map((e) => e.source).sort(), ["Привіт, <b>друже</b>", "Світ"]);
  const un = await tool(s, "uninstall", game);
  assert.equal(un.json.installed, false);
  assert.equal(sha(pck), before);
  assert.equal(await s.end(), 0);
});

test("a long job: the wait stops after waitMs with the job's status, which goes on; progress is heard", async () => {
  let polls = 0;
  const stub = http.createServer((req, res) => {
    polls++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(polls < 50 ? { done: polls, total: 100, percent: polls, finished: false } : { finished: true, result: { ok: 1 } }));
  });
  await listenLoopback(stub);
  const api = makeApi({ base: `http://127.0.0.1:${stub.address().port}` });
  const heard = [];
  await assert.rejects(api.job("/p", { waitMs: 1, onProgress: (st) => heard.push(st.done) }), (e) => e.code === "RUNNING" && e.job.done === 1);
  assert.deepEqual(heard, [1]);
  assert.equal(running({ done: 3, finished: false }), true);
  assert.equal(running({ finished: false }), false);                                // "no such job"
  stub.close();
});

test("through a running LocaForge: a long install answers \"running\", the same call later joins it — started once", async () => {
  await loadPlugins();
  let posts = 0, fake = 0;
  // the window's own routes, except that the install reports "still under way" for its first two polls
  const app = http.createServer((req, res) => {
    if (req.method === "POST" && req.url.startsWith("/api/install-runtime")) { posts++; fake = 2; }
    else if (req.method === "GET" && req.url.startsWith("/api/install-progress") && fake > 0) {
      fake--;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ done: 1, total: 2, percent: 50, finished: false }));
    }
    return handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} });
  });
  await listenLoopback(app);
  const s = server({ LOCAFORGE_CLI_OWN: "", LOCAFORGE_CLI_URL: `http://127.0.0.1:${app.address().port}`, LOCAFORGE_MCP_WAIT_MS: "1" });
  const game = { game: dir, appid: APPID, slot: "de" };
  const before = sha(pck);
  const first = await tool(s, "install", game, { progressToken: 7 });
  assert.equal(first.json.running, true, JSON.stringify(first.json));
  assert.ok(s.notes.some((n) => n.method === "notifications/progress" && n.params.progressToken === 7 && n.params.total === 2));
  let again = await tool(s, "install", game);
  for (let i = 0; again.json.running && i < 20; i++) again = await tool(s, "install", game);
  assert.deepEqual([again.isError, again.json.installed, posts], [false, true, 1]);   // joined, not started a second time
  assert.equal((await tool(s, "uninstall", { game: dir, appid: APPID })).json.installed, false);
  assert.equal(sha(pck), before);
  await s.end();
  app.close();
});
