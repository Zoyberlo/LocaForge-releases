// Unreal `.locres` reader/writer (zero-dep). `.locres` holds a game's localized text as
// namespace → key → string, deduplicated in newer versions. This is the standardized core of Unreal
// localization: extract text from any `.locres`, edit, and write it back. Format per UE
// TextLocalizationResource.cpp (versions: 1 Compact, 2 Optimized, 3 Optimized_CityHash64_UTF16).
// Version 1 (Compact) has the string array (no refcounts) but no hashes: namespaces and keys are plain strings, then a
// source hash and a string index per key. Measured 2026-12-04 on real files — most UE games ship some (engine and plugin
// targets: OnlineSubsystem*, …), Persona 3 Reload its own (empty) Game.locres.
// Version 0 (Legacy) has no magic and no string array: a namespace count; per namespace its name and a key count; per
// key its name, a source hash and the string itself. Every non-empty string is UTF-16, even plain English, and "" has
// length 0 — measured on all 17 of Styx: Shards of Darkness' files (2026-12-04, DEF-07), and written back the same way.
// Version 4 is not UE's own: Stellar Blade (2025) writes v3 plus one int32 per key after its string index. Its value
// belongs to the key, not to the text: 16 900 of the game's 16 904 keys carry the same one in all 23 cultures, almost
// every key a different one (up to 29 321); the other 4 have 0 in Korean only. We keep it verbatim
// (`extra`), so a translation changes only the text (measured 2026-12-04: DEF-03, docs/HISTORY.md).
//
// We PRESERVE the stored namespace/key/source hashes on read and reuse them on write (their computation
// differs by version but the stored value is a uint32), so we never need to reimplement UE's hashing —
// we only rebuild string offsets. Cyrillic is written as UTF-16 (as UE does for non-ANSI text).

// UE FTextLocalizationResourceVersion::LocResMagic = FGuid(0x7574140E,0xFC034A67,0x9D90154A,0x1B7F37C3)
const MAGIC = Buffer.from([0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b]);

// Some games keep every string of the array obfuscated and decode it at run time (CODE VEIN II, 2026): each UTF-16 code
// unit's low byte XOR a byte of a periodic table, picked by the string's length + the position — T[(length + i) % P].
// A character the XOR would turn into 0 (the end of a string) is stored as 0xF000 instead: CODE VEIN II's every "a" at
// one residue, every "i" at another — 3 530 of its 22 908 strings; read as a plain XOR they showed U+F061 ("Dist?nce").
// The table is in the game's code, not in the file; it is recovered from the strings themselves (the commonest English
// characters vote per residue) and accepted only when the strings then read as text. Values are decoded on parse and
// encoded again on serialize, so the game reads our translation the way it reads its own text.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const OBF_PERIODS = [64, 128, 256, 32];
const ZERO = 0xf000;                                              // how the game stores a unit that XORs to 0
// How English a byte is: letter frequencies (space the most), capitals less, digits and punctuation a little, control
// characters strongly against. Weighted, so a key one bit off (e ↔ d, t ↔ u) loses to the right one.
const WEIGHT = (() => {
  const w = new Float64Array(256).fill(0);
  const freq = { " ": 18, e: 10, t: 7.5, a: 6.5, o: 6, i: 5.7, n: 5.7, s: 5.3, r: 5, h: 5, l: 3.3, d: 3.3, u: 2.3, c: 2.2, m: 2,
    f: 1.8, w: 1.7, g: 1.6, y: 1.6, p: 1.5, b: 1.2, v: 0.8, k: 0.7, x: 0.15, j: 0.1, q: 0.1, z: 0.07 };
  for (const [ch, f] of Object.entries(freq)) { w[ch.charCodeAt(0)] = f; if (ch !== " ") w[ch.toUpperCase().charCodeAt(0)] = f / 4; }
  for (let c = 0x30; c <= 0x39; c++) w[c] = 0.5;
  for (const ch of ".,'!?-:;()\"/%{}<>=_[]\n") w[ch.charCodeAt(0)] = 0.5;
  for (let c = 0; c < 256; c++) if (CONTROL.test(String.fromCharCode(c)) && c !== 0x0a) w[c] = -20;
  return w;
})();
/** XOR a string with the table by its length and position — the same call encodes and decodes (a unit that XORs to 0
 *  is written as 0xF000, and 0xF000 reads back as the table's byte). */
