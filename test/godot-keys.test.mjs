// A compiled Godot translation, one line per KEY (2026-12-04): Godot's hash, the elements and their ids, the key names
// recovered from the game's files, the install writing each element its own text. Until Then had 31 keys merged into
// 15 lines by their English, and in 3 of those groups the game's own translators wrote different texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { godotHash, keyFinder, decodeTranslation, reencodeTranslation, translationElements } from "../src/godot/translation.mjs";
import { recoverNames } from "../src/godot/names.mjs";
import { extractGodotText } from "../src/godot/extract.mjs";
import { installGodot, uninstallGodot, buildGodotPatch } from "../src/godot/install.mjs";
import { elementId, parseElementId, isElementId } from "../src/translate/keys.mjs";
import { buildPck, buildOptimizedTranslation, buildPlainTranslation } from "./_godot-fixture.mjs";

const tmp = () => path.join(os.tmpdir(), `lf-godot-keys-${process.pid}-${Math.random().toString(36).slice(2)}.pck`);
const B = (s) => Buffer.from(s, "utf8");
// the keys of Until Then's three groups the game's translators split, plus one key with no text and one only in art
const EN = [["MONTH_MAY", "May"], ["MONTH_SHORT_MAY", "May"], ["PRE_OP_SEARCHED", "searched everywhere"],
  ["PRE_OP_SEARCHED_EVERYWHERE", "searched everywhere"], ["GREET", "Hello"], ["EMPTY_KEY", ""], ["HIDDEN_IN_ART", "Art"]];
const DE = EN.map(([k, v]) => [k, v ? `de:${v}:${k}` : ""]);
const textOf = (buf, findIn) => {                 // a slot's text per key name, read the way the game reads it
  const byId = new Map(translationElements(buf).map((e) => [e.id, e.text]));
  return (name) => byId.get(findIn(name));
};

test("Godot's hash: the values Until Then's own text.en.translation holds (made by Godot's generator)", () => {
  // read from the game's file (2026-12-04): MONTH_MAY sits in slot 614 of 769, seed 1, stored hash 0x60aa5953 …
  assert.equal(godotHash(0, B("MONTH_MAY")) % 769, 614);
  assert.equal(godotHash(1, B("MONTH_MAY")), 0x60aa5953);
  assert.equal(godotHash(0, B("MONTH_SHORT_MAY")) % 769, 207);
  assert.equal(godotHash(1, B("MONTH_SHORT_MAY")), 0xdfc87b6c);
  assert.equal(godotHash(0, B("SCENEDIR_TAB_BASE_GAME")) % 769, 762);
  assert.equal(godotHash(1, B("SCENEDIR_TAB_BASE_GAME")), 0x396193f1);
  // a byte ≥ 0x80 enters as a C char: signed (x86) and unsigned readings differ; ASCII is the same both ways
  assert.notEqual(godotHash(0, B("МІСЯЦЬ"), true), godotHash(0, B("МІСЯЦЬ"), false));
  assert.equal(godotHash(0, B("MONTH"), true), godotHash(0, B("MONTH"), false));
});

test("element ids: #slot:hash, parsed back; any other key is not one", () => {
  assert.equal(elementId(12, 0xdeadbeef), "#12:deadbeef");
  assert.equal(elementId(0, 5), "#0:00000005");
  assert.deepEqual(parseElementId("#12:deadbeef"), { slot: 12, hash: 0xdeadbeef });
  for (const k of ["MONTH_MAY", "#12:DEADBEEF", "#12:dead", "txt_0123456789ab", "", null]) assert.equal(isElementId(k), false, String(k));
});

test("decode: one line per key — two keys with one English are two lines; names given, else element ids", () => {
  const buf = buildOptimizedTranslation(null, EN);
  const bare = decodeTranslation(buf);
  assert.equal(bare.kind, "optimized");
  assert.equal(bare.total, 7, "every element read");
  assert.equal(bare.entries.length, 6, "the key without text is left out");
  assert.equal(bare.entries.filter((e) => e.source === "May").length, 2, "MONTH_MAY and MONTH_SHORT_MAY stay apart");
  assert.ok(bare.entries.every((e) => isElementId(e.key)), "no names → element ids");
  assert.equal(new Set(bare.entries.map((e) => e.key)).size, 6);
  const find = keyFinder(buf);
  const names = new Map([["MONTH_MAY", find("MONTH_MAY")], ["MONTH_SHORT_MAY", find("MONTH_SHORT_MAY")]].map(([n, id]) => [id, n]));
  const named = decodeTranslation(buf, { names });
  const may = named.entries.filter((e) => e.source === "May").map((e) => e.key).sort();
  assert.deepEqual(may, ["MONTH_MAY", "MONTH_SHORT_MAY"]);
  assert.equal(named.entries.filter((e) => isElementId(e.key)).length, 4, "the rest keep their ids");
  // the same ids on every decode of the same file
  assert.deepEqual(decodeTranslation(buf).entries.map((e) => e.key), bare.entries.map((e) => e.key));
});

