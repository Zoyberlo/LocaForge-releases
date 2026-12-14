// Inventory 28 (2026-12-11): described games. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDescription } from "../src/described/describe.mjs";

const DESC = { format: "locaforge-game", version: 1, name: "G", match: { files: ["Game.exe"] }, source: "en",
  languages: { en: "en", es: "es" }, text: [{ files: "{lang}/x.txt", format: "keyvalue" }] };
const errs = (patch) => validateDescription({ ...DESC, ...patch }).errors.join(" | ");

test("inventory 28: a description that would write outside the game, never match, or never install is refused", () => {
  assert.equal(errs({}), "");
  assert.match(errs({ languages: { en: "en", "../../..": "es" } }), /plain name/);
  assert.match(errs({ text: [{ files: "T\\t_{lang}.txt", format: "keyvalue" }] }), /folders with "\/"/);
  assert.match(errs({ languages: { en: "en" } }), /no language other than the source/);
  assert.match(errs({ slots: [] }), /no language other than the source/);
  assert.match(errs({ text: [{ files: "loc.json", format: "json", entries: "*.*", columns: { en: 0 } }] }), /no column for the slot "es"/);
});