export function xorByLength(s, table) {
  const P = table.length, L = s.length;
  let out = "";
  for (let i = 0; i < L; i++) {
    const c = s.charCodeAt(i), k = table[(L + i) % P];
    out += String.fromCharCode(c === ZERO ? k : (c ^ k) || ZERO);
  }
  return out;
}
/** The obfuscation of a string array → { kind: "xor-length", table } or null (plain text, or a scheme we don't know). */
export function findObfuscation(strings) {
  const live = strings.filter(Boolean);
  if (live.length < 50 || live.filter((s) => CONTROL.test(s)).length / live.length < 0.3) return null;   // plain text
  for (const P of OBF_PERIODS) {
    const hist = Array.from({ length: P }, () => new Float64Array(256));     // the stored low bytes per residue
    for (const s of live) for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x100) hist[(s.length + i) % P][c]++;                          // a wider unit is no English letter
    }
    const table = hist.map((h) => {
      let best = -Infinity, bk = 0;
      for (let k = 0; k < 256; k++) { let sc = 0; for (let c = 0; c < 256; c++) if (h[c]) sc += h[c] * WEIGHT[c ^ k]; if (sc > best) { best = sc; bk = k; } }
      return bk;
    });
    if (live.filter((s) => !CONTROL.test(xorByLength(s, table))).length / live.length >= 0.995) return { kind: "xor-length", table };
  }
  return null;
}

class Reader {
  constructor(buf) { this.b = buf; this.p = 0; }
  u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  i64() { const v = Number(this.b.readBigInt64LE(this.p)); this.p += 8; return v; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str() {
    const len = this.i32();
    if (len === 0) return "";
    // ANSI + null: UE widens each byte to a TCHAR (Latin-1); read as UTF-8, a tool-written é became U+FFFD and was written
    // back so (inventory 23). UE itself writes non-ASCII text as UTF-16.
    if (len > 0) { const s = this.b.toString("latin1", this.p, this.p + len - 1); this.p += len; return s; }
    const units = -len; const s = this.b.toString("utf16le", this.p, this.p + (units - 1) * 2); this.p += units * 2; return s;  // UTF-16 + null
  }
}

class Writer {
  constructor({ utf16 = false } = {}) { this.parts = []; this.len = 0; this.utf16 = utf16; }   // utf16: Legacy's strings
  raw(buf) { this.parts.push(buf); this.len += buf.length; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); this.raw(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); this.raw(b); }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v), 0); this.raw(b); }
  str(s) {
    s = s || "";
    if (this.utf16 && !s) { this.i32(0); return; }       // Legacy: "" has length 0
    if (!this.utf16 && /^[\x00-\x7F]*$/.test(s)) {      // pure ASCII → ANSI FString
      const body = Buffer.from(s, "latin1");
      this.i32(body.length + 1); this.raw(body); this.raw(Buffer.from([0]));
    } else {                                              // has non-ASCII (e.g. Cyrillic) → UTF-16 FString
      const body = Buffer.from(s, "utf16le");
      this.i32(-((s.length) + 1)); this.raw(body); this.raw(Buffer.from([0, 0]));
    }
  }
  buffer() { return Buffer.concat(this.parts, this.len); }
}

/** Parse a `.locres` buffer → { version, namespaces:[{hash,name,keys:[{hash,name,srcHash,value,extra?}]}], obfuscation? }
 *  (`hash` = 4 raw bytes from version 2 on, null in version 1; version 0 throws)
 *  (`obfuscation` = the game's string scheme, the values already decoded — serializeLocres encodes them again). */
export function parseLocres(buf) {
  const r = new Reader(buf);
  let obfuscation = null;
  // Legacy (version 0) has no magic: its table starts at byte 0, and each key holds its string inline.
  const legacy = !(buf.length >= 17 && buf.subarray(0, 16).equals(MAGIC));
  const version = legacy ? 0 : buf[16];
  r.p = legacy ? 0 : 17;
  const hashed = version >= 2;                      // Optimized and later: a uint32 hash before each namespace / key name
  // Every version from 1 (Compact) keeps its strings in one deduplicated array at the end; from v2 on each has a
  // refcount (ENDER LILIES' v2 files read to the end only so — DEF-05, 2026-12-04).
  const arrOffset = legacy ? buf.length : r.i64();
  let stringArray = [];
  // INDEX_NONE (-1) = no string array; one past the end, or cut off, is a damaged file — said so, not a RangeError
  if (!legacy && arrOffset >= 0) {
    const save = r.p;
    try {
      r.p = Number(arrOffset);
      const count = r.u32();
      for (let i = 0; i < count; i++) { const s = r.str(); if (version >= 2) r.i32(); stringArray.push(s); }  // v2+: + refcount
    } catch (e) { throw new Error(`unreadable .locres: its string table is cut off or misplaced (${e.message})`); }
    r.p = save;
    obfuscation = findObfuscation(stringArray);
    if (obfuscation) stringArray = stringArray.map((s) => xorByLength(s, obfuscation.table));
  }
  // Hashes are uint32 (namespace/key), kept as raw bytes and written back verbatim (we never recompute
  // UE's hashes). The namespace table has 1 or 2 leading uint32 count fields depending on the build —
  // parse position-driven (read namespaces until we reach the string-array offset) and detect `leading`.
  const end = arrOffset >= 0 ? arrOffset : buf.length;   // INDEX_NONE: no string table, the namespaces run to the end
  const readNamespaces = () => {
    const namespaces = [];
    while (r.p < end) {
      const nsHash = hashed ? Buffer.from(r.bytes(4)) : null; const nsName = r.str();
      const keys = []; const keyCount = r.u32();
      if (keyCount > 500000) throw new Error("bad keyCount");
      for (let k = 0; k < keyCount; k++) {
        const keyHash = hashed ? Buffer.from(r.bytes(4)) : null; const keyName = r.str(); const srcHash = r.u32();
        const value = legacy ? r.str() : stringArray[r.i32()];
        const key = { hash: keyHash, name: keyName, srcHash, value };
        if (version >= 4) key.extra = r.i32();                 // v4: the key's own int32, written back verbatim
        keys.push(key);
      }
      namespaces.push({ hash: nsHash, name: nsName, keys });
    }
    if (r.p !== end) throw new Error("namespace table overran");
    return namespaces;
  };
  let leading, namespaces = null; const tableStart = r.p;
  for (leading = 1; leading <= 2; leading++) {
    r.p = tableStart + leading * 4;                 // skip 1 or 2 leading count u32s
    try { namespaces = readNamespaces(); break; } catch { namespaces = null; }
  }
  if (!namespaces) throw new Error("could not parse .locres namespace table");
  const leadingBytes = Buffer.from(buf.subarray(tableStart, tableStart + leading * 4));  // preserved verbatim
  return { version, leadingBytes, namespaces, ...(obfuscation ? { obfuscation } : {}) };
}

