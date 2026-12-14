import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocres, serializeLocres, toEntries, applyTranslations, findObfuscation, xorByLength } from "../src/unreal/locres.mjs";

function sample() {
  return {
    version: 3,
    namespaces: [
      { hash: Buffer.from([1, 2, 3, 4]), name: "NS_A", keys: [
        { hash: Buffer.from([5, 6, 7, 8]), name: "Key1", srcHash: 0x1111, value: "Hello world" },
        { hash: Buffer.from([9, 10, 11, 12]), name: "Key2", srcHash: 0x2222, value: "Привіт світ" },  // Cyrillic → UTF-16
      ] },
      { hash: Buffer.from([13, 14, 15, 16]), name: "", keys: [
        { hash: Buffer.from([17, 18, 19, 20]), name: "Key3", srcHash: 0x3333, value: "Hello world" },  // dup → deduped
      ] },
    ],
  };
}

test("locres serialize → parse preserves entries", () => {
  const buf = serializeLocres(sample());
  const parsed = parseLocres(buf);
  assert.equal(parsed.version, 3);
  assert.deepEqual(toEntries(parsed), toEntries(sample()));
});

test("locres round-trip is byte-identical", () => {
  const buf1 = serializeLocres(sample());
  const buf2 = serializeLocres(parseLocres(buf1));
  assert.ok(buf1.equals(buf2), "re-serialized bytes differ");
});

test("applyTranslations updates only matched keys (Cyrillic UTF-16)", () => {
  const parsed = parseLocres(serializeLocres(sample()));
  applyTranslations(parsed, { "NS_A::Key1": "Привіт" });
  const e = Object.fromEntries(toEntries(parsed).map((x) => [x.key, x.source]));
  assert.equal(e["NS_A::Key1"], "Привіт");        // changed
  assert.equal(e["NS_A::Key2"], "Привіт світ");   // untouched
});

// CODE VEIN II (2026) keeps every string obfuscated: each code unit's low byte XOR T[(length + i) % 64], T in the game's
// code. The table is recovered from the strings themselves; values come out decoded and go back encoded.
test("obfuscated strings (XOR by the string's length): found, decoded, encoded back byte for byte", () => {
  const T = Array.from({ length: 64 }, (_, i) => (i * 73 + 41) & 0xff);
  const words = "the photo mode camera frame azure ashen earth red dark granite open quick item menu zoom angle of view partner expression rotation sensitivity exit reset raise blur feature".split(" ");
  const keys = Array.from({ length: 400 }, (_, i) => {
    const n = words.length, few = [words[i % n], words[(i * 7 + 3) % n], i % 3 ? words[(i * 13 + 5) % n] : "now", String(i % 50)];
    const text = (i % 4 ? few : [...few, ...Array.from({ length: 12 }, (_, j) => words[(i * 3 + j * 5) % n])]).join(" ");   // some long: every residue
    return { hash: Buffer.from([i & 255, i >> 8, 0, 1]), name: `K${i}`, srcHash: i, value: text[0].toUpperCase() + text.slice(1) };
  });
  const plain = { version: 3, leadingBytes: Buffer.from([1, 0, 0, 0]), namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "ST_Game", keys }] };
  const game = serializeLocres({ ...plain, obfuscation: { kind: "xor-length", table: T } });   // as the game ships it
  assert.ok(!game.equals(serializeLocres(plain)), "the strings are stored obfuscated");
  // a letter equal to its table byte XORs to 0 — the game stores 0xF000 there, never a NUL inside a string
  const stored = [];                                                // the string array as stored (v3: + a refcount each)
  for (let p = Number(game.readBigInt64LE(17)), n = game.readUInt32LE(p), i = (p += 4, 0); i < n; i++) {
    const len = game.readInt32LE(p); p += 4;
    if (len < 0) { stored.push(game.toString("utf16le", p, p + (-len - 1) * 2)); p += -len * 2; }
    else { stored.push(game.toString("latin1", p, p + Math.max(0, len - 1))); p += len; }
    p += 4;
  }
  assert.ok(stored.some((s) => s.includes(String.fromCharCode(0xf000))), "the test has such letters");
  assert.ok(!stored.some((s) => s.includes(String.fromCharCode(0))), "no NUL inside a stored string");
  const parsed = parseLocres(game);
  assert.deepEqual(parsed.obfuscation?.table, T, "the table is recovered from the strings themselves");
  assert.deepEqual(toEntries(parsed), toEntries(plain), "decoded");
  assert.ok(serializeLocres(parsed).equals(game), "encoded back byte for byte");
  applyTranslations(parsed, { "ST_Game::K5": "Вийти з фоторежиму?" });
  assert.equal(toEntries(parseLocres(serializeLocres(parsed))).find((e) => e.key === "ST_Game::K5").source, "Вийти з фоторежиму?");
  assert.equal(xorByLength(xorByLength("Azure", T), T), "Azure");
  const k = T[(5 + 2) % 64], five = "ab" + String.fromCharCode(k) + "cd";            // the middle unit XORs to 0
  assert.equal(xorByLength(five, T).charCodeAt(2), 0xf000);
  assert.equal(xorByLength(xorByLength(five, T), T), five);
  // plain text is never taken for an obfuscated one
  assert.equal(findObfuscation(keys.map((k) => k.value)), null);
  assert.equal(parseLocres(serializeLocres(plain)).obfuscation, undefined);
});

