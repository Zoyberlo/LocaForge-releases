// Inventory 26's leftover, fixed 2026-12-12: a locale import with no machine marks at all (a plain .json from another
// tool) left an unchanged Machine line a person's. It keeps its mark now; a table's import (which always gives `mt`,
// DEF-11) still confirms it, and a changed text from a file without marks is not Machine.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";

const A = `_test_import_marks_${process.pid}`;
after(() => { for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true }); });

test("an import without machine marks keeps an unchanged Machine line Machine", () => {
  store.setSource(A, "Marks", { source: "en", files: [{ file: "UI", entries: [{ key: "a", source: "Start" }, { key: "b", source: "Exit" }, { key: "c", source: "Back" }] }] });
  for (const [k, v] of [["a", "Почати"], ["b", "Вийти"], ["c", "Назад"]]) store.setEntry(A, "uk", "UI", k, v, { mt: true });
  const mt = () => store.getLocale(A, "uk").mt?.UI || {};
  store.importLocale(A, "uk", { entries: { UI: { a: "Почати", b: "Вихід" } } });          // a: as it was · b: changed
  assert.equal(mt().a, true);
  assert.equal(mt().b, undefined);
  assert.equal(mt().c, true);                                                               // not in the file
  store.importLocale(A, "uk", { entries: { UI: { a: "Почати" } }, mt: {} });               // a table: marks given, none
  assert.equal(mt().a, undefined);
});
