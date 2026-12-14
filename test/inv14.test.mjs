// Inventory 14 (2026-12-05), the GUI pages against the routes: DEF-174..184 (+ DEF-191 from the review of them) — what Node can test of their fixes. Each test
// failed on the code before its fix. GamePage's (DEF-175, 176's wording, 178, 183, 184), VideoPage's (DEF-179) and
// TextSources' (DEF-182) parts live in Svelte components: checked by the build, not here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { handleRequest } from "../src/server/routes.mjs";
import { startJob, jobStatus } from "../src/server/util.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { fill } from "../gui/src/lib/fill.js";

globalThis.window ??= {};
const { get } = await import("svelte/store");   // the root's Svelte: a checkout without gui/node_modules (CI runs the tests first) has no other (DEF-246)
const notify = await import("../gui/src/lib/notify.js");
const stores = await import("../gui/src/stores.js");

const APP = "t14job";
const projects = path.join(ROOT, "projects");
let server, base;
const src = { source: "en", files: [{ file: "ui", entries: [{ key: "a", source: "Hello there" }, { key: "b", source: "World of Zoe" }] }] };
const wipe = () => {
  fs.rmSync(path.join(projects, APP), { recursive: true, force: true });
  fs.rmSync(path.join(projects, "_backups", APP), { recursive: true, force: true });
};
before(async () => {
  wipe();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); wipe(); });
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("DEF-174: Enter on a button of the dialog answers nothing itself — the button's click does", () => {
  const confirm = { kind: "confirm", msg: "Reset?" }, choose = { kind: "choose", options: [{ value: "a" }, { value: "b" }] };
  assert.equal(notify.enterAnswer(confirm, { onDialogButton: true }), null, "a focused Cancel: its own click answers false");
  assert.deepEqual(notify.enterAnswer(confirm, {}), { value: true }, "elsewhere Enter is OK, as before");
  assert.deepEqual(notify.enterAnswer(choose, { chooseVal: "b" }), { value: "b" });
  assert.equal(notify.enterAnswer(choose, { onDialogButton: true, chooseVal: "b" }), null);
  assert.equal(notify.enterAnswer(null, {}), null);
});

test("DEF-176: a job's failure keeps its code beside its text (an Unreal install while the game holds its paks)", async () => {
  startJob("install:" + APP, async () => { throw Object.assign(new Error("the game is using 1 of the translation's files"), { code: "in-use" }); });
  for (let i = 0; i < 50 && !jobStatus("install:" + APP).finished; i++) await new Promise((r) => setTimeout(r, 10));
  const s = jobStatus("install:" + APP);
  assert.equal(s.code, "in-use");
  assert.match(s.error, /using 1/);
  startJob("install:" + APP + "b", async () => { throw new Error("plain"); });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal("code" in jobStatus("install:" + APP + "b"), false, "no code: none in the status");
});

test("DEF-177: the library's install mark follows the game page — for a game the library check saw", () => {
  stores.gameInfo.set({ 42: { uk: false, installed: false }, x: { uk: true } });
  stores.setInstalledMark(42, true);
  assert.equal(get(stores.gameInfo)["42"].installed, true);
  assert.equal(get(stores.gameInfo)["42"].uk, false, "the rest of the entry stays");
  stores.setInstalledMark("42", false);
  assert.equal(get(stores.gameInfo)["42"].installed, false);
  stores.setInstalledMark("nope", true);
  assert.equal(get(stores.gameInfo).nope, undefined, "a game the check hasn't seen: it fills the rest itself");
});

test("DEF-180: a value with $$ / $& / $` is put in as it is", () => {
  assert.equal(fill("Launched {name}", { name: "Cash$$ Tycoon" }), "Launched Cash$$ Tycoon");
  assert.equal(fill("Failed: {msg}", { msg: "C:\\games\\A$&B" }), "Failed: C:\\games\\A$&B");
  assert.equal(fill("{a} and {a} — $`", { a: "$`x" }), "$`x and $`x — $`");
  assert.equal(fill("{n} lines", { n: 3 }), "3 lines");
  assert.equal(fill("no vars", undefined), "no vars");
});

test("DEF-181: a restore, an import or a merge while a job of the game runs answers 409 and changes nothing", async () => {
  store.setSource(APP, "Inv14", src);
  store.setEntry(APP, "uk", "ui", "a", "Привіт");
  store.setEntry(APP, "de", "ui", "b", "Welt");
  assert.ok(store.snapshot(APP, "re-extract"));
  const copy = store.exportProject(APP);
  const snaps = store.listSnapshots(APP);
  let release; const gate = new Promise((r) => { release = r; });
  startJob("review:" + APP, () => gate);
  try {
    const calls = [
      ["/api/snapshot-restore", { appid: APP, id: snaps[0].id }],
      ["/api/project-restore", { appid: APP, copy }],
      ["/api/locale-import", { appid: APP, locale: "uk", data: { entries: { ui: { a: "Інше" } } }, mode: "replace" }],
      ["/api/locale-merge", { appid: APP, locale: "uk", from: "de", mode: "fill" }],
    ];
    for (const [route, body] of calls) {
      const r = await post(route, body);
      assert.equal(r.status, 409, route);
      assert.equal(r.body.code, "job-running", route);
    }
    assert.equal(store.getLocale(APP, "uk").entries.ui.a, "Привіт");
    assert.equal(store.getLocale(APP, "uk").entries.ui.b, undefined, "no merge");
    assert.equal(store.listSnapshots(APP).length, snaps.length, "no copy made either");
  } finally { release(); }
  await new Promise((r) => setTimeout(r, 20));
  const r = await post("/api/locale-merge", { appid: APP, locale: "uk", from: "de", mode: "fill" });
  assert.equal(r.status, 200, "once the job ended it goes");
});

test("DEF-191: a game added from a folder (no appid) is analyzed — an empty appid is none, not a bad one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-noappid-"));
  try {
    const r = await fetch(`${base}/api/analyze?path=${encodeURIComponent(dir)}&target=uk&appid=`);
    assert.notEqual(r.status, 400, "the window's own request for such a game");
    const f = await fetch(`${base}/api/fonts?appid=&engine=Unity`);
    assert.equal(f.status, 200);
    assert.equal((await fetch(`${base}/api/fonts?appid=..&engine=Unity`)).status, 400, "a path-like one is still refused");
    assert.equal((await post("/api/qa", { appid: "" })).status, 400, "a route that needs one still says so");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
