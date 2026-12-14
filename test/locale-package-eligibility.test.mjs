// The separate locale's two questions over the route the Install tab asks (DEF-13): `/api/separate-locale` answers for the
// install by default, and with `forPackage` for a player package, which brings its own BepInEx 5 — so this PC's game
// holding another mod's BepInEx 6 refuses the install (`bepinex6`) but not the package. The window asks both: the
// package's checkbox follows the package's answer. A stand-in Mono game with Unity Localization's DLLs; no project (the
// package's next refusal is then `no-project` — nothing under projects/ is written).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { loadPlugins } from "../src/plugins/load.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { LOCALE_SYSTEMS } from "../src/install/locale.mjs";
import { ROOT } from "../src/root.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, data) => { const f = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const APPID = `_test_locpkg_none_${process.pid}`;                    // never extracted: no project for it
let server, base, game;
before(async () => {
  await loadPlugins();
  game = tmp("lf-locpkg-");
  put(game, "Game.exe", "MZ");
  for (const n of ["UnityEngine.dll", ...LOCALE_SYSTEMS.ul.dlls]) put(game, `Game_Data/Managed/${n}`, "placeholder");
  put(game, "BepInEx/core/BepInEx.Core.dll", "another mod's BepInEx 6");
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); if (game) fs.rmSync(game, { recursive: true, force: true }); });

const ask = async (extra = {}) => (await fetch(base + "/api/separate-locale", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ appid: APPID, analysis: { engine: { name: "Unity" }, unity: { dataDir: path.join(game, "Game_Data") } }, target: "uk", ...extra }) })).json();

test("the install's question refuses another mod's BepInEx 6; the package's question doesn't count it", async () => {
  const install = await ask();
  assert.equal(install.supported, true);
  assert.deepEqual([install.eligible, install.reason], [false, "bepinex6"]);
  const pkg = await ask({ forPackage: true });
  assert.equal(pkg.eligible, false);
  assert.equal(pkg.reason, "no-project", "past the BepInEx check: the package's next question is the project");
  assert.ok(!fs.existsSync(path.join(ROOT, "projects", APPID)), "nothing written for it");
});
