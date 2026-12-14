// Unreal UNENCRYPTED classic-pak extraction — the path a live E2E on Sifu found broken (the extractor + the
// installer both assumed AES encryption, so no unencrypted UE game could extract or install). Regression:
// build a synthetic v3 flat pak holding a Game.locres and confirm extractGameLocres pulls it out with NO key.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { writePak, readPakFlatLite, readRecordFile, extractRecord } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { extractGameLocres, extractFlatSourceLocres, readFullDirectory } from "../src/unreal/pakextract.mjs";

function sampleLocres() {
  return {
    version: 3,
    namespaces: [
      { hash: Buffer.from([1, 2, 3, 4]), name: "NS_A", keys: [
        { hash: Buffer.from([5, 6, 7, 8]), name: "Key1", srcHash: 0x1111, value: "Enable sound effects." },
        { hash: Buffer.from([9, 10, 11, 12]), name: "Key2", srcHash: 0x2222, value: "Adjust dialogue volume." },
      ] },
    ],
  };
}

function buildGameDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-unreal-"));
  const paksDir = path.join(dir, "RGame", "Content", "Paks");
  fs.mkdirSync(paksDir, { recursive: true });
  const loc = serializeLocres(sampleLocres());
  const pak = writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: loc }], { mountPoint: "../../../" });
  fs.writeFileSync(path.join(paksDir, "pakchunk0-WindowsClient.pak"), pak);
  return dir;
}

