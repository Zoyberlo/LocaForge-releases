import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as store from "../src/translate/store.mjs";

const APPID = "_test_store_9999";                 // throwaway; cleaned up below
after(() => { try { fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const sample = { source: "en", locales: ["en"], system: "test", files: [
  { file: "F.txt", entries: [{ key: "k1", source: "Play" }, { key: "k2", source: "Quit" }] },
] };

test("setSource → getSource round-trips keys+source (no targets)", () => {
  store.setSource(APPID, "Test Game", sample);
  const s = store.getSource(APPID);
  assert.equal(s.files.length, 1);
  assert.deepEqual(s.files[0].entries.map((e) => e.key), ["k1", "k2"]);
  assert.equal(s.files[0].entries[0].source, "Play");
});

test("setEntry + buildView merges target onto source; empty value deletes", () => {
  store.setEntry(APPID, "uk", "F.txt", "k1", "Грати");
  let v = store.buildView(APPID, "uk");
  const e1 = v.files[0].entries.find((e) => e.key === "k1");
  assert.equal(e1.target, "Грати");
  assert.equal(v.files[0].entries.find((e) => e.key === "k2").target, "");   // untranslated
  store.setEntry(APPID, "uk", "F.txt", "k1", "");                            // empty → drop
  v = store.buildView(APPID, "uk");
  assert.equal(v.files[0].entries.find((e) => e.key === "k1").target, "");
});

test("progress counts translated lines per locale", () => {
  store.setEntry(APPID, "uk", "F.txt", "k1", "Грати");
  store.setEntry(APPID, "uk", "F.txt", "k2", "Вихід");
  const p = store.progress(APPID, "uk");
  assert.equal(p.total, 2);
  assert.equal(p.translated, 2);
  assert.equal(p.percent, 100);
});

test("clearLocale wipes a file's translations, keeps the source", () => {
  store.clearLocale(APPID, "uk", "F.txt");
  const v = store.buildView(APPID, "uk");
  assert.equal(v.files[0].entries.every((e) => !e.target), true);   // targets gone
  assert.equal(v.files[0].entries.length, 2);                       // source rows intact
});

test("paths() sanitizes appid/locale — no directory traversal", () => {
  assert.equal(store.paths("1911610").dir.endsWith("1911610"), true);
  assert.equal(store.paths("../../evil").dir.includes(".."), false);
});
