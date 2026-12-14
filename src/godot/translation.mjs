// Godot binary `.translation` resource decode/encode (zero-dep). A `.translation` is a binary-serialized
// Godot resource (RSRC container, format v5) holding either a plain `Translation` (a `messages`
// StringName→StringName dictionary) or an `OptimizedTranslation` (a perfect-hash table: `hash_table` +
// `bucket_table` + smaz-compressed `strings`). We port Godot's own loader/saver + OptimizedTranslation hash so
// what we read/write is exactly what the engine reads/writes (verified byte-for-byte against Godot 4 source:
// core/io/resource_format_binary.cpp, core/string/optimized_translation.{h,cpp}, thirdparty/misc/smaz.c).
//
// Key insight for install: every locale's OptimizedTranslation shares the SAME hash_table + bucket layout +
// per-elem key/func (they're generated from the same key set) — only the `strings` payload differs. So to
// build a Ukrainian file we clone the source-locale file and rewrite ONLY the string payload (stored
// UNCOMPRESSED — Godot loads comp_size==uncomp_size fine, so no smaz *compressor* is needed) + the offsets +
// the `locale` field. The runtime perfect-hash lookup then finds our text with no plaintext keys required.
//
// One line per KEY (2026-12-04): an OptimizedTranslation stores only its keys' hashes, so a line is an element of the
// table — named when ./names.mjs recovers its key's name (a string from the game's files that hashes to it), else known
// by its element id (../translate/keys.mjs). Two keys with the same English stay two lines, and the install writes each
// element its own text (decisions.md → "A compiled Godot translation: a line per key").
import { smazDecompress } from "./smaz.mjs";
import { elementId, parseElementId } from "../translate/keys.mjs";

// Variant type codes (resource_format_binary.cpp) — only the ones a Translation uses.
const V_NIL = 1, V_BOOL = 2, V_INT = 3, V_STRING = 5, V_DICTIONARY = 26,
  V_PACKED_BYTE_ARRAY = 31, V_PACKED_INT32_ARRAY = 32, V_INT64 = 40, V_STRING_NAME = 44;
const FLAG_HAS_SCRIPT_CLASS = 8, FLAG_UIDS = 2, RESERVED_FIELDS = 11;

// ---------- little-endian reader ----------
class R {
  constructor(buf) { this.b = buf; this.p = 0; }
  u16() { const v = this.b.readUInt16LE(this.p); this.p += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  u64() { const v = Number(this.b.readBigUInt64LE(this.p)); this.p += 8; return v; }
  bytes(n) { const s = this.b.subarray(this.p, this.p + n); this.p += n; return s; }
  ustr() {                                          // save_unicode_string: len = utf8len+1 (incl null) + bytes
    const len = this.u32(); if (!len) return "";
    const raw = this.bytes(len); let e = raw.length; while (e > 0 && raw[e - 1] === 0) e--;
    return raw.toString("utf8", 0, e);
  }
  variant() {
    const t = this.u32();
    switch (t) {
      case V_NIL: return { t, v: null };
      case V_BOOL: return { t, v: this.u32() !== 0 };
      case V_INT: return { t, v: this.i32() };
      case V_INT64: return { t, v: this.u64() };
      case V_STRING: case V_STRING_NAME: return { t, v: this.ustr() };
      case V_DICTIONARY: {
        const len = this.u32() & 0x7fffffff; const pairs = [];
        for (let i = 0; i < len; i++) pairs.push([this.variant(), this.variant()]);
        return { t, v: pairs };
      }
      case V_PACKED_BYTE_ARRAY: {
        const len = this.u32(); const b = Buffer.from(this.bytes(len));
        this.p += (4 - (len % 4)) % 4;              // _advance_padding
        return { t, v: b };
      }
      case V_PACKED_INT32_ARRAY: {
        const len = this.u32(); const a = new Int32Array(len);
        for (let i = 0; i < len; i++) a[i] = this.i32();
        return { t, v: a };
      }
      default: throw new Error("godot .translation: unsupported variant type " + t);
    }
  }
}

// ---------- growable writer (mirrors the saver) ----------
class W {
  constructor() { this.c = []; this.len = 0; }
  _p(b) { this.c.push(b); this.len += b.length; }
  u32(v) { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0, 0); this._p(b); }
  i32(v) { const b = Buffer.allocUnsafe(4); b.writeInt32LE(v | 0, 0); this._p(b); }
  u64(v) { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(v), 0); this._p(b); }
  raw(b) { this._p(b); }
  ustr(s) { const u = Buffer.from(s, "utf8"); this.u32(u.length + 1); this._p(u); this._p(Buffer.from([0])); }
  pos() { return this.len; }
  build() { return Buffer.concat(this.c, this.len); }
  variant(val) {
    this.u32(val.t);
    switch (val.t) {
      case V_NIL: break;
      case V_BOOL: this.u32(val.v ? 1 : 0); break;
      case V_INT: this.i32(val.v); break;
      case V_INT64: this.u64(val.v); break;
      case V_STRING: case V_STRING_NAME: this.ustr(val.v); break;
      case V_DICTIONARY: { this.u32(val.v.length); for (const [k, vv] of val.v) { this.variant(k); this.variant(vv); } break; }
      case V_PACKED_BYTE_ARRAY: { this.u32(val.v.length); this.raw(Buffer.from(val.v)); const pad = (4 - (val.v.length % 4)) % 4; if (pad) this.raw(Buffer.alloc(pad)); break; }
      case V_PACKED_INT32_ARRAY: { this.u32(val.v.length); for (let i = 0; i < val.v.length; i++) this.i32(val.v[i]); break; }
      default: throw new Error("godot .translation: cannot write variant type " + val.t);
    }
  }
}

