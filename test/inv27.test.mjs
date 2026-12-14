// Inventory 27 (2026-12-11): ink stories. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inkJsonStrings } from "../src/ink/json.mjs";
import { parseInkb, writeInkb } from "../src/ink/inkb.mjs";

test("inventory 27: ink JSON text followed by glue is half a sentence (a fragment)", () => {
  const j = { inkVersion: 21, root: [["^You have ", "<>", { "->": "k" }], "done", { k: ["^three coins.", "\n", "end"] }] };
  assert.deepEqual(inkJsonStrings(j).strings, [{ text: "You have ", fragment: true }, { text: "three coins.", fragment: false }]);
});

test("inventory 27: an .inkb string left as it is keeps its bytes, even when they aren't UTF-8", () => {
  const STR = 0, DONE = 15, u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const raw = [Buffer.from([0x63, 0xe9, 0x20, 0x6c, 0x61]), Buffer.from("Hello", "utf8")];   // a Latin-1 "cé la", then "Hello"
  const table = Buffer.concat([raw[0], Buffer.from([0]), raw[1], Buffer.from([0, 0])]);
  const head = Buffer.from([1, 0, 20, 0, 0, 0, 0, 0, 0, 0]);
  const rest = [u32(0xffffffff), u32(0), u32(0xffffffff), u32(0x1234), u32(0), u32(0xffffffff)];
  const code = [Buffer.concat([Buffer.from([STR, 0]), u32(0)]), Buffer.concat([Buffer.from([STR, 0]), u32(6)]), Buffer.from([DONE, 0])];
  const buf = Buffer.concat([head, table, ...rest, ...code]);
  const p = parseInkb(buf);
  const out = writeInkb(buf, [p.strings[0].text, "Привіт"], p);
  assert.ok(out.includes(raw[0]), "the untouched string's own bytes");
  assert.equal(parseInkb(out).strings[1].text, "Привіт");
});
