// The `locaforge` command for agents (roadmap G, src/agent/cli.mjs), end to end on a synthetic Godot game (a .pck next
// to an exe — no installed game, no Python): analyze → extract → a batch of lines → the translations applied → the
// checks → install with a read-back → uninstall, the game's file byte for byte as before. Run in both of its modes: with
// the route table served by the command itself ("own"), and through a LocaForge that is already running ("app").
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { gameConfigPath } from "../src/translate/config.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { decodeTranslation } from "../src/godot/translation.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { parseArgs, COMMANDS } from "../src/agent/cli.mjs";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = `_test_cli_${process.pid}`;
const dir = path.join(os.tmpdir(), `lf-cli-${process.pid}`);
const pck = path.join(dir, "Game.pck");
let server, base;

/** Run the command as an agent would: a process of its own. → { code, json (stdout parsed), err } */
function cli(args, { env = {}, input } = {}) {
  return new Promise((resolve) => {
    const cp = spawn(process.execPath, [path.join(ROOT, "src", "index.mjs"), ...args],
      { cwd: ROOT, env: { ...process.env, LOCAFORGE_CLI_OWN: "1", ...env }, windowsHide: true });
    let out = "", err = "";
    cp.stdout.on("data", (d) => (out += d));
    cp.stderr.on("data", (d) => (err += d));
    cp.on("close", (code) => { let json = null; try { json = JSON.parse(out); } catch { /* not JSON */ } resolve({ code, json, out, err }); });
    if (input != null) cp.stdin.end(input); else cp.stdin.end();
  });
}
const sha = (f) => crypto.createHash("sha1").update(fs.readFileSync(f)).digest("hex");
const deSlot = () => { const p = readPck(pck); return decodeTranslation(extractEntry(pck, p.entries.find((e) => e.path === "loc/text.de.translation"))); };
const game = [dir, "--appid", APPID];

before(async () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Game.exe"), "MZ");
  fs.writeFileSync(pck, buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello, <b>friend</b>"], ["B", "World"], ["C", "Exit"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo, <b>Freund</b>"], ["B", "Welt"], ["C", "Ausgang"]]) },
  ]));
  await loadPlugins();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const d of [store.paths(APPID).dir, path.join(ROOT, "projects", "_backups", APPID), path.join(ROOT, "projects", "_installs", APPID), gameConfigPath(APPID)]) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("the arguments: flags with a value, flags without, the game and the file left as they are", () => {
  assert.deepEqual(parseArgs(["apply", "My Game", "-", "--agent", "codex", "--overwrite"]), { _: ["apply", "My Game", "-"], agent: "codex", overwrite: true });
  assert.ok(["extract", "lines", "apply", "install", "uninstall", "package", "skill"].every((c) => COMMANDS.includes(c)));
});

