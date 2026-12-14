// "Report a problem" (roadmap F2): the zip holds the user's words, the facts and the logs — never a key, never the user's
// home folder; the route writes it into logs/reports and says where.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { sanitize, buildReport, REPORTS_DIR } from "../src/server/report.mjs";
import { readZip } from "../src/package/zip.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const unzip = (file) => Object.fromEntries(readZip(file).map((e) => [e.name, e.data.toString("utf8")]));

test("keys are masked: Google / Gemini, Anthropic, OpenAI, DeepL, key= and auth headers", () => {
  const s = sanitize([
    "GET https://translation.googleapis.com/v2?key=AIzaSyA1234567890abcdefghijklmnopqrstuv&q=x",
    "gemini AIzaSyB0987654321zyxwvutsrqponmlkjihgfe",
    "claude sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123",
    "openai sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX and sk-abcdefghijklmnopqrstuvwx",
    "deepl 3f2504e0-4f89-11d3-9a0c-0305e82c3301:fx",
    "Authorization: Bearer eyJhbGciOi.payload.sig",
    "Authorization: DeepL-Auth-Key 3f2504e0-4f89",
    '{"x-api-key": "secret-value", "x-goog-api-key":"another"}',
  ].join("\n"), "/home/nobody-here");
  for (const leak of ["AIzaSyA123", "AIzaSyB098", "sk-ant-api03", "sk-proj-ABC", "sk-abcdef", "3f2504e0-4f89-11d3", "eyJhbGciOi", "secret-value", "another"]) {
    assert.ok(!s.includes(leak), `${leak} leaked:\n${s}`);
  }
  assert.match(s, /key=•••&q=x/);
  assert.match(s, /Bearer •••/);
  assert.match(s, /"x-api-key": "•••"/);
});

test("the home folder becomes ~ in every spelling; other paths stay", () => {
  const home = "C:\\Users\\Zoya";
  const s = sanitize([
    "C:\\Users\\Zoya\\AppData\\Local\\Temp\\x",
    "c:\\users\\zoya\\Documents",
    "C:/Users/Zoya/Desktop",
    JSON.stringify({ p: "C:\\Users\\Zoya\\Steam" }),
    "A:\\Games\\Steam\\steamapps\\common\\Haste",
  ].join("\n"), home);
  assert.ok(!/zoya/i.test(s), s);
  assert.match(s, /~\\AppData\\Local/);
  assert.match(s, /~\/Desktop/);
  assert.match(s, /"p":"~\\\\Steam"/);
  assert.match(s, /A:\\Games\\Steam\\steamapps\\common\\Haste/);
  assert.equal(sanitize("/home/zoya/x and /home/zoyaX", "/home/zoya"), "~/x and ~X");   // not a Windows path: case kept
});

test("the zip: the user's words, the facts and the logs, sanitized; mt-keys.json never read", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-report-"));
  try {
    const logs = path.join(tmp, "logs");
    fs.mkdirSync(logs);
    fs.writeFileSync(path.join(logs, "server.log"), `${os.homedir()}\\x started\nkey=AIzaSyA1234567890abcdefghijklmnopqrstuv\n`);
    fs.writeFileSync(path.join(logs, "launcher.log"), "launch ok\n");
    fs.writeFileSync(path.join(tmp, "mt-keys.json"), JSON.stringify({ gemini: "AIzaSyTHISMUSTNEVERLEAVE1234567890abcd" }));
    const r = buildReport({ text: "The editor froze on Haste", diag: "LocaForge 0.9.0", about: { version: "0.9.0", dirs: { root: path.join(os.homedir(), "LocaForge") } },
      extra: { python: { ready: true } }, outDir: path.join(tmp, "out"), logsDir: logs, now: new Date("2026-10-10T12:00:00Z") });
    assert.equal(path.basename(r.file), "LocaForge-report-2026-10-10-120000.zip");
    assert.deepEqual(r.entries, ["report.txt", "about.json", "logs/server.log", "logs/launcher.log"]);
    const z = unzip(r.file);
    assert.match(z["report.txt"], /The editor froze on Haste/);
    assert.match(z["report.txt"], /LocaForge 0\.9\.0/);
    assert.equal(z["report.txt"].charCodeAt(0), 0xfeff);
    assert.deepEqual(JSON.parse(z["about.json"]).python, { ready: true });
    const all = Object.values(z).join("\n");
    assert.ok(!all.includes(os.homedir()), "the home folder leaked");
    assert.ok(!all.includes("AIzaSy"), "a key leaked");
    assert.ok(!all.includes("THISMUSTNEVERLEAVE"));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("route: POST /api/report writes logs/reports/… and answers where", async () => {
  await loadPlugins();
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  let file;
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/report`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "test report", diag: "UI: en" }) });
    const b = await res.json();
    file = b.file;
    assert.equal(res.status, 200);
    assert.equal(path.dirname(b.file), REPORTS_DIR);
    assert.ok(fs.existsSync(b.file));
    const z = unzip(b.file);
    assert.match(z["report.txt"], /test report/);
    assert.ok(JSON.parse(z["about.json"]).about?.version !== undefined);
  } finally {
    server.close();
    if (file) fs.rmSync(file, { force: true });
  }
});
