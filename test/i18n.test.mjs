import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The CLAUDE docs mandate en/uk key parity but nothing enforced it — this does. Extend `dicts` when adding
// a language.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (code) => JSON.parse(fs.readFileSync(path.join(ROOT, "gui", "i18n", `${code}.json`), "utf8"));

test("gui i18n en/uk key sets match exactly (no missing keys either way)", () => {
  const en = Object.keys(load("en")).sort();
  const uk = Object.keys(load("uk")).sort();
  const missingInUk = en.filter((k) => !uk.includes(k));
  const missingInEn = uk.filter((k) => !en.includes(k));
  assert.deepEqual(missingInUk, [], "keys present in en but missing from uk");
  assert.deepEqual(missingInEn, [], "keys present in uk but missing from en");
});
