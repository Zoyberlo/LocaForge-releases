// Video subtitles (src/media/): subtitle formats, layout, and a media project in the store — no ffmpeg / whisper needed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as subs from "../src/media/subs.mjs";
import * as media from "../src/media/project.mjs";
import * as store from "../src/translate/store.mjs";

const ID = "media-0123456789ab";
after(() => { try { fs.rmSync(store.paths(ID).dir, { recursive: true, force: true }); } catch { /* */ } });

test("SRT: times, multi-line cues, tags and BOM; written back the same way", () => {
  const srt = "\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Hello there.</i>\r\nGeneral Kenobi!\r\n\r\n2\r\n00:01:02,250 --> 00:01:04,000 X1:0\r\nBye.\r\n";
  const cues = subs.parseSrt(srt);
  assert.deepEqual(cues, [
    { start: 1000, end: 3500, text: "Hello there.\nGeneral Kenobi!" },
    { start: 62250, end: 64000, text: "Bye." },
  ]);
  assert.equal(subs.toSrt(cues), "1\n00:00:01,000 --> 00:00:03,500\nHello there.\nGeneral Kenobi!\n\n2\n00:01:02,250 --> 00:01:04,000\nBye.\n");
  assert.deepEqual(subs.parseSrt(subs.toSrt(cues)), cues);
});

test("WebVTT: header, NOTE blocks, cue ids and settings, short times, entities", () => {
  const vtt = "WEBVTT - title\n\nNOTE a comment\n\nintro\n00:01.000 --> 00:02.500 align:start line:90%\n<v Raya>Tom &amp; Jerry</v>\n\n00:00:03.000 --> 00:00:04.000\nSecond\n";
  assert.deepEqual(subs.parseVtt(vtt), [{ start: 1000, end: 2500, text: "Tom & Jerry" }, { start: 3000, end: 4000, text: "Second" }]);
  assert.match(subs.toVtt([{ start: 1000, end: 2500, text: "A" }]), /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.500\nA\n/);
});

test("ASS: the Format line decides the columns, commas stay in the text, tags and \\N are handled", () => {
  const ass = "[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n" +
    "Dialogue: 0,0:00:05.10,0:00:07.00,Default,,0,0,0,,{\\i1}Wait,{\\i0} what?\\NNo way.\n" +
    "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,First\n";
  assert.deepEqual(subs.parseAss(ass), [{ start: 1000, end: 2000, text: "First" }, { start: 5100, end: 7000, text: "Wait, what?\nNo way." }]);
  const out = subs.toAss([{ start: 1000, end: 2500, text: "Привіт,\nсвіте {x}" }], { width: 1280, height: 720, size: "m", position: "top" });
  assert.match(out, /PlayResX: 1280\nPlayResY: 720/);
  assert.match(out, /Style: Default,Arial,40,.*,8,36,36,36,1$/m);                 // 5.5 % of 720, top-centre, 5 % margins
  assert.match(out, /Dialogue: 0,0:00:01\.00,0:00:02\.50,Default,,0,0,0,,Привіт,\\Nсвіте \\\{x}/);
  assert.deepEqual(subs.parseAss(out).map((c) => c.start), [1000]);
  assert.equal(subs.parseAss(out)[0].text, "Привіт,\nсвіте {x}", "an escaped brace is text, not a block");
  // a backslash: libass draws each one (a doubled one burned as two, 2026-12-11) — kept single; only before N n h { }
  // a zero-width space breaks the escape (a pixel-identical frame)
  const bs = "a\\b C:\\new \\N \\h \\{y}";
  const line = subs.toAss([{ start: 0, end: 1000, text: bs }], { width: 640, height: 360 }).split("\n").find((l) => l.startsWith("Dialogue:"));
  assert.equal(line.slice(line.lastIndexOf(",,") + 2), "a\\b C:\\\u200Bnew \\\u200BN \\\u200Bh \\\u200B\\{y}");
  assert.equal(subs.parseAss(subs.toAss([{ start: 0, end: 1000, text: bs }], { width: 640, height: 360 }))[0].text, bs, "read back as written");
});

test("layout: two balanced lines of ≤ 42; a longer text becomes several cues sharing the time by length", () => {
  assert.deepEqual(subs.wrapLines("I should go to sleep, it is late."), ["I should go to sleep, it is late."]);
  assert.deepEqual(subs.wrapLines("Не сумуй, Гленне. Треба дивитися в майбутнє, а не назад."), ["Не сумуй, Гленне.", "Треба дивитися в майбутнє, а не назад."]);
  const long = "Окрім зброї, обладунку й аксесуара, персонажі можуть екіпірувати емблеми класу. Їх можна отримати, помолившись біля статуй Героїв Леонару.";
  const out = subs.layout([{ start: 0, end: 10000, text: long }]);
  // the first sentence (79 chars) can't make two lines of 42 → cut at its comma; no lone "класу." cue
  assert.deepEqual(out.map((c) => c.text), ["Окрім зброї, обладунку й аксесуара,", "персонажі можуть\nекіпірувати емблеми класу.",
    "Їх можна отримати, помолившись\nбіля статуй Героїв Леонару."]);      // even lines beat a comma 12+ chars off-centre
  assert.equal(out[0].start, 0);
  assert.equal(out.at(-1).end, 10000);
  for (let i = 1; i < out.length; i++) assert.equal(out[i].start, out[i - 1].end);
  for (const c of out) for (const line of c.text.split("\n")) assert.ok(line.length <= 42, line);
});

