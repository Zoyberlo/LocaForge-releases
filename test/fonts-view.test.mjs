// The Fonts view and `locaforge fonts` (2026-12-12): the characters a font lacks (src/fonts/sfnt.mjs missingChars), the
// game's font files kept for the preview and the translation's characters each lacks (src/fonts/game.mjs), Unity's
// scan through its Python tool (a stand-in here), Godot's font bytes out of a FontFile resource, the agent's command
// and the fonts an install replaces (src/agent/cli.mjs, on a stub of the core).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { missingChars } from "../src/fonts/sfnt.mjs";
import { keepFont, fontFile, fontLetters, scanUnityFonts, gameFontsDir } from "../src/fonts/game.mjs";
import { fontBytesInResource, fontInResource } from "../src/godot/fonts.mjs";
import { callCommand } from "../src/agent/cli.mjs";
import { ttf } from "./_ttf.mjs";

const LATIN = Array.from({ length: 95 }, (_, i) => 0x20 + i);
const RU = Array.from({ length: 64 }, (_, i) => 0x0410 + i);
const UK = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-fv-"));

test("missingChars: the text's characters no face has, each once, in order; spaces never asked; not a font → none", () => {
  const ru = ttf([...LATIN, ...RU]);
  assert.deepEqual(missingChars(ru, "Їжак ґ і ♥ a b Їжак\n\t"), ["Ї", "ґ", "і", "♥"]);
  assert.deepEqual(missingChars(ttf([...LATIN, ...RU, ...UK]), "Їжак ґ і"), []);
  assert.deepEqual(missingChars(Buffer.from("not a font at all"), "abc"), []);
});

