// The Unreal pak readers on the layouts inventory 5a found them wrong on (2026-12-04), each built by hand here:
//  · a classic pak over 2 GiB (read whole with readFileSync → Node refuses it: no text);
//  · an AES-encrypted classic pak (v4-v9: the key was accepted, then nothing read it);
//  · a pak mounted below the root (`../../../RGame/Content/`: its .locres never matched, a font was listed and
//    replaced at a path the engine never reads);
//  · another UE program in the game folder (P3R's Artbook / Soundtrack, Rogue Core's BugReportClient) read as the game;
//  · pak v9 (UE 4.25: still the flat index) sent to the v10+ parser; a frozen v9 index;
//  · pak v8 from UE 4.22 ("8A": the entry's compression method a uint8, 4 method names in the footer).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { readFooter, readPakFlat, readPakFlatLite, readRecordFile, extractRecord, enginePath, aesKey } from "../src/unreal/pak.mjs";
import { extractGameLocres, extractFlatSourceLocres, findPakFiles, gamePaks, patchNumber, parseLocmeta } from "../src/unreal/pakextract.mjs";
import { findGameProject, gamePakRoots } from "../src/unreal/project.mjs";
import { buildUnrealPatch } from "../src/unreal/pakinstall.mjs";
import { scanUnrealFonts } from "../src/unreal/fonts.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";

const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const fstr = (s) => { const b = Buffer.from(s + "\0", "latin1"); return Buffer.concat([i32(b.length), b]); };
const sha1 = (b) => crypto.createHash("sha1").update(b).digest();
const pad16 = (b) => Buffer.concat([b, Buffer.alloc((16 - (b.length % 16)) % 16)]);
const aesEnc = (b, key) => { const c = crypto.createCipheriv("aes-256-ecb", key, null); c.setAutoPadding(false); return Buffer.concat([c.update(pad16(b)), c.final()]); };
const KEY = crypto.createHash("sha256").update("LocaForge test key").digest();
const KEY_HEX = "0x" + KEY.toString("hex").toUpperCase();          // the way the store keeps a key

const locres = (pairs) => serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys:
  Object.entries(pairs).map(([k, v], i) => ({ hash: Buffer.from([5, 6, 7, i]), name: k, srcHash: i + 1, value: v })) }] });
const locmeta = (native, cultures) => Buffer.concat([Buffer.from("4fee4ca1684855836c4c46bd70da507c", "hex"), Buffer.from([1]),
  fstr(native), fstr(`Game/${native}/Game.locres`), i32(cultures.length), ...cultures.map(fstr)]);
const lines = (r) => r.files.flatMap((f) => f.entries.map((e) => e.source));

/**
 * A classic flat-index pak laid out the way UnrealPak writes it, with the footer of `version` (FPakInfo):
 * v3: magic, version, index offset + size, hash · v4+: bEncryptedIndex before the magic · v7+: the key GUID before that ·
 * v8: + method names (4 for UE 4.22's "8A", whose entries keep the method in a uint8; 5 for "8B") · v9: + bIndexIsFrozen
 * before the names. `key` encrypts the index; `encryptEntries` the payloads too (16-byte aligned, each Zlib block apart).
 * A file with `zlib: true` is stored as one Zlib block (absolute block offsets before v5, relative from v5); `gzip: true`
 * as one Gzip block; `method` = the entry's method field (default 1). `names` = the v8+ footer's method names.
 */
