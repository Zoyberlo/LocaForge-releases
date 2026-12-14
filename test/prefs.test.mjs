import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { snappyDecompress, parseLog, parseTable, readLocalStorage } from "../src/server/leveldb.mjs";
import { readPrefs, writePrefs, importFromProfiles, TAURI_IDENTIFIER } from "../src/server/prefs.mjs";
import { ROOT } from "../src/server/util.mjs";

// ---- tiny writers for synthetic Chromium LevelDB files (the reader must parse what Chromium writes) ----
const varint = (n) => { const out = []; do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
const lsKey = (origin, key) => Buffer.concat([Buffer.from("_" + origin + "\0", "latin1"), Buffer.from([1]), Buffer.from(key, "latin1")]);
const lsVal = (s) => Buffer.concat([Buffer.from([1]), Buffer.from(s, "latin1")]);            // Latin-1 string
const lsValU16 = (s) => Buffer.concat([Buffer.from([0]), Buffer.from(s, "utf16le")]);        // UTF-16LE string

function writeBatch(seq, ops) {
  const head = Buffer.alloc(12); head.writeBigUInt64LE(BigInt(seq), 0); head.writeUInt32LE(ops.length, 8);
  const parts = [head];
  for (const op of ops) {
    parts.push(Buffer.from([op.value ? 1 : 0]), varint(op.key.length), op.key);
    if (op.value) parts.push(varint(op.value.length), op.value);
  }
  return Buffer.concat(parts);
}
function logRecord(type, data) { const h = Buffer.alloc(7); h.writeUInt16LE(data.length, 4); h[6] = type; return Buffer.concat([h, data]); }

function snappyLiteral(buf) {                                   // a valid literal-only Snappy stream
  const parts = [varint(buf.length)];
  for (let p = 0; p < buf.length;) {
    const n = Math.min(256, buf.length - p);
    parts.push(n <= 60 ? Buffer.from([(n - 1) << 2]) : Buffer.from([60 << 2, n - 1]), buf.subarray(p, p + n));
    p += n;
  }
  return Buffer.concat(parts);
}
function block(entries) {                                      // no prefix sharing, one restart point
  const parts = entries.flatMap((e) => [varint(0), varint(e.key.length), varint(e.value.length), e.key, e.value]);
  const r = Buffer.alloc(8); r.writeUInt32LE(0, 0); r.writeUInt32LE(1, 4);
  return Buffer.concat([...parts, r]);
}
function internalKey(userKey, seq, type = 1) { const t = Buffer.alloc(8); t.writeBigUInt64LE((BigInt(seq) << 8n) | BigInt(type)); return Buffer.concat([userKey, t]); }
function sstable(entries, { snappy = false } = {}) {
  const enc = (b) => (snappy ? snappyLiteral(b) : b);
  const trailer = () => Buffer.from([snappy ? 1 : 0, 0, 0, 0, 0]);
  const data = enc(block(entries));
  const index = enc(block([{ key: entries[entries.length - 1].key, value: Buffer.concat([varint(0), varint(data.length)]) }]));
  const footer = Buffer.alloc(48);
  Buffer.concat([varint(0), varint(0), varint(data.length + 5), varint(index.length)]).copy(footer, 0);
  footer.writeBigUInt64LE(0xdb4775248b80fb57n, 40);
  return Buffer.concat([data, trailer(), index, trailer(), footer]);
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-prefs-"));

test("snappy: literals, overlapping 1-byte-offset copies and 2-byte-offset copies", () => {
  assert.equal(snappyDecompress(Buffer.from([12, 0x08, 0x61, 0x62, 0x63, 0x15, 0x03])).toString(), "abcabcabcabc");
  assert.equal(snappyDecompress(Buffer.from([6, 0x08, 0x78, 0x79, 0x7a, 0x0a, 0x03, 0x00])).toString(), "xyzxyz");
  const long = Buffer.from("x".repeat(200) + "ї");
  assert.deepEqual(snappyDecompress(snappyLiteral(long)), long);
});

test("parseLog: write batches, deletions and a record split across fragments", () => {
  const b1 = writeBatch(5, [{ key: lsKey("http://127.0.0.1:8731", "lang"), value: lsVal("uk") }]);
  const b2 = writeBatch(6, [{ key: lsKey("http://127.0.0.1:8731", "lf.theme"), value: lsValU16("світла") }, { key: lsKey("http://127.0.0.1:8731", "lang"), value: null }]);
  const log = Buffer.concat([logRecord(1, b1), logRecord(2, b2.subarray(0, 10)), logRecord(4, b2.subarray(10))]);
  const ops = parseLog(log);
  assert.equal(ops.length, 3);
  assert.equal(ops[0].seq, 5);
  assert.equal(ops[2].value, null);                               // the deletion
  assert.equal(ops[2].seq, 7);                                    // second op of the batch starting at seq 6
});

test("parseTable: uncompressed and Snappy tables, internal-key trailers", () => {
  for (const snappy of [false, true]) {
    const t = sstable([
      { key: internalKey(lsKey("http://127.0.0.1:8731", "lang"), 3), value: lsVal("uk") },
      { key: internalKey(lsKey("http://127.0.0.1:8731", "lf.favorites"), 4), value: lsVal("[\"268910\"]") },
    ], { snappy });
    const rows = parseTable(t);
    assert.equal(rows.length, 2, "snappy=" + snappy);
    assert.equal(rows[1].seq, 4);
    assert.equal(rows[1].userKey.toString("latin1").endsWith("lf.favorites"), true);
  }
});

test("readLocalStorage: newest write wins across table + log; deleted keys disappear", () => {
  const dir = tmpDir();
  const o = "http://127.0.0.1:8731";
  fs.writeFileSync(path.join(dir, "000005.ldb"), sstable([
    { key: internalKey(lsKey(o, "lang"), 2), value: lsVal("en") },
    { key: internalKey(lsKey(o, "lf.trEngine"), 3), value: lsVal("ollama:qwen2.5:14b") },
  ], { snappy: true }));
  fs.writeFileSync(path.join(dir, "000007.log"), Buffer.concat([
    logRecord(1, writeBatch(10, [{ key: lsKey(o, "lang"), value: lsVal("uk") }])),
    logRecord(1, writeBatch(11, [{ key: lsKey(o, "lf.trEngine"), value: null }])),
  ]));
  fs.writeFileSync(path.join(dir, "LOG"), "leveldb's text log — must be ignored");
  const { entries } = readLocalStorage(dir);
  assert.deepEqual(entries.map((e) => [e.origin, e.key, e.value]), [[o, "lang", "uk"]]);
  assert.deepEqual(readLocalStorage(path.join(dir, "missing")).entries, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("writePrefs merges, null removes, bad keys/values are rejected; readPrefs is soft", () => {
  const file = path.join(tmpDir(), "prefs.json");
  assert.deepEqual(readPrefs(file), { exists: false, prefs: {} });
  writePrefs({ lang: "uk", "lf.favorites": "[\"1\"]" }, file);
  assert.deepEqual(writePrefs({ "lf.favorites": null, "lf.theme": "light" }, file), { lang: "uk", "lf.theme": "light" });
  assert.throws(() => writePrefs({ "../evil": "x" }, file), /invalid key/);
  assert.throws(() => writePrefs({ lang: 5 }, file), /must be a string/);
  assert.throws(() => writePrefs(null, file), /expected an object/);
  fs.writeFileSync(file, "{ broken");
  assert.equal(readPrefs(file).exists, false);
});

test("importFromProfiles: the origin with real choices wins, gaps are filled, foreign origins ignored", () => {
  const a = tmpDir(), b = tmpDir();
  fs.writeFileSync(path.join(a, "000003.log"), logRecord(1, writeBatch(1, [         // old port, customized
    { key: lsKey("http://127.0.0.1:8731", "lang"), value: lsVal("uk") },
    { key: lsKey("http://127.0.0.1:8731", "lf.favorites"), value: lsVal("[\"268910\"]") },
    { key: lsKey("devtools://devtools", "lang"), value: lsVal("de") },
  ])));
  fs.writeFileSync(path.join(b, "000003.log"), logRecord(1, writeBatch(1, [         // new port, only defaults
    { key: lsKey("http://127.0.0.1:18731", "lang"), value: lsVal("en") },
    { key: lsKey("http://127.0.0.1:18731", "lf.theme"), value: lsVal("dark") },
    { key: lsKey("https://example.com", "lf.theme"), value: lsVal("light") },
  ])));
  const r = importFromProfiles([a, b]);
  assert.equal(r.from, "http://127.0.0.1:8731");
  assert.deepEqual(r.prefs, { lang: "uk", "lf.favorites": "[\"268910\"]", "lf.theme": "dark" });
  assert.equal(importFromProfiles([path.join(a, "nope")]), null);
  fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true });
});

test("TAURI_IDENTIFIER matches gui/src-tauri/tauri.conf.json (the native window's profile folder)", () => {
  const conf = JSON.parse(fs.readFileSync(path.join(ROOT, "gui", "src-tauri", "tauri.conf.json"), "utf8"));
  assert.equal(TAURI_IDENTIFIER, conf.identifier);
});
