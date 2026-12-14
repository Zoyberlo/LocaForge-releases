// The Video page's player and subtitle list (2026-12-08): the file streamed in ranges, the cues with their translations,
// the preview copy taken only while it matches the file. No ffmpeg needed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import * as media from "../src/media/project.mjs";
import * as store from "../src/translate/store.mjs";
import { parseRange, streamFile } from "../src/server/util.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const ID = "media-5eed0b0a7c08";                     // this file's own (test files share projects/ and run together)
after(() => { try { fs.rmSync(store.paths(ID).dir, { recursive: true, force: true }); } catch { /* */ } });

test("Range: one range, the last n bytes, an open end, past the end, nonsense", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=500-", 1000), { start: 500, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=900-5000", 1000), { start: 900, end: 999 }, "an end past the file is cut");
  assert.deepEqual(parseRange("bytes=-5000", 1000), { start: 0, end: 999 });
  assert.equal(parseRange("bytes=1000-", 1000), false);
  assert.equal(parseRange("bytes=-0", 1000), false);
  assert.equal(parseRange("bytes=5-2", 1000), false);
  assert.equal(parseRange(undefined, 1000), null);
  assert.equal(parseRange("bytes=0-1,5-9", 1000), null, "several ranges: the whole file");
  assert.equal(parseRange("items=0-9", 1000), null);
});

test("streamFile: 200 with Accept-Ranges, 206 with the asked bytes, 416 past the end, HEAD without a body", async () => {
  const dir = store.paths(ID).dir;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "bytes.bin");
  fs.writeFileSync(file, Buffer.from("0123456789abcdef"));
  const server = http.createServer((req, res) => streamFile(req, res, file, "video/mp4"));
  const port = await listenLoopback(server);
  try {
    const url = `http://127.0.0.1:${port}/`;
    let r = await fetch(url);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.equal(await r.text(), "0123456789abcdef");
    r = await fetch(url, { headers: { Range: "bytes=2-5" } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get("content-range"), "bytes 2-5/16");
    assert.equal(await r.text(), "2345");
    r = await fetch(url, { headers: { Range: "bytes=-3" } });
    assert.equal(await r.text(), "def");
    r = await fetch(url, { headers: { Range: "bytes=16-" } });
    assert.equal(r.status, 416);
    assert.equal(r.headers.get("content-range"), "bytes */16");
    await r.arrayBuffer();
    r = await fetch(url, { method: "HEAD" });
    assert.equal(r.headers.get("content-length"), "16");
  } finally { server.close(); }
});

test("cuesView: every cue with its line's translation; a text said twice is one line; the played file is the project's own", () => {
  const dir = store.paths(ID).dir;
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, "clip.webm");
  fs.writeFileSync(video, "not really a video");
  const cues = [{ start: 0, end: 900, text: "Run!" }, { start: 1000, end: 2000, text: "Where to?" }, { start: 2500, end: 3000, text: "Run!" }];
  fs.writeFileSync(path.join(dir, "media.json"), JSON.stringify({ id: ID, name: "clip.webm", path: video,
    probe: { duration: 3000, video: { index: 0, codec: "vp9", width: 640, height: 360 }, audio: [], subs: [] }, cues, updated: 1 }));
  store.setSource(ID, "clip.webm", { source: "en", kind: "media", files: [{ file: "clip.webm", entries: [
    { key: store.textKey("Run!"), source: "Run!" }, { key: store.textKey("Where to?"), source: "Where to?" }] }] });
  store.setEntry(ID, "uk", "clip.webm", store.textKey("Run!"), "Тікай!", { mt: true });

  const v = media.cuesView(ID, "uk");
  assert.equal(v.file, "clip.webm");
  assert.deepEqual(v.cues.map((c) => [c.text, c.target, !!c.mt]), [["Run!", "Тікай!", true], ["Where to?", "", false], ["Run!", "Тікай!", true]]);
  assert.equal(v.cues[0].key, v.cues[2].key, "one line for the text said twice");
  assert.equal(media.cuesView("media-000000000000", "uk"), null);
  assert.throws(() => media.cuesView(ID, "../x"), (e) => e.code === "bad-target");

  // the player streams the video itself; a preview copy only while it was made from the file as it is now
  assert.deepEqual(media.playFile(ID), { file: video, type: "video/webm" });
  assert.equal(media.playFile(ID, "preview"), null);
  assert.equal(media.mediaSummary(ID).preview, false);
  const st = fs.statSync(video), m = JSON.parse(fs.readFileSync(path.join(dir, "media.json"), "utf8"));
  m.preview = { size: st.size, mtime: Math.round(st.mtimeMs) };
  fs.writeFileSync(path.join(dir, "media.json"), JSON.stringify(m));
  fs.writeFileSync(path.join(dir, "preview.mp4"), "copy");
  assert.deepEqual(media.playFile(ID, "preview"), { file: path.join(dir, "preview.mp4"), type: "video/mp4" });
  assert.equal(media.mediaSummary(ID).preview, true);
  fs.appendFileSync(video, " — changed");              // the file changed since: the copy is stale
  assert.equal(media.playFile(ID, "preview"), null);
  assert.equal(media.mediaSummary(ID).preview, false);
  assert.equal(media.playFile("media-000000000000"), null);
});
