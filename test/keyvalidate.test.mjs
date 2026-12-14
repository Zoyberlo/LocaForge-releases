import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { expand256 } from "../src/unreal/aeskey.mjs";
import { findKeyByValidation, verifyKeyFull, findKeyInExe } from "../src/unreal/keyvalidate.mjs";

// A fixed, high-entropy key (deterministic — passes the entropy pre-filter reliably).
const KEY = Buffer.from("a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff01", "hex");
const KEY_HEX = "0x" + KEY.toString("hex").toUpperCase();

// Build a fake pak primary index that starts with the mount-point FString "../../../" + NumEntries.
function fakeIndex() {
  const idx = Buffer.alloc(48);
  idx.writeInt32LE(10, 0);              // FString length (9 chars + null)
  idx.write("../../../\0", 4, "latin1");
  idx.writeInt32LE(1234, 14);           // NumEntries
  return idx;
}
function encryptIndex(key, idx) {
  const c = crypto.createCipheriv("aes-256-ecb", key, null); c.setAutoPadding(false);
  return Buffer.concat([c.update(idx), c.final()]);
}

test("expand256 matches the FIPS-197 AES-256 key schedule", () => {
  const fips = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
  const w = expand256(fips);
  assert.equal(w.readUInt32BE(8 * 4).toString(16).padStart(8, "0"), "a573c29f");  // FIPS-197 A.3 word 8
  assert.equal(w.readUInt32BE(59 * 4).toString(16).padStart(8, "0"), "6d68de36"); // FIPS-197 A.3 last word
});

test("verifyKeyFull accepts the real key and rejects a wrong one", () => {
  const enc = encryptIndex(KEY, fakeIndex());
  assert.equal(verifyKeyFull(KEY_HEX, enc), true);
  const wrong = "0x" + Buffer.alloc(32, 0x11).toString("hex");
  assert.equal(verifyKeyFull(wrong, enc), false);
});

test("findKeyByValidation recovers a key planted in a buffer", () => {
  const enc = encryptIndex(KEY, fakeIndex());
  const buf = Buffer.alloc(4000, 0x20);   // low-entropy filler
  KEY.copy(buf, 2000);
  const { keys } = findKeyByValidation(buf, enc);
  assert.equal(keys[0], KEY_HEX);
});

test("findKeyInExe reassembles a key from 8 mov-imm32 instructions", () => {
  const enc = encryptIndex(KEY, fakeIndex());
  // emit `C7 45 <disp8> <imm32>` (7 bytes) × 8, imm = each 4-byte key dword
  const parts = [];
  for (let i = 0; i < 8; i++) parts.push(Buffer.concat([Buffer.from([0xc7, 0x45, 0x10 + i * 4]), KEY.subarray(i * 4, i * 4 + 4)]));
  const exe = Buffer.concat([Buffer.alloc(64, 0x90), ...parts, Buffer.alloc(64, 0x90)]);
  assert.equal(findKeyInExe(exe, enc), KEY_HEX);
});