function classicPak(files, { version = 3, v8A = false, mount = "../../../", key = null, encryptEntries = false, frozen = false, names: methodNames = ["Zlib", "Gzip", "Oodle"] } = {}) {
  const method = (m) => (v8A ? Buffer.from([m]) : i32(m));
  const header = (offset, e) => Buffer.concat([i64(offset), i64(e.size), i64(e.unc), method(e.method), e.hash,
    ...(e.method ? [i32(e.blocks.length), ...e.blocks.flatMap((b) => [i64(b.start), i64(b.end)])] : []),
    Buffer.from([encryptEntries ? 1 : 0]), i32(e.method ? 65536 : 0)]);
  const parts = []; let pos = 0; const recs = [];
  for (const f of files) {
    const at = pos;
    let payload, e;
    if (f.zlib || f.gzip) {
      const z = f.gzip ? zlib.gzipSync(f.data) : zlib.deflateSync(f.data);
      payload = encryptEntries ? aesEnc(z, KEY) : z;
      const hlen = 24 + (v8A ? 1 : 4) + 20 + 4 + 16 + 5;
      const start = (version < 5 ? at : 0) + hlen;
      e = { size: payload.length, unc: f.data.length, method: f.method ?? 1, hash: sha1(f.data), blocks: [{ start, end: start + z.length }] };
    } else {
      payload = encryptEntries ? aesEnc(f.data, KEY) : f.data;
      e = { size: f.data.length, unc: f.data.length, method: 0, hash: sha1(f.data), blocks: [] };
    }
    const h = header(0, e); parts.push(h, payload); pos += h.length + payload.length;
    recs.push({ path: f.path, at, e });
  }
  let index = Buffer.concat([fstr(mount), i32(recs.length), ...recs.flatMap((r) => [fstr(r.path), header(r.at, r.e)])]);
  const indexHash = sha1(index);
  if (key) index = aesEnc(index, key);
  const indexOffset = pos; parts.push(index);
  const pre = [];
  if (version >= 7) pre.push(Buffer.alloc(16));                         // EncryptionKeyGuid
  if (version >= 4) pre.push(Buffer.from([key ? 1 : 0]));              // bEncryptedIndex
  const core = Buffer.alloc(44); core.writeUInt32LE(0x5a6f12e1, 0); core.writeInt32LE(version, 4);
  core.writeBigInt64LE(BigInt(indexOffset), 8); core.writeBigInt64LE(BigInt(index.length), 16); indexHash.copy(core, 24);
  const post = [];
  if (version === 9) post.push(Buffer.from([frozen ? 1 : 0]));          // bIndexIsFrozen
  if (version >= 8) { const n = v8A ? 4 : 5, names = Buffer.alloc(32 * n); methodNames.forEach((s, i) => names.write(s, i * 32, "latin1")); post.push(names); }
  return Buffer.concat([...parts, ...pre, core, ...post]);
}

/** A minimal pak v11 (UE 4.26+ / 5): uncompressed entries + a full directory index relative to `mount`. A file with
 *  `packed` (its bytes compressed, one block) + `method` (1-based into `names`, the footer's method names) is compressed. */
function pakV11(files, { mount = "../../../", names = [] } = {}) {
  const parts = []; let pos = 0;
  const push = (b) => { parts.push(b); pos += b.length; };
  const at = files.map((f) => {
    const body = f.packed || f.data;
    const h = Buffer.alloc(f.packed ? 73 : 53); h.writeBigInt64LE(BigInt(body.length), 8); h.writeBigInt64LE(BigInt(f.data.length), 16);
    if (f.packed) { h.writeInt32LE(f.method, 24); h.writeInt32LE(1, 48); h.writeBigInt64LE(73n, 52); h.writeBigInt64LE(BigInt(73 + body.length), 60); h.writeUInt32LE(65536, 69); }
    const start = pos; push(h); push(body); return start;
  });
  const encoded = Buffer.concat(files.map((f, i) => {
    const b = Buffer.alloc(12); b.writeUInt32LE(((1 << 31) | (1 << 30) | (1 << 29)) >>> 0, 0); b.writeUInt32LE(at[i], 4); b.writeUInt32LE(f.data.length, 8); return b;
  }));
  const dirs = new Map();
  files.forEach((f, i) => { const p = "/" + f.path, d = p.slice(0, p.lastIndexOf("/") + 1); if (!dirs.has(d)) dirs.set(d, []); dirs.get(d).push([p.slice(d.length), i * 12]); });
  const fdi = Buffer.concat([i32(dirs.size), ...[...dirs].flatMap(([d, list]) => [fstr(d), i32(list.length), ...list.flatMap(([n, off]) => [fstr(n), i32(off)])])]);
  const fdiAt = pos; push(fdi);
  const index = Buffer.concat([fstr(mount), i32(files.length), i64(0), i32(0), i32(1), i64(fdiAt), i64(fdi.length), Buffer.alloc(20), i32(encoded.length), encoded, i32(0)]);
  const indexAt = pos; push(index);
  const footer = Buffer.alloc(16 + 1 + 4 + 4 + 8 + 8 + 20 + 5 * 32);
  footer.writeUInt32LE(0x5a6f12e1, 17); footer.writeInt32LE(11, 21); footer.writeBigInt64LE(BigInt(indexAt), 25); footer.writeBigInt64LE(BigInt(index.length), 33);
  names.forEach((n, i) => footer.write(n, 61 + i * 32, "latin1"));
  push(footer);
  return Buffer.concat(parts);
}

