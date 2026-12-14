// AES-256 key-schedule expansion (zero-dep). Expands a 32-byte key into the 240-byte schedule via the
// fixed recurrence, matching what AES leaves in memory. Only a test uses it now (the FIPS-197 check in
// test/keyvalidate.test.mjs); key validation decrypts the pak index (keyvalidate.mjs). The old expanded-schedule
// EXE scan was superseded by the C7-instruction scan in keyvalidate.findKeyInExe, so only the primitive remains here.

function buildSbox() {
  const sbox = new Uint8Array(256);
  const exp = new Uint8Array(256), log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) { exp[i] = x; log[x] = i; x ^= (x << 1) ^ ((x & 0x80) ? 0x11b : 0); x &= 0xff; }
  const inv = (a) => (a === 0 ? 0 : exp[(255 - log[a]) % 255]);
  for (let i = 0; i < 256; i++) {
    let s = inv(i), y = s;
    for (let c = 0; c < 4; c++) { y = ((y << 1) | (y >> 7)) & 0xff; s ^= y; }
    sbox[i] = s ^ 0x63;
  }
  return sbox;
}
const S = buildSbox();
const RCON = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36, 0x6c, 0xd8, 0xab, 0x4d];

// Expand a 32-byte key → 240-byte schedule (byte-exact, matches what AES leaves in memory).
export function expand256(key) {
  const w = Buffer.alloc(240);
  key.copy(w, 0, 0, 32);
  for (let i = 8; i < 60; i++) {
    const p = (i - 1) * 4;
    let t0 = w[p], t1 = w[p + 1], t2 = w[p + 2], t3 = w[p + 3];
    if (i % 8 === 0) { const r = t0; t0 = S[t1] ^ RCON[i / 8]; t1 = S[t2]; t2 = S[t3]; t3 = S[r]; }
    else if (i % 8 === 4) { t0 = S[t0]; t1 = S[t1]; t2 = S[t2]; t3 = S[t3]; }
    const q = (i - 8) * 4, o = i * 4;
    w[o] = w[q] ^ t0; w[o + 1] = w[q + 1] ^ t1; w[o + 2] = w[q + 2] ^ t2; w[o + 3] = w[q + 3] ^ t3;
  }
  return w;
}