test("Whisper's non-speech captions are not lines", () => {
  assert.equal(subs.isNoise("[Music]"), true);
  assert.equal(subs.isNoise("(upbeat music)"), true);
  assert.equal(subs.isNoise("♪ ♪"), true);
  assert.equal(subs.isNoise("..."), true);
  assert.equal(subs.isNoise("[laughs] That's funny."), false);
  // an opener counts only closed around the whole line: "*sigh* he said" is speech (it was dropped)
  for (const t of ["*sigh* he said", "(laughs) I know", "[Music", "(and then"]) assert.equal(subs.isNoise(t), false, t);
  for (const t of ["*sigh*", "(applause)", "♪ la la ♪", "♪ la la", "* * *"]) assert.equal(subs.isNoise(t), true, t);
  // a track stored out of order is read in the order of its starts (the cue edit's neighbour rule needs it)
  assert.deepEqual(subs.parseSrt("2\n00:00:05,000 --> 00:00:06,000\nB\n\n1\n00:00:01,000 --> 00:00:02,000\nA\n").map((c) => c.text), ["A", "B"]);
  assert.deepEqual(subs.parseVtt("WEBVTT\n\n00:05.000 --> 00:06.000\nB\n\n00:01.000 --> 00:02.000\nA\n").map((c) => c.text), ["A", "B"]);
  // WebVTT: &amp; decoded last — an escaped "&lt;" in the text came back as "<"
  assert.deepEqual(subs.parseVtt(subs.toVtt([{ start: 0, end: 1000, text: "a < b & c &lt; d" }])).map((c) => c.text), ["a < b & c &lt; d"]);
  assert.equal(subs.isNoise("Hello."), false);
});

test("a media project lives in the store but not in the game library; export uses translations, keeps the rest", () => {
  const dir = store.paths(ID).dir;
  fs.mkdirSync(dir, { recursive: true });
  const cues = [{ start: 1000, end: 3000, text: "Hello there." }, { start: 4000, end: 6000, text: "Where is Raya?" }, { start: 7000, end: 8000, text: "Hello there." }];
  fs.writeFileSync(path.join(dir, "media.json"), JSON.stringify({ id: ID, name: "intro.mp4", path: path.join(dir, "intro.mp4"),
    probe: { duration: 9000, video: { width: 1280, height: 720 }, audio: [], subs: [] }, cues, origin: { kind: "whisper", model: "base", lang: "en" }, updated: 1 }));
  store.setSource(ID, "intro.mp4", { source: "en", kind: "media", files: [{ file: "intro.mp4", entries: [
    { key: store.textKey("Hello there."), source: "Hello there.", ctx: subs.fmtSpan(cues[0]) },
    { key: store.textKey("Where is Raya?"), source: "Where is Raya?", ctx: subs.fmtSpan(cues[1]) }] }] });
  store.setEntry(ID, "uk", "intro.mp4", store.textKey("Hello there."), "Привіт.", { mt: true });

  assert.equal(store.getGame(ID).kind, "media");
  assert.ok(!store.listProjects("uk").some((p) => p.appid === ID), "not a game in the library");
  const listed = media.listMedia("uk").find((m) => m.id === ID);
  assert.deepEqual([listed.lines, listed.progress.translated, listed.progress.total], [3, 1, 2]);
  assert.equal(store.buildView(ID, "uk").files[0].entries[1].ctx, "00:00:04.000 → 00:00:06.000");

  const r = media.exportSubs(ID, "uk", { formats: ["srt", "vtt", "ass"], style: { size: "l" } });
  assert.deepEqual(r.files, ["intro.uk.srt", "intro.uk.vtt", "intro.uk.ass"]);
  assert.equal(r.untranslated, 1);
  const srt = fs.readFileSync(path.join(r.dir, "intro.uk.srt"), "utf8");
  assert.equal(srt, "\uFEFF1\n00:00:01,000 --> 00:00:03,000\nПривіт.\n\n2\n00:00:04,000 --> 00:00:06,000\nWhere is Raya?\n\n3\n00:00:07,000 --> 00:00:08,000\nПривіт.\n");
  assert.match(fs.readFileSync(path.join(r.dir, "intro.uk.ass"), "utf8"), /PlayResX: 1280/);
  assert.deepEqual(media.mediaSummary(ID, "uk").exports.map((e) => e.file).sort(), ["intro.uk.ass", "intro.uk.srt", "intro.uk.vtt"]);
});

test("a game folder's videos: formats we can read, Bink 2 and USM flagged", () => {
  const dir = path.join(store.paths(ID).dir, "game");
  fs.mkdirSync(path.join(dir, "Movies"), { recursive: true });
  for (const f of ["Movies/intro.bk2", "Movies/end.mp4", "op.usm", "readme.txt", "old.bik"]) fs.writeFileSync(path.join(dir, f), "x");
  assert.deepEqual(media.scanVideos(dir).map((v) => [v.rel.replace(/\\/g, "/"), v.support]),
    [["Movies/end.mp4", "ok"], ["Movies/intro.bk2", "bink2"], ["old.bik", "ok"], ["op.usm", "usm"]]);
});
