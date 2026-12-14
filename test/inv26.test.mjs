// Inventory 26 (2026-12-11): the project store. Each case failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";

const A = `_test_inv26_a_${process.pid}`, B = `_test_inv26_b_${process.pid}`, C = `_test_inv26_c_${process.pid}`;
after(() => { for (const id of [A, B, C]) { fs.rmSync(store.paths(id).dir, { recursive: true, force: true }); fs.rmSync(path.join(path.dirname(store.paths(id).dir), "_backups", id), { recursive: true, force: true }); } });
const line = (view, file, key) => view.files.find((f) => f.file === file)?.entries.find((e) => e.key === key);

test("inventory 26: two re-keyed lines with one text keep their own translations, one to one", () => {
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "k1", source: "Back" }, { key: "k2", source: "Back" }] }] });
  store.setEntry(A, "uk", "UI", "k1", "Назад");
  store.setEntry(A, "uk", "UI", "k2", "Спина");
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "n1", source: "Back" }, { key: "n2", source: "Back" }] }] });
  const v = store.buildView(A, "uk");
  assert.deepEqual([line(v, "UI", "n1").target, line(v, "UI", "n2").target], ["Назад", "Спина"]);
  assert.deepEqual(store.getLocale(A, "uk").entries.UI, { n1: "Назад", n2: "Спина" }, "nothing left under the old keys");
});

test("inventory 26: the AI review's mark follows the line the translation went to", () => {
  store.setSource(B, "G", { files: [{ file: "UI", entries: [{ key: "k1", source: "Back" }, { key: "n1", source: "Back" }] }] });
  store.setEntry(B, "uk", "UI", "k1", "Назад");
  store.setEntry(B, "uk", "UI", "n1", "Спина");
  store.setReviewFile(B, "uk", "UI", { reviewed: ["k1"], issues: [{ key: "k1", issue: "bad word" }], resolved: [] });
  store.setSource(B, "G", { files: [{ file: "UI", entries: [{ key: "n1", source: "Back" }, { key: "n2", source: "Back" }] }] });
  assert.equal(store.getLocale(B, "uk").entries.UI.n2, "Назад");
  const r = store.getReviews(B, "uk").UI || {};
  assert.deepEqual(r.reviewed, ["n2"]);
  assert.deepEqual((r.issues || []).map((i) => i.key), ["n2"]);
});

test("inventory 26: copies are whole, a rescue copy outlives the count, a restore without game.json still copies first", () => {
  store.setSource(C, "G", { files: [{ file: "UI", entries: [{ key: "a", source: "Hi" }] }] });
  store.setEntry(C, "uk", "UI", "a", "Привіт");
  const bdir = path.join(path.dirname(store.paths(C).dir), "_backups", C);
  // a copy cut off midway is not listed
  fs.mkdirSync(path.join(bdir, "20990101-000000000-import.partial"), { recursive: true });
  fs.writeFileSync(path.join(bdir, "20990101-000000000-import.partial", "game.json"), "{}");
  assert.ok(store.listSnapshots(C).every((s) => !s.id.endsWith(".partial")));
  const first = store.snapshot(C, "import");
  // a rescue copy: game.json unreadable → snapshotRaw
  const gameFile = store.paths(C).game, good = fs.readFileSync(gameFile);
  fs.writeFileSync(gameFile, "{ cut");
  assert.equal(store.getGame(C), null);
  const raw = store.snapshotRaw(C, "reset");
  assert.ok(raw && raw.endsWith("-raw"));
  // restoring a copy now (game.json damaged) makes a copy of the folder first
  const before = fs.readdirSync(bdir).length;
  store.restoreSnapshot(C, first);
  assert.ok(fs.readdirSync(bdir).some((n) => /before-restore-raw/.test(n)), "a raw copy before the restore");
  assert.ok(fs.readdirSync(bdir).length > before);
  fs.writeFileSync(gameFile, good);
  for (let i = 0; i < 12; i++) store.snapshot(C, "re-extract");
  assert.ok(fs.existsSync(path.join(bdir, raw)), "the rescue copy is not pruned");
});

test("inventory 26: stored shapes that crashed or lost a save — a group without entries, a proof that isn't an array, a locale that is []", () => {
  const D = `_test_inv26_d_${process.pid}`;
  try {
    store.setSource(D, "G", { files: [{ file: "UI", entries: [{ key: "a", source: "Hi" }] }] });
    const p = store.paths(D);
    const src = JSON.parse(fs.readFileSync(p.source, "utf8"));
    src.files.push({ file: "Broken" });
    fs.writeFileSync(p.source, JSON.stringify(src));
    assert.equal(line(store.buildView(D, "uk"), "UI", "a").source, "Hi");
    const lp = path.join(p.dir, "locales", "uk.json");
    fs.mkdirSync(path.dirname(lp), { recursive: true });
    fs.writeFileSync(lp, "[]");
    store.setEntry(D, "uk", "UI", "a", "Привіт");
    assert.equal(store.getLocale(D, "uk").entries.UI.a, "Привіт");
    const loc = JSON.parse(fs.readFileSync(lp, "utf8"));
    loc.proof = { UI: { a: true } };
    fs.writeFileSync(lp, JSON.stringify(loc));
    store.setEntry(D, "uk", "UI", "a", "Вітаю");
    assert.equal(store.getLocale(D, "uk").entries.UI.a, "Вітаю");
  } finally { fs.rmSync(store.paths(D).dir, { recursive: true, force: true }); }
});
