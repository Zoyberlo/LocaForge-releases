// Inventory 29 (2026-12-11): textures. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import * as tex from "../src/textures/store.mjs";
import { safeFileName } from "../src/textures/xunity.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const A = "aaaaaaaaaaaa", B = "bbbbbbbbbbbb";

test("inventory 29: an edited copy is still found after the game renames the texture; a copy that isn't a PNG is never installed", () => {
  const APP = `_test_inv29_${process.pid}`;
  try {
    tex.writeIndex(APP, { version: 1, at: 1, items: [{ id: A, name: "Logo" }, { id: B, name: "Sign" }] });
    fs.mkdirSync(tex.texPaths(APP).orig, { recursive: true });
    for (const id of [A, B]) fs.writeFileSync(tex.origFile(APP, id), PNG);
    const edited = Buffer.concat([PNG, Buffer.from("edit")]);
    fs.writeFileSync(tex.prepareEdit(APP, A), edited);
    fs.writeFileSync(tex.prepareEdit(APP, B), Buffer.alloc(0));                         // an editor's failed save
    tex.writeIndex(APP, { version: 1, at: 2, items: [{ id: A, name: "Logo2" }, { id: B, name: "Sign" }] });   // an update renamed A
    const list = tex.listTextures(APP).items;
    assert.equal(list.find((x) => x.id === A).edited, true);
    assert.equal(list.find((x) => x.id === B).edited, false);
    assert.equal(list.find((x) => x.id === B).invalid, true);
    const out = tex.editedTextures(APP);
    assert.deepEqual(out.map((x) => x.id), [A]);
    assert.deepEqual(fs.readFileSync(out[0].file), edited);
    assert.match(path.basename(out[0].as), /^Logo2 \[/);
  } finally { fs.rmSync(store.paths(APP).dir, { recursive: true, force: true }); }
});

test("inventory 29: a long name isn't cut inside an emoji", () => {
  const n = safeFileName(`${"a".repeat(79)}😀tail`);
  assert.equal(n, "a".repeat(79));
  assert.equal(Buffer.from(n, "utf8").toString("utf8"), n);
});
