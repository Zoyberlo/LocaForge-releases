// Inventory 39 (2026-12-12): the agent's command line (src/agent/cli.mjs). Each case failed before its fix. The core is
// a stub: the routes a case reaches.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, callCommand } from "../src/agent/cli.mjs";
import { parseOverrideArg } from "../src/install/look.mjs";

const asked = async (p) => { try { await p; } catch (e) { return e.exit ?? e.code; } return "no refusal"; };
const askedSync = (f) => { try { f(); } catch (e) { return e.exit ?? e.code; } return "no refusal"; };
const posts = [];
const api = {
  async get(p) {
    if (p === "/api/games") return [{ appid: "1", name: "Test Game", path: null }];
    if (p.startsWith("/api/glossary?")) return { terms: [] };
    if (p.startsWith("/api/projects?")) return [];
    if (p.startsWith("/api/agent/problems?")) return { lines: [] };
    throw new Error("unexpected GET " + p);
  },
  async post(p, body) { posts.push([p, body]); return { ok: true, lines: [] }; },
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv39-"));

test("inventory 39: a flag of the command is never another flag's value", () => {
  const code = askedSync(() => parseArgs(["lines", "G", "--limit", "--no-repeats"]));
  assert.equal(code, 2);
  assert.equal(askedSync(() => parseArgs(["lines", "G", "--out", "--fresh", "5"])), 2);
  // a value that only starts like a flag, and --name=value, still go through
  assert.equal(parseArgs(["apply", "G", "-"])._[2], "-");
  assert.equal(parseArgs(["lines", "G", "--limit=5"]).limit, "5");
});

test("inventory 39: counts and kinds out of their range are refused, not clamped or ignored", async () => {
  assert.equal(await asked(callCommand(api, { _: ["lines", "Test Game"], limit: "abc" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["lines", "Test Game"], limit: "-5" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["lines", "Test Game"], limit: "1e9" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["lines", "Test Game"], chars: "abc" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["problems", "Test Game"], kind: "glosary" })), 2);
  posts.length = 0;
  await callCommand(api, { _: ["lines", "Test Game"], limit: "60" });
  assert.equal(posts[0][1].limit, 60);
  assert.deepEqual(await callCommand(api, { _: ["problems", "Test Game"], kind: "glossary" }), { lines: [] });
});

test("inventory 39: glossary — the type and gender asked, the flags without add", async () => {
  assert.equal(await asked(callCommand(api, { _: ["glossary", "Test Game", "add"], term: "X", type: "Charcter" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["glossary", "Test Game", "add"], term: "X", gender: "constructor" })), 2);
  assert.equal(await asked(callCommand(api, { _: ["glossary", "Test Game"], term: "X", translation: "Ікс" })), 2);
  const r = await callCommand(api, { _: ["glossary", "Test Game", "add"], term: "X", type: "place", gender: "female" });
  assert.equal(r.added, "X");
});

test("inventory 39: package --out must be a folder; apply's file: missing, a folder, UTF-16 from PowerShell", async () => {
  const d = tmp(), file = path.join(d, "a.txt"); fs.writeFileSync(file, "x");
  assert.equal(await asked(callCommand(api, { _: ["package", "Test Game"], out: file })), 2);
  assert.equal(await asked(callCommand(api, { _: ["apply", "Test Game", path.join(d, "none.json")] })), 2);
  assert.equal(await asked(callCommand(api, { _: ["apply", "Test Game", d] })), 2);
  const u16 = path.join(d, "answers.json");
  fs.writeFileSync(u16, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('[{"id":"abc","text":"Привіт"}]', "utf16le")]));
  posts.length = 0;
  await callCommand(api, { _: ["apply", "Test Game", u16] });
  const body = posts.find(([p]) => p === "/api/agent/apply")?.[1];
  assert.deepEqual(body?.items, [{ id: "abc", text: "Привіт" }]);
});

test("inventory 39: look --override refuses a suffix it doesn't know", () => {
  assert.equal(parseOverrideArg("HUD/Title=0.8,wrapp"), null);
  assert.equal(parseOverrideArg("HUD/Title=0.8,wrap,nowrap"), null);
  assert.equal(parseOverrideArg("HUD/Title=0.8,nowrap").wrap, false);
  assert.ok(parseOverrideArg("HUD/Title=0.8"));
});