/** A game folder under its own fresh parent (an Oodle DLL lookup may walk the game's siblings): `paks` = { "rel/path.pak": Buffer },
 *  `files` = { "rel/path": Buffer | "" } (exes and such). */
function game(paks, files = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "lf-pakfmt-")), dir = path.join(parent, "Game");
  for (const [rel, data] of [...Object.entries(paks), ...Object.entries(files)]) {
    const p = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data);
  }
  return { dir, done: () => fs.rmSync(parent, { recursive: true, force: true }) };
}
const PAK0 = "RGame/Content/Paks/pakchunk0-WindowsNoEditor.pak";
const GAME_FILES = [
  { path: "RGame/Content/Localization/Game/en/Game.locres", data: locres({ Play: "Play", Quit: "Quit" }) },
  { path: "RGame/Content/Localization/Game/Game.locmeta", data: locmeta("en", ["en", "de"]), zlib: true },
  { path: "RGame/Content/UI/Fonts/Bebas.ufont", data: Buffer.from("FONT-BYTES".repeat(20)) },
];
const ourPakPaths = (p) => readPakFlat(p.outputs[0].data).records.map((r) => r.path).sort();

// ── finding 3: a classic pak over 2 GiB ──
test("a classic pak is read entry by entry, never whole (Node refuses a file over 2 GiB: the game had no text)", () => {
  const { dir, done } = game({ [PAK0]: classicPak(GAME_FILES, { version: 8 }) });
  const real = fs.readFileSync;
  fs.readFileSync = function (p, ...rest) {                             // every .pak now behaves like one over 2 GiB
    if (/\.pak$/i.test(String(p))) { const e = new RangeError("File size is greater than 2 GiB"); e.code = "ERR_FS_FILE_TOO_LARGE"; throw e; }
    return real.call(this, p, ...rest);
  };
  try {
    assert.throws(() => fs.readFileSync(path.join(dir, PAK0)), { code: "ERR_FS_FILE_TOO_LARGE" });
    const r = extractGameLocres(dir, "");
    assert.deepEqual([r.source, r.nativeCulture, lines(r)], ["en", "en", ["Play", "Quit"]], "the .locres and the .locmeta read in part");
    const p = buildUnrealPatch(dir, "", { "NS::Play": "Грати" }, { targetCulture: "uk" });
    assert.deepEqual(p.locmeta, ["RGame/Content/Localization/Game/Game.locmeta"]);
  } finally { fs.readFileSync = real; done(); }
});

