// Inventory 12 (2026-12-05), the server routes and jobs: DEF-149..158. Each test failed on the code before its fix.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { EventEmitter } from "node:events";
import { handleRequest } from "../src/server/routes.mjs";
import { readBody, startJob } from "../src/server/util.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import * as store from "../src/translate/store.mjs";
import * as shots from "../src/shots/store.mjs";
import { buildGlossary } from "../src/translate/glossary.mjs";
import { ollamaReviewMany } from "../src/translate/review.mjs";
import { ROOT } from "../src/root.mjs";

const APP = "t12app", DMG = "t12dmg", JOB = "t12job";
const projects = path.join(ROOT, "projects");
let server, base;
const src = { source: "en", files: [{ file: "ui", entries: [{ key: "a", source: "Hello there" }, { key: "b", source: "World of Zoe" }] }] };
const wipe = () => {
  for (const id of [APP, DMG, JOB]) {
    fs.rmSync(path.join(projects, id), { recursive: true, force: true });
    fs.rmSync(path.join(projects, "_backups", id), { recursive: true, force: true });
  }
};
before(async () => {
  wipe();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
  store.setSource(APP, "Inv12", src);
});
after(() => { server?.close(); wipe(); });
const post = async (p, body, raw = null) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: raw ?? JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json().catch(() => null) }; };
const done = async (key) => { for (let i = 0; i < 200; i++) { const s = (await get(`/api/${key}`)).body; if (s?.finished) return s; await new Promise((r) => setTimeout(r, 50)); } throw new Error("job did not finish"); };

test("DEF-149: readBody keeps a letter that a chunk boundary cuts in two", async () => {
  const bytes = Buffer.from(JSON.stringify({ t: "Привіт, світе" }), "utf8");
  const cut = bytes.indexOf(0xd0) + 1;                        // between the two bytes of the first Cyrillic letter
  const req = new EventEmitter();
  const p = readBody(req);
  req.emit("data", bytes.subarray(0, cut)); req.emit("data", bytes.subarray(cut)); req.emit("end");
  assert.equal((await p).t, "Привіт, світе");
});

test("DEF-150: a local glossary build whose every request fails ends as an error and leaves the glossary", async () => {
  await assert.rejects(buildGlossary(["Hello there Zoe", "The Old Mill"], { model: "no-such-model-xyz" }));
  store.setGlossary(APP, [{ term: "Zoe", translation: "Зої", gender: "f", note: "" }]);
  assert.equal((await post("/api/glossary-build", { appid: APP, engine: "ollama:no-such-model-xyz" })).status, 200);
  const s = await done("glossary-progress?appid=" + APP);
  assert.ok(s.error, "the job fails");
  assert.deepEqual(store.getGlossary(APP).map((t) => t.term), ["Zoe"]);
});

test("DEF-151: a local review whose requests fail marks no line reviewed and ends with reason error", async () => {
  const items = ["a", "b", "c", "d"].map((key) => ({ key, source: "Open the door", target: "Відчини двері" }));
  const r = await ollamaReviewMany(items, "en", "uk", "nosuch-8b", {});
  assert.deepEqual(r.reviewed, []);
  assert.equal(r.reason, "error");
  assert.ok(r.error);
});

test("DEF-152: Reset on a project whose game.json is damaged copies the folder first", async () => {
  store.setSource(DMG, "Dmg", src);
  store.setEntry(DMG, "uk", "ui", "a", "Привіт");
  const g = store.paths(DMG).game, raw = fs.readFileSync(g);
  fs.writeFileSync(g, raw.subarray(0, raw.length - 20));
  const r = await post("/api/clear", { appid: DMG });
  assert.equal(r.status, 200);
  assert.equal(fs.existsSync(store.paths(DMG).dir), false);
  const copies = fs.readdirSync(path.join(projects, "_backups", DMG));
  assert.equal(copies.length, 1);
  const kept = JSON.parse(fs.readFileSync(path.join(projects, "_backups", DMG, copies[0], "locales", "uk.json"), "utf8"));
  assert.equal(kept.entries.ui.a, "Привіт");
});

test("DEF-153: Reset while a job of the game runs answers 409 and deletes nothing", async () => {
  store.setSource(JOB, "Job", src);
  let release; const gate = new Promise((r) => { release = r; });
  startJob("extract:" + JOB, () => gate);
  const r = await post("/api/clear", { appid: JOB });
  release();
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "job-running");
  assert.ok(fs.existsSync(store.paths(JOB).dir));
});