test("kept fonts: written once by their bytes' hash, read back by id only; the translation's missing characters per font", () => {
  const dir = tmp(); process.env.LOCAFORGE_FONTCACHE = dir;
  try {
    const full = ttf([...LATIN, ...RU, ...UK]), ru = ttf([...LATIN, ...RU]);
    const a = keepFont("777", full), b = keepFont("777", ru);
    assert.match(a, /^[0-9a-f]{16}$/);
    assert.equal(keepFont("777", full), a, "the same bytes → the same id");
    assert.equal(fs.readdirSync(gameFontsDir("777")).length, 2);
    assert.ok(fontFile("777", a)?.endsWith(a + ".font"));
    assert.equal(fontFile("777", "../../x"), null, "only an id a scan kept");
    assert.equal(fontFile("777", "0123456789abcdef"), null);
    assert.equal(keepFont("777", null), null);

    const rows = [{ path: "Full", family: "Full", verdict: "ok", id: a }, { path: "Ru", family: "Ru", verdict: "missing", id: b },
      { path: "Old", family: "Old", verdict: "ok" }];
    const r = fontLetters("777", rows, ["Їжак і ґава", "Привіт", "Так", ""]);
    assert.equal(r.lines, 3);
    assert.equal(r.chars, new Set("Їжакіґава" + "Привіт" + "Так").size);
    const [f1, f2, f3] = r.fonts;
    assert.deepEqual([f1.lacks, f1.lines], [[], 0]);
    assert.deepEqual(f2.lacks, [{ ch: "і", lines: 2 }, { ch: "Ї", lines: 1 }, { ch: "ґ", lines: 1 }], "most-used first");
    assert.equal(f2.lines, 2);
    assert.equal(f3.lacks, null, "no kept file: not checked, never 'lacks none'");
  } finally { delete process.env.LOCAFORGE_FONTCACHE; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Unity's scan: the tool's fonts read here — coverage, verdict and the kept id; a failed run throws", async () => {
  const dir = tmp(); process.env.LOCAFORGE_FONTCACHE = dir;
  try {
    const full = ttf([...LATIN, ...RU, ...UK], { family: "Body" }), latin = ttf(LATIN, { family: "Title" });
    const run = async (script, args) => {
      assert.equal(script, "fonts_unity.py");
      assert.deepEqual(args.slice(0, 2), ["scan", "C:/Game_Data"]);
      fs.writeFileSync(path.join(args[2], "aaaaaaaaaaaaaaaa.font"), full);
      fs.writeFileSync(path.join(args[2], "bbbbbbbbbbbbbbbb.font"), latin);
      return { fonts: [{ name: "Title SDF", file: "bbbbbbbbbbbbbbbb.font", sha1: "bbbbbbbbbbbbbbbb", size: latin.length },
        { name: "Body", file: "aaaaaaaaaaaaaaaa.font", sha1: "aaaaaaaaaaaaaaaa", size: full.length },
        { name: "Gone", file: "cccccccccccccccc.font", sha1: "cccccccccccccccc", size: 10 }] };
    };
    const rows = await scanUnityFonts("888", "C:/Game_Data", { run });
    assert.deepEqual(rows.map((r) => [r.path, r.family || null, r.verdict, r.id || null]), [
      ["Body", "Body", "ok", "aaaaaaaaaaaaaaaa"], ["Gone", null, "unreadable", null], ["Title SDF", "Title", "none", "bbbbbbbbbbbbbbbb"]]);
    await assert.rejects(scanUnityFonts("888", "C:/Game_Data", { run: async () => ({ error: "boom" }) }), /boom/);
  } finally { delete process.env.LOCAFORGE_FONTCACHE; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Godot: the font file inside a FontFile resource, cut by the length before it", () => {
  const font = ttf([...LATIN, ...RU]);
  const len = Buffer.alloc(4); len.writeUInt32LE(font.length);
  const res = Buffer.concat([Buffer.from("RSRC… data PackedByteArray"), len, font, Buffer.from("tail of the resource")]);
  assert.ok(fontBytesInResource(res).equals(font));
  assert.equal(fontInResource(res).cyrillic, true);
  assert.equal(fontBytesInResource(Buffer.from("no font here")), null);
});

// a stub of the core: the game list, its analysis, the fonts cache and the letters route; the install's body kept
function stub({ engine = "Unreal", fonts, letters }) {
  const posted = [];
  const api = {
    async get(p) {
      if (p === "/api/games") return [{ appid: "5", name: "Fonty", path: os.tmpdir() }];
      if (p.startsWith("/api/analyze?")) return { engine: { name: engine }, localization: {}, capabilities: {} };
      if (p.startsWith("/api/fonts?")) return { supported: true, fonts };
      if (p.startsWith("/api/fonts/letters?")) return letters;
      if (p.startsWith("/api/progress?")) return { buildid: fonts?.buildid ?? null, locales: [] };
      if (p.startsWith("/api/install-progress?")) return { done: null };
      if (p.startsWith("/api/install-status?")) return { installed: false };
      if (p.startsWith("/api/projects?")) return [];
      throw new Error("unexpected GET " + p);
    },
    async post(p, body) { posted.push([p, body]); return { ok: true }; },
    async job() { return { result: {} }; },
  };
  return { api, posted };
}
const SCAN = { v: 3, buildid: "42", replace: true, defaults: ["Game/Fonts/Title.ufont"],
  rows: [{ path: "Game/Fonts/Title.ufont", family: "Title", weight: 700, verdict: "missing", missingUk: ["ґ", "Ґ"], apostrophe: { modifier: false, right: true }, id: "aaaaaaaaaaaaaaaa" },
    { path: "Game/Fonts/Body.ufont", family: "Body", weight: 400, verdict: "ok", missingUk: [], apostrophe: { modifier: true, right: true }, id: "bbbbbbbbbbbbbbbb" }] };
const LETTERS = { scanned: true, replace: true, defaults: SCAN.defaults, chars: 40, lines: 12,
  fonts: [{ path: "Game/Fonts/Title.ufont", family: "Title", verdict: "missing", id: "aaaaaaaaaaaaaaaa", lacks: [{ ch: "ґ", lines: 3 }], lines: 3 },
    { path: "Game/Fonts/Body.ufont", family: "Body", verdict: "ok", id: "bbbbbbbbbbbbbbbb", lacks: [], lines: 0 }] };

test("locaforge fonts: the cached scan of this build, each font's verdict, what it lacks and whether an install replaces it", async () => {
  const { api, posted } = stub({ fonts: SCAN, letters: LETTERS });
  const r = await callCommand(api, { _: ["fonts", "Fonty"] });
  assert.deepEqual([r.replaceable, r.scanned, r.checked, r.chars, r.translated], [true, "before", "translation", 40, 12]);
  assert.deepEqual(r.fonts[0], { path: "Game/Fonts/Title.ufont", family: "Title", weight: 700, verdict: "missing", missingUk: "ґҐ",
    apostrophe: "’", replaced: true, lacks: "ґ", lacking: ["ґ 3"], lines: 3 });
  assert.deepEqual([r.fonts[1].replaced, r.fonts[1].lacks, r.fonts[1].lacking], [false, "", undefined]);
  assert.equal(posted.length, 0, "a cached scan of this build: nothing started");
});

test("install's fonts: the scan's choice by default, --font paths (any case), none with --no-fonts; a wrong path or a listed-only engine refused", async () => {
  const body = async (args, opts = {}) => {
    const { api, posted } = stub({ fonts: SCAN, letters: LETTERS, ...opts });
    await callCommand(api, { _: ["install", "Fonty"], ...args });
    return posted.find(([p]) => p === "/api/install-runtime")?.[1];
  };
  assert.deepEqual((await body({})).fonts, ["Game/Fonts/Title.ufont"]);
  assert.deepEqual((await body({ font: ["game/fonts/body.ufont"] })).fonts, ["Game/Fonts/Body.ufont"]);
  assert.deepEqual((await body({ "no-fonts": true })).fonts, []);
  await assert.rejects(body({ font: ["Nope.ufont"] }), (e) => e.code === 2 && /not a font of this game/.test(e.message));
  await assert.rejects(body({ font: ["X"] }, { engine: "Godot", fonts: { ...SCAN, replace: false } }), (e) => e.code === 2 && /not replaced/.test(e.message));
  assert.equal((await body({}, { engine: "Godot", fonts: { ...SCAN, replace: false } })).fonts, undefined, "a listed-only engine: nothing sent");
});
