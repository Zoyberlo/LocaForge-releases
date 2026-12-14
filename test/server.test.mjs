import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { guardOrigin, parsePyResult, writeFileAtomic } from "../src/server/util.mjs";
import { gameConfigPath } from "../src/translate/config.mjs";

// Minimal req/res doubles for guardOrigin (it only reads headers + writes a status on rejection).
function mkReq(headers = {}, method = "GET") { return { headers, method }; }
function mkRes() {
  return { code: null, body: "", ended: false,
    writeHead(c) { this.code = c; }, end(b) { this.body = b || ""; this.ended = true; } };
}

test("guardOrigin allows a same-origin loopback request", () => {
  const res = mkRes();
  assert.equal(guardOrigin(mkReq({ host: "127.0.0.1:8731", "sec-fetch-site": "same-origin" }, "GET"), res), true);
  assert.equal(res.code, null);
});

test("guardOrigin allows a request with no Origin / no Sec-Fetch (curl, our own fetch)", () => {
  assert.equal(guardOrigin(mkReq({ host: "localhost:8731" }, "POST"), mkRes()), true);
});

test("guardOrigin blocks a non-loopback Host (DNS-rebinding)", () => {
  const res = mkRes();
  assert.equal(guardOrigin(mkReq({ host: "evil.example" }, "GET"), res), false);
  assert.equal(res.code, 403);
});

test("guardOrigin blocks a cross-site request via Sec-Fetch-Site (covers GET side effects)", () => {
  const res = mkRes();
  assert.equal(guardOrigin(mkReq({ host: "127.0.0.1:8731", "sec-fetch-site": "cross-site" }, "GET"), res), false);
  assert.equal(res.code, 403);
});

test("guardOrigin blocks a POST from a cross-origin page", () => {
  const res = mkRes();
  assert.equal(guardOrigin(mkReq({ host: "127.0.0.1:8731", origin: "http://evil.example" }, "POST"), res), false);
  assert.equal(res.code, 403);
});

test("parsePyResult extracts the sentinel-wrapped RESULT even amid stray stdout", () => {
  const out = "junk from a C lib\nPROGRESS 3 10\n@@LF_RESULT@@{\"entries\":42}@@LF_END@@\ntrailing\n";
  assert.deepEqual(parsePyResult(out), { entries: 42 });
});

test("parsePyResult takes the LAST sentinel payload and returns null when none/corrupt", () => {
  assert.deepEqual(parsePyResult("@@LF_RESULT@@{\"a\":1}@@LF_END@@@@LF_RESULT@@{\"a\":2}@@LF_END@@"), { a: 2 });
  assert.equal(parsePyResult("no result here"), null);
  assert.equal(parsePyResult("@@LF_RESULT@@not json@@LF_END@@"), null);
});

test("parsePyResult still accepts the legacy 'RESULT {…}' line", () => {
  assert.deepEqual(parsePyResult("PROGRESS 1 1\nRESULT {\"legacy\":true}\n"), { legacy: true });
});

test("gameConfigPath sanitizes appid — no directory traversal", () => {
  const evil = gameConfigPath("../../../../etc/passwd");
  assert.ok(evil.includes(path.join("configs", "plugins", "games")), "stays under configs/plugins/games");
  assert.ok(!evil.includes(".."), "no .. survives sanitization");
});

test("writeFileAtomic writes, overwrites, and leaves no temp file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-atomic-"));
  const p = path.join(dir, "sub", "data.json");
  writeFileAtomic(p, JSON.stringify({ v: 1 }));
  assert.deepEqual(JSON.parse(fs.readFileSync(p, "utf8")), { v: 1 });
  writeFileAtomic(p, JSON.stringify({ v: 2 }));
  assert.deepEqual(JSON.parse(fs.readFileSync(p, "utf8")), { v: 2 });
  assert.deepEqual(fs.readdirSync(path.dirname(p)).filter((f) => f.endsWith(".tmp")), [], "no .tmp left behind");
  fs.rmSync(dir, { recursive: true, force: true });
});
