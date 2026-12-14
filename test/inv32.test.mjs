// Inventory 32 (2026-12-11): video subtitles. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSrt, isNoise } from "../src/media/subs.mjs";
import { transcribe } from "../src/media/run.mjs";

test("inventory 32: an SRT cue with a blank line inside keeps all its text; only SRT's own tags are taken out", () => {
  const srt = "1\n00:00:01,000 --> 00:00:02,000\nline1\n\nline2\n\n2\n00:00:03,000 --> 00:00:04,000\n<i>if a<b then c>d</i>\n";
  assert.deepEqual(parseSrt(srt).map((c) => c.text), ["line1\nline2", "if a<b then c>d"]);
});

test("inventory 32: several sound marks on one line are no speech", () => {
  assert.equal(isNoise("[Music] [Applause]"), true);
  assert.equal(isNoise("(laughs) (sighs)"), true);
  assert.equal(isNoise("[Music] Hello"), false);
});

test("inventory 32: transcribe takes a model from the list and a language code only", async () => {
  await assert.rejects(transcribe("x.wav", { model: "x/../../y", lang: "auto" }), (e) => e.code === "no-model");
  await assert.rejects(transcribe("x.wav", { model: "large-v3-turbo-q5_0", lang: "en; rm" }), (e) => e.code === "bad-lang");
});
