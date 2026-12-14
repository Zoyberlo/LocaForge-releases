// Inventory 34 (2026-12-11): the server's core. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { writeFileAtomic, runPyScript, localPythonExe } from "../src/server/util.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { ROOT } from "../src/root.mjs";
import { PY } from "./_python.mjs";

test("inventory 34: a Python that isn't there is passed over once — the next one's result, not 'script failed'", { skip: !PY || !!localPythonExe() }, async () => {
  const name = `_test_inv34_${process.pid}.py`, file = path.join(ROOT, "tools", name), was = process.env.LOCAFORGE_PYTHON;
  fs.writeFileSync(file, 'print("RESULT " + \'{"ok": 1}\')\n');
  process.env.LOCAFORGE_PYTHON = path.join(os.tmpdir(), "no-such-python", "python.exe");
  try { assert.deepEqual(await runPyScript(name, []), { ok: 1 }); }
  finally { fs.rmSync(file, { force: true }); if (was === undefined) delete process.env.LOCAFORGE_PYTHON; else process.env.LOCAFORGE_PYTHON = was; }
});

test("inventory 34: an atomic write waits for a file another program holds for a moment", { skip: process.platform !== "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv34-")), p = path.join(dir, "a.json");
  fs.writeFileSync(p, "old");
  const holder = spawn(process.execPath, ["-e", `const fs=require("fs");const fd=fs.openSync(${JSON.stringify(p)},"r");console.log("open");setTimeout(()=>fs.closeSync(fd),150)`]);
  try {
    await new Promise((ok) => holder.stdout.once("data", ok));
    writeFileAtomic(p, "new");
    assert.equal(fs.readFileSync(p, "utf8"), "new");
  } finally { holder.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("inventory 34: a request line no URL reads is answered 400, not left hanging", async () => {
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const answer = await new Promise((ok, no) => {
      const s = net.connect(server.address().port, "127.0.0.1", () => s.write("GET http://[::1/x HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"));
      let got = ""; s.on("data", (d) => (got += d)); s.on("end", () => ok(got)); s.on("error", no);
      setTimeout(() => { s.destroy(); ok(got); }, 3000);
    });
    assert.match(answer, /^HTTP\/1\.1 400/);
  } finally { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); }
});
