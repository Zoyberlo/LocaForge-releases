// Inventory 19 (2026-12-05): fonts, the known localizations, the Unity Python tools — each test failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PY, py } from "./_python.mjs";
import { fontCoverage } from "../src/fonts/sfnt.mjs";
import * as knownLoc from "../src/known-loc.mjs";
const parseKnown = (t) => (knownLoc.parseKnown ? knownLoc.parseKnown(t) : assert.fail("no parseKnown"));

const tpy = PY ? test : test.skip;
const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const T = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv19-"));
const put = (rel, data = "") => { const p = path.join(T, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };

// ── a game folder with [ ] in its path (#1): glob read it as a character class ──
const GAME = path.join(T, "Game [GOG]"), DATA = path.join(GAME, "G_Data");
put("Game [GOG]/G_Data/resources.assets", "x");
put("Game [GOG]/G_Data/level0", "x");
put("Game [GOG]/G_Data/globalgamemanagers", "\0\0 2021.3.1f1 ");
put("Game [GOG]/G_Data/Managed/MonoMod.Utils.dll", "x");
put("Game [GOG]/G_Data/il2cpp_data/Metadata/global-metadata.dat", Buffer.alloc(64, 7));

tpy("inventory 19 #1: the Unity tools find a game's files under a folder with [ ] in its name", () => {
  const r = py(`import os, unity_common as u, install_runtime as r
D = ${JSON.stringify(DATA)}; G = ${JSON.stringify(GAME)}
print(json.dumps({
  "default": sorted(os.path.basename(f) for f in u.asset_files(D)),
  "custom": sorted(os.path.basename(f) for f in u.asset_files(D, ["*.assets"])),
  "version": r.detect_unity_version(G),
  "monomod": r.game_monomod(G),
}))`);
  assert.deepEqual(r, { default: ["level0", "resources.assets"], custom: ["resources.assets"], version: 2021, monomod: ["MonoMod.Utils.dll"] });
});

tpy("inventory 19 #1: il2cpp_keys finds global-metadata.dat under a folder with [ ] in its name", () => {
  const r = spawnSync(PY, ["-X", "utf8", path.join(TOOLS, "il2cpp_keys.py"), GAME, DATA], { encoding: "utf8", windowsHide: true });
  assert.doesNotMatch(r.stdout, /not an IL2CPP game/);
});

// ── a CSV header en_US / pt_BR (#4), a bare file name (#5) ──
tpy("inventory 19 #4 / #5: is_lang reads en_US, the diagnosis a CSV with such headers; dump_json to a bare name", () => {
  const cwd = fs.mkdtempSync(path.join(T, "cwd-"));
  const r = py(`import os, unity_common as u, diagnose_unity as d
os.chdir(${JSON.stringify(cwd)})
u.dump_json({"a": 1}, "rel.json")
print(json.dumps({
  "is_lang": [u.is_lang(h) for h in ["en_US", "pt_BR", "zh_CN", "Key"]],
  "csv": [d.looks_csv_loc("Key,en_US,fr_FR,de_DE"), d.looks_csv_loc("Key,tr,ar,th"), d.looks_csv_loc("No,ID,Name,Hp")],
  "dumped": os.path.isfile("rel.json"),
}))`);
  assert.deepEqual(r, { is_lang: [true, true, true, false], csv: [true, true, false], dumped: true });
});

// ── the known localizations file (#2) ──
test("inventory 19 #2: a known-localizations.json that is null, a list or has a BOM", () => {
  assert.deepEqual(parseKnown("null"), {});
  assert.deepEqual(parseKnown("[1, 2]"), {});
  assert.deepEqual(parseKnown("﻿" + JSON.stringify({ 620: [{ name: "UA" }] }))["620"], [{ name: "UA" }]);
  assert.deepEqual(parseKnown("{oops"), {});
});

// ── the CLI report (low): colours only for a terminal ──
test("inventory 19 (low): the CLI report has colour codes only when asked (a terminal), never in a file", async () => {
  const { analyze } = await import("../src/analyze.mjs");
  const { formatReport } = await import("../src/report.mjs");
  const root = path.dirname(put("Rep/G_Data/globalgamemanagers", "2021.3.1f1"));
  put("Rep/G_Data/Managed/a.dll");
  const a = analyze(path.dirname(root));
  assert.doesNotMatch(formatReport(a, { colors: false }), /\x1b\[/);
  assert.match(formatReport(a, { colors: true }), /\x1b\[/);
});

// ── a damaged font (#3): fontCoverage threw ──
test("inventory 19 #3: a damaged font is no font, never a throw", () => {
  const ttc = Buffer.alloc(12); ttc.write("ttcf", 0, "latin1");
  assert.equal(fontCoverage(ttc), null);
  // a cmap format 12 claiming a million groups in a 68-byte file
  const b = Buffer.alloc(12 + 16 + 4 + 8 + 16 + 12);
  b.writeUInt32BE(0x00010000, 0); b.writeUInt16BE(1, 4);
  b.write("cmap", 12, "latin1"); b.writeUInt32BE(28, 20); b.writeUInt32BE(40, 24);
  const c = 28; b.writeUInt16BE(0, c); b.writeUInt16BE(1, c + 2); b.writeUInt16BE(3, c + 4); b.writeUInt16BE(10, c + 6); b.writeUInt32BE(12, c + 8);
  const s = c + 12; b.writeUInt16BE(12, s); b.writeUInt32BE(1000000, s + 12);
  const cov = fontCoverage(b);
  assert.ok(cov === null || cov.cyrillic === false);
});

test("inventory 19 leftover: Steam's language names as plain words — &nbsp; and doubled spaces don't make one unknown", async () => {
  const { parseSupportedLanguages } = await import("../src/steam-langs.mjs");
  const r = parseSupportedLanguages("English<strong>*</strong>, Spanish&nbsp;-&nbsp;Spain, Portuguese -  Brazil, Ukrainian<br><strong>*</strong>languages with full audio support");
  assert.deepEqual([r.locales, r.unknown, r.ukrainianPresent], [["en", "es", "pt-BR", "uk"], [], true]);
});