// Stellar Blade (2025) writes version 4: v3 plus one int32 per key after its string index, the same for a key in every
// culture. It is kept verbatim, so a translation changes only the text (DEF-03, docs/HISTORY.md 2026-12-04).
test("locres v4: the extra int32 per key is read, kept through a translation, and written back", () => {
  const v3 = sample();
  const v4 = sample(); v4.version = 4;
  const extras = [29321, 0, -1];
  let i = 0; for (const ns of v4.namespaces) for (const k of ns.keys) k.extra = extras[i++];
  const buf = serializeLocres(v4);
  assert.equal(buf.length, serializeLocres(v3).length + 4 * extras.length);   // one int32 more per key, nothing else
  // the int32 sits right after the key's string index: NS_A's first key, read by hand
  let p = 16 + 1 + 8 + 4;                                                      // magic, version, offset, namespace count
  p += 4 + 4 + 5 + 4;                                                          // ns hash, "NS_A", key count
  p += 4 + 4 + 5 + 4 + 4;                                                      // key hash, "Key1", source hash, index
  assert.equal(buf.readInt32LE(p), 29321);
  const parsed = parseLocres(buf);
  assert.equal(parsed.version, 4);
  assert.deepEqual(parsed.namespaces.flatMap((ns) => ns.keys.map((k) => k.extra)), extras);
  assert.ok(serializeLocres(parsed).equals(buf), "a v4 round-trip is byte-identical");
  applyTranslations(parsed, { "NS_A::Key1": "Привіт", "::Key3": "Світ" });
  const back = parseLocres(serializeLocres(parsed));
  assert.deepEqual(back.namespaces.flatMap((ns) => ns.keys.map((k) => k.extra)), extras);
  assert.equal(toEntries(back).find((e) => e.key === "NS_A::Key1").source, "Привіт");
  // a v3 file has no such field
  assert.equal(parseLocres(serializeLocres(v3)).namespaces[0].keys[0].extra, undefined);
});

// Version 1 (Compact): the string array (no refcounts), but namespaces and keys as plain strings with no hashes. Most UE
// games ship some (engine and plugin targets); measured 2026-12-04 on 442 real files (DEF-04, docs/HISTORY.md).
test("locres v1 (Compact): no hashes, a string index per key; read, translated and written back", () => {
  const v1 = sample(); v1.version = 1;
  for (const ns of v1.namespaces) { ns.hash = null; for (const k of ns.keys) k.hash = null; }
  const buf = serializeLocres(v1);
  // the layout by hand: magic, version, array offset, namespace count, then "NS_A" straight away (no hash)
  assert.equal(buf[16], 1);
  assert.equal(buf.readUInt32LE(25), 2);                               // namespace count
  assert.equal(buf.readInt32LE(29), 5);                                // "NS_A" + NUL
  assert.equal(buf.toString("latin1", 33, 37), "NS_A");
  const arr = Number(buf.readBigInt64LE(17));
  assert.equal(buf.readUInt32LE(arr), 2);                              // "Hello world" once, "Привіт світ"
  const parsed = parseLocres(buf);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.namespaces[0].hash, null);
  assert.deepEqual(toEntries(parsed), toEntries(sample()));
  assert.ok(serializeLocres(parsed).equals(buf), "a v1 round-trip is byte-identical");
  applyTranslations(parsed, { "NS_A::Key1": "Привіт" });
  assert.equal(toEntries(parseLocres(serializeLocres(parsed))).find((e) => e.key === "NS_A::Key1").source, "Привіт");
});

// Version 0 (Legacy): no magic, no string array — each key holds its string inline, and every non-empty string is UTF-16
// ("" has length 0), as all 17 of Styx: Shards of Darkness' files are (DEF-07, docs/HISTORY.md 2026-12-04).
test("locres v0 (Legacy): no magic, strings inline and in UTF-16; read, translated and written back", () => {
  const v0 = sample(); v0.version = 0;
  for (const ns of v0.namespaces) { ns.hash = null; for (const k of ns.keys) k.hash = null; }
  const buf = serializeLocres(v0);
  assert.equal(buf.readUInt32LE(0), 2);                                // namespace count, at byte 0: no magic
  assert.equal(buf.readInt32LE(4), -5);                                // "NS_A" as UTF-16 + NUL
  assert.equal(buf.toString("utf16le", 8, 16), "NS_A");
  const parsed = parseLocres(buf);
  assert.equal(parsed.version, 0);
  assert.deepEqual(toEntries(parsed), toEntries(sample()));
  assert.ok(serializeLocres(parsed).equals(buf), "a v0 round-trip is byte-identical");
  const empty = parseLocres(serializeLocres(v0));                     // the global namespace "" has length 0
  assert.equal(empty.namespaces[1].name, "");
  applyTranslations(parsed, { "::Key3": "Світ" });
  assert.equal(toEntries(parseLocres(serializeLocres(parsed))).find((e) => e.key === "::Key3").source, "Світ");
  assert.throws(() => serializeLocres({ namespaces: [] }), /version/);
});

// Version 2 (Optimized): hashes, and a refcount after every string of the array, as v3 has. ENDER LILIES' two
// non-empty v2 files read to the end only so (DEF-05, docs/HISTORY.md 2026-12-04).
test("locres v2: each string of the array carries its refcount", () => {
  const v2 = sample(); v2.version = 2;
  const buf = serializeLocres(v2);
  let q = Number(buf.readBigInt64LE(17));
  assert.equal(buf.readUInt32LE(q), 2); q += 4;                        // "Hello world" (twice), "Привіт світ"
  assert.equal(buf.readInt32LE(q), 12); q += 4 + 12;                   // "Hello world" + NUL
  assert.equal(buf.readInt32LE(q), 2);                                 // its refcount
  const parsed = parseLocres(buf);
  assert.equal(parsed.version, 2);
  assert.deepEqual(toEntries(parsed), toEntries(sample()));
  assert.ok(serializeLocres(parsed).equals(buf), "a v2 round-trip is byte-identical");
});