// ── finding 4: an AES-encrypted classic pak ──
test("an AES-encrypted classic pak (v4, v7, v8, v9) reads with the key: index, plain and Zlib entries, .locmeta, fonts", () => {
  for (const [label, opts] of [["v4", { version: 4 }], ["v7", { version: 7 }], ["v8A", { version: 8, v8A: true }], ["v8B", { version: 8 }], ["v9", { version: 9 }]]) {
    const { dir, done } = game({ [PAK0]: classicPak(GAME_FILES, { ...opts, key: KEY, encryptEntries: true }) });
    try {
      const r = extractGameLocres(dir, KEY_HEX);
      assert.deepEqual([lines(r), r.nativeCulture, r.reason], [["Play", "Quit"], "en", null], label);
      const font = findPakFiles(dir, KEY_HEX, (f) => /\.ufont$/i.test(f));
      assert.deepEqual(font.map((f) => f.full), ["/RGame/Content/UI/Fonts/Bebas.ufont"], label);
      assert.ok(font[0].read().equals(GAME_FILES[2].data), `${label}: the encrypted font decrypts byte for byte`);
      const p = buildUnrealPatch(dir, KEY_HEX, { "NS::Play": "Грати" }, { targetCulture: "uk" });
      assert.deepEqual(p.locmeta, ["RGame/Content/Localization/Game/Game.locmeta"], `${label}: the encrypted Zlib .locmeta read`);

      const none = extractGameLocres(dir, "");
      assert.deepEqual([none.files.length, findPakFiles(dir, "", () => true).length], [0, 0], `${label}: no key, nothing`);
      assert.match(none.reason, /encrypted/i);
      const wrong = extractGameLocres(dir, "0x" + "11".repeat(32));
      assert.equal(wrong.files.length, 0, `${label}: a wrong key reads nothing and throws nothing`);
      assert.match(wrong.reason, /does not decrypt/i);
    } finally { done(); }
  }
});

test("encrypted entries under a plain index: the key opens them; without it the reason says so", () => {
  const { dir, done } = game({ [PAK0]: classicPak(GAME_FILES, { version: 8, encryptEntries: true }) });
  try {
    const none = extractGameLocres(dir, "");
    assert.deepEqual([none.cultures, none.files.length], [["en"], 0]);
    assert.match(none.reason, /encrypted/i);
    assert.deepEqual(lines(extractGameLocres(dir, KEY_HEX)), ["Play", "Quit"]);
    const lite = readPakFlatLite(path.join(dir, PAK0));
    const buf = fs.readFileSync(path.join(dir, PAK0));
    assert.ok(extractRecord(buf, lite.records[2], KEY).equals(GAME_FILES[2].data), "extractRecord takes the key as bytes too");
    assert.ok(readRecordFile(path.join(dir, PAK0), lite.records[1], KEY_HEX).equals(GAME_FILES[1].data), "a Zlib block, padded to 16");
  } finally { done(); }
});

test("aesKey: a 32-byte key as bytes or hex (with or without 0x), anything else null", () => {
  assert.ok(aesKey(KEY_HEX).equals(KEY));
  assert.ok(aesKey(KEY.toString("hex")).equals(KEY));
  assert.equal(aesKey(KEY), KEY);
  for (const bad of ["", null, undefined, "0x1234", Buffer.alloc(16), "zz".repeat(32)]) assert.equal(aesKey(bad), null);
});

// ── finding 7: the mount point ──
test("enginePath joins the mount point (its ../../../ taken off) to the record path; a mount of / is the root", () => {
  assert.equal(enginePath("../../../", "RGame/Content/A.uasset"), "/RGame/Content/A.uasset");
  assert.equal(enginePath("../../../FarFarWest/Content/Materials/Fonts/", "/FarFarWest_Text.ufont"), "/FarFarWest/Content/Materials/Fonts/FarFarWest_Text.ufont");
  assert.equal(enginePath("../../../FarFarWest/Content/Materials/Fonts/", "Languages/NotoSansJP-Medium.ufont"), "/FarFarWest/Content/Materials/Fonts/Languages/NotoSansJP-Medium.ufont");
  assert.equal(enginePath("/", "/RGame/Content/A.uasset"), "/RGame/Content/A.uasset");
  assert.equal(enginePath("../../../Engine", "Content/Slate/Fonts/Roboto.ufont"), "/Engine/Content/Slate/Fonts/Roboto.ufont");
  assert.equal(enginePath("", "RGame/Content/A.uasset"), "/RGame/Content/A.uasset");
});