test("DEF-154: /api/locale-import takes an export over the 10 MB default", async () => {
  const entries = {}; const text = "Привіт, світе! ".repeat(12);
  for (let i = 0; i < 80000; i++) (entries.big ||= {})["k" + i] = text;
  const raw = JSON.stringify({ data: { meta: { target: "de" }, entries } });
  assert.ok(Buffer.byteLength(raw) > 12 * 1024 * 1024);
  const r = await post("/api/locale-import", null, raw);
  assert.equal(r.status, 200);
  assert.ok(store.getLocale(APP, "de"));
  fs.rmSync(path.join(store.paths(APP).localesDir, "de.json"), { force: true });
});

test("DEF-155: /api/save needs a string value and a line of the source", async () => {
  store.setEntry(APP, "uk", "ui", "a", "Привіт");
  const keep = () => store.getLocale(APP, "uk").entries.ui.a;
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "a" })).status, 400);
  assert.equal(keep(), "Привіт", "no value = no clear");
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "a", value: { x: 1 } })).status, 400);
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "a", value: 5 })).status, 400);
  assert.equal(keep(), "Привіт");
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "nope", key: "zzz", value: "x" })).status, 404);
  assert.equal(store.getLocale(APP, "uk").entries.nope, undefined);
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "a", value: "" })).status, 200);   // an explicit clear
  assert.ok(!keep());
});

test("DEF-156: glossary-save keeps only well-formed terms", async () => {
  const r = await post("/api/glossary-save", { appid: APP, terms: [null, { term: 5 }, "x", { term: "Zoe", translation: 7, gender: "f" }, { term: "  " }] });
  assert.equal(r.body.count, 1);
  assert.deepEqual(store.getGlossary(APP), [{ term: "Zoe", translation: "7", gender: "f" }]);
});

test("DEF-157: a route with no or a path-like appid answers 400 and writes nothing at the root of projects/", async () => {
  const stray = ["glossary.json", "qa-uk.json", "locales", "proof.json"].map((n) => path.join(projects, n));
  const before = stray.map((f) => fs.existsSync(f));
  for (const body of [{}, { appid: ".." }, { appid: "" }, { appid: "a/b" }]) {
    for (const p of ["/api/glossary-save", "/api/qa", "/api/proof-round", "/api/spell/words"]) {
      assert.equal((await post(p, body)).status, 400, `${p} ${JSON.stringify(body)}`);
    }
  }
  assert.equal((await get("/api/glossary?appid=..")).status, 400);
  assert.deepEqual(stray.map((f) => fs.existsSync(f)), before);
});

test("DEF-158: shots detach needs a key (or all: true); attach refuses lines the source lacks", async () => {
  const tmp = shots.saveTemp(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("inv12-" + process.pid)]));
  try {
    assert.equal((await post("/api/shots/attach", { appid: APP, id: tmp.id, lines: [{ file: "ghost", key: "x" }] })).status, 404);
    assert.deepEqual(shots.getShots(APP).lines, {});
    assert.equal((await post("/api/shots/attach", { appid: APP, id: tmp.id, lines: [{ file: "ui", key: "a" }, { file: "ui", key: "b" }, { file: "ghost", key: "x" }] })).status, 200);
    assert.equal(Object.keys(shots.getShots(APP).lines).length, 2);
    assert.equal((await post("/api/shots/detach", { appid: APP, id: tmp.id, file: "ui" })).status, 400);
    assert.equal(Object.keys(shots.getShots(APP).lines).length, 2, "a missing key detaches nothing");
    assert.equal((await post("/api/shots/detach", { appid: APP, id: tmp.id, file: "ui", key: "a" })).status, 200);
    assert.equal(Object.keys(shots.getShots(APP).lines).length, 1);
    assert.equal((await post("/api/shots/detach", { appid: APP, id: tmp.id, all: true })).status, 200);
    assert.deepEqual(shots.getShots(APP).lines, {});
  } finally { fs.rmSync(tmp.file, { force: true }); }
});

test("DEF-202: a body over a route's limit answers 413 too-large, not a reset connection; the next request works", async () => {
  const raw = JSON.stringify({ appid: APP, locale: "uk", file: "ui", key: "a", value: "x".repeat(11 * 1024 * 1024) });
  const r = await post("/api/save", null, raw);               // /api/save keeps the 10 MB default
  assert.equal(r.status, 413);
  assert.equal(r.body?.code, "too-large");
  assert.equal(r.body?.limitMb, 10);
  assert.equal(store.getLocale(APP, "uk")?.entries?.ui?.a, undefined);   // nothing written
  assert.equal((await post("/api/save", { appid: APP, locale: "uk", file: "ui", key: "a", value: "Привіт" })).status, 200);
});

test("DEF-202: readBody past its limit keeps nothing and rejects at the end with too-large", async () => {
  const req = new EventEmitter();
  const p = readBody(req, 8);
  req.emit("data", Buffer.from('{"a":"0123456789"}')); req.emit("end");
  await assert.rejects(p, (e) => e.code === "too-large");
});
