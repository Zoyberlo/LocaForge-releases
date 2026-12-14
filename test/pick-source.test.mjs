// Unity extraction asks for one source language; structured readers (I2, Dialogue System) take exactly that column.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickSource } from "../src/server/extract.mjs";

test("English in any form wins — detected or listed by Steam", () => {
  assert.equal(pickSource(["de", "en-US", "zh-CN"]), "en");          // what the I2 reader reports
  assert.equal(pickSource(["Français", "English"]), "en");            // CSV header names
  assert.equal(pickSource(["zh"], ["en", "fr", "zh-Hans"]), "en");    // Moonlighter: detection said only "zh"
});

test("a game without English keeps its first language; nothing known → en", () => {
  assert.equal(pickSource(["ja", "zh-CN"], ["ja", "zh-Hans"]), "ja");
  assert.equal(pickSource([]), "en");
  assert.equal(pickSource(["english-like-but-not"]), "en");           // "english…" prefix counts as English
});
