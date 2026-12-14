// Synthetic Godot fixtures shared by tests (not a test file itself: no ".test." in the name): a minimal v2 .pck, a
// plain Translation resource built with the shipping writer, and an OptimizedTranslation generated as Godot does.
import crypto from "node:crypto";
import { serializeResource } from "../src/godot/translation.mjs";

// ---- build a minimal v2 .pck (header + directory + data) for tests ----
// `md5`: each entry's MD5 of its bytes, as Godot's packer writes it (else zeros).
export function buildPck(files, { md5 = false } = {}) {        // files: [{ path, data:Buffer }]
  const enc = files.map((f) => {
    const raw = Buffer.from("res://" + f.path, "utf8");
    const pad = (4 - (raw.length % 4)) % 4;
    const padded = Buffer.concat([raw, Buffer.alloc(pad)]);
    return { padded, data: f.data, entryLen: 4 + padded.length + 8 + 8 + 16 + 4 };
  });
  const HEADER = 96;
  const dirLen = 4 + enc.reduce((n, e) => n + e.entryLen, 0);
  const fileBase = HEADER + dirLen;
  const header = Buffer.alloc(HEADER);
  header.writeUInt32LE(0x43504447, 0); header.writeUInt32LE(2, 4);   // GDPC, version 2
  header.writeUInt32LE(4, 8); header.writeUInt32LE(3, 12); header.writeUInt32LE(0, 16);
  header.writeUInt32LE(0, 20); header.writeBigUInt64LE(BigInt(fileBase), 24);
  const dir = [Buffer.from((() => { const b = Buffer.alloc(4); b.writeUInt32LE(files.length, 0); return b; })())];
  let rel = 0;
  const datas = [];
  for (const e of enc) {
    const len = Buffer.alloc(4); len.writeUInt32LE(e.padded.length, 0);
    const off = Buffer.alloc(8); off.writeBigUInt64LE(BigInt(rel), 0);
    const sz = Buffer.alloc(8); sz.writeBigUInt64LE(BigInt(e.data.length), 0);
    dir.push(len, e.padded, off, sz, md5 ? crypto.createHash("md5").update(e.data).digest() : Buffer.alloc(16), Buffer.alloc(4));
    datas.push(e.data); rel += e.data.length;
  }
  return Buffer.concat([header, ...dir, ...datas]);
}

// ---- build an OptimizedTranslation the way Godot's OptimizedTranslation::generate does ----
// Buckets by hash(0, key) % size, each bucket's seed the first d ≥ 1 that hashes its keys apart, the strings stored raw
// (comp == uncomp). The hash is written here again on purpose (not imported): the code under test must find what an
// independent generator wrote. `signed` = how a byte ≥ 0x80 enters the hash (a C char: signed on x86).
export function buildOptimizedTranslation(locale, pairs, { signed = true, size } = {}) {
  const hash = (d, s) => {
    let h = d || 0x1000193;
    for (const b of Buffer.from(s, "utf8")) h = (Math.imul(h, 0x1000193) ^ (signed && b >= 0x80 ? (b | 0xffffff00) >>> 0 : b)) >>> 0;
    return h;
  };
  const prime = (n) => { for (let p = Math.max(n, 2); ; p++) { let ok = true; for (let q = 2; q * q <= p; q++) if (p % q === 0) { ok = false; break; } if (ok) return p; } };
  const n = size || prime(pairs.length + 1);
  const buckets = Array.from({ length: n }, () => []);
  pairs.forEach(([k], i) => buckets[hash(0, k) % n].push(i));
  const ht = new Int32Array(n).fill(-1), bt = [], chunks = [];
  let off = 0;
  for (let s = 0; s < n; s++) {
    const b = buckets[s];
    if (!b.length) continue;
    let d = 1;
    while (new Set(b.map((i) => hash(d, pairs[i][0]))).size < b.length) d++;
    ht[s] = bt.length;
    bt.push(b.length, d);
    for (const i of b) {
      const bytes = Buffer.from(pairs[i][1], "utf8");
      bt.push(hash(d, pairs[i][0]) | 0, off, bytes.length, bytes.length);
      chunks.push(bytes); off += bytes.length;
    }
  }
  const props = [
    { nameIdx: 0, name: "hash_table", val: { t: 32, v: ht } },
    { nameIdx: 1, name: "bucket_table", val: { t: 32, v: Int32Array.from(bt) } },
    { nameIdx: 2, name: "strings", val: { t: 31, v: Buffer.concat(chunks, off) } },
  ];
  if (locale) props.push({ nameIdx: 3, name: "locale", val: { t: 5, v: locale } });   // Until Then's en file has none
  return serializeResource({
    verMajor: 4, verMinor: 1, verFormat: 5, flags: 3, type: "OptimizedTranslation",
    stringTable: ["hash_table", "bucket_table", "strings", "locale"], intRes: [{ path: "local://1", off: 0 }],
    resType: "OptimizedTranslation", props,
  });
}

// ---- build a plain Translation resource (messages dict) with the shipping writer ----
export function buildPlainTranslation(locale, pairs) {         // pairs: [[key, value], …]
  return serializeResource({
    verMajor: 4, verMinor: 3, verFormat: 5, flags: 3, type: "Translation",
    stringTable: ["messages", "locale"], intRes: [{ path: "local://1", off: 0 }], resType: "Translation",
    props: [
      { nameIdx: 0, name: "messages", val: { t: 26, v: pairs.map(([k, v]) => [{ t: 44, v: k }, { t: 44, v: v }]) } },
      { nameIdx: 1, name: "locale", val: { t: 5, v: locale } },
    ],
  });
}
