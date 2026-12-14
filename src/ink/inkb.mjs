// inkcpp's compiled story (`.inkb`, "inkbin" version 0 — the format inkcpp wrote until 2026; Until Then ships 9 461 of
// them): read its strings and write them back changed. Layout (inkcpp story_impl.cpp setup_pointers, 2024):
//   header   u16 endian (1 = little) · u32 ink version · u32 inkbin version (0)                       — 10 bytes
//   strings  UTF-8, each ended by NUL; the table ends with one more NUL (a story without strings: a single NUL)
//   lists    list flags {i16 list, i16 flag} with NUL-ended names, ended by the null flag (-1, -1); then the predefined lists
//   containers  u32 count · (u32, u32) pairs until a u32 ~0 · the container hash: (u32, u32) pairs until ~0
//   instructions  to the end of the file: u8 command · u8 flag · a u32 payload for the commands in PAYLOAD
// Only STR and TAG name a string, by its byte offset in the table; nothing else depends on the strings' lengths (every
// payload is 4 bytes, and the containers point into the instructions), so a rewrite = a new table + those payloads.
// Checked against the game's own translations: the English scene with a language's strings written in = that
// language's file, byte for byte (test/ink.test.mjs, docs/HISTORY.md 2026-11-26).

const HEADER = 10, END = 0xffffffff;
const STR = 0, TAG = 10;                                            // the same in every version
/**
 * The commands with a 4-byte payload and how many commands there are, per inkbin version — tried in order, the first
 * table a story parses with wins. The Command enum's numbers moved between inkcpp's builds:
 * - inkbin 0 as Until Then ships it (2024; 9 461 stories): inkcpp 7d9eb08305's enum (2021-08) with one command more after
 *   CHOICE — STR, INT, BOOL, FLOAT, VALUE_POINTER, DIVERT_VAL, LIST (0–6), TAG 10, DIVERT … FUNCTION (11–14),
 *   DEFINE_TEMP 19, SET_VARIABLE 20, PUSH_VARIABLE_VALUE 26, READ_COUNT 28, CHOICE 33, START / END_CONTAINER_MARKER 71, 72,
 *   CALL_EXTERNAL 73. Found by parsing every story of the game (a wrong payload misaligns the stream: an unknown command
 *   or a STR naming no string) and confirmed by the game's own translations written byte for byte.
 * - inkbin 0 as 7d9eb08305's source has it: the markers at 70, 71, CALL_EXTERNAL 72 — from inkcpp's code, unchecked.
 * - inkbin 1 (490e321974, 2024-01: TURN, START_TAG, END_TAG added): READ_COUNT 29, CHOICE 36, 73–75 — from the code,
 *   unchecked.
 */
export const COMMANDS = {
  0: [{ payload: new Set([0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 19, 20, 26, 28, 33, 71, 72, 73]), count: 74 },
    { payload: new Set([0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 19, 20, 26, 28, 33, 70, 71, 72]), count: 73 }],
  1: [{ payload: new Set([0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 19, 20, 26, 29, 36, 73, 74, 75]), count: 76 }],
};

const cstr = (buf, at) => { const end = buf.indexOf(0, at); return end < 0 ? null : end; };

/**
 * → { version: { ink, bin }, strings: [{ off, text }] (off = from the table's start), tableEnd (the first byte after the
 * table), instrStart, refs: [{ at, index, tag }] } — `at` = where a STR / TAG payload sits, `index` = its string. Throws
 * on anything this reader doesn't know (another endianness or inkbin version, a command out of range, a payload that
 * isn't a string's start, an instruction cut by the end of the file).
 */
export function parseInkb(buf, { table: given } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER + 1) throw new Error("not an inkcpp story: too short");
  const endian = buf.readUInt16LE(0), bin = buf.readUInt32LE(6);
  if (endian !== 1) throw new Error("not an inkcpp story (or another byte order): " + endian);
  const tables = given ? [given] : COMMANDS[bin];
  if (!tables) throw new Error("inkbin version " + bin + " — this reader knows versions 0 and 1");
  let first;
  for (const table of tables) {
    try { return parseWith(buf, table); } catch (e) { first ||= e; }
  }
  throw first;
}