test("readPakFlatLite reads a classic pak index without loading the payload", () => {
  const dir = buildGameDir();
  try {
    const pakPath = path.join(dir, "RGame", "Content", "Paks", "pakchunk0-WindowsClient.pak");
    const lite = readPakFlatLite(pakPath);
    assert.ok(!lite.encrypted);
    assert.equal(lite.records.length, 1);
    assert.match(lite.records[0].path, /Game\.locres$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("extractGameLocres pulls .locres from an UNENCRYPTED pak with no key", () => {
  const dir = buildGameDir();
  try {
    const r = extractGameLocres(dir, "");                 // empty key — must NOT throw "Invalid key length"
    assert.equal(r.source, "en");
    assert.deepEqual(r.cultures, ["en"]);
    const entries = r.files.flatMap((f) => f.entries);
    assert.equal(entries.length, 2);
    assert.ok(entries.some((e) => e.source === "Enable sound effects."));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a Debug target (a developer menu) is left out of the extraction, like Engine and plugin targets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-unreal-"));
  try {
    const paksDir = path.join(dir, "RGame", "Content", "Paks");
    fs.mkdirSync(paksDir, { recursive: true });
    const loc = serializeLocres(sampleLocres());
    fs.writeFileSync(path.join(paksDir, "pakchunk0-WindowsClient.pak"), writePak([
      { path: "RGame/Content/Localization/Game/en/Game.locres", data: loc },
      { path: "RGame/Content/Localization/Debug/en/Debug.locres", data: loc },
    ], { mountPoint: "../../../" }));
    assert.deepEqual(extractGameLocres(dir, "").files.map((f) => f.target), ["Game"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Conditional: real UE 4.26+/UE5 pak-v11 games (PathHashIndex + Oodle/uncompressed) if installed — skipped in CI.
test("real pak-v11 game (Abyssus/Stray/Thymesia) extracts source .locres, no key", (t) => {
  const dirs = ["Abyssus", "Stray", "Thymesia"].map((g) => `a:/games/steam/steamapps/common/${g}`).filter((d) => fs.existsSync(d));
  if (!dirs.length) return t.skip("no pak-v11 UE game installed");
  let ok = false;
  for (const dir of dirs) {
    const entries = extractGameLocres(dir, "").files.flatMap((f) => f.entries);   // empty key — v11, no AES
    if (entries.length > 100 && entries.some((e) => /[A-Za-z]{4,}/.test(e.source))) { ok = true; break; }
  }
  assert.ok(ok, "at least one installed pak-v11 game extracted >100 readable entries");
});

test("extractFlatSourceLocres returns parsed locres for install (namespaces intact)", () => {
  const dir = buildGameDir();
  try {
    const r = extractFlatSourceLocres(dir, {});
    assert.equal(r.files.length, 1);
    assert.equal(r.files[0].target, "Game");
    assert.ok(r.files[0].parsed.namespaces.length >= 1);   // parsed shape (not flattened) so applyTranslations works
    assert.match(r.files[0].path, /RGame\/Content\/Localization\/Game\/en\/Game\.locres$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("full directory index: file names end in a NUL up to pak v11, not in v12 (UE 5.6+: VOIN, Far Far West)", () => {
  const fstr = (s, nul) => { const b = Buffer.from(s + (nul ? "\0" : ""), "utf8"); const n = Buffer.alloc(4); n.writeInt32LE(b.length); return Buffer.concat([n, b]); };
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  const index = (fileNul) => Buffer.concat([i32(1), fstr("/Game/Content/Localization/Game/en/", true), i32(2),
    fstr("Game.locres", fileNul), i32(0), fstr("Game.locmeta", fileNul), i32(17)]);
  const want = [{ path: "/Game/Content/Localization/Game/en/Game.locres", encOff: 0 }, { path: "/Game/Content/Localization/Game/en/Game.locmeta", encOff: 17 }];
  assert.deepEqual(readFullDirectory(index(true), 11), want);
  assert.deepEqual(readFullDirectory(index(false), 12), want);
});

// A Zlib entry's block offsets are absolute in the file before pak version 5, relative to the entry from v5 on
// (UE's RelativeChunkOffsets). Styx: Shards of Darkness (pak v3) read garbage until both were handled (DEF-06).
function compressedPak(version, data) {
  const z = zlib.deflateSync(data);
  const HDR = 8 + 8 + 8 + 4 + 20 + 4 + 16 + 1 + 4;                  // one block
  const entry = (offset, start, end) => {
    const b = Buffer.alloc(HDR); let p = 0;
    b.writeBigInt64LE(BigInt(offset), p); p += 8;
    b.writeBigInt64LE(BigInt(z.length), p); p += 8;
    b.writeBigInt64LE(BigInt(data.length), p); p += 8;
    b.writeInt32LE(1, p); p += 4 + 20;                               // Zlib, a zero hash
    b.writeInt32LE(1, p); p += 4;
    b.writeBigInt64LE(BigInt(start), p); p += 8;
    b.writeBigInt64LE(BigInt(end), p); p += 8;
    b.writeUInt8(0, p); p += 1;
    b.writeUInt32LE(65536, p);
    return b;
  };
  const fstr = (t) => { const h = Buffer.alloc(4); h.writeInt32LE(t.length + 1); return Buffer.concat([h, Buffer.from(t, "latin1"), Buffer.alloc(1)]); };
  const lead = Buffer.alloc(100);                                    // the entry isn't at 0, so absolute ≠ relative
  const at = lead.length;
  const start = version >= 5 ? HDR : at + HDR, end = start + z.length;
  const index = Buffer.concat([fstr("../../../"), Buffer.from([1, 0, 0, 0]), fstr("RGame/Content/Localization/Game/en/Game.locres"), entry(at, start, end)]);
  const footer = Buffer.alloc(44);
  footer.writeUInt32LE(0x5a6f12e1, 0); footer.writeInt32LE(version, 4);
  footer.writeBigInt64LE(BigInt(at + HDR + z.length), 8); footer.writeBigInt64LE(BigInt(index.length), 16);
  return Buffer.concat([lead, entry(0, start, end), z, index, ...(version >= 4 ? [Buffer.alloc(1)] : []), footer]);
}

test("a Zlib entry reads from a pak before v5 (absolute block offsets) and from v5 on (relative)", () => {
  const data = Buffer.from("Take that! ".repeat(50));
  for (const version of [3, 4, 5, 8]) {
    const p = path.join(os.tmpdir(), `lf-pak-${process.pid}-${version}.pak`);
    fs.writeFileSync(p, compressedPak(version, data));
    try {
      const rec = readPakFlatLite(p).records[0];
      assert.ok(readRecordFile(p, rec).equals(data), `v${version}: readRecordFile`);
      assert.ok(extractRecord(fs.readFileSync(p), rec).equals(data), `v${version}: extractRecord`);
    } finally { fs.rmSync(p, { force: true }); }
  }
});