test("keyFinder: a name hashed as Godot looks it up, an element id, a plain Translation's key; else null", () => {
  const buf = buildOptimizedTranslation("en", EN);
  const find = keyFinder(buf);
  const ids = new Set(decodeTranslation(buf).entries.map((e) => e.key));
  for (const [k, v] of EN) if (v) assert.ok(ids.has(find(k)), k);
  assert.notEqual(find("MONTH_MAY"), find("MONTH_SHORT_MAY"));
  const id = find("GREET");
  assert.equal(find(id), id, "an element id names its element");
  assert.equal(find("NOT_A_KEY"), null);
  assert.equal(find("#0:00000000"), null, "an id of no element");
  assert.equal(find(""), null);
  // a non-ASCII key: found whichever way the generator read its bytes
  for (const signed of [true, false]) {
    const f = keyFinder(buildOptimizedTranslation("en", [["МІСЯЦЬ_ТРАВЕНЬ", "May"], ["B", "b"]], { signed }));
    assert.ok(f("МІСЯЦЬ_ТРАВЕНЬ"), `signed=${signed}`);
  }
  const plain = keyFinder(buildPlainTranslation("en", [["A", "Hello"]]));
  assert.equal(plain("A"), "A");
  assert.equal(plain("Hello"), null);
  assert.equal(keyFinder(Buffer.from("nope")), null);
});

test("reencode: each element gets its own text; the hash layout stays, so the game's lookup finds every one", () => {
  const buf = buildOptimizedTranslation(null, EN);
  const find = keyFinder(buf);
  const want = { MONTH_MAY: "травня", MONTH_SHORT_MAY: "трав.", PRE_OP_SEARCHED: "шукав(-ла) всюди" };
  const byId = new Map(Object.entries(want).map(([k, v]) => [find(k), v]));
  const uk = reencodeTranslation(buf, (e) => byId.get(e.id) || null, "fil");
  assert.equal(decodeTranslation(uk).locale, "fil", "a missing locale is added");
  const read = textOf(uk, keyFinder(uk));
  for (const [k, v] of Object.entries(want)) assert.equal(read(k), v, k);
  assert.equal(read("PRE_OP_SEARCHED_EVERYWHERE"), "searched everywhere", "untranslated: the source stays");
  assert.equal(read("GREET"), "Hello");
});

test("names: scripts, data and scenes spell the keys out; art and other resources are not read", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "assets/locales/text.en.translation", data: buildOptimizedTranslation(null, EN) },
    { path: "assets/locales/text.de.translation", data: buildOptimizedTranslation("de", DE) },
    { path: "scripts/calendar.gd", data: B('func month():\n\treturn tr("MONTH_MAY") + tr("MONTH_SHORT_MAY")\n') },
    { path: "assets/databases/pre_op.json", data: B('{"lines": ["PRE_OP_SEARCHED", "PRE_OP_SEARCHED_EVERYWHERE"]}') },
    { path: "scenes/menu.tscn", data: B('[node name="Label" type="Label"]\ntext = "GREET"\n') },
    { path: "art/sign.ctex", data: B("....HIDDEN_IN_ART....") },
    { path: "data/items.tres", data: B('[resource]\nname = "HIDDEN_IN_ART"\n') },
  ]));
  try {
    const pck = readPck(p), enBuf = extractEntry(p, pck.entries.find((e) => e.path.endsWith("text.en.translation")));
    const r = recoverNames(p, pck, keyFinder(enBuf));
    assert.deepEqual([...r.names.values()].sort(), ["GREET", "MONTH_MAY", "MONTH_SHORT_MAY", "PRE_OP_SEARCHED", "PRE_OP_SEARCHED_EVERYWHERE"]);
    assert.equal(r.files, 3, ".gd, .json and .tscn read; .ctex and .tres not");
    const ex = extractGodotText({ pck: p });
    const keys = ex.files[0].entries.map((e) => e.key);
    assert.equal(keys.length, 6);
    assert.ok(keys.includes("MONTH_SHORT_MAY") && keys.includes("PRE_OP_SEARCHED_EVERYWHERE"));
    assert.equal(keys.filter(isElementId).length, 1, "only HIDDEN_IN_ART stays unnamed");
    assert.match(ex.system, /key names 5\/7/);
  } finally { fs.rmSync(p, { force: true }); }
});