test("a chunk mounted at its content folder: its .locres, .locmeta and fonts are found at the engine's path, and our _P.pak writes there", () => {
  const chunk = GAME_FILES.map((f) => ({ ...f, path: f.path.replace(/^RGame\/Content\//, "") }));
  const { dir, done } = game({
    [PAK0]: classicPak([{ path: "RGame/Content/Maps/A.umap", data: Buffer.from("map") }]),
    "RGame/Content/Paks/pakchunk5-WindowsNoEditor.pak": classicPak(chunk, { version: 8, mount: "../../../RGame/Content/" }),
    // UE 4.26+ / 5: a font chunk mounted at its own folder (Far Far West: ../../../FarFarWest/Content/Materials/Fonts/)
    "RGame/Content/Paks/pakchunk100-Windows.pak": pakV11([{ path: "Title.ufont", data: Buffer.from("TITLE") }, { path: "Languages/JP.ufont", data: Buffer.from("JP") }],
      { mount: "../../../RGame/Content/Materials/Fonts/" }),
    // the crash reporter's pak, mounted at ../../../Engine/: an engine font is not the game's
    "Engine/Programs/CrashReportClient/Content/Paks/CrashReportClient.pak": classicPak([{ path: "Content/Slate/Fonts/Roboto.ufont", data: Buffer.from("R") }], { mount: "../../../Engine/" }),
  });
  try {
    const flat = extractFlatSourceLocres(dir, {});
    assert.deepEqual([flat.project, flat.files.map((f) => f.path), flat.nativeCulture], ["RGame", ["RGame/Content/Localization/Game/en/Game.locres"], "en"]);
    const fonts = scanUnrealFonts(dir, "").map((r) => r.path);
    assert.deepEqual(fonts, ["RGame/Content/Materials/Fonts/Languages/JP.ufont", "RGame/Content/Materials/Fonts/Title.ufont", "RGame/Content/UI/Fonts/Bebas.ufont"]);
    const extraFiles = fonts.map((p) => ({ path: p, data: Buffer.from("NOTO") }));
    const p = buildUnrealPatch(dir, "", { "NS::Play": "Грати" }, { targetCulture: "uk", extraFiles });
    assert.equal(readPakFlat(p.outputs[0].data).mountPoint, "../../../", "our pak is mounted at the root …");
    assert.deepEqual(ourPakPaths(p), [...fonts, "RGame/Content/Localization/Game/Game.locmeta", "RGame/Content/Localization/Game/uk/Game.locres"].sort(),
      "… so every path in it is the engine's");
  } finally { done(); }
});

// ── the game's own patch paks ──
test("DEF-281: the game's numbered patch paks are read, the newest first; a mod's _P pak and ours are not", () => {
  const P = "RGame/Content/Paks/", L = "RGame/Content/Localization/Game/";
  const pak = (text, cultures) => classicPak([{ path: L + "en/Game.locres", data: locres(text) }, { path: L + "Game.locmeta", data: locmeta("ja", cultures) },
    { path: "RGame/Content/UI/F.ufont", data: Buffer.from("font of " + text.K) }]);
  const { dir, done } = game({
    [P + "pakchunk0-Windows.pak"]: pak({ K: "release" }, ["en", "ja"]),
    [P + "pakchunk0-Windows_0_P.pak"]: pak({ K: "patch 0", New: "added" }, ["en", "ja"]),
    [P + "pakchunk0-Windows_10_P.pak"]: pak({ K: "patch 10", New: "added", Newer: "added too" }, ["en", "ja", "fr"]),
    [P + "pakchunk0-Windows_2_P.pak"]: pak({ K: "patch 2" }, ["en", "ja"]),
    [P + "FanMod_P.pak"]: pak({ K: "a mod" }, ["en"]),
    [P + "Other_3_P.pak"]: pak({ K: "a numbered mod: no Other.pak beside it" }, ["en"]),
    [P + "pakchunk99-WindowsClient_LocaForge_P.pak"]: pak({ K: "ours" }, ["en"]),
  });
  try {
    assert.deepEqual(gamePaks(dir).map((p) => path.basename(p)), ["pakchunk0-Windows_10_P.pak", "pakchunk0-Windows_2_P.pak", "pakchunk0-Windows_0_P.pak", "pakchunk0-Windows.pak"]);
    assert.equal(patchNumber(path.join(dir, P, "Other_3_P.pak")), -1);
    assert.deepEqual(lines(extractGameLocres(dir, "")), ["patch 10", "added", "added too"]);
    assert.equal(findPakFiles(dir, "", (f) => /\.ufont$/i.test(f))[0].read().toString(), "font of patch 10");
    const p = buildUnrealPatch(dir, "", { "NS::Newer": "додано теж" }, { targetCulture: "uk" });
    assert.equal(p.count, 1, "a line only the patch has is written");
    assert.deepEqual(p.files.sort(), [L + "Game.locmeta", L + "uk/Game.locres"]);
    const meta = readPakFlat(p.outputs[0].data).records.find((r) => /locmeta$/.test(r.path));
    assert.deepEqual(parseLocmeta(extractRecord(p.outputs[0].data, meta)).compiledCultures, ["en", "ja", "fr", "uk"], "the newest patch's language list");
  } finally { done(); }
});

// ── finding 9: another UE program in the game folder ──
test("another UE program beside the game (P3R's Artbook, Soundtrack) is not read as the game", () => {
  const one = (proj, text) => classicPak([{ path: `${proj}/Content/Localization/Game/en/Game.locres`, data: locres({ K: text }) },
    { path: `${proj}/Content/UI/Fonts/F.ufont`, data: Buffer.from(proj) }]);
  const { dir, done } = game({
    "P3R/Content/Paks/pakchunk0-WindowsNoEditor.pak": one("P3R", "New Game"),
    "Artbook/P3R_Artbook/Content/Paks/pakchunk0-WindowsNoEditor.pak": one("P3R_Artbook", "Character designs"),
    "Soundtrack/P3R_Soundtrack/Content/Paks/pakchunk0-WindowsNoEditor.pak": one("P3R_Soundtrack", "Mass Destruction"),
    "Engine/Programs/CrashReportClient/Content/Paks/CrashReportClient.pak": classicPak([{ path: "Content/Slate/Fonts/Roboto.ufont", data: Buffer.from("R") }], { mount: "../../../Engine/" }),
  }, { "P3R/Binaries/Win64/P3R.exe": "", "Artbook/P3R_Artbook/Binaries/Win64/P3R_Artbook.exe": "" });
  try {
    assert.equal(findGameProject(dir).project, "P3R");
    assert.deepEqual(gamePaks(dir).map((p) => path.relative(dir, p).split(path.sep)[0]).sort(), ["Engine", "P3R"]);
    const r = extractGameLocres(dir, "");
    assert.deepEqual(lines(r), ["New Game"]);
    assert.deepEqual(scanUnrealFonts(dir, "").map((f) => f.path), ["P3R/Content/UI/Fonts/F.ufont"]);
    const p = buildUnrealPatch(dir, "", { "NS::K": "Нова гра" }, { targetCulture: "uk" });
    assert.deepEqual([path.relative(dir, p.paksDir), p.files], [path.join("P3R", "Content", "Paks"), ["P3R/Content/Localization/Game/uk/Game.locres"]]);
  } finally { done(); }
});

test("the game's project among several Content/Paks: not a bug reporter, its *-Shipping.exe, its launcher, its pak bytes", () => {
  const { dir, done } = game({
    "BugReportClient/Content/Paks/BugReportClient-Windows.pak": classicPak([{ path: "BugReportClient/Content/Localization/Game/en/Game.locres", data: locres({ K: "Send report" }) },
      { path: "BugReportClient/Content/Big.uasset", data: Buffer.alloc(8192) }]),              // bigger than the game's
    "RogueCore/Content/Paks/RogueCore-Windows.pak": classicPak([{ path: "RogueCore/Content/Localization/Game/en/Game.locres", data: locres({ K: "Descend" }) }]),
  }, { "BugReportClient/Binaries/Win64/BugReportClient.exe": "", "RogueCore/Binaries/Win64/RogueCore-Win64-Shipping.exe": "", "BugReportClient.exe": "", "RogueCore.exe": "" });
  try {
    const g = findGameProject(dir);
    assert.deepEqual([g.project, g.paksDir], ["RogueCore", path.join(dir, "RogueCore", "Content", "Paks")], "the bug reporter's bigger pak doesn't make it the game");
    assert.deepEqual(gamePakRoots(dir), [path.join(dir, "RogueCore")], "no Engine folder: the project alone");
    assert.deepEqual(lines(extractGameLocres(dir, "")), ["Descend"]);
  } finally { done(); }

  // two plain projects: the root launcher's name, then the larger paks
  const two = game({ "Alpha/Content/Paks/a.pak": Buffer.alloc(100), "Beta/Content/Paks/b.pak": Buffer.alloc(10) }, { "Beta.exe": "" });
  try { assert.equal(findGameProject(two.dir).project, "Beta"); fs.rmSync(path.join(two.dir, "Beta.exe")); assert.equal(findGameProject(two.dir).project, "Alpha"); }
  finally { two.done(); }
});

test("no <Project>/Content/Paks at the top: every pak under the game folder is read, as before", () => {
  const { dir, done } = game({ "Client/RGame/Content/Paks/pakchunk0-Windows.pak": classicPak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: locres({ K: "Play" }) }]) });
  try {
    assert.equal(findGameProject(dir), null);
    assert.deepEqual(gamePakRoots(dir), [dir]);
    assert.deepEqual(lines(extractGameLocres(dir, "")), ["Play"]);
    assert.equal(findGameProject(path.join(dir, "missing")), null, "a missing folder is soft");
  } finally { done(); }
});

// ── findings 10, 11: pak v9 (UE 4.25) and v8 of UE 4.22 ──
test("pak v9 (UE 4.25) is a flat index: text, .locmeta and fonts are read; a frozen v9 index is refused, softly", () => {
  const { dir, done } = game({ [PAK0]: classicPak(GAME_FILES, { version: 9 }) });
  try {
    const foot = readFooter(fs.readFileSync(path.join(dir, PAK0)));
    assert.deepEqual([foot.version, foot.frozenIndex, foot.methods, foot.methodU8], [9, 0, ["Zlib", "Gzip", "Oodle"], false], "the names come after the frozen byte");
    assert.deepEqual(lines(extractGameLocres(dir, "")), ["Play", "Quit"]);
    assert.deepEqual(findPakFiles(dir, "", (f) => /\.(locmeta|ufont)$/i.test(f)).map((f) => f.full.split("/").pop()), ["Game.locmeta", "Bebas.ufont"]);
    assert.deepEqual(buildUnrealPatch(dir, "", { "NS::Play": "Грати" }, { targetCulture: "uk" }).locmeta, ["RGame/Content/Localization/Game/Game.locmeta"]);
  } finally { done(); }

  const frozen = game({ [PAK0]: classicPak(GAME_FILES, { version: 9, frozen: true }) });
  try {
    assert.deepEqual(readPakFlatLite(path.join(frozen.dir, PAK0)), { version: 9, frozen: true, records: [] });
    assert.equal(extractGameLocres(frozen.dir, "").files.length, 0);
    assert.deepEqual(findPakFiles(frozen.dir, "", () => true), []);
    assert.throws(() => readPakFlat(fs.readFileSync(path.join(frozen.dir, PAK0))), /frozen/);
  } finally { frozen.done(); }
});

test("pak v8 of UE 4.22 (\"8A\": 4 method names, the entry's method a uint8) and of 4.23-4.24 (\"8B\") both read", () => {
  for (const [label, v8A] of [["8A", true], ["8B", false]]) {
    const { dir, done } = game({ [PAK0]: classicPak(GAME_FILES, { version: 8, v8A }) });
    try {
      const pak = path.join(dir, PAK0);
      const foot = readFooter(fs.readFileSync(pak));
      assert.deepEqual([foot.methodU8, foot.methods], [v8A, ["Zlib", "Gzip", "Oodle"]], label);
      const lite = readPakFlatLite(pak);
      assert.equal(lite.records.length, 3, label);
      assert.equal(lite.records[1].entry.method, 1, `${label}: the Zlib .locmeta`);
      assert.ok(readRecordFile(pak, lite.records[1]).equals(GAME_FILES[1].data), `${label}: the payload starts after a ${v8A ? 1 : 4}-byte method`);
      assert.ok(readRecordFile(pak, lite.records[2]).equals(GAME_FILES[2].data), label);
      assert.deepEqual([lines(extractGameLocres(dir, "")), extractGameLocres(dir, "").nativeCulture], [["Play", "Quit"], "en"], label);
    } finally { done(); }
  }
});

test("a v10+ pak is not misread as a flat index", () => {
  const p = path.join(os.tmpdir(), `lf-pakfmt-${process.pid}-v11.pak`);
  fs.writeFileSync(p, pakV11([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: locres({ K: "Play" }) }]));
  try {
    assert.deepEqual(readPakFlatLite(p), { version: 11, records: [] });
    assert.throws(() => readPakFlat(fs.readFileSync(p)), /no flat index/);
    assert.deepEqual(readPakFlatLite(path.join(os.tmpdir(), "lf-no-such.pak")), { records: [] }, "a missing pak is soft");
  } finally { fs.rmSync(p, { force: true }); }
});

