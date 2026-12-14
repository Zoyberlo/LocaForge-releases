// Inventory 15 (2026-12-05), video subtitles and textures: DEF-185..190 — each test failed on the code before its fix.
// DEF-188 (a cancelled burn-in) needs ffmpeg: checked by hand (inventory-15.md `t_burn.mjs`), the rename is in run.mjs.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as subs from "../src/media/subs.mjs";
import * as media from "../src/media/project.mjs";
import * as store from "../src/translate/store.mjs";
import { texPaths, writeIndex, readIndex } from "../src/textures/store.mjs";
import { scanUnityTextures } from "../src/textures/scan.mjs";
import { ROOT } from "../src/root.mjs";

const VID = "media-15151515abcd", TEX = "t15tex";   // not media.test.mjs's id: the files run at once
const projects = path.join(ROOT, "projects");
const wipe = () => { for (const id of [VID, TEX]) fs.rmSync(path.join(projects, id), { recursive: true, force: true }); };
wipe();
after(wipe);
const putMedia = (m) => {
  fs.mkdirSync(store.paths(VID).dir, { recursive: true });
  fs.writeFileSync(path.join(store.paths(VID).dir, "media.json"), JSON.stringify({ id: VID, path: path.join(ROOT, "package.json"), name: "clip.mkv", ...m }));
};

test("DEF-185: a target that isn't a language code names no export file — none is written outside export/", () => {
  putMedia({ cues: [{ start: 0, end: 1000, text: "Hello there" }], probe: { video: { width: 1280, height: 720 } } });
  store.setSource(VID, "clip.mkv", { source: "en", kind: "media", files: [{ file: "clip.mkv", entries: [{ key: "a", source: "Hello there" }] }] });
  const escape = path.join(store.paths(VID).dir, "escape");
  assert.throws(() => media.exportSubs(VID, "x/../../escape/pwn", { formats: ["srt"] }), /not a language code/);
  assert.equal(fs.existsSync(escape), false);
  assert.equal(fs.existsSync(path.join(store.paths(VID).dir, "escape.srt")), false);
  for (const ok of ["uk", "pt-BR", "zh_Hans", "fil"]) assert.ok(media.validTarget(ok), ok);
  for (const bad of ["", "x/../y", "uk.srt", "..", "u", 5, null]) assert.equal(media.validTarget(bad), false, String(bad));
  const r = media.exportSubs(VID, "uk", { formats: ["srt"] });
  assert.deepEqual(r.files, ["clip.uk.srt"]);
});

// 2026-12-08, the author's call: a Russian track or speech is now a TRANSCRIPT (seen, never translated, never in the
// store — test/media-transcript.test.mjs runs a real one). DEF-187's point stays: ru-RU / rus are known as Russian.
test("DEF-187: a subtitle track tagged ru-RU (or rus) is known as Russian — its transcript is never translated", () => {
  for (const lang of ["ru-RU", "rus", "ru", "RU_ru"]) assert.equal(media.lang2(lang), "ru", lang);
  assert.equal(media.lang2("pt-BR"), "pt");
  assert.equal(media.lang2("ukr"), "uk");
  putMedia({ cues: [{ start: 0, end: 1000, text: "Привет" }], origin: { kind: "track", index: 2, lang: "ru" } });
  assert.equal(media.mediaSummary(VID).russian, true);
  assert.throws(() => media.exportSubs(VID, "uk", { formats: ["srt"] }), /Russian/i);
});

