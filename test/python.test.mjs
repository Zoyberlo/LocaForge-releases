// Python for Unity games, on demand (roadmap F1): with no usable Python the Unity paths answer "needPython" (no sample
// stored — the next call must extract), a failed tool says NEED_PYTHON, the Microsoft Store stub and a Python without
// UnityPy are skipped, and the /api/python routes report and manage what LocaForge installed. PATH is emptied for this
// file only (node --test runs each file in its own process), so no Python is found; nothing is downloaded here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { notThisPython, runPyScript, pythonCommands, NEED_PYTHON, localPythonExe } from "../src/server/util.mjs";
import { pythonStatus, pythonReady, PY_VERSION, enableSite } from "../src/server/python.mjs";
import { resetPythonInfo } from "../src/server/about.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = "_test_python_6161";
const dir = path.join(os.tmpdir(), `lf-python-${process.pid}`);
const ownPython = !!localPythonExe();          // LocaForge's own Python is installed in this checkout → it would be found
const saved = { PATH: process.env.PATH, LOCAFORGE_PYTHON: process.env.LOCAFORGE_PYTHON };
let server, base;
const analysis = { engine: { name: "Unity" }, unity: { dataDir: path.join(dir, "Game_Data") }, localization: { locales: ["en"] } };

before(async () => {
  fs.mkdirSync(analysis.unity.dataDir, { recursive: true });
  process.env.PATH = "";                       // no python / py / python3 / the Store stub
  delete process.env.LOCAFORGE_PYTHON;
  resetPythonInfo();
  await loadPlugins();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  process.env.PATH = saved.PATH;
  if (saved.LOCAFORGE_PYTHON !== undefined) process.env.LOCAFORGE_PYTHON = saved.LOCAFORGE_PYTHON;
  resetPythonInfo();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
});

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const post = async (p, body = {}) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("the Store stub and a Python without UnityPy are not the tools' Python; a real failure is", () => {
  assert.equal(notThisPython(9009, ""), true);
  assert.equal(notThisPython(1, "Python was not found; run without arguments to install from the Microsoft Store"), true);
  assert.equal(notThisPython(1, "Traceback …\nModuleNotFoundError: No module named 'UnityPy'"), true);
  assert.equal(notThisPython(1, "ModuleNotFoundError: No module named 'UnityPy.helpers'"), true);
  assert.equal(notThisPython(1, "ModuleNotFoundError: No module named 'lz4'"), false, "UnityPy is there, a dependency broke — say so");
  assert.equal(notThisPython(1, "KeyError: 'm_Script'"), false);
});

test("the embeddable Python's ._pth gets `import site` on its own line (CRLF as python.org ships it, or LF)", () => {
  const shipped = "python312.zip\r\n.\r\n\r\n# Uncomment to run site.main() automatically\r\n#import site\r\n";
  assert.equal(enableSite(shipped), "python312.zip\r\n.\r\n\r\n# Uncomment to run site.main() automatically\r\nimport site\r\n");
  assert.equal(enableSite("python312.zip\n.\n#  import site  \n"), "python312.zip\r\n.\r\nimport site\r\n");
  assert.equal(enableSite("python312.zip\r\n.\r\nimport site\r\n"), "python312.zip\r\n.\r\nimport site\r\n", "already on: unchanged");
  assert.equal(enableSite("#import sitecustomize\r\n"), "#import sitecustomize\r\n", "only the site line");
});

test("LocaForge's own Python comes first, then LOCAFORGE_PYTHON, then PATH", () => {
  process.env.LOCAFORGE_PYTHON = "C:/somewhere/python.exe";
  try {
    const cmds = pythonCommands();
    assert.equal(cmds[ownPython ? 1 : 0], "C:/somewhere/python.exe");
    if (ownPython) assert.equal(cmds[0], localPythonExe());
  } finally { delete process.env.LOCAFORGE_PYTHON; }
});

test("no Python at all: a tool fails with NEED_PYTHON, the status says not ready but installable", { skip: ownPython && "LocaForge's own Python is installed here" }, async () => {
  await assert.rejects(runPyScript("detect_langs.py", [dir, "en"]), (e) => e.message === NEED_PYTHON);
  resetPythonInfo();
  const st = await pythonStatus();
  assert.equal(st.ready, false);
  assert.equal(await pythonReady(), false);
  if (process.platform === "win32") { assert.equal(st.installable, true); assert.equal(st.offer, PY_VERSION); }
  assert.equal(st.local, false);
});

test("routes: a Unity game without Python → needPython, and no sample stored", { skip: ownPython && "LocaForge's own Python is installed here" }, async () => {
  resetPythonInfo();
  const r = await post("/api/project", { appid: APPID, name: "Python test", analysis, target: "uk" });
  assert.equal(r.status, 200);
  assert.equal(r.body.needPython, true);
  assert.equal(r.body.project, undefined);
  assert.equal(store.getSource(APPID), null, "a stored sample would never be extracted again");
  const again = await post("/api/refresh", { appid: APPID, name: "Python test", analysis });
  assert.deepEqual(again.body, { needPython: true });
  const inst = await post("/api/install-runtime", { appid: APPID, analysis, target: "uk" });
  assert.equal(inst.status, 200);
  assert.equal(inst.body.needPython, true);
});

test("routes: /api/python reports, no install running, removing nothing is fine", { skip: ownPython && "LocaForge's own Python is installed here" }, async () => {
  const st = await get("/api/python");
  assert.equal(st.status, 200);
  assert.equal(st.body.ready, false);
  assert.equal(st.body.installed, false);
  const prog = await get("/api/python/install-progress");
  assert.equal(prog.body.finished, true);
  assert.equal(prog.body.none, true);
  assert.deepEqual((await post("/api/python/cancel")).body, { cancelled: false });
  const rm = await post("/api/python/remove");
  assert.equal(rm.status, 200);
  assert.equal(rm.body.ready, false);
  assert.equal(fs.existsSync(path.join(ROOT, "tools", "python")), false);
});

test("the GUI's ask: NEED_PYTHON messages and needPython answers open one dialog, closing it answers every ask", async () => {
  const py = await import("../gui/src/lib/python.js");
  assert.equal(py.isNeedPython({ needPython: true }), true);
  assert.equal(py.isNeedPython(NEED_PYTHON), true);
  assert.equal(py.isNeedPython(new Error(NEED_PYTHON)), true);
  assert.equal(py.isNeedPython({ error: NEED_PYTHON }), true);
  assert.equal(py.isNeedPython("script failed: NEED_PYTHON later in the text"), false);
  assert.equal(py.isNeedPython(null), false);
  const one = py.askPython(), two = py.askPython();
  let open; py.pythonAsk.subscribe((v) => (open = v))();
  assert.ok(open, "the dialog is open");
  py.closePython(true);
  assert.deepEqual(await Promise.all([one, two]), [true, true]);
  py.pythonAsk.subscribe((v) => (open = v))();
  assert.equal(open, null);
  const three = py.askPython();
  py.closePython(false);
  assert.equal(await three, false);
});