/** Parse an RSRC binary resource into { verMajor, verMinor, verFormat, flags, type, stringTable, intRes, resType, props }.
 *  Returns { compressed:true } for an RSCC (compressed) resource we can't read, or null if not RSRC at all. */
export function parseResource(buf) {
  if (buf.length < 4) return null;
  const magic = buf.toString("latin1", 0, 4);
  if (magic === "RSCC") return { compressed: true };
  if (magic !== "RSRC") return null;
  const r = new R(buf); r.p = 4;
  r.u32(); r.u32();                                  // big_endian, use_real64
  const verMajor = r.u32(), verMinor = r.u32(), verFormat = r.u32();
  const type = r.ustr();
  r.u64();                                           // importmd offset
  const flags = r.u32();
  r.u64();                                           // uid (always present)
  if (flags & FLAG_HAS_SCRIPT_CLASS) r.ustr();
  for (let i = 0; i < RESERVED_FIELDS; i++) r.u32();
  const nStr = r.u32(); const stringTable = [];
  for (let i = 0; i < nStr; i++) stringTable.push(r.ustr());
  const nExt = r.u32();
  for (let i = 0; i < nExt; i++) { r.ustr(); r.ustr(); if (flags & FLAG_UIDS) r.u64(); }
  const nInt = r.u32(); const intRes = [];
  for (let i = 0; i < nInt; i++) { const path = r.ustr(); const off = r.u64(); intRes.push({ path, off }); }
  const main = intRes[intRes.length - 1];
  r.p = main.off;
  const resType = r.ustr();
  const pc = r.u32();
  const props = [];
  for (let i = 0; i < pc; i++) {
    const id = r.u32();
    const nameIdx = id & 0x7fffffff;                 // saver stores a bare string-table index
    props.push({ nameIdx, name: stringTable[nameIdx], val: r.variant() });
  }
  return { verMajor, verMinor, verFormat, flags, type, stringTable, intRes, resType, props };
}

/** Serialize a parsed resource back to a buffer (re-serializes everything, backpatching the resource offset). */
export function serializeResource(p) {
  const w = new W();
  w.raw(Buffer.from("RSRC", "latin1"));
  w.u32(0); w.u32(0);                                // big_endian, use_real64
  w.u32(p.verMajor); w.u32(p.verMinor); w.u32(p.verFormat);
  w.ustr(p.type);
  w.u64(0);                                          // importmd offset
  w.u32(p.flags & ~FLAG_HAS_SCRIPT_CLASS);           // we never emit a script class
  w.u64(0);                                          // uid
  for (let i = 0; i < RESERVED_FIELDS; i++) w.u32(0);
  w.u32(p.stringTable.length); for (const s of p.stringTable) w.ustr(s);
  w.u32(0);                                          // ext resources
  w.u32(1);                                          // one internal resource
  w.ustr((p.intRes[p.intRes.length - 1] || {}).path || "local://res");
  const offField = w.pos(); w.u64(0);                // offset placeholder
  const bodyPos = w.pos();
  w.ustr(p.resType);
  w.u32(p.props.length);
  for (const pr of p.props) { w.u32(pr.nameIdx); w.variant(pr.val); }
  const buf = w.build();
  buf.writeBigUInt64LE(BigInt(bodyPos), offField);
  return buf;
}

const propVal = (props, name) => { const p = props.find((x) => x.name === name); return p ? p.val.v : undefined; };
const cleanText = (s) => (s === "\0" ? "" : s.replace(/\0+$/, ""));   // a C string's NUL ends the text