function parseWith(buf, table) {
  const ink = buf.readUInt32LE(2), bin = buf.readUInt32LE(6);
  const strings = [];
  let p = HEADER;
  if (buf[p] === 0) p++;                                            // no strings at all
  else {
    for (;;) {
      const end = cstr(buf, p);
      if (end === null) throw new Error("a string runs past the end of the file");
      strings.push({ off: p - HEADER, len: end - p, text: buf.toString("utf8", p, end) });
      p = end + 1;
      if (buf[p] === 0) { p++; break; }                             // the second NUL: the table is done
    }
  }
  const tableEnd = p;
  const flag = () => { if (p + 4 > buf.length) throw new Error("the lists run past the end"); const v = buf.readUInt32LE(p); p += 4; return v; };
  const name = () => { const end = cstr(buf, p); if (end === null) throw new Error("a list name runs past the end"); p = end + 1; };
  let f = flag();
  if (f !== END) {                                                  // list definitions, then the predefined lists
    let list = f & 0xffff;
    name();
    do {
      if ((f & 0xffff) !== list) { list = f & 0xffff; name(); }
      name();
    } while ((f = flag()) !== END);
    while (flag() !== END) while (flag() !== END);
  }
  const u32 = () => { if (p + 4 > buf.length) throw new Error("the containers run past the end"); const v = buf.readUInt32LE(p); p += 4; return v; };
  u32();                                                            // the number of containers
  for (let v = u32(); v !== END; v = u32()) u32();                  // the container list
  for (let v = u32(); v !== END; v = u32()) u32();                  // the container hash
  const instrStart = p;
  const byOff = new Map(strings.map((s, i) => [s.off, i]));
  const refs = [];
  while (p < buf.length) {
    const cmd = buf[p];
    if (cmd >= table.count) throw new Error(`an unknown command ${cmd} at ${p}`);
    if (p + 2 > buf.length) throw new Error("an instruction is cut by the end of the file");
    p += 2;
    if (!table.payload.has(cmd)) continue;
    if (p + 4 > buf.length) throw new Error("an instruction is cut by the end of the file");
    if (cmd === STR || cmd === TAG) {
      const off = buf.readUInt32LE(p), index = byOff.get(off);
      if (index === undefined) throw new Error(`a ${cmd === STR ? "STR" : "TAG"} at ${p - 2} names no string (offset ${off})`);
      refs.push({ at: p, index, tag: cmd === TAG });
    }
    p += 4;
  }
  return { version: { ink, bin }, strings, tableEnd, instrStart, refs };
}

/**
 * The story with other strings: `texts` = one per string, in order (a string LocaForge leaves alone is passed as it
 * is). A string can't be empty (an empty one would end the table) or hold a NUL — those keep the original text.
 * Everything after the table is copied; each STR / TAG payload gets its string's new offset. → Buffer
 */
export function writeInkb(buf, texts, parsed = parseInkb(buf)) {
  const { strings, tableEnd, refs } = parsed;
  if (!Array.isArray(texts) || texts.length !== strings.length) throw new Error(`${strings.length} strings expected, ${texts?.length} given`);
  const parts = [buf.subarray(0, HEADER)], offs = [];
  let off = 0;
  texts.forEach((t, i) => {
    const s = typeof t === "string" && t !== "" && !t.includes("\u0000") ? t : strings[i].text;
    // a string left as it is keeps its bytes: re-encoded, one that isn't UTF-8 became U+FFFD (inventory 27)
    const o = strings[i], b = s === o.text && o.len != null ? buf.subarray(HEADER + o.off, HEADER + o.off + o.len) : Buffer.from(s, "utf8");
    offs.push(off); parts.push(b, Buffer.from([0])); off += b.length + 1;
  });
  parts.push(Buffer.from([0]));                                     // the table's second NUL (or the empty table's only one)
  const head = Buffer.concat(parts), rest = Buffer.from(buf.subarray(tableEnd));
  for (const r of refs) rest.writeUInt32LE(offs[r.index], r.at - tableEnd);
  return Buffer.concat([head, rest]);
}

/** The strings an instruction outputs (STR) and the ones that are tags (TAG): a Set of indexes each. */
export function stringUse(parsed) {
  const out = new Set(), tags = new Set();
  for (const r of parsed.refs) (r.tag ? tags : out).add(r.index);
  return { out, tags };
}
