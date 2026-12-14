import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { portCandidates, probeTargets, pinnedPort, bindServer, readServerInfo, writeServerInfo, listenLoopback, DEFAULT_PORT, FALLBACK_PORTS, BAD_PORTS } from "../src/server/port.mjs";

// A stand-in for http.Server whose listen() fails with a chosen error code for chosen ports — lets us test
// EACCES (a Windows-reserved port range) on any machine.
// `zero` = the ports the OS hands out for port 0, in turn (then 54321).
function fakeServer(failures = {}, zero = []) {
  const s = new EventEmitter();
  s.attempts = [];
  s.closed = 0;
  let bound = null;
  s.listen = (port) => {
    s.attempts.push(port);
    setImmediate(() => {
      const code = failures[port];
      if (code) { const e = new Error(code); e.code = code; s.emit("error", e); return; }
      bound = port === 0 ? (zero.shift() ?? 54321) : port;
      s.emit("listening");
    });
  };
  s.close = (cb) => { s.closed++; bound = null; setImmediate(() => cb?.()); };
  s.address = () => ({ port: bound });
  return s;
}

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const occupy = (port) => new Promise((resolve) => { const s = http.createServer().listen(port, "127.0.0.1", () => resolve(s)); });
const closeAll = (...servers) => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r()))));

test("a pinned port (LOCAFORGE_PORT) probes only itself; otherwise the remembered port, the default, a fallback", () => {
  assert.equal(pinnedPort("7731"), 7731);
  assert.equal(pinnedPort(""), null);
  assert.equal(pinnedPort("abc"), null);
  assert.equal(pinnedPort("70000"), null);
  assert.deepEqual(probeTargets({ envPort: "7731", lastPort: 18731 }), [7731]);     // never the user's app on 18731
  assert.deepEqual(probeTargets({ lastPort: 18731 }), [18731, DEFAULT_PORT, 28731]);
  assert.deepEqual(probeTargets({}), [DEFAULT_PORT, 18731, 28731]);
});

test("portCandidates: the remembered port, then default + fallbacks — deduped, invalid dropped; a pinned port alone", () => {
  assert.deepEqual(portCandidates(), [DEFAULT_PORT, ...FALLBACK_PORTS]);
  assert.deepEqual(portCandidates({ lastPort: 18731 }), [18731, DEFAULT_PORT, 28731, 38731, 48731]);
  assert.deepEqual(portCandidates({ envPort: "abc", lastPort: 0 }), [DEFAULT_PORT, ...FALLBACK_PORTS]);
  assert.deepEqual(portCandidates({ lastPort: DEFAULT_PORT }), [DEFAULT_PORT, ...FALLBACK_PORTS]);
  // LOCAFORGE_PORT: never the remembered port, 8731 or the fallbacks — the user's app looks there (2026-11-28)
  assert.deepEqual(portCandidates({ envPort: "9000", lastPort: 18731 }), [9000]);
  assert.deepEqual(portCandidates({ envPort: String(DEFAULT_PORT), lastPort: 18731 }), [DEFAULT_PORT]);
});

test("a port fetch() and the window refuse is never used: not remembered, not the OS's pick (DEF-122)", async () => {
  assert.ok([6000, 6666, 10080].every((p) => BAD_PORTS.has(p)) && !BAD_PORTS.has(DEFAULT_PORT) && FALLBACK_PORTS.every((p) => !BAD_PORTS.has(p)));
  assert.deepEqual(portCandidates({ lastPort: 6666 }), [DEFAULT_PORT, ...FALLBACK_PORTS], "a remembered bad port is dropped");
  // the OS hands out 6667, then 10080, then a good one: the bad ones are given back and another is picked
  const s = fakeServer({ [DEFAULT_PORT]: "EACCES" }, [6667, 10080, 40123]);
  const r = await bindServer(s, [DEFAULT_PORT]);
  assert.deepEqual([r.port, s.attempts, s.closed], [40123, [DEFAULT_PORT, 0, 0, 0], 2]);
  // a real server through listenLoopback: fetch() reaches it
  const srv = http.createServer((req, res) => res.end("ok"));
  const port = await listenLoopback(srv);
  try {
    assert.ok(!BAD_PORTS.has(port));
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  } finally { await closeAll(srv); }
});

test("a pinned port the OS refuses → an OS-assigned port, not the user's usual ones", async () => {
  const s = fakeServer({ 17731: "EACCES" });
  const r = await bindServer(s, portCandidates({ envPort: "17731", lastPort: 7731 }));
  assert.deepEqual(s.attempts, [17731, 0], "7731 (the user's remembered port), 8731 and the fallbacks are never tried");
  assert.equal(r.port, 54321);
  assert.deepEqual(r.skipped, [{ port: 17731, code: "EACCES" }]);
});

test("bindServer skips a port the OS refuses (EACCES) and takes the next candidate", async () => {
  const s = fakeServer({ 8731: "EACCES" });
  const r = await bindServer(s, [8731, 18731]);
  assert.equal(r.port, 18731);
  assert.deepEqual(r.skipped, [{ port: 8731, code: "EACCES" }]);
  assert.equal(s.listenerCount("error"), 0, "no stale listeners left behind");
});

test("bindServer falls back to an OS-assigned port when every candidate is refused", async () => {
  const s = fakeServer({ 8731: "EACCES", 18731: "EACCES", 28731: "EADDRINUSE" });
  const r = await bindServer(s, [8731, 18731, 28731]);
  assert.equal(r.port, 54321);
  assert.deepEqual(s.attempts, [8731, 18731, 28731, 0]);
  assert.equal(r.skipped.length, 3);
});

test("bindServer reclaims only the FIRST candidate, once, and never for EACCES", async () => {
  const calls = [];
  const s = fakeServer({ 8731: "EACCES", 18731: "EADDRINUSE" });
  const r = await bindServer(s, [8731, 18731, 28731], { reclaim: async (p) => calls.push(p) });
  assert.equal(r.port, 28731);
  assert.deepEqual(calls, [], "EACCES is not a busy port — nothing to reclaim; 18731 is not first");
});

test("bindServer: a really busy first port is reclaimed, then retried", async () => {
  const port = await freePort();
  const holder = await occupy(port);
  const server = http.createServer();
  let reclaimed = 0;
  const r = await bindServer(server, [port], { reclaim: async () => { reclaimed++; await closeAll(holder); } });
  assert.equal(r.port, port);
  assert.equal(reclaimed, 1);
  await closeAll(server);
});

test("bindServer: a really busy port without reclaim moves on (real sockets)", async () => {
  const port = await freePort();
  const holder = await occupy(port);
  const server = http.createServer();
  const r = await bindServer(server, [port]);
  assert.notEqual(r.port, port);
  assert.deepEqual(r.skipped, [{ port, code: "EADDRINUSE" }]);
  await closeAll(server, holder);
});

test("server info: write → read round-trip; missing, corrupt or invalid → null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-port-"));
  const file = path.join(dir, "logs", "server.json");
  assert.equal(readServerInfo(file), null);
  writeServerInfo({ port: 18731, pid: 1, version: "v" }, file);
  const info = readServerInfo(file);
  assert.equal(info.port, 18731);
  assert.equal(info.version, "v");
  fs.writeFileSync(file, "{ nope");
  assert.equal(readServerInfo(file), null);
  fs.writeFileSync(file, JSON.stringify({ port: 70000 }));
  assert.equal(readServerInfo(file), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