test("asked wrongly → { error } and exit code 2; Russian is refused before anything runs", async () => {
  const unknown = await cli(["frobnicate"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.json.error, /unknown command/);
  const ru = await cli(["lines", ...game, "--locale", "ru"]);
  assert.equal(ru.code, 2);
  assert.match(ru.json.error, /Russian/);
  const help = await cli(["help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /locaforge <command>/);
});

test("own mode: analyze → extract → lines → apply → problems → install (read back) → uninstall (byte for byte)", async () => {
  const before = sha(pck);
  const a = await cli(["analyze", ...game]);
  assert.equal(a.code, 0, a.out + a.err);
  assert.equal(a.json.engine.name, "Godot");
  assert.deepEqual([a.json.slots.needed, a.json.slots.slots], [true, ["de", "en"]]);   // the game's languages a translation can replace

  const ex = await cli(["extract", ...game]);
  assert.equal(ex.code, 0, ex.out + ex.err);
  assert.deepEqual([ex.json.extracted, ex.json.lines, ex.json.translated], [true, 3, 0]);
  assert.equal((await cli(["extract", ...game])).json.already, true);

  const batch = await cli(["lines", ...game]);
  assert.equal(batch.code, 0, batch.out + batch.err);
  assert.deepEqual(batch.json.lines.map((l) => l.text), ["Hello, <b>friend</b>", "World", "Exit"]);
  const [hello, world, exit] = batch.json.lines;

  // from a file: one line passes, the other lost the game's tags and comes back
  const file = path.join(dir, "answer.json");
  fs.writeFileSync(file, JSON.stringify([{ id: hello.id, text: "Привіт, друже" }, { id: world.id, text: "Світ" }]));
  const first = await cli(["apply", ...game, file, "--agent", "test-agent"]);
  assert.equal(first.code, 0, first.out + first.err);
  assert.deepEqual([first.json.saved, first.json.rejected.map((x) => [x.reason, x.lost])], [1, [["markup", ["<b>", "</b>"]]]]);
  // from stdin: the fixed line and the last one
  const second = await cli(["apply", ...game, "-"], { input: JSON.stringify({ items: [{ id: hello.id, text: "Привіт, <b>друже</b>" }, { id: exit.id, text: "Вихід" }] }) });
  assert.deepEqual([second.code, second.json.saved, second.json.rejected], [0, 2, []]);

  const st = await cli(["status", ...game]);
  assert.deepEqual([st.json.translated, st.json.machine, st.json.problems.errorLines, st.json.installed], [3, 3, 0, false]);
  assert.equal((await cli(["problems", ...game])).json.errorLines, 0);
  assert.equal((await cli(["lines", ...game])).json.lines.length, 0);            // nothing is left empty

  const noSlot = await cli(["install", ...game]);
  assert.equal(noSlot.code, 3);                                                 // a person's choice: which language gives way
  assert.deepEqual(noSlot.json.slots, ["de", "en"]);
  assert.equal(sha(pck), before);
  const ins = await cli(["install", ...game, "--slot", "de"]);
  assert.equal(ins.code, 0, ins.out + ins.err);
  assert.equal(ins.json.installed, true);
  assert.deepEqual(deSlot().entries.map((e) => e.source).sort(), ["Вихід", "Привіт, <b>друже</b>", "Світ"]);   // read from the game's file

  const un = await cli(["uninstall", ...game]);
  assert.equal(un.code, 0, un.out + un.err);
  assert.equal(un.json.installed, false);
  assert.equal(sha(pck), before);                                               // the game's file is exactly what it was
});

test("app mode: the same command through a LocaForge that is running — its project, its glossary", async () => {
  const env = { LOCAFORGE_CLI_OWN: "", LOCAFORGE_CLI_URL: base };
  const st = await cli(["status", ...game], { env });
  assert.equal(st.code, 0, st.out + st.err);
  assert.equal(st.json.translated, 3);
  const add = await cli(["glossary", ...game, "add", "--term", "World", "--translation", "Світ"], { env });
  assert.deepEqual([add.code, add.json.added, add.json.terms], [0, "World", 1]);
  assert.deepEqual(store.getGlossary(APPID).map((t) => [t.term, t.translation, t.type, t.gender]), [["World", "Світ", "term", "?"]]);
  const list = await cli(["glossary", ...game], { env });
  assert.equal(list.json.terms.length, 1);
  const rm = await cli(["glossary", ...game, "remove", "--term", "world"], { env });
  assert.deepEqual([rm.code, rm.json.terms], [0, 0]);
  // an agent's own lines are still Machine: it may be asked for them again and improve them
  const mine = await cli(["lines", ...game, "--state", "machine", "--limit", "1"], { env });
  assert.deepEqual([mine.json.lines.length, mine.json.lines[0].state, mine.json.left], [1, "machine", 2]);
});

test("skill install: the skill's folder in an agent's skills folder, with the command for this computer", async () => {
  const skills = path.join(dir, "skills");
  const r = await cli(["skill", "install", "--dir", skills]);
  assert.equal(r.code, 0, r.out + r.err);
  const to = path.join(skills, "locaforge");
  assert.equal(r.json.installed, to);
  assert.match(fs.readFileSync(path.join(to, "SKILL.md"), "utf8"), /^---\r?\nname: locaforge\r?\ndescription: /);
  for (const f of ["workflow.md", "ukrainian.md", "engines.md", "troubleshooting.md"]) assert.ok(fs.existsSync(path.join(to, "references", f)), f);
  assert.match(fs.readFileSync(path.join(to, "COMMAND.md"), "utf8"), /index\.mjs|locaforge-cli\.(cmd|sh)/);
  assert.equal((await cli(["skill", "path"])).json.skill, path.join(ROOT, "skill", "locaforge"));
  assert.equal((await cli(["skill", "install", "--agent", "nobody"])).code, 2);
  assert.equal((await cli(["skill", "install", "--dir", skills])).code, 0, "our own skill folder is replaced");

  // DEF-29: a folder named locaforge that isn't a LocaForge skill is never replaced — on Windows `--dir <the app's parent>`
  // names the app itself (A:/Projects/locaforge = A:/Projects/LocaForge)
  // a case-sensitive file system (Linux CI): "LocaForge" is another folder there, and the install rightly goes beside it
  // into "locaforge" — so the folder that is there has the install's own name (DEF-246)
  const caseless = fs.existsSync(dir.toUpperCase()) && fs.existsSync(dir.toLowerCase());
  const other = path.join(dir, "elsewhere"), theirs = path.join(other, caseless ? "LocaForge" : "locaforge", "user-file.txt");
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.writeFileSync(theirs, "mine");
  const refused = await cli(["skill", "install", "--dir", other]);
  assert.deepEqual([refused.code, fs.readFileSync(theirs, "utf8")], [2, "mine"]);
  assert.match(refused.json.error, /isn't a LocaForge skill/);
  // (`--dir <LocaForge>/skill` is refused too; not run here: a broken guard would delete the repo's own skill)
});

const canBuildInstaller = process.platform === "win32" && !!findCsc();
test("package: built through the command, and labelled machine translation while any line is Machine", { skip: !canBuildInstaller && "the installer needs csc (Windows)" }, async () => {
  const out = path.join(dir, "out");
  fs.mkdirSync(out, { recursive: true });
  const r = await cli(["package", ...game, "--out", out, "--slot", "de", "--version", "0.1"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.json.machine, "unedited");
  const manifest = JSON.parse(readZip(r.json.zip).find((e) => e.name === "package.json").data);
  assert.equal(manifest.translation.machine, "unedited");
  assert.equal((await cli(["package", ...game])).code, 2);                        // no folder to save into
});