/** Godot's `OptimizedTranslation::hash` (core/string/optimized_translation.h): `d = d * 0x1000193 ^ c` over the key's
 *  UTF-8 bytes, starting from 0x1000193 when `d` is 0. Godot reads each byte as a C `char`, which is signed on x86 (the
 *  PC builds): a byte ≥ 0x80 enters sign-extended (0xFFFFFFxx). `signed = false` is the unsigned-char reading (ARM
 *  Linux / Android builds) — `keyFinder` tries a non-ASCII key both ways. */
export function godotHash(d, bytes, signed = true) {
  let h = (d >>> 0) || 0x1000193;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h = (Math.imul(h, 0x1000193) ^ (signed && b >= 0x80 ? (b | 0xffffff00) >>> 0 : b)) >>> 0;
  }
  return h;
}

/** An OptimizedTranslation's elements in table order → [{ id, slot, base, text }]. `slot` = the bucket's index in
 *  `hash_table`, `base` = the element's index in `bucket_table` (its hash, then offset, compressed and uncompressed
 *  size), `id` = the element id (../translate/keys.mjs) — the line's key when its name is not recovered. */
function optimizedElements(props) {
  const hashTable = propVal(props, "hash_table");
  const bt = propVal(props, "bucket_table");
  const strings = propVal(props, "strings");
  const out = [];
  for (let slot = 0; slot < hashTable.length; slot++) {
    const p = hashTable[slot] >>> 0;
    if (p === 0xffffffff) continue;
    const size = bt[p] >>> 0;
    for (let j = 0; j < size; j++) {
      const base = p + 2 + j * 4;
      const hash = bt[base] >>> 0, off = bt[base + 1] >>> 0, comp = bt[base + 2] >>> 0, uncomp = bt[base + 3] >>> 0;
      let text;
      if (comp === uncomp) text = strings.toString("utf8", off, off + uncomp);
      else text = smazDecompress(strings.subarray(off, off + comp), uncomp).toString("utf8");
      out.push({ id: elementId(slot, hash), slot, base, text: cleanText(text) });
    }
  }
  return out;
}

/** A plain Translation's messages → [{ id, text }]: its keys are in the file (`id` = the key itself). */
function plainElements(props) {
  const msgs = propVal(props, "messages") || [];       // dict: [[keyVariant, valVariant], …]
  return msgs.map(([k, v]) => ({ id: String(k.v ?? ""), text: cleanText(String(v.v ?? k.v ?? "")) }));
}

/**
 * Which element of a `.translation` a key names: `(key) → element id | null` (a plain Translation: the key itself).
 * An OptimizedTranslation is asked the way Godot asks it at run time (`get_message`): the key's hash picks the bucket,
 * the bucket's own seed hashes it again, and the element with that hash is the key's. An element id (`#slot:hash`)
 * names its element directly. Null for a resource that is neither (compressed, another type).
 */
export function keyFinder(buf) {
  const p = parseResource(buf);
  if (!p || p.compressed) return null;
  if (p.resType === "Translation" || p.resType === "TranslationPO") {
    const keys = new Set(plainElements(p.props).map((e) => e.id).filter(Boolean));
    return (key) => (keys.has(String(key ?? "")) ? String(key) : null);
  }
  if (p.resType !== "OptimizedTranslation") return null;
  const ht = propVal(p.props, "hash_table"), bt = propVal(p.props, "bucket_table");
  const size = ht.length;
  const inBucket = (slot, hash) => {                   // the element of bucket `slot` whose hash is `hash`
    const q = ht[slot] >>> 0;
    if (q === 0xffffffff) return false;
    for (let j = 0, n = bt[q] >>> 0; j < n; j++) if ((bt[q + 2 + j * 4] >>> 0) === hash) return true;
    return false;
  };
  const byHash = (bytes, signed) => {
    const slot = godotHash(0, bytes, signed) % size, q = ht[slot] >>> 0;
    if (q === 0xffffffff) return null;
    const hash = godotHash(bt[q + 1] >>> 0, bytes, signed);
    return inBucket(slot, hash) ? elementId(slot, hash) : null;
  };
  return (key) => {
    const k = String(key ?? "");
    if (!k || !size) return null;
    const el = parseElementId(k);
    if (el && el.slot < size && inBucket(el.slot, el.hash)) return k;
    const bytes = Buffer.from(k, "utf8");
    return byHash(bytes, true) || (bytes.some((x) => x >= 0x80) ? byHash(bytes, false) : null);
  };
}

/**
 * Decode a `.translation` buffer → { kind:'optimized'|'plain'|null, locale, entries:[{key, source}], total }.
 * One line per key — two keys with the same text are two lines (Until Then's `MONTH_MAY` / `MONTH_SHORT_MAY`: the
 * game's own translators wrote them differently). A plain Translation's key is in the file; an OptimizedTranslation
 * stores only its keys' hashes, so a line's key is its recovered name (`names`: Map(element id → name), ./names.mjs)
 * or else its element id. Lines without text are left out; `total` = the elements read. Returns kind:null (with a
 * reason) for compressed/unsupported resources.
 */
