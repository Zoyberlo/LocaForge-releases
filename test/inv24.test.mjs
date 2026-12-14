// Inventory 24 (2026-12-11): the Godot code. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { extractGodotText, localeOfTranslation, translationGroup } from "../src/godot/extract.mjs";
import { parseGodotCsv } from "../src/godot/csv.mjs";
import { readPck } from "../src/godot/pck.mjs";

const tr = (loc, pairs) => buildPlainTranslation(loc, pairs);
function withPck(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv24-")), p = path.join(dir, "game.pck");
  try { fs.writeFileSync(p, Buffer.isBuffer(files) ? files : buildPck(files)); return fn(p); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("inventory 24: a game's data CSV under a text-like name is not its translation — the compiled tables are read", () => {
  withPck([{ path: "data/textures/items.csv", data: Buffer.from("id,name,price\nsword,Iron Sword,10\n") },
    { path: "locale/ui.en.translation", data: tr("en", [["START", "Start"]]) },
    { path: "locale/ui.de.translation", data: tr("de", [["START", "Starten"]]) }], (p) => {
    const r = extractGodotText({ pck: p });
    assert.match(r.system, /\.translation/);
    assert.deepEqual(r.files.map((f) => f.file), ["ui.en.translation"]);
  });
  // a CSV that `.import` marks as data (importer "keep") is not one either, whatever its columns
  withPck([{ path: "text/strings.csv", data: Buffer.from("keys,en,de\nA,Hi,Hallo\n") },
    { path: "text/strings.csv.import", data: Buffer.from("[remap]\n\nimporter=\"keep\"\n") },
    { path: "locale/ui.en.translation", data: tr("en", [["START", "Start"]]) }], (p) => {
    assert.match(extractGodotText({ pck: p }).system, /\.translation/);
  });
  // a real source CSV is still read first
  withPck([{ path: "text/strings.csv", data: Buffer.from("keys,en,zh_Hans_CN\nA,Hi,你好\n") }], (p) => {
    const r = extractGodotText({ pck: p });
    assert.equal(r.system, "Godot source CSV/PO");
    assert.deepEqual(r.locales, ["en", "zh-Hans-CN"]);
  });
});

test("inventory 24: one cut-off .translation leaves the other tables; each table finds its own English (en / en_US)", () => {
  const dlg = tr("en", [["HELLO", "Hello there"]]);
  withPck([{ path: "locale/ui.en.translation", data: tr("en", [["START", "Start"]]) },
    { path: "locale/dlg.en.translation", data: dlg.subarray(0, 80) }], (p) => {
    const r = extractGodotText({ pck: p });
    assert.deepEqual(r.files.map((f) => f.file), ["ui.en.translation"]);
    assert.match(r.system, /1 not read/);
  });
  withPck([{ path: "locale/ui.en.translation", data: tr("en", [["START", "Start"]]) },
    { path: "locale/dlg.en_US.translation", data: dlg }, { path: "locale/dlg.de.translation", data: tr("de", [["HELLO", "Hallo"]]) }], (p) => {
    assert.deepEqual(extractGodotText({ pck: p }).files.map((f) => f.file).sort(), ["dlg.en_US.translation", "ui.en.translation"]);
  });
});

test("inventory 24: a locale of three parts is a locale; a CR in a quoted CSV cell goes as Godot drops it", () => {
  assert.equal(localeOfTranslation("locale/ui.zh_Hans_CN.translation"), "zh-Hans-CN");
  assert.equal(translationGroup("locale/ui.zh_Hans_CN.translation"), translationGroup("locale/ui.en.translation"));
  const { rows } = parseGodotCsv("keys,en,uk\r\nB,\"line1\r\nline2\",y\r\n");
  assert.deepEqual(rows[0].slice(0, 2), ["B", "line1\nline2"]);
});

test("inventory 24: an encrypted file of a pack is never read as text", () => {
  const pck = buildPck([{ path: "text/strings.csv", data: Buffer.from("keys,en,de\nA,Hi,Hallo\n") },
    { path: "locale/ui.en.translation", data: tr("en", [["START", "Start"]]) }]);
  const name = Buffer.from("res://text/strings.csv"), at = pck.indexOf(name);
  const padded = name.length + ((4 - (name.length % 4)) % 4);
  pck.writeUInt32LE(1, at + padded + 8 + 8 + 16);         // the entry's flags: encrypted
  withPck(pck, (p) => {
    const r = extractGodotText({ pck: p });
    assert.match(r.system, /\.translation/);
    assert.deepEqual(r.files.map((f) => f.file), ["ui.en.translation"]);
  });
});

test("inventory 24: a Godot 3 pack's directory is read without its payload", () => {
  // format v1: magic, version 1, Godot 3.5.0, 16 reserved u32, then the directory and the data (absolute offsets)
  const head = Buffer.alloc(84); head.writeUInt32LE(0x43504447, 0); head.writeUInt32LE(1, 4); head.writeUInt32LE(3, 8); head.writeUInt32LE(5, 12);
  const name = Buffer.from("res://a.txt\0");
  const dir = Buffer.alloc(4 + 4 + name.length + 32); dir.writeUInt32LE(1, 0); dir.writeUInt32LE(name.length, 4); name.copy(dir, 8);
  const dataAt = head.length + dir.length; dir.writeBigUInt64LE(BigInt(dataAt), 8 + name.length); dir.writeBigUInt64LE(8n * 1024n * 1024n, 16 + name.length);
  const big = Buffer.concat([head, dir, Buffer.alloc(8 * 1024 * 1024)]);
  const orig = fs.readSync; let most = 0;
  fs.readSync = (fd, b, o, len, pos) => { most = Math.max(most, len); return orig(fd, b, o, len, pos); };
  try {
    withPck(big, (p) => {
      const r = readPck(p);
      assert.deepEqual(r.entries.map((e) => [e.path, e.size]), [["a.txt", 8 * 1024 * 1024]]);
    });
  } finally { fs.readSync = orig; }
  assert.ok(most < 1024 * 1024, `read ${most} bytes at once`);
});