/** Flatten to editor rows: [{ key: "namespace::key", source }]. Namespace "" is the global namespace. */
export function toEntries(parsed) {
  const out = [];
  for (const ns of parsed.namespaces) for (const k of ns.keys) out.push({ key: ns.name + "::" + k.name, source: k.value });
  return out;
}

/** Apply a { "namespace::key": translated } map back into the parsed tree (missing keys keep source). */
export function applyTranslations(parsed, map) {
  for (const ns of parsed.namespaces) for (const k of ns.keys) {
    const t = map[ns.name + "::" + k.name];
    if (typeof t === "string" && t.length) k.value = t;
  }
  return parsed;
}

/** Serialize back to `.locres` (same version, 1+), preserving hashes; rebuilds the dedup string array. */
export function serializeLocres(parsed) {
  const version = parsed.version;
  if (!(version >= 0)) throw new Error("a .locres needs its version");
  const legacy = version === 0, hashed = version >= 2;
  const w = new Writer({ utf16: legacy });
  if (legacy) return serializeLegacy(parsed, w);
  w.raw(MAGIC); w.raw(Buffer.from([version]));

  // The string-array offset comes first, but is known only after the tables: a placeholder, patched at the end.
  const offsetPatchAt = w.len; w.i64(0);

  // deduplicate strings, in the order of their first key
  const index = new Map(), order = [], refs = [];
  for (const ns of parsed.namespaces) for (const k of ns.keys) {
    if (!index.has(k.value)) { index.set(k.value, order.length); order.push(k.value); refs.push(0); }
    refs[index.get(k.value)]++;
  }

  if (parsed.leadingBytes) w.raw(parsed.leadingBytes);            // preserved count field(s), verbatim
  else w.u32(parsed.namespaces.length);
  for (const ns of parsed.namespaces) {
    if (hashed) w.raw(ns.hash);                                    // hash bytes (4) verbatim
    w.str(ns.name); w.u32(ns.keys.length);
    for (const k of ns.keys) {
      if (hashed) w.raw(k.hash);
      w.str(k.name); w.u32(k.srcHash >>> 0);
      w.i32(index.get(k.value));
      if (version >= 4) w.i32(k.extra ?? 0);
    }
  }

  const arrayOffset = w.len;
  w.u32(order.length);
  const enc = parsed.obfuscation ? (s) => xorByLength(s, parsed.obfuscation.table) : (s) => s;   // the game's scheme again
  for (let i = 0; i < order.length; i++) { w.str(enc(order[i])); if (version >= 2) w.i32(refs[i]); }
  const buf = w.buffer();
  buf.writeBigInt64LE(BigInt(arrayOffset), offsetPatchAt);       // patch the placeholder offset
  return buf;
}

/** Version 0 (Legacy): no magic, no string array — each key's string inline, every string as UTF-16 (`Writer`'s mode). */
function serializeLegacy(parsed, w) {
  if (parsed.leadingBytes) w.raw(parsed.leadingBytes); else w.u32(parsed.namespaces.length);
  for (const ns of parsed.namespaces) {
    w.str(ns.name); w.u32(ns.keys.length);
    for (const k of ns.keys) { w.str(k.name); w.u32(k.srcHash >>> 0); w.str(k.value); }
  }
  return w.buffer();
}
