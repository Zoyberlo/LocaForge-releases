// Validation-based AES-key recovery. UE stores only the RAW 32-byte pak/IoStore key (not the expanded
// schedule), so a structural scan can't find it. Instead we test candidate 32-byte windows by
// AES-256-ECB-decrypting a known ciphertext block (the pak's encrypted index) and checking the plaintext
// for the UE index header — the mount-point FString, which in shipped games is virtually always
// "../../../". A cheap incremental entropy pre-filter (a random key has ~half its bits high and no zero
// runs) skips the vast majority of the buffer so only a handful of candidates reach the AES step.
// Works on any buffer: the game exe or a memory dump.
import crypto from "node:crypto";

// Does a decrypted index look self-consistent? The pak index starts with an FString mount point: an
// int32 length then that many bytes ending in a null. We require the length (2..MAX_MOUNT) to match a
// null-terminated printable path — mount-independent, false positives ~1 in 10^10. `p` holds up to 48
// decrypted bytes (3 ECB blocks): a longer mount (a chunk mounted deep, 45+ chars) is judged by the bytes there — all
// printable with a slash — and the whole index decides (verifyKeyFull). Capped at 44, a correct key was refused for such
// a pak: "no key found", then a long game launch (inventory 23).
const MAX_MOUNT = 1024;
function validPlain(p) {
  const len = p.readInt32LE(0);
  if (len < 2 || len > MAX_MOUNT) return false;
  if (4 + len <= p.length && p[4 + len - 1] !== 0) return false;   // null terminator exactly at the stated length
  let slash = false;
  for (let i = 4; i < Math.min(3 + len, p.length); i++) { const c = p[i]; if (c < 0x20 || c > 0x7e) return false; if (c === 0x2f || c === 0x5c) slash = true; }
  return slash;
}

function aesTry(key, ct) {
  try { const d = crypto.createDecipheriv("aes-256-ecb", key, null); d.setAutoPadding(false); return d.update(ct); }
  catch { return null; }
}

/**
 * Find the AES-256 key by validating candidate windows against a known ciphertext block.
 * @param {Buffer} buf         buffer to search (exe or memory dump)
 * @param {Buffer} cipherBlock ≥16 bytes of the pak's encrypted index (ECB ciphertext)
 * @returns {{ keys: string[], tested: number }}
 */
export function findKeyByValidation(buf, cipherBlock) {
  const ct = Buffer.from(cipherBlock.subarray(0, 48));
  const found = [];
  const n = buf.length;
  if (n < 32) return { keys: found, tested: 0 };
  let tested = 0;
  // sliding-window entropy counters over [off, off+32)
  let hi = 0, zeros = 0;
  for (let i = 0; i < 32; i++) { const b = buf[i]; if (b & 0x80) hi++; if (b === 0) zeros++; }
  const check = (off) => {
    if (hi < 8 || hi > 24 || zeros > 3) return;
    tested++;
    const plain = aesTry(buf.subarray(off, off + 32), ct);
    if (plain && plain.length >= 16 && validPlain(plain)) {
      const hex = "0x" + Buffer.from(buf.subarray(off, off + 32)).toString("hex").toUpperCase();
      if (!found.includes(hex)) found.push(hex);
    }
  };
  check(0);
  const last = n - 32;
  for (let off = 1; off <= last; off++) {
    const out = buf[off - 1], inn = buf[off + 31];
    if (out & 0x80) hi--; if (inn & 0x80) hi++;
    if (out === 0) zeros--; if (inn === 0) zeros++;
    check(off);
  }
  return { keys: found, tested };
}

// Decode a `C7 /0` (mov r/m32, imm32) instruction with a MEMORY operand → { len, immOff } | null.
function movImm32(buf, p) {
  if (buf[p] !== 0xc7) return null;
  const modrm = buf[p + 1], mod = modrm >> 6, rm = modrm & 7;
  if (mod === 3) return null;               // register-direct, not a memory store
  let len = 2;                              // C7 + ModRM
  if (rm === 4) len += 1;                   // SIB byte
  if (mod === 1) len += 1;                  // disp8
  else if (mod === 2) len += 4;             // disp32
  else if (mod === 0 && rm === 5) len += 4; // RIP-relative disp32
  const immOff = len; len += 4;             // imm32
  return { len, immOff };
}

/**
 * Recover the AES key from the game exe. UE emits the 32-byte key as 8 `mov [mem], imm32` instructions,
 * so the key bytes are interleaved with opcode/ModRM/displacement bytes (never contiguous). We reassemble
 * the 8 immediates (tolerating a small interleaved instruction between them) and VALIDATE each candidate
 * by decrypting the pak index — definitive, no entropy heuristics. Fast (~2-3s) and needs no game launch.
 * (Instruction-pattern idea learned from AESDumpster; this is an independent implementation + our validation.)
 * @returns {string|null} the key as "0x…" hex, or null if not found in the exe.
 */
export function findKeyInExe(exe, encIndex, { gap = 8 } = {}) {
  for (let p = 0; p + 8 < exe.length; p++) {
    if (exe[p] !== 0xc7) continue;
    const imms = []; let q = p;
    while (imms.length < 40) {
      let m = movImm32(exe, q);
      if (!m) { let s = 0; while (s < gap && !(m = movImm32(exe, q + 1 + s))) s++; if (!m) break; q += 1 + s; }
      if (q + m.len > exe.length) break;
      imms.push(exe.subarray(q + m.immOff, q + m.immOff + 4));
      q += m.len;
    }
    if (imms.length < 8) continue;
    for (let s = 0; s + 8 <= imms.length; s++) {
      const win = imms.slice(s, s + 8);
      for (const cand of [Buffer.concat(win), Buffer.concat(win.slice().reverse())]) {  // some builds store dwords reversed
        const hex = "0x" + cand.toString("hex").toUpperCase();
        if (verifyKeyFull(hex, encIndex)) return hex;
      }
    }
    p = q - 1;
  }
  return null;
}

/** Confirm a key by decrypting the WHOLE index and checking the mount point + entry count parse sanely. */
export function verifyKeyFull(keyHex, encIndex) {
  try {
    const key = Buffer.from(keyHex.replace(/^0x/i, ""), "hex");
    if (key.length !== 32 || encIndex.length % 16 !== 0) return false;
    const d = crypto.createDecipheriv("aes-256-ecb", key, null);
    d.setAutoPadding(false);
    const idx = Buffer.concat([d.update(encIndex), d.final()]);
    const len = idx.readInt32LE(0);
    if (len < 2 || len > MAX_MOUNT || 4 + len > idx.length) return false;
    if (idx[4 + len - 1] !== 0) return false;               // mount FString null terminator
    let slash = false;
    for (let i = 4; i < 3 + len; i++) { const c = idx[i]; if (c < 0x20 || c > 0x7e) return false; if (c === 0x2f || c === 0x5c) slash = true; }
    if (!slash) return false;
    const numEntries = idx.readInt32LE(4 + len);
    return numEntries >= 0 && numEntries < 5_000_000;
  } catch { return false; }
}
