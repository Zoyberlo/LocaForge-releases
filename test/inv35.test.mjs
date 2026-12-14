// Inventory 35 (2026-12-11): the install record, downloads. Each case failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { applyTree, removeRecorded, readRecord } from "../src/install/record.mjs";
import { downloadFile } from "../src/download.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv35-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (dir, files) => { for (const [r, v] of Object.entries(files)) { const p = path.join(dir, ...r.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); } };
let n = 0;
const pair = (game, stage) => { const g = path.join(tmp, `g${++n}`), s = path.join(tmp, `s${n}`); put(g, game); put(s, stage); return [g, s]; };

test("inventory 35: a replaced file whose folder is gone doesn't block the removal; a lost backup is said, not skipped", () => {
  const [g, s] = pair({ "Game.exe": "MZ", "cfg/x.ini": "theirs" }, { "cfg/x.ini": "ours" });
  applyTree(g, s, { rewrites: ["cfg/x.ini"] });
  fs.rmSync(path.join(g, "cfg"), { recursive: true });
  const r = removeRecorded(g);
  assert.deepEqual(r.failed, []);
  assert.equal(readRecord(g), null);
  const [g2, s2] = pair({ "Game.exe": "MZ", "a.txt": "original" }, { "a.txt": "ours" });
  applyTree(g2, s2);
  fs.rmSync(path.join(g2, ".locaforge", "backup", "a.txt"));
  assert.deepEqual(removeRecorded(g2).noBackup, ["a.txt"]);
});

test("inventory 35: a record's entry outside the game is never followed", () => {
  const [g, s] = pair({ "Game.exe": "MZ" }, { "new.txt": "ours" });
  applyTree(g, s);
  const victim = path.join(tmp, "victim.txt");
  fs.writeFileSync(victim, "keep me");
  const file = path.join(g, ".locaforge", "install.json"), rec = JSON.parse(fs.readFileSync(file, "utf8"));
  rec.created.push(`../${path.basename(victim)}`);
  fs.writeFileSync(file, JSON.stringify(rec));
  removeRecorded(g);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
});

test("inventory 35: a download that goes silent ends; a pin that isn't a hash is refused", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/silent") { res.writeHead(200, { "Content-Length": "100000" }); res.write("0123456789"); return; }
    res.writeHead(200, { "Content-Length": "2" }); res.end("ok");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(downloadFile(`${base}/ok`, path.join(tmp, "a.bin"), { expect: { sha256: "deadbeef" } }), /broken pin/);
    await assert.rejects(downloadFile(`${base}/silent`, path.join(tmp, "b.bin"), { stallMs: 300 }), (e) => e.code === "STALLED");
    assert.equal(fs.existsSync(path.join(tmp, "b.bin")), false);
  } finally { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); }
});