export function decodeTranslation(buf, { names } = {}) {
  const p = parseResource(buf);
  if (!p) return { kind: null, reason: "not a Godot resource", entries: [] };
  if (p.compressed) return { kind: null, reason: "compressed resource (RSCC) — unsupported", entries: [] };
  const locale = cleanText(propVal(p.props, "locale") || "");
  if (p.resType === "OptimizedTranslation") {
    const els = optimizedElements(p.props);
    const entries = els.filter((e) => e.text).map((e) => ({ key: names?.get(e.id) || e.id, source: e.text }));
    return { kind: "optimized", locale, entries, total: els.length };
  }
  if (p.resType === "Translation" || p.resType === "TranslationPO") {
    const els = plainElements(p.props);
    const seen = new Set(), entries = [];
    for (const e of els) {
      if (!e.id || !e.text || seen.has(e.id)) continue;
      seen.add(e.id); entries.push({ key: e.id, source: e.text });
    }
    return { kind: "plain", locale, entries, total: els.length };
  }
  return { kind: null, reason: "unknown translation type " + p.resType, entries: [] };
}

/** The text of every element of a `.translation` → [{ id, text }] (the element id, or a plain Translation's key) —
 *  for reading another language's text of the same keys. [] for anything else. */
export function translationElements(buf) {
  const p = parseResource(buf);
  if (!p || p.compressed) return [];
  if (p.resType === "OptimizedTranslation") return optimizedElements(p.props).map(({ id, text }) => ({ id, text }));
  if (p.resType === "Translation" || p.resType === "TranslationPO") return plainElements(p.props);
  return [];
}

/**
 * Build a new `.translation` buffer from a SOURCE-locale file: every element gets `pick(element)` — element =
 * { id, text } (its element id, or a plain Translation's key, and its source text) — or keeps its source text when
 * `pick` gives null / "", and the internal locale becomes `newLocale`. Preserves the hash/bucket structure so the
 * runtime perfect-hash lookup still resolves — strings are stored uncompressed. Supports OptimizedTranslation (the
 * common compiled form) and plain Translation.
 */
export function reencodeTranslation(sourceBuf, pick, newLocale) {
  const p = parseResource(sourceBuf);
  if (!p || p.compressed) return null;
  const setLocale = () => {
    const lp = p.props.find((x) => x.name === "locale");
    if (lp) { lp.val = { t: V_STRING, v: newLocale }; return; }
    // Some source files omit the `locale` property (e.g. Until Then's en file) — add it, registering the
    // name in the string table if needed, so the runtime TranslationServer knows which locale we belong to.
    let idx = p.stringTable.indexOf("locale");
    if (idx < 0) { idx = p.stringTable.length; p.stringTable.push("locale"); }
    p.props.push({ nameIdx: idx, name: "locale", val: { t: V_STRING, v: newLocale } });
  };

  if (p.resType === "OptimizedTranslation") {
    const btProp = p.props.find((x) => x.name === "bucket_table");
    const strProp = p.props.find((x) => x.name === "strings");
    const bt = Int32Array.from(btProp.val.v);         // copy — we patch offsets/sizes
    const chunks = []; let offset = 0;
    for (const e of optimizedElements(p.props)) {
      const uk = pick({ id: e.id, text: e.text }); const bytes = Buffer.from(uk != null && uk !== "" ? uk : e.text, "utf8");
      bt[e.base + 1] = offset;                         // str_offset
      bt[e.base + 2] = bytes.length;                   // comp_size  == uncomp_size → stored raw
      bt[e.base + 3] = bytes.length;                   // uncomp_size
      chunks.push(bytes); offset += bytes.length;
    }
    btProp.val = { t: V_PACKED_INT32_ARRAY, v: bt };
    strProp.val = { t: V_PACKED_BYTE_ARRAY, v: Buffer.concat(chunks, offset) };
    setLocale();
    return serializeResource(p);
  }
  if (p.resType === "Translation" || p.resType === "TranslationPO") {
    const msgProp = p.props.find((x) => x.name === "messages");
    if (msgProp) {
      msgProp.val = {
        t: V_DICTIONARY,
        v: msgProp.val.v.map(([k, v]) => {
          const uk = pick({ id: String(k.v ?? ""), text: cleanText(String(v.v ?? "")) });
          return [k, { t: V_STRING_NAME, v: uk != null && uk !== "" ? uk : v.v }];
        }),
      };
    }
    setLocale();
    return serializeResource(p);
  }
  return null;
}