// inventory 5a's unconfirmed (2026-12-04): a compressed entry's codec is the name its pak gives the method, not "1 = Zlib"
test("a compressed entry's codec is the one its pak names: Zlib, Gzip read; Oodle, LZ4 refused by name", () => {
  const data = Buffer.from("a codec check ".repeat(40));
  const read = (pak) => { const r = readPakFlat(pak).records[0]; return extractRecord(pak, r); };
  // v8+: the method is an index into the footer's names
  assert.ok(read(classicPak([{ path: "x/a.bin", data, zlib: true, method: 2 }], { version: 8, names: ["Oodle", "Zlib"] })).equals(data), "Zlib second");
  assert.ok(read(classicPak([{ path: "x/a.bin", data, gzip: true, method: 2 }], { version: 8, names: ["Zlib", "Gzip"] })).equals(data), "Gzip");
  assert.throws(() => read(classicPak([{ path: "x/a.bin", data, zlib: true, method: 2 }], { version: 8, names: ["Zlib", "Oodle"] })), /Oodle/, "Oodle second: not inflated as zlib");
  assert.throws(() => read(classicPak([{ path: "x/a.bin", data, zlib: true, method: 2 }], { version: 8, names: ["Zlib", "LZ4"] })), (e) => /LZ4/.test(e.message) && !/Oodle/.test(e.message));
  // before v8: UE's legacy flags, the bias bits masked as UE does
  assert.ok(read(classicPak([{ path: "x/a.bin", data, zlib: true, method: 0x21 }], { version: 7 })).equals(data), "Zlib | BiasSpeed");
  assert.ok(read(classicPak([{ path: "x/a.bin", data, gzip: true, method: 2 }], { version: 3 })).equals(data), "legacy Gzip");
  // v10+: Gzip read; LZ4 named in the reason — not «Oodle», and never the Oodle helper's own trouble (no oodle.exe, no Wine)
  const LOC = "RGame/Content/Localization/Game/en/Game.locres", text = locres({ Play: "Play" });
  for (const [names, method, packed, want] of [[["Zlib", "Gzip"], 2, zlib.gzipSync(text), "ok"], [["Zlib", "LZ4"], 2, Buffer.from("not really lz4"), /LZ4/]]) {
    const { dir, done } = game({ [PAK0]: pakV11([{ path: LOC, data: text, packed, method }], { names }) });
    try {
      const r = extractGameLocres(dir, "");
      if (want === "ok") assert.deepEqual(lines(r), ["Play"]);
      else { assert.equal(r.files.length, 0); assert.match(r.reason, want); assert.doesNotMatch(r.reason, /oodle/i); }
    } finally { done(); }
  }
});
