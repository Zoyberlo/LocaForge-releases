// Inventory 33 (2026-12-11): plugins and team work. Each case failed before its fix.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverPlugins } from "../src/plugins/load.mjs";
import { readPluginFile, installPluginFile } from "../src/plugins/pack.mjs";
import { zipBuffer } from "../src/package/zip.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import * as team from "../src/team/team.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv33-"));
const apps = [], folders = [];
after(() => {
  for (const app of apps) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  for (const f of [tmp, ...folders]) fs.rmSync(f, { recursive: true, force: true });
});
const manifest = (id) => JSON.stringify({ id, name: "Test", version: "1.0.0", main: "index.mjs" });
const put = (dir, files) => { for (const [rel, data] of Object.entries(files)) { const p = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); } };

test("inventory 33: a manifest with a BOM is listed; a broken one is listed with its error; a junction to a plugin is seen", () => {
  const dir = path.join(tmp, "plugins"), outside = path.join(tmp, "dev", "linked");
  put(path.join(dir, "bom"), { "manifest.json": "﻿" + manifest("bom"), "index.mjs": "" });
  put(path.join(dir, "broken"), { "manifest.json": "{ not json", "index.mjs": "" });
  put(outside, { "manifest.json": manifest("linked"), "index.mjs": "" });
  fs.symlinkSync(outside, path.join(dir, "linked"), "junction");
  const got = Object.fromEntries(discoverPlugins({ dir }).map((p) => [p.name, p.ok]));
  assert.deepEqual(got, { bom: true, broken: false, linked: true });
});

test("inventory 33: a Mac's zip installs; an id that differs only in letter case is refused", () => {
  const files = [{ name: "abc/manifest.json", data: Buffer.from(manifest("abc")) }, { name: "abc/index.mjs", data: Buffer.from("") },
    { name: "__MACOSX/abc/._index.mjs", data: Buffer.from("x") }, { name: "abc/.DS_Store", data: Buffer.from("x") }];
  assert.deepEqual(readPluginFile(zipBuffer(files)).files.map((f) => f.rel).sort(), ["index.mjs", "manifest.json"]);
  const dir = path.join(tmp, "installed");
  installPluginFile(zipBuffer(files), { dir });
  const upper = [{ name: "manifest.json", data: Buffer.from(manifest("ABC")) }, { name: "index.mjs", data: Buffer.from("") }];
  assert.throws(() => installPluginFile(zipBuffer(upper), { dir }), /differs from it only in letter case/);
});

test("inventory 33: a broken op in a member's log loses no later change; with no extraction the logs wait", () => {
  const A = `_test_inv33_a_${process.pid}`, B = `_test_inv33_b_${process.pid}`, folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv33t-"));
  apps.push(A, B); folders.push(folder);
  const source = { source: "en", files: [{ file: "ui", entries: [{ key: "start", source: "Start" }, { key: "quit", source: "Quit" }] }] };
  for (const app of [A, B]) store.setSource(app, "inv33", source);
  const target = (app, key) => store.buildView(app, "uk").files[0].entries.find((e) => e.key === key).target;
  team.createTeam(A, folder, { name: "Ann", locale: "uk" });
  team.joinTeam(B, folder, { name: "Bo", checkGame: false });
  const me = team.teamState(A).me.id;
  store.setEntry(A, "uk", "ui", "start", "Почати");
  // an earlier op that is broken: read first
  fs.appendFileSync(path.join(folder, "log", `${me}.jsonl`), JSON.stringify({ op: "a", ls: [null], to: "x", t: 3, by: me }) + "\n");
  team.syncTeam(B);
  assert.equal(target(B, "start"), "Почати");
  const src = store.paths(B).source, aside = src + ".aside";
  fs.renameSync(src, aside);
  store.setEntry(A, "uk", "ui", "quit", "Вийти");
  team.syncTeam(B);
  fs.renameSync(aside, src);
  team.syncTeam(B);
  assert.equal(target(B, "quit"), "Вийти");
});
