// The Video page's transcript (2026-12-08): the recognized text fixed by hand (the translation follows, marked "check
// it"), a Russian transcript (kept, exported as it is, never translated), the subtitles' colours / background, an export
// copied where the user picks, and — when this PC has ffmpeg — a Russian subtitle track read as a transcript and a copy
// with a switchable subtitle track (MKV), both checked with ffprobe.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as media from "../src/media/project.mjs";
import * as subs from "../src/media/subs.mjs";
import * as tools from "../src/media/tools.mjs";
import * as store from "../src/translate/store.mjs";

const ID = "media-7a11ce0b0e01", RU = "media-7a11ce0b0e02";   // this file's own
let realId = null;                                    // the ffmpeg test's project (its id is its file's)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-transcript-"));
after(() => {
  for (const id of [ID, RU, realId].filter(Boolean)) try { fs.rmSync(store.paths(id).dir, { recursive: true, force: true }); } catch { /* */ }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function project(id, cues, origin) {
  const dir = store.paths(id).dir;
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, "clip.webm");
  fs.writeFileSync(video, "not really a video");
  fs.writeFileSync(path.join(dir, "media.json"), JSON.stringify({ id, name: "clip.webm", path: video, origin,
    probe: { duration: 9000, video: { index: 0, codec: "vp9", width: 640, height: 360 }, audio: [], subs: [] }, cues, updated: 1 }));
  return dir;
}

test("toAss: the default look is the old line; a colour, an outline / a box / a solid box in the asked colour", () => {
  const line = (style) => subs.toAss([{ start: 0, end: 1000, text: "Hi" }], { width: 1920, height: 1080, ...style }).split("\n").find((l) => l.startsWith("Style:"));
  assert.equal(line({}), "Style: Default,Arial,59,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,4,1,2,54,54,54,1");
  const ol = line({ color: "#FFFF00", backColor: "#00ff00" }).split(",");
  assert.deepEqual([ol[3], ol[5], ol[6], ol[15], ol[17]], ["&H0000FFFF", "&H0000FF00", "&H8000FF00", "1", "1"], "yellow text, a green outline, its shadow at half");
  const box = line({ back: "box", backColor: "#0000ff" }).split(",");
  assert.deepEqual([box[5], box[15], box[16], box[17]], ["&H66FF0000", "3", "12", "0"], "BorderStyle 3: the box = OutlineColour, 60 % opaque; padding; no shadow");
  const solid = line({ back: "solid", backColor: "#ff0000" }).split(",");
  assert.equal(solid[5], "&H000000FF", "an opaque red box");
  assert.equal(line({ color: "red; x", back: "neon", backColor: "#12" }), line({}), "anything else is the default look");
  assert.deepEqual(subs.subLook({ color: "#ABCDEF" }), { color: "#abcdef", back: "outline", backColor: "#000000" });
});

test("editCue: one cue fixed; its translation follows to the new text, marked stale; the same words elsewhere keep theirs", () => {
  project(ID, [{ start: 0, end: 900, text: "Run!" }, { start: 1000, end: 2000, text: "Were to?" }, { start: 2500, end: 3000, text: "Run!" }],
    { kind: "whisper", model: "base", lang: "en" });
  store.setSource(ID, "clip.webm", { source: "en", kind: "media", files: [{ file: "clip.webm", entries: [
    { key: store.textKey("Run!"), source: "Run!" }, { key: store.textKey("Were to?"), source: "Were to?" }] }] });
  store.setEntry(ID, "uk", "clip.webm", store.textKey("Were to?"), "Куди?");
  store.setEntry(ID, "uk", "clip.webm", store.textKey("Run!"), "Тікай!", { mt: true });

  const r = media.editCue(ID, 1, "  Where   to? ");
  assert.equal(r.cue.text, "Where to?", "spaces tidied");
  let v = media.cuesView(ID, "uk");
  assert.deepEqual(v.cues.map((c) => [c.text, c.target, !!c.stale, !!c.edited]),
    [["Run!", "Тікай!", false, false], ["Where to?", "Куди?", true, true], ["Run!", "Тікай!", false, false]]);
  assert.ok(!store.getSource(ID).files[0].entries.some((e) => e.source === "Were to?"), "the misheard text is no line any more");

  media.editCue(ID, 2, "Run, now!");                  // one of two cues of a text: the other keeps the line
  v = media.cuesView(ID, "uk");
  assert.deepEqual(v.cues.map((c) => [c.text, c.target, !!c.mt]), [["Run!", "Тікай!", true], ["Where to?", "Куди?", false], ["Run, now!", "Тікай!", true]]);
  assert.equal(v.cues[2].stale, true);
  store.setEntry(ID, "uk", "clip.webm", v.cues[2].key, "Тікай, зараз!");   // saving it again = checked
  assert.equal(media.cuesView(ID, "uk").cues[2].stale, undefined);

  media.editCue(ID, 0, "Where to?");                   // into a text that has its own translation: that one stays
  assert.equal(media.cuesView(ID, "uk").cues[0].target, "Куди?");
  assert.throws(() => media.editCue(ID, 1, "   "), (e) => e.code === "empty-text");
  assert.throws(() => media.editCue(ID, 9, "x"), (e) => e.code === "bad-cue");
  assert.throws(() => media.editCue(ID, "1; x", "x"), (e) => e.code === "bad-cue");
  assert.equal(media.editCue(ID, 1, "Where to?").cue.text, "Where to?", "the same text: nothing to do");
});

test("a cue's time nudged within its neighbours; a cue removed; a moved index refused", async () => {
  project(ID, [{ start: 0, end: 900, text: "Run!" }, { start: 1000, end: 2000, text: "Where to?" }, { start: 2500, end: 3000, text: "Run!" },
    { start: 4000, end: 5000, text: "Uh." }], { kind: "whisper", model: "base", lang: "en" });
  media.editCue(ID, 0, "Run!");                          // the store's lines from these cues (a no-op edit doesn't sync)
  media.editCue(ID, 3, { text: "Uh!" });
  store.setEntry(ID, "uk", "clip.webm", store.textKey("Where to?"), "Куди?");

  let r = media.editCue(ID, 1, { start: 1100, end: 2300.4, at: 1000 });
  assert.deepEqual([r.cue.start, r.cue.end, r.cue.text, r.cue.edited], [1100, 2300, "Where to?", true], "ms, rounded; the text kept");
  assert.equal(media.cuesView(ID, "uk").cues[1].target, "Куди?", "a time alone keeps the translation as it was");
  assert.equal(media.cuesView(ID, "uk").cues[1].stale, undefined);
  assert.match(store.getSource(ID).files[0].entries.find((e) => e.source === "Where to?").ctx, /0:01/, "the line's time follows");
  r = media.editCue(ID, 1, { text: "Where to go?", end: 2400 });
  assert.deepEqual([r.cue.text, r.cue.start, r.cue.end], ["Where to go?", 1100, 2400]);
  assert.equal(media.cuesView(ID, "uk").cues[1].stale, true, "a new text: the translation follows, to check");

  const bad = (change) => assert.throws(() => media.editCue(ID, 1, change), (e) => e.code === "bad-time", JSON.stringify(change));
  bad({ start: -1 });                                    // before 0 (also before the cue before)
  bad({ start: 2400 });                                  // ≥ its end
  bad({ end: 1200 });                                    // shorter than 0.2 s
  bad({ start: 2600, end: 3500 });                       // past the next cue's start
  bad({ start: "x" });
  assert.throws(() => media.editCue(ID, 3, { end: 9500 }), (e) => e.code === "bad-time", "past the video's end");
  assert.equal(media.editCue(ID, 2, { start: 2400, end: 3000 }).cue.start, 2400, "an overlap with the cue before is allowed");
  assert.throws(() => media.editCue(ID, 1, { text: "x", at: 1000 }), (e) => e.code === "cue-moved");

  assert.deepEqual(media.removeCue(ID, 3, 4000), { lines: 3 });
  assert.ok(!store.getSource(ID).files[0].entries.some((e) => e.source === "Uh!"), "its line left with it");
  media.removeCue(ID, 2);                                // one of two "Run!" cues: the line stays
  assert.ok(store.getSource(ID).files[0].entries.some((e) => e.source === "Run!"));
  assert.throws(() => media.removeCue(ID, 1, 4000), (e) => e.code === "cue-moved");
  assert.deepEqual(media.getMedia(ID).cues.map((c) => c.text), ["Run!", "Where to go?"]);

  // the route: an edit, a removal, a moved index = 409
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/media/cue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: ID, ...body }) });
  try {
    let a = await post({ index: 1, at: 1100, start: 1200 });
    const first = await a.json();                                     // the answer in the message: a full run once got 400
    assert.equal(a.status, 200, JSON.stringify(first)); assert.equal(first.cue.start, 1200);
    a = await post({ index: 1, at: 1100, text: "x" });
    assert.equal(a.status, 409); assert.equal((await a.json()).code, "cue-moved");
    a = await post({ index: 1, end: 1250 });                           // 50 ms long
    assert.equal(a.status, 400); assert.equal((await a.json()).code, "bad-time");
    a = await post({ index: 0, at: 0, remove: true });
    assert.equal(a.status, 200); assert.deepEqual(await a.json(), { lines: 1 });
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("a Russian transcript: shown and fixed, exported as itself, never translated", async () => {
  project(RU, [{ start: 0, end: 1000, text: "Привет" }, { start: 1500, end: 2500, text: "Пока" }], { kind: "whisper", model: "base", lang: "ru" });
  assert.equal(store.getSource(RU), null);
  assert.equal(media.mediaSummary(RU).russian, true);
  const v = media.cuesView(RU, "uk");
  assert.deepEqual(v.cues.map((c) => [c.text, c.key]), [["Привет", null], ["Пока", null]], "no translatable lines");
  media.editCue(RU, 1, "Пока!");
  assert.equal(store.getSource(RU), null, "a fix writes no lines into the store");
  const out = media.exportSubs(RU, "uk", { formats: ["srt"], which: "source" });
  assert.deepEqual(out.files, ["clip.ru.srt"]);
  assert.match(fs.readFileSync(path.join(out.dir, "clip.ru.srt"), "utf8"), /Пока!/);
  assert.throws(() => media.exportSubs(RU, "uk", { formats: ["srt"] }), (e) => e.code === "no-russian");
  assert.equal(media.mediaSummary(ID).russian, false);
  // the route: its translation → 400 `no-russian`, as documented (it was a 500); no such project → 404
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const post = async (body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/media/export`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return [r.status, (await r.json()).code]; };
  try {
    assert.deepEqual(await post({ id: RU, target: "uk", formats: ["srt"] }), [400, "no-russian"]);
    assert.deepEqual(await post({ id: "media-000000000000", target: "uk", formats: ["srt"] }), [404, undefined]);
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("copyExport: an export copied into a folder, a taken name numbered; only the project's own exports", () => {
  const out = media.exportSubs(ID, "uk", { formats: ["srt", "vtt"] });
  assert.deepEqual(out.files, ["clip.uk.srt", "clip.uk.vtt"]);
  assert.deepEqual(media.copyExport(ID, "clip.uk.srt", tmp), { dir: tmp, file: "clip.uk.srt", path: path.join(tmp, "clip.uk.srt") });
  assert.equal(media.copyExport(ID, "clip.uk.srt", tmp).file, "clip.uk (2).srt");
  assert.equal(fs.readFileSync(path.join(tmp, "clip.uk (2).srt"), "utf8"), fs.readFileSync(path.join(out.dir, "clip.uk.srt"), "utf8"));
  assert.throws(() => media.copyExport(ID, "../media.json", tmp), (e) => e.code === "bad-file");
  assert.throws(() => media.copyExport(ID, "clip.uk.srt", path.join(tmp, "nope")), (e) => e.code === "bad-dir");
});

const ff = tools.mediaStatus().ffmpeg;
test("real ffmpeg: a Russian subtitle track is a transcript; a copy with a switchable subtitle track (MKV)", { skip: !ff?.probe && "no ffmpeg here" }, async () => {
  const srt = path.join(tmp, "ru.srt"), clip = path.join(tmp, "clip.mp4");
  fs.writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\nПривет\n");
  const r = spawnSync(ff.path, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=160x90:d=2:r=5", "-f", "lavfi", "-i", "sine=d=2", "-i", srt,
    "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "aac", "-c:s", "mov_text", "-metadata:s:s:0", "language=rus", "-shortest", clip]);
  assert.equal(r.status, 0, String(r.stderr));
  const m = await media.openMedia(clip);
  realId = m.id;
  const track = m.probe.subs[0];
  await media.makeText(m.id, { track: track.index });
  const sum = media.mediaSummary(m.id);
  assert.equal(sum.russian, true);
  assert.equal(store.getSource(m.id), null, "no translatable lines");
  assert.deepEqual(media.cuesView(m.id, "uk").cues.map((c) => c.text), ["Привет"]);
  const res = await media.burnMedia(m.id, "uk", { back: "box" }, { which: "source", soft: true });
  assert.equal(res.file, "clip.ru.mkv");
  const fp = ff.path.replace(/ffmpeg(\.exe)?$/i, (x) => x.replace("ffmpeg", "ffprobe"));
  const pr = JSON.parse(String(spawnSync(fp, ["-v", "error", "-show_streams", "-of", "json", path.join(res.dir, res.file)]).stdout));
  assert.deepEqual(pr.streams.map((s) => [s.codec_type, s.codec_name]), [["video", "h264"], ["audio", "aac"], ["subtitle", "ass"]]);
  assert.equal(pr.streams[2].tags.language, "rus");
  assert.equal(pr.streams[2].disposition.default, 1);
  await assert.rejects(media.burnMedia(m.id, "uk", {}, { soft: true }), (e) => e.code === "no-russian", "its translation: never");

  // the list's frame: a JPEG named by the file's stamp, made once; a changed file → a new one, the old one gone
  const key = media.mediaSummary(m.id).thumb;
  assert.match(key, /^\d+-\d+$/);
  const [a, b] = await Promise.all([media.thumbFile(m.id), media.thumbFile(m.id)]);
  assert.equal(a, b, "two asks at once share one ffmpeg");
  assert.equal(path.basename(a), `thumb-${key}.jpg`);
  const jpg = fs.readFileSync(a);
  assert.deepEqual([jpg[0], jpg[1]], [0xff, 0xd8], "a JPEG");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(clip, later, later);
  const key2 = media.mediaSummary(m.id).thumb;
  assert.notEqual(key2, key);
  const c = await media.thumbFile(m.id);
  assert.equal(path.basename(c), `thumb-${key2}.jpg`);
  assert.equal(fs.existsSync(a), false, "the old file's frame is removed");
});

test("the list's frame: none without a video stream; a file ffmpeg can't read gives none", async () => {
  const dir = project(ID, [{ start: 0, end: 1000, text: "Hi" }]);   // "not really a video", probed as one
  const m = JSON.parse(fs.readFileSync(path.join(dir, "media.json"), "utf8"));
  assert.ok(media.mediaSummary(ID).thumb, "a video stream: the page asks for a frame");
  assert.equal(await media.thumbFile(ID), null, "ffmpeg can't read it (or isn't here)");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith("thumb-")), [], "nothing half-made left");
  fs.writeFileSync(path.join(dir, "media.json"), JSON.stringify({ ...m, probe: { ...m.probe, video: null } }));
  assert.equal(media.mediaSummary(ID).thumb, null, "audio only: no frame asked for");
  assert.equal(await media.thumbFile(ID), null);
  assert.equal(await media.thumbFile("media-000000000bad"), null, "no such project");
});

test("real ffmpeg: a burn-in of an odd-sized video pads it to an even size (yuv420p gave no frame at all)", { skip: !ff?.probe && "no ffmpeg here" }, async () => {
  const run = await import("../src/media/run.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-odd-"));
  try {
    const src = path.join(dir, "odd.mp4"), ass = path.join(dir, "s.ass"), out = path.join(dir, "out.mp4");
    const r = spawnSync(ff.path, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=161x91:d=1", "-f", "lavfi", "-i", "sine=d=1",
      "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv444p", "-c:a", "aac", src], { windowsHide: true });
    assert.equal(r.status, 0, String(r.stderr));
    fs.writeFileSync(ass, subs.toAss([{ start: 0, end: 900, text: "Привіт" }], { width: 161, height: 91 }));
    await run.burnIn(src, ass, out, { durationMs: 1000 });
    const p = await run.probe(out);
    assert.deepEqual([p.video.width, p.video.height, p.video.codec], [162, 92, "h264"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
