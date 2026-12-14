// UE 5.6+ mounts a .pak only with a .utoc of the same name: our _P.pak gets an empty IoStore container beside it
// (src/unreal/iostore.mjs), copied from the game's own TOC header — and only on pak v12 games that use IoStore.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePak } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { emptyUtoc, readUtocHeader, TOC_HEADER_SIZE } from "../src/unreal/iostore.mjs";
import { installUnreal, uninstallUnreal } from "../src/unreal/pakinstall.mjs";
import { detectUnrealLocalization } from "../src/detect/unreal-localization.mjs";

const PAK_MAGIC = 0x5a6f12e1;
const LOCRES = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
  { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 0x1111, value: "Play" }] }] });

/** A game whose Paks hold our synthetic locres pak (v3) and, for an IoStore game, a v12 pak footer + a .utoc. */
function game({ ioStore, newest = 12 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-iostore-"));
  const paks = path.join(dir, "RGame", "Content", "Paks");
  fs.mkdirSync(paks, { recursive: true });
  fs.writeFileSync(path.join(paks, "pakchunk0-Windows.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: LOCRES }]));
  if (ioStore) {
    const footer = Buffer.alloc(44); footer.writeUInt32LE(PAK_MAGIC, 0); footer.writeInt32LE(newest, 4);
    fs.writeFileSync(path.join(paks, "RGame-Windows.pak"), footer);                 // the game's newest pak format
    fs.writeFileSync(path.join(paks, "RGame-Windows.utoc"), emptyUtoc({ version: 8, compressionBlockSize: 0x40000, name: "RGame-Windows" }));
  }
  return { dir, paks };
}

test("the empty container: a 144-byte TOC header with no chunks and no partitions, the game's version copied", () => {
  const h = emptyUtoc({ version: 8, compressionBlockSize: 65536 });
  assert.equal(h.length, TOC_HEADER_SIZE);
  assert.equal(h.toString("latin1", 0, 16), "-==--==--==--==-");
  assert.equal(h.readUInt32LE(32), 12, "the compressed-block entry size the engine checks");
  assert.equal(h.readUInt32LE(40), 32, "the compression method name length");
  assert.deepEqual(readUtocHeader(h), { version: 8, entries: 0, compressionBlockSize: 65536, partitions: 0, flags: 0, partitionSize: 0xffffffffffffffffn });
  assert.throws(() => emptyUtoc({ version: 1 }), /version/);
  assert.equal(readUtocHeader(Buffer.from("not a toc")), null);
});

test("UE 5.6+ with IoStore: the _P.pak gets an empty .utoc / .ucas pair; uninstall removes all three", () => {
  const { dir, paks } = game({ ioStore: true });
  try {
    const r = installUnreal(dir, "", { "NS::Play": "Грати" });
    assert.equal(r.ioStore, true);
    const utoc = fs.readFileSync(path.join(paks, "pakchunk99-WindowsClient_LocaForge_P.utoc"));
    assert.deepEqual([readUtocHeader(utoc).version, readUtocHeader(utoc).compressionBlockSize], [8, 0x40000], "copied from the game's TOC");
    assert.equal(fs.statSync(path.join(paks, "pakchunk99-WindowsClient_LocaForge_P.ucas")).size, 0);
    assert.equal(uninstallUnreal(dir, "RGame"), true);
    assert.deepEqual(fs.readdirSync(paks).sort(), ["RGame-Windows.pak", "RGame-Windows.utoc", "pakchunk0-Windows.pak"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("older engines (pak < v12) and games without IoStore get the pak alone", () => {
  for (const opts of [{ ioStore: true, newest: 11 }, { ioStore: false }]) {
    const { dir, paks } = game(opts);
    try {
      assert.equal(installUnreal(dir, "", { "NS::Play": "Грати" }).ioStore, false);
      assert.ok(!fs.readdirSync(paks).some((n) => /LocaForge_P\.(utoc|ucas)$/.test(n)), JSON.stringify(opts));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("detection: an IoStore container is encrypted only when its ContainerFlags say so (not by its id)", () => {
  const { dir, paks } = game({ ioStore: true });
  try {
    const det = () => detectUnrealLocalization({ paksDir: paks, packaging: "pak+iostore" });
    assert.equal(det().encrypted, false, "a real container id is never zero — it is not a key GUID");
    const toc = fs.readFileSync(path.join(paks, "RGame-Windows.utoc"));
    toc[80] = 2 | 8;                                                             // Encrypted | Indexed
    fs.writeFileSync(path.join(paks, "RGame-Windows.utoc"), toc);
    assert.equal(det().encrypted, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("DEF-133: a write that fails midway leaves none of our files and the game reads as not installed", async () => {
  const { dir, paks } = game({ ioStore: true });
  const real = fs.writeFileSync;
  try {
    const before = fs.readdirSync(paks).sort();
    fs.writeFileSync = function (p, ...rest) {                                         // a full disk at the last file
      if (String(p).endsWith("_LocaForge_P.ucas")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      return real.call(this, p, ...rest);
    };
    assert.throws(() => installUnreal(dir, "", { "NS::Play": "Грати" }), /ENOSPC/);
    fs.writeFileSync = real;
    assert.deepEqual(fs.readdirSync(paks).sort(), before, ".pak and .utoc written before the failure are gone");
    const { isInstalledUnreal } = await import("../src/unreal/pakinstall.mjs");
    assert.equal(isInstalledUnreal(dir, "RGame"), false);
  } finally { fs.writeFileSync = real; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("DEF-133: an install over an earlier set the running game holds open changes none of it (all or nothing)", () => {
  const { dir, paks } = game({ ioStore: true });
  const realOpen = fs.openSync;
  try {
    installUnreal(dir, "", { "NS::Play": "Грати" });
    const ours = fs.readdirSync(paks).filter((n) => n.includes("_LocaForge_P"));
    const bytes = Object.fromEntries(ours.map((n) => [n, fs.readFileSync(path.join(paks, n))]));
    assert.equal(ours.length, 3);
    fs.openSync = function (p, flags, ...rest) {                                       // the game holds the .pak
      if (String(p).endsWith("_LocaForge_P.pak") && flags !== "r") throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return realOpen.call(this, p, flags, ...rest);
    };
    assert.throws(() => installUnreal(dir, "", { "NS::Play": "Почати" }), (e) => e.code === "in-use" && /close the game/.test(e.message));
    fs.openSync = realOpen;
    for (const n of ours) assert.ok(fs.readFileSync(path.join(paks, n)).equals(bytes[n]), `${n} untouched`);
  } finally { fs.openSync = realOpen; fs.rmSync(dir, { recursive: true, force: true }); }
});
