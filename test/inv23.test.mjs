// Inventory 23 (2026-12-11): the Unreal code. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { writePak, readPakFlat, extractRecord, readFooter } from "../src/unreal/pak.mjs";
import { serializeLocres, parseLocres } from "../src/unreal/locres.mjs";
import { buildUnrealPatch } from "../src/unreal/pakinstall.mjs";
import { verifyKeyFull, findKeyByValidation } from "../src/unreal/keyvalidate.mjs";

const locres = (value, key = "Play") => serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
  { hash: Buffer.from([5, 6, 7, 8]), name: key, srcHash: 0x1111, value }] }] });
const put = (file, data = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv23-"));
/** Our pak's files → { path: the .locres's one value }. */
function built(p) {
  const pak = p.outputs[0].data, out = {};
  for (const r of readPakFlat(pak).records) if (r.path.endsWith(".locres")) {
    out[r.path] = parseLocres(extractRecord(pak, r)).namespaces.flatMap((ns) => ns.keys.map((k) => k.value)).join("|");
  }
  return out;
}

test("inventory 23: an Unreal install writes each file's own lines — not one file's translation into another with the same key", () => {
  const dir = tmp();
  try {
    put(path.join(dir, "RGame", "Content", "Paks", "pakchunk0-Windows.pak"), writePak([
      { path: "RGame/Content/Localization/Game/en/Game.locres", data: locres("Play") },
      { path: "RGame/Content/Localization/Dialogue/en/Dialogue.locres", data: locres("Play the song") }]));
    const p = buildUnrealPatch(dir, "", { "Game.locres\u0000NS::Play": "Грати" }, { targetCulture: "uk" });
    assert.deepEqual(built(p), { "RGame/Content/Localization/Game/uk/Game.locres": "Грати",
      "RGame/Content/Localization/Dialogue/uk/Dialogue.locres": "Play the song" });
    assert.equal(p.count, 1);
    // a bare "ns::key" still means any file (the older callers)
    assert.deepEqual(Object.values(built(buildUnrealPatch(dir, "", { "NS::Play": "Грати" }))), ["Грати", "Грати"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("inventory 23: the same .locres in two paks goes into our pak once — the patch pak's", () => {
  const dir = tmp();
  try {
    const paks = path.join(dir, "RGame", "Content", "Paks"), file = "RGame/Content/Localization/Game/en/Game.locres";
    put(path.join(paks, "pakchunk0-Windows.pak"), writePak([{ path: file, data: locres("Play") }]));
    put(path.join(paks, "pakchunk0-patch-Windows.pak"), writePak([{ path: file, data: locres("Start") }]));
    const p = buildUnrealPatch(dir, "", {}, { targetCulture: "uk" });
    assert.equal(p.files.filter((f) => f.endsWith(".locres")).length, 1);
    assert.deepEqual(built(p), { "RGame/Content/Localization/Game/uk/Game.locres": "Start" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("inventory 23: a .locres without a string table (INDEX_NONE) reads; a cut-off one says so; an ANSI é stays é", () => {
  const empty = serializeLocres({ version: 3, namespaces: [] });
  empty.writeBigInt64LE(-1n, 17);
  assert.deepEqual(parseLocres(empty).namespaces, []);
  const full = locres("Play");
  assert.throws(() => parseLocres(full.subarray(0, full.length - 3)), /unreadable \.locres/);
  const ansi = locres("cafe"), at = ansi.indexOf(Buffer.from("cafe\0"));
  assert.ok(at > 0);
  ansi[at + 3] = 0xe9;                                   // a tool's Latin-1 byte in an ANSI FString
  assert.equal(parseLocres(ansi).namespaces[0].keys[0].value, "café");
});

test("inventory 23: a delete record in a classic pak is not a file", () => {
  const pak = writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: locres("Play") }, { path: "RGame/x.txt", data: Buffer.from("x") }]);
  const f = readFooter(pak), name = Buffer.from("RGame/Content/Localization/Game/en/Game.locres\0");
  const at = pak.indexOf(name, f.indexOffset) + name.length;
  pak[at + 8 + 8 + 8 + 4 + 20] |= 2;                     // offset, size, uncompressed, method (v3: int32), hash → flags
  assert.deepEqual(readPakFlat(pak).records.map((r) => r.path), ["RGame/x.txt"]);
});

test("inventory 23: the key check takes a pak mounted deep (a mount point over 44 characters)", () => {
  const key = crypto.createHash("sha256").update("inv23").digest();
  const mount = "../../../RGame/Content/Localization/Fonts/Deep/Chunk/";   // 53 characters
  const m = Buffer.from(mount + "\0"), plain = Buffer.alloc(Math.ceil((4 + m.length + 4 + 16) / 16) * 16);
  plain.writeInt32LE(m.length, 0); m.copy(plain, 4); plain.writeInt32LE(3, 4 + m.length);
  const c = crypto.createCipheriv("aes-256-ecb", key, null); c.setAutoPadding(false);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  const hex = "0x" + key.toString("hex").toUpperCase();
  assert.equal(verifyKeyFull(hex, enc), true);
  const exe = Buffer.concat([crypto.randomBytes(64).fill(0x11), key, Buffer.alloc(64, 0x22)]);
  assert.deepEqual(findKeyByValidation(exe, enc).keys, [hex]);
});