test("names: a game keyed by its English text gets them from the text itself", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([{ path: "loc/text.en.translation", data: buildOptimizedTranslation("en", [["Start game", "Start game"], ["Quit", "Quit"]]) }]));
  try {
    assert.deepEqual(extractGodotText({ pck: p }).files[0].entries.map((e) => e.key).sort(), ["Quit", "Start game"]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("install: by key — twins get their own Ukrainian; a key the file lacks goes by text, never onto a line's own element", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "loc/text.en.translation", data: buildOptimizedTranslation(null, EN) },
    { path: "loc/text.de.translation", data: buildOptimizedTranslation("de", DE) },
  ]));
  const before = fs.readFileSync(p);
  const godot = { pck: p };
  try {
    const idOf = keyFinder(extractEntry(p, readPck(p).entries.find((e) => e.path === "loc/text.en.translation")));
    const lines = [
      { key: "MONTH_MAY", source: "May", target: "травня" },
      { key: "MONTH_SHORT_MAY", source: "May", target: "трав." },
      { key: "PRE_OP_SEARCHED", source: "searched everywhere", target: "" },          // named, untranslated
      { key: "OLD_BUILD_KEY", source: "searched everywhere", target: "шукали всюди" },  // not in this build → by text
      { key: idOf("GREET"), source: "Hello", target: "Привіт" },                        // an element id
    ];
    const r = installGodot(godot, lines, { slot: "de" });
    assert.ok(r.ok, r.error);
    assert.equal(r.count, 4);
    assert.equal(r.byText, 1);
    const pck = readPck(p);
    const de = extractEntry(p, pck.entries.find((e) => e.path === "loc/text.de.translation"));
    assert.equal(decodeTranslation(de).locale, "de");
    const read = textOf(de, keyFinder(de));
    assert.equal(read("MONTH_MAY"), "травня");
    assert.equal(read("MONTH_SHORT_MAY"), "трав.");
    assert.equal(read("PRE_OP_SEARCHED_EVERYWHERE"), "шукали всюди", "the fallback by text");
    assert.equal(read("PRE_OP_SEARCHED"), "searched everywhere", "a line's own element never takes another line's text");
    assert.equal(read("GREET"), "Привіт");
    assert.ok(uninstallGodot(godot, r.backup).uninstalled);
    assert.ok(fs.readFileSync(p).equals(before), "byte for byte the game's pck again");
    // the old { source: target } still works, by text: both "May" elements
    const old = buildGodotPatch(godot, { May: "травень" }, { slot: "de" });
    const readOld = textOf(old.buffer, keyFinder(old.buffer));
    assert.deepEqual([readOld("MONTH_MAY"), readOld("MONTH_SHORT_MAY"), old.count, old.byText], ["травень", "травень", 2, 2]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("install: a plain Translation by its keys", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Same"], ["B", "Same"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Gleich"], ["B", "Dasselbe"]]) },
  ]));
  try {
    const b = buildGodotPatch({ pck: p }, [{ key: "A", source: "Same", target: "Те саме" }, { key: "B", source: "Same", target: "Однаково" }], { slot: "de" });
    assert.deepEqual(translationElements(b.buffer).map((e) => [e.id, e.text]), [["A", "Те саме"], ["B", "Однаково"]]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("install: a table's own line wins over a line for a table the game lacks (DEF-160)", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "loc/ui.en.translation", data: buildPlainTranslation("en", [["OK", "OK"], ["QUIT", "Quit"]]) },
    { path: "loc/ui.de.translation", data: buildPlainTranslation("de", [["OK", "OK"], ["QUIT", "Beenden"]]) },
  ]));
  try {
    const b = buildGodotPatch({ pck: p }, [
      { file: "ui.en.translation", key: "OK", source: "OK", target: "Гаразд (menu)" },
      { file: "ui.en.translation", key: "QUIT", source: "Quit", target: "Вийти" },
      { file: "dialog.en.translation", key: "OK", source: "Okay.", target: "Добре (a table the game lacks)" },   // after ui's: it used to win
    ], { slot: "de" });
    assert.deepEqual(translationElements(b.buffer).map((e) => [e.id, e.text]), [["OK", "Гаразд (menu)"], ["QUIT", "Вийти"]]);
  } finally { fs.rmSync(p, { force: true }); }
});

// Read only, skipped without the game: Until Then's real pck (its Filipino slot holds a LocaForge install).
test("real Until Then: the key names are recovered, the split groups are lines of their own", (t) => {
  const pckPath = "a:/games/steam/steamapps/common/Until Then/UntilThen.pck";
  if (!fs.existsSync(pckPath)) return t.skip("Until Then not installed");
  const ex = extractGodotText({ pck: pckPath });
  const tr = ex.files.find((f) => f.file === "text.en.translation");
  assert.equal(tr.entries.length, 692);
  const named = tr.entries.filter((e) => !isElementId(e.key)).length;
  assert.ok(named >= 590, `named ${named}`);
  for (const k of ["MONTH_MAY", "MONTH_SHORT_MAY", "PRE_OP_SEARCHED", "PRE_OP_SEARCHED_EVERYWHERE", "SCENEDIR_LO11", "SCENEDIR_TAB_BASE_GAME"]) {
    assert.ok(tr.entries.some((e) => e.key === k), k);
  }
});
