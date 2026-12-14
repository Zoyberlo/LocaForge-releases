// Inventory 37 (2026-12-11): the translation memory's case, machine translation's empty and throttled answers, the key
// file, the gender fix's guard. Each case failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv37-"));
process.env.LOCAFORGE_MT_KEYS = path.join(tmp, "mt-keys.json");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { adaptCase } = await import("../src/translate/tm.mjs");
const { gtranslateMany } = await import("../src/translate/gtranslate.mjs");
const { setKey, getKey } = await import("../src/translate/mtkeys.mjs");
const { willGenderFix } = await import("../src/translate/genderfix.mjs");

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const answer = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });

test("inventory 37: a memory hit for a Chinese or Korean line keeps its capital", () => {
  assert.equal(adaptCase("한국어 텍스트", "한국어 텍스트", "Українська мова").text, "Українська мова");
  assert.equal(adaptCase("你好，欢迎", "你好，欢迎", "Привіт, ласкаво просимо").text, "Привіт, ласкаво просимо");
  assert.equal(adaptCase("on", "On", "Увімкнено").text, "увімкнено");          // a cased line still leads
});

test("inventory 37: an empty answer is no translation; a throttled batch is not retried line by line", async () => {
  let calls = 0;
  globalThis.fetch = async (url) => { calls++; return String(url).includes("translate_a/single") ? answer(200, [[]]) : answer(200, ["", "", ""]); };
  assert.deepEqual(await gtranslateMany(["One", "Two", "Three"], "en", "uk"), [null, null, null]);
  calls = 0;
  globalThis.fetch = async () => { calls++; return answer(429, {}); };
  const t0 = Date.now();
  const out = await gtranslateMany(Array.from({ length: 6 }, (_, i) => `Line ${i}`), "en", "uk", 1);
  assert.deepEqual(out, Array(6).fill(null));
  assert.ok(calls <= 4, `${calls} requests for one throttled batch (${Date.now() - t0} ms)`);
});

test("inventory 37: a key file that doesn't read is not overwritten with one key", () => {
  setKey("gemini", "g-key-1234");
  setKey("claude", "c-key-5678");
  fs.writeFileSync(process.env.LOCAFORGE_MT_KEYS, '{"gemini": "g-key-12');      // half written
  assert.throws(() => setKey("openai", "o-key-0000"), /can't be read/);
  assert.match(fs.readFileSync(process.env.LOCAFORGE_MT_KEYS, "utf8"), /g-key-12/);
  fs.rmSync(process.env.LOCAFORGE_MT_KEYS);
  setKey("openai", "o-key-0000");
  assert.equal(getKey("openai"), "o-key-0000");
});

test("inventory 37: «нього», «неї», «ними» keep a line with another person out of the gender fix (the pronoun guard)", () => {
  assert.equal(willGenderFix("Anna left", "Анна пішов", [{ term: "Anna", translation: "Анна", type: "character", gender: "f" }], "uk", "m"), true);
  const glossary = [{ term: "Anna", translation: "Анна", type: "character", gender: "f" }];
  assert.equal(willGenderFix("Anna did it for him", "Анна зробив це для нього", glossary, "uk", "m"), false);
  assert.equal(willGenderFix("Anna went with them", "Анна пішов з ними", glossary, "uk", "m"), false);
  assert.equal(willGenderFix("Anna did it for her", "Анна зробив для неї це", glossary, "uk", "m"), false);
});