test("DEF-200: a video's errors carry a code the window words (not the server's English)", async () => {
  const code = (c) => (e) => e.code === c;
  putMedia({ cues: [{ start: 0, end: 1000, text: "Привет" }], origin: { kind: "whisper", model: "base", lang: "ru" } });
  assert.throws(() => media.exportSubs(VID, "uk", { formats: ["srt"] }), code("no-russian"));
  putMedia({ probe: { subs: [{ index: 2, text: true, codec: "subrip", lang: "ru" }, { index: 3, text: false, codec: "hdmv_pgs_subtitle" }] } });
  await assert.rejects(media.makeText(VID, { track: 3 }), code("not-text-track"));
  assert.throws(() => media.exportSubs(VID, "uk", { formats: ["srt"] }), code("no-lines"));
  putMedia({ path: path.join(ROOT, "no-such-clip.mkv") });
  await assert.rejects(media.makeText(VID, { track: 2 }), code("file-gone"));
  // the route's own catch passes the code on (the window words it)
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  putMedia({ probe: { video: { width: 1280, height: 720 } } });
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/media/export`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: VID, target: "uk", formats: ["srt"] }) });
    assert.equal((await r.json()).code, "no-lines");
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("DEF-189: an ASS track's override blocks don't stay in the line text", () => {
  const cues = subs.parseSrt("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Top line\n\n2\n00:00:03,000 --> 00:00:04,000\n{\\i1}Ital{\\i0}ic <i>too</i>\n");
  assert.deepEqual(cues.map((c) => c.text), ["Top line", "Italic too"]);
  assert.equal(subs.parseSrt("1\n00:00:01,000 --> 00:00:02,000\n{curly} braces stay\n")[0].text, "{curly} braces stay");
});

test("DEF-190: a texture scan that fails keeps the last scan's pictures with its index", async () => {
  const P = texPaths(TEX);
  fs.mkdirSync(P.thumbs, { recursive: true });
  fs.writeFileSync(path.join(P.thumbs, "a1.png"), "png");
  writeIndex(TEX, { version: 1, at: 1, engine: "Unity", counts: {}, items: [{ id: "a1", name: "Logo" }] });
  // the tool stops on a bad argument (or Python is missing): either way the scan fails part-way
  await assert.rejects(scanUnityTextures(TEX, path.join(projects, TEX, "no-such-game_Data"), { max: "not-a-number" }));
  assert.ok(fs.existsSync(path.join(P.thumbs, "a1.png")), "the last scan's thumbnail is still there");
  assert.equal(readIndex(TEX).items[0].id, "a1");
  assert.equal(fs.existsSync(path.join(P.dir, "scan.new")), false, "no work folder left");
});

test("DEF-198: the ASS font name can't shift the style's fields or add a line", () => {
  const ass = subs.toAss([{ start: 0, end: 1000, text: "Hi" }], { font: "Evil, 999\nDialogue: 0,0:00:00.00,9:00:00.00,Default,,0,0,0,,PWN" });
  const style = ass.split("\n").find((l) => l.startsWith("Style: "));
  assert.equal(style.split(",").length, 23);   // the Format line's fields
  assert.equal(ass.split("\n").filter((l) => l.startsWith("Dialogue:")).length, 1);
  assert.equal(subs.parseAss(ass).map((c) => c.text).join("|"), "Hi");
  assert.match(subs.toAss([], {}), /^Style: Default,Arial,/m);
  assert.match(subs.toAss([], { font: " ,\n" }), /^Style: Default,Arial,/m);
});

test("DEF-192: a VTT line with & < > is escaped, and reads back as it was", () => {
  const text = "Tom & Jerry <3 — a -> b";
  const vtt = subs.toVtt([{ start: 0, end: 1500, text }]);
  assert.ok(vtt.includes("Tom &amp; Jerry &lt;3 — a -&gt; b"));
  assert.equal(subs.parseVtt(vtt)[0].text, text);
});

test("DEF-193: a video named like a Windows device gets an export name that isn't one", () => {
  putMedia({ name: "con.mkv", cues: [{ start: 0, end: 1000, text: "Hello there" }], probe: { video: { width: 1280, height: 720 } } });
  assert.deepEqual(media.exportSubs(VID, "uk", { formats: ["srt"] }).files, ["_con.uk.srt"]);
  putMedia({ name: "console.mkv", cues: [{ start: 0, end: 1000, text: "Hello there" }], probe: { video: { width: 1280, height: 720 } } });
  assert.deepEqual(media.exportSubs(VID, "uk", { formats: ["srt"] }).files, ["console.uk.srt"]);
});

test("DEF-194: a video whose job still runs is not removed (409 job-running)", async () => {
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const { startJob } = await import("../src/server/util.mjs");
  putMedia({});
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  let release; const gate = new Promise((r) => { release = r; });
  startJob("media-text:" + VID, () => gate);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/media/remove`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: VID }) });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, "job-running");
    assert.ok(media.getMedia(VID), "still there");
  } finally { release(); server.close(); }
});

