// DEF-186 — the author's call (2026-12-05): the downloaded tools are checked against a pinned list (src/pins.json,
// scripts/pins.mjs), a pinned file that arrives different is refused, and only a pinned release that is gone falls back.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { downloadFile } from "../src/download.mjs";
import { pins, pinnedAsset, pinnedFirst, gone } from "../src/pins.mjs";
import { MODELS } from "../src/media/tools.mjs";
import { PY_VERSION } from "../src/server/python.mjs";

test("the pinned list covers every model, the VAD, the three whisper.cpp builds, ffmpeg per system, get-pip and the embeddable Python", () => {
  const p = pins();
  const commitUrl = /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\//;
  for (const m of MODELS) {
    const x = p.models?.[m.name];
    assert.ok(x, m.name);
    assert.match(x.url, commitUrl);
    assert.match(x.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Math.abs(x.size - m.size) / m.size < 0.02, `${m.name}: ${x.size} vs the list's ${m.size}`);
  }
  assert.match(p.vad.url, commitUrl);
  assert.match(p.vad.sha256, /^[0-9a-f]{64}$/);
  for (const re of [/^whisper-bin-x64\.zip$/, /^whisper-cublas-12[\d.]*-bin-x64\.zip$/, /^whisper-bin-ubuntu-x64\.tar\.gz$/]) {
    const a = pinnedAsset(p.whisper, re);
    assert.ok(a, String(re));
    assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(a.browser_download_url, `https://github.com/ggml-org/whisper.cpp/releases/download/${p.whisper.tag}/${a.name}`);
  }
  assert.match(p.ffmpeg.tag, /^autobuild-/, "a dated build: BtbN's `latest` changes its files every day");
  assert.ok(pinnedAsset(p.ffmpeg, /-win64-gpl-shared-[\d.]+\.zip$/));
  assert.ok(pinnedAsset(p.ffmpeg, /-linux64-gpl-shared-[\d.]+\.tar\.xz$/));
  assert.match(p.getPip.url, /^https:\/\/raw\.githubusercontent\.com\/pypa\/get-pip\/[0-9a-f]{40}\/public\/get-pip\.py$/);
  assert.match(p.getPip.gitBlob, /^[0-9a-f]{40}$/);
  // the embeddable Python: the version the installer takes, with python.org's size and checksum (MD5 for 3.12.8)
  assert.equal(p.python?.version, PY_VERSION, "scripts/pins.mjs after a PY_VERSION change");
  assert.equal(p.python.url, `https://www.python.org/ftp/python/${PY_VERSION}/python-${PY_VERSION}-embed-amd64.zip`);
  assert.ok(p.python.size > 5e6 && (/^[0-9a-f]{64}$/.test(p.python.sha256 || "") || /^[0-9a-f]{32}$/.test(p.python.md5 || "")));
});

test("a pinned download is refused unless it is exactly the pinned file; a missing one carries its status", async () => {
  const body = Buffer.from("the pinned file\n".repeat(100));
  const srv = http.createServer((req, res) => {
    if (req.url === "/gone") { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-length": body.length }); res.end(body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-pins-"));
  const sha256 = crypto.createHash("sha256").update(body).digest("hex");
  const gitBlob = crypto.createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
  try {
    const ok = path.join(dir, "ok.bin");
    await downloadFile(`${base}/f`, ok, { expect: { size: body.length, sha256 } });
    assert.ok(fs.existsSync(ok));
    await downloadFile(`${base}/f`, path.join(dir, "blob.bin"), { expect: { size: body.length, gitBlob } });
    const md5 = crypto.createHash("md5").update(body).digest("hex");
    await downloadFile(`${base}/f`, path.join(dir, "md5.bin"), { expect: { size: body.length, md5 } });
    for (const expect of [{ sha256: "0".repeat(64) }, { gitBlob: "0".repeat(40) }, { md5: "0".repeat(32) }, { size: body.length + 1, sha256 }]) {
      const dest = path.join(dir, "bad.bin");
      await assert.rejects(downloadFile(`${base}/f`, dest, { expect }), (e) => e.code === "download-damaged");
      assert.ok(!fs.existsSync(dest) && !fs.existsSync(dest + ".part"), "nothing left under the name");
    }
    await assert.rejects(downloadFile(`${base}/gone`, path.join(dir, "g.bin")), (e) => e.status === 404 && gone(e));
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the pinned install first; the newest only when the pinned file is gone — never when it arrived different", async () => {
  let newest = 0;
  const latest = async () => { newest++; return { name: "newest" }; };
  assert.deepEqual(await pinnedFirst(async () => ({ name: "pinned" }), latest), { name: "pinned", pinned: true });
  assert.deepEqual(await pinnedFirst(async () => { throw Object.assign(new Error("HTTP 404"), { status: 404 }); }, latest), { name: "newest", pinned: false });
  assert.equal(newest, 1);
  await assert.rejects(pinnedFirst(async () => { throw Object.assign(new Error("damaged"), { code: "download-damaged" }); }, latest), /damaged/);
  assert.equal(newest, 1, "a different pinned file is never swapped for another");
  assert.deepEqual(await pinnedFirst(null, latest), { name: "newest", pinned: false });   // no pin at all
});