test("DEF-195: a tool is not removed while a download runs (409 download-running)", async () => {
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const { startJob } = await import("../src/server/util.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  let release; const gate = new Promise((r) => { release = r; });
  startJob("media-dl", () => gate);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/media/remove-tool`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tool: "no-such-tool-xyz" }) });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, "download-running");
  } finally { release(); server.close(); }
});

test("DEF-197: a tool or a model is not removed while a video's recognition or burn-in runs (409 media-running)", async () => {
  const http = await import("node:http");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const { startJob } = await import("../src/server/util.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/media/remove-tool`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (const job of ["media-text:media-197197197197", "media-burn:media-197197197197"]) {
      let release; const gate = new Promise((r) => { release = r; });
      startJob(job, () => gate);
      try {
        for (const body of [{ tool: "no-such-tool-xyz" }, { model: "no-such-model-xyz" }]) {
          const r = await post(body);
          assert.equal(r.status, 409, job + " " + JSON.stringify(body));
          assert.equal((await r.json()).code, "media-running");
        }
      } finally { release(); }
      await gate; await new Promise((r) => setTimeout(r, 20));
    }
    assert.notEqual((await post({ tool: "no-such-tool-xyz" })).status, 409);   // the jobs ended: the route answers as before
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("DEF-186 (the part needing no decision): a GitHub asset whose size or SHA-256 differs from what GitHub publishes is refused", async () => {
  const crypto = await import("node:crypto");
  const { checkAsset } = await import("../src/media/tools.mjs");
  const f = path.join(ROOT, "projects", "_t186-asset.zip");
  fs.writeFileSync(f, "PK fake archive");
  try {
    const sha = crypto.createHash("sha256").update("PK fake archive").digest("hex");
    await checkAsset(f, { size: 15, digest: "sha256:" + sha });                      // as published: goes on
    await checkAsset(f, { size: 15 });                                                // no digest (an older release): the size
    await checkAsset(f, {});                                                          // nothing published: nothing to check
    await assert.rejects(checkAsset(f, { size: 15, digest: "sha256:" + "0".repeat(64) }), (e) => e.code === "download-damaged");
    await assert.rejects(checkAsset(f, { size: 999, digest: "sha256:" + sha }), (e) => e.code === "download-damaged");
  } finally { fs.rmSync(f, { force: true }); }
});

test("DEF-186 part 2: a download whose SHA-256 differs from the x-linked-etag its server published (Hugging Face) is refused", async () => {
  const http = await import("node:http");
  const crypto = await import("node:crypto");
  const { downloadFile } = await import("../src/download.mjs");
  const body = "ggml model bytes";
  const good = crypto.createHash("sha256").update(body).digest("hex");
  let etag = good;
  // as Hugging Face does: the first answer is a redirect that carries the file's SHA-256, the CDN then sends the bytes
  const server = http.createServer((req, res) => {
    if (req.url === "/resolve") { res.writeHead(302, { location: "/cdn", "x-linked-etag": `"${etag}"` }); return res.end(); }
    res.writeHead(200, { "content-length": Buffer.byteLength(body) }); res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const dest = path.join(ROOT, "projects", "_t186-model.bin");
  try {
    await downloadFile(`http://127.0.0.1:${server.address().port}/resolve`, dest);
    assert.equal(fs.readFileSync(dest, "utf8"), body);
    fs.rmSync(dest, { force: true });
    etag = "f".repeat(64);
    await assert.rejects(downloadFile(`http://127.0.0.1:${server.address().port}/resolve`, dest), (e) => e.code === "download-damaged");
    assert.equal(fs.existsSync(dest), false, "nothing left under the name");
    assert.equal(fs.existsSync(dest + ".part"), false);
  } finally { fs.rmSync(dest, { force: true }); fs.rmSync(dest + ".part", { force: true }); server.closeAllConnections?.(); server.close(); }
});

test("DEF-196: a process's output keeps a letter split across two chunks", async () => {
  const { run } = await import("../src/media/run.mjs");
  const script = "const b=Buffer.from('Привіт, світе','utf8');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),150);";
  const r = await run(process.execPath, ["-e", script]);
  assert.equal(r.out, "Привіт, світе");
});
