// Godot support: pck read + in-place append/restore, smaz decompress, binary .translation decode/encode,
// the full install round-trip (override a locale slot), and the CSV/PO source parsers. The heavy binary
// formats are validated on SYNTHETIC fixtures (CI-safe) built with the same writer the app ships; a real
// Until Then decode runs conditionally when that game is installed (skipped otherwise).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { readPck, extractEntry, appendFiles, restoreEntries } from "../src/godot/pck.mjs";
import { smazDecompress } from "../src/godot/smaz.mjs";
import { decodeTranslation, reencodeTranslation } from "../src/godot/translation.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { installGodot, uninstallGodot } from "../src/godot/install.mjs";
import { parseGodotCsv } from "../src/godot/csv.mjs";
import { parsePo } from "../src/godot/po.mjs";
import { extractGodotText, poLanguage } from "../src/godot/extract.mjs";

const tmp = () => path.join(os.tmpdir(), `lf-godot-${process.pid}-${Math.floor(process.hrtime()[1])}.pck`);

test("smaz: verbatim + codebook decompression", () => {
  assert.equal(smazDecompress(Buffer.from([1]), 3).toString(), "the");        // codebook[1]
  assert.equal(smazDecompress(Buffer.from([254, 0x41]), 1).toString(), "A");  // one verbatim byte
  assert.equal(smazDecompress(Buffer.from([255, 2, 0x58, 0x59, 0x5a]), 3).toString(), "XYZ"); // run of 3
});

test("pck: read entries + extract bytes", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "a.txt", data: Buffer.from("hello") },
    { path: "loc/b.bin", data: Buffer.from([1, 2, 3, 4, 5, 6]) },
  ]));
  try {
    const pck = readPck(p);
    assert.equal(pck.version, 2);
    assert.equal(pck.entries.length, 2);
    assert.equal(pck.entries[0].path, "a.txt");
    assert.equal(extractEntry(p, pck.entries[0]).toString(), "hello");
    assert.deepEqual([...extractEntry(p, pck.entries[1])], [1, 2, 3, 4, 5, 6]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("pck: append-in-place replaces a file, restore undoes it", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "keep.txt", data: Buffer.from("KEEP") },
    { path: "slot.txt", data: Buffer.from("OLD") },
  ]));
  try {
    let pck = readPck(p);
    const slot = pck.entries.find((e) => e.path === "slot.txt");
    const r = appendFiles(p, pck, [{ entry: slot, buffer: Buffer.from("NEW-AND-LONGER") }]);
    assert.ok(r.ok);
    pck = readPck(p);
    assert.equal(extractEntry(p, pck.entries.find((e) => e.path === "slot.txt")).toString(), "NEW-AND-LONGER");
    assert.equal(extractEntry(p, pck.entries.find((e) => e.path === "keep.txt")).toString(), "KEEP");
    // restore
    assert.ok(restoreEntries(p, r.backup).ok);
    pck = readPck(p);
    assert.equal(extractEntry(p, pck.entries.find((e) => e.path === "slot.txt")).toString(), "OLD");
    assert.equal(pck.size, fs.statSync(p).size);
  } finally { fs.rmSync(p, { force: true }); }
});

// gdsdecomp refuses a pck whose entry MD5 doesn't match its bytes; Godot 4.1 never checks it (DEF-01, docs/HISTORY.md 2026-12-04).
test("pck: the replaced entry gets its new bytes' MD5, and uninstall puts the old one back byte for byte", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([{ path: "keep.txt", data: Buffer.from("KEEP") }, { path: "slot.txt", data: Buffer.from("OLD") }], { md5: true }));
  const before = fs.readFileSync(p);
  const md5 = (b) => crypto.createHash("md5").update(b).digest("hex");
  const verifies = () => readPck(p).entries.every((e) => e.md5 === md5(extractEntry(p, e)));
  const slotOf = (pck) => pck.entries.find((e) => e.path === "slot.txt");
  try {
    assert.ok(verifies(), "the fixture verifies");
    let pck = readPck(p);
    const r = appendFiles(p, pck, [{ entry: slotOf(pck), buffer: Buffer.from("NEW-AND-LONGER") }]);
    assert.ok(r.ok);
    assert.ok(verifies(), "every entry's MD5 matches its bytes after the install");
    assert.equal(r.backup.patches[0].md5, md5(Buffer.from("OLD")));
    assert.equal(r.backup.patches[0].newMd5, md5(Buffer.from("NEW-AND-LONGER")));
    assert.deepEqual(restoreEntries(p, r.backup), { ok: true });
    assert.ok(fs.readFileSync(p).equals(before), "uninstall is byte-identical");

    // an install from before the fix changed only offset and size, and its backup kept no MD5: it still restores
    pck = readPck(p);
    const old = appendFiles(p, pck, [{ entry: slotOf(pck), buffer: Buffer.from("NEW") }]);
    const fd = fs.openSync(p, "r+");
    try { fs.writeSync(fd, Buffer.from(old.backup.patches[0].md5, "hex"), 0, 16, old.backup.patches[0].dirPos + 16); }
    finally { fs.closeSync(fd); }
    for (const q of old.backup.patches) { delete q.md5; delete q.newMd5; }
    assert.deepEqual(restoreEntries(p, old.backup), { ok: true });
    assert.ok(fs.readFileSync(p).equals(before), "an old backup restores byte for byte too");
  } finally { fs.rmSync(p, { force: true }); }
});

test("pck: an append that fails half-way leaves the .pck as it was (a failed install keeps no backup)", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([{ path: "keep.txt", data: Buffer.from("KEEP") }, { path: "slot.txt", data: Buffer.from("OLD") }]));
  const before = fs.readFileSync(p);
  const writeSync = fs.writeSync;
  let calls = 0;
  fs.writeSync = (...a) => { if (++calls === 2) throw new Error("disk full (simulated)"); return writeSync(...a); };   // after the append, before the entry
  try {
    const pck = readPck(p);
    const r = appendFiles(p, pck, [{ entry: pck.entries.find((e) => e.path === "slot.txt"), buffer: Buffer.from("NEW-AND-LONGER") }]);
    assert.match(r.error, /disk full/);
    assert.ok(fs.readFileSync(p).equals(before), "the appended bytes are gone, the entry untouched");
  } finally { fs.writeSync = writeSync; fs.rmSync(p, { force: true }); }
});

test("translation: plain Translation decode + reencode round-trip", () => {
  const buf = buildPlainTranslation("en", [["GREET", "Hello"], ["BYE", "Goodbye"]]);
  const dec = decodeTranslation(buf);
  assert.equal(dec.kind, "plain");
  assert.deepEqual(dec.entries.map((e) => e.source).sort(), ["Goodbye", "Hello"]);
  assert.deepEqual(dec.entries.map((e) => e.key).sort(), ["BYE", "GREET"], "a plain Translation's keys are in the file");
  const uk = reencodeTranslation(buf, (e) => (e.id === "GREET" ? "Привіт" : e.text === "Goodbye" ? "Бувай" : null), "uk");
  const dec2 = decodeTranslation(uk);
  assert.equal(dec2.locale, "uk");
  assert.deepEqual(dec2.entries.map((e) => e.source).sort(), ["Бувай", "Привіт"]);
});

test("install: override a locale slot end-to-end (synthetic pck)", () => {
  const p = tmp();
  fs.writeFileSync(p, buildPck([
    { path: "world.scn", data: Buffer.from("scene-bytes") },
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
  ]));
  const godot = { pck: p };
  try {
    const r = installGodot(godot, { Hello: "Привіт", World: "Світ" }, { slot: "de" });
    assert.ok(r.ok, r.error);
    assert.equal(r.slot, "de");
    assert.equal(r.count, 2);
    // the de slot now decodes to Ukrainian (internal locale still "de" so the German menu shows it)
    const pck = readPck(p);
    const de = decodeTranslation(extractEntry(p, pck.entries.find((e) => e.path === "loc/text.de.translation")));
    assert.equal(de.locale, "de");
    assert.deepEqual(de.entries.map((e) => e.source).sort(), ["Привіт", "Світ"]);
    // scene bytes untouched
    assert.equal(extractEntry(p, pck.entries.find((e) => e.path === "world.scn")).toString(), "scene-bytes");
    // uninstall restores the original German
    assert.ok(uninstallGodot(godot, r.backup).uninstalled);
    const pck2 = readPck(p);
    const de2 = decodeTranslation(extractEntry(p, pck2.entries.find((e) => e.path === "loc/text.de.translation")));
    assert.deepEqual(de2.entries.map((e) => e.source).sort(), ["Hallo", "Welt"]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("csv: Godot dialect (delimiter detect, quotes, embedded newline)", () => {
  const csv = 'keys,en,uk\r\nHELLO,"Hi, you","Привіт"\r\nML,"a\nb",Б\r\nQ,"say ""hi""",В\r\n';
  const r = parseGodotCsv(csv);
  assert.equal(r.delimiter, ",");
  assert.deepEqual(r.locales, ["en", "uk"]);
  assert.equal(r.rows.length, 3);
  assert.deepEqual(r.rows[0], ["HELLO", "Hi, you", "Привіт"]);
  assert.equal(r.rows[1][1], "a\nb");
  assert.equal(r.rows[2][1], 'say "hi"');
});

test("po: msgid/msgstr with continuation + escapes", () => {
  const po = ['msgid ""', 'msgstr ""', '', 'msgid "G"', 'msgstr "Hello "', '"there"', '',
    'msgid "M"', 'msgstr "a' + String.fromCharCode(92) + 'nb"'].join("\n");
  const items = parsePo(po);
  assert.equal(items.length, 2);
  assert.equal(items[0].msgstr, "Hello there");
  assert.equal(items[1].msgstr, "a\nb");
});

test("csv: a column with no header or one starting with _ is not a language, and the columns after it stay where they are (DEF-25)", () => {
  const r = parseGodotCsv("keys,de,,_note,en\nK1,Hallo,(comment),for the voice,Hello\n");
  assert.deepEqual([r.locales, r.columns], [["de", "en"], [1, 4]]);
  assert.equal(r.rows[0][r.columns[r.locales.indexOf("en")]], "Hello");
  const p = tmp();
  fs.writeFileSync(p, buildPck([{ path: "locale/text.csv", data: Buffer.from("keys,_notes,de,,en\nK1,a note,Hallo,(comment),Hello\n") }]));
  try {
    const x = extractGodotText({ pck: p });
    assert.deepEqual([x.source, x.locales, x.files[0].entries], ["en", ["de", "en"], [{ key: "K1", source: "Hello" }]]);
  } finally { fs.rmSync(p, { force: true }); }
});

test("csv: message cells are unescaped as Godot's importer does, keys only when the import says so (DEF-161)", () => {
  const B = String.fromCharCode(92);   // a backslash, spelled so no tool turns it into a control character
  const csv = `keys,en\nK${B}n1,"Line${B}nnext${B}ttab ${B}""q${B}"" ${B}${B}"\nK2,c:${B}${B}new\n`;
  const r = parseGodotCsv(csv);
  // the key raw (unescape_keys defaults to false), the message unescaped (unescape_translations defaults to true)
  assert.deepEqual(r.rows[0], [`K${B}n1`, 'Line\nnext\ttab "q" ' + B]);
  // c_unescape() is a chain of replace() calls with "\\" last, so "\\n" is a backslash and a new line in the game
  assert.equal(r.rows[1][1], "c:" + B + "\new");
  assert.deepEqual(parseGodotCsv(csv, { unescapeTranslations: false }).rows[0][1], `Line${B}nnext${B}ttab ${B}"q${B}" ${B}${B}`);
  assert.equal(parseGodotCsv(csv, { unescapeKeys: true }).rows[0][0], "K\n1");
  // "\?" is Godot 3's (its c_unescape() has that replace; Godot 4's does not)
  assert.equal(parseGodotCsv(`keys,en\nK,Why${B}?\n`).rows[0][1], `Why${B}?`);
  assert.equal(parseGodotCsv(`keys,en\nK,Why${B}?\n`, { godot3: true }).rows[0][1], "Why?");
  // the import's delimiter wins over the guess (a tie here would pick the comma)
  assert.deepEqual(parseGodotCsv("keys,x;en\nK;Hello\n", { delimiter: ";" }), { delimiter: ";", locales: ["en"], columns: [1], rows: [["K", "Hello"]] });
  // ?context / ?plural are not languages, a ?pluralrule row is not a line
  const sp = parseGodotCsv("keys,?context,en,?Plural\n?pluralrule,,nplurals=2; plural=(n != 1);,\nK,menu,Open,Opens\n");
  assert.deepEqual([sp.locales, sp.columns, sp.rows.map((x) => x[0])], [["en"], [2], ["K"]]);
});

test("csv: extraction reads the table's .import — unescape_translations=false, unescape_keys=true, its delimiter (DEF-161)", () => {
  const B = String.fromCharCode(92);
  const run = (params, csv) => {
    const p = tmp();
    const files = [{ path: "locale/text.csv", data: Buffer.from(csv) }];
    if (params != null) files.push({ path: "locale/text.csv.import", data: Buffer.from(`[remap]\n\nimporter="csv_translation"\ntype="Translation"\n\n[params]\n\n${params}\n`) });
    fs.writeFileSync(p, buildPck(files));
    try { return extractGodotText({ pck: p }).files[0].entries; } finally { fs.rmSync(p, { force: true }); }
  };
  const csv = `keys,en\nK${B}t1,a${B}nb\n`;
  assert.deepEqual(run(null, csv), [{ key: `K${B}t1`, source: "a\nb" }]);
  assert.deepEqual(run("compress=true\ndelimiter=0\nunescape_keys=false\nunescape_translations=true", csv), [{ key: `K${B}t1`, source: "a\nb" }]);
  assert.deepEqual(run("unescape_translations=false", csv), [{ key: `K${B}t1`, source: `a${B}nb` }]);
  assert.deepEqual(run("unescape_keys=true", csv), [{ key: "K\t1", source: "a\nb" }]);
  assert.deepEqual(run("delimiter=1", "keys,x;en\nK;Hello, you\n"), [{ key: "K", source: "Hello, you" }]);
});

test("po: a plural's first form is the line — msgstr[1] doesn't overwrite msgstr[0] (DEF-28)", () => {
  const po = ['msgid "APPLES"', 'msgid_plural "APPLES_N"', 'msgstr[0] "%d apple"', 'msgstr[1] "%d apples"', '"!"', "",
    'msgid "PEAR"', 'msgstr "pear"'].join("\n");
  assert.deepEqual(parsePo(po).map((e) => [e.msgid, e.msgstr]), [["APPLES", "%d apple"], ["PEAR", "pear"]]);
});

test("po files without a CSV: the English one is the source, not every language's; else one language's; never Russian (DEF-24)", () => {
  const po = (lang, text) => Buffer.from(['msgid ""', 'msgstr ""', `"Language: ${lang}\\n"`, "", 'msgid "HELLO"', `msgstr "${text}"`, ""].join("\n"));
  const run = (files) => {
    const p = tmp();
    fs.writeFileSync(p, buildPck(files));
    try { return extractGodotText({ pck: p }); } finally { fs.rmSync(p, { force: true }); }
  };
  let x = run([{ path: "locale/de.po", data: po("de", "Hallo") }, { path: "locale/en.po", data: po("en", "Hello") }, { path: "locale/fr.po", data: po("fr", "Bonjour") }]);
  assert.deepEqual([x.source, x.files.map((f) => f.file), x.locales], ["en", ["en.po"], ["de", "en", "fr"]]);
  // no English: the first language's files only, and the source says which language it is
  x = run([{ path: "locale/fr.po", data: po("fr", "Bonjour") }, { path: "locale/de.po", data: po("de", "Hallo") }]);
  assert.deepEqual([x.source, x.files.map((f) => f.file), x.files[0].entries[0].source], ["fr", ["fr.po"], "Bonjour"]);
  // the header's language wins over the file's name (Godot reads the header): a Russian file is never the source
  x = run([{ path: "locale/strings_1.po", data: po("ru", "Привет") }, { path: "locale/strings_2.po", data: po("de", "Hallo") }]);
  assert.deepEqual([x.source, x.files.map((f) => f.file), x.locales], ["de", ["strings_2.po"], ["de", "ru"]]);
  assert.equal(poLanguage(po("pt_BR", "Olá").toString()), "pt-BR");
});

// Conditional: decode a real OptimizedTranslation if Until Then is installed (skipped in CI).
test("real Until Then OptimizedTranslation decodes to English", (t) => {
  const pckPath = "a:/games/steam/steamapps/common/Until Then/UntilThen.pck";
  if (!fs.existsSync(pckPath)) return t.skip("Until Then not installed");
  const pck = readPck(pckPath);
  const en = pck.entries.find((e) => e.path.endsWith("text.en.translation"));
  const dec = decodeTranslation(extractEntry(pckPath, en));
  assert.equal(dec.kind, "optimized");
  assert.ok(dec.entries.length > 100);
  assert.ok(dec.entries.some((e) => /[A-Za-z]{4,}/.test(e.source)));   // readable English present
});

// Inventory 6b, code-only #9: no .pck named after an exe and an exe with its own pck appended → that exe is the game, not
// the DLC / patch .pck beside it (it was the game's text and install target: `pcks[0]`)
test("detection: an exe with an embedded pck beats a .pck named after no exe; a matching .pck still wins", async () => {
  const { godotClaim } = await import("../src/detect/engine.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-gdexe-"));
  const tail = Buffer.alloc(12); tail.writeUInt32LE(0x43504447, 8);   // "GDPC"                // the footer's last 4 bytes = the pack magic
  const game = (name, files) => { const d = path.join(tmp, name); fs.mkdirSync(d); for (const [f, b] of files) fs.writeFileSync(path.join(d, f), b); return d; };
  const pck = () => { const b = Buffer.alloc(20); b.writeUInt32LE(0x43504447, 0); b.writeUInt32LE(2, 4); b.writeUInt32LE(4, 8); return b; };   // a GDPC header (inventory 18 #3)
  try {
    const emb = godotClaim(game("emb", [["Game.exe", Buffer.concat([Buffer.from("MZ"), tail])], ["dlc_pack.pck", pck()]])).godot;
    assert.equal(emb.embedded, true);
    assert.equal(emb.pck, null);
    assert.equal(path.basename(emb.exe), "Game.exe");
    const first = godotClaim(game("first", [["Launcher.exe", Buffer.from("MZ")], ["Data.pck", pck()]])).godot;
    assert.equal(path.basename(first.pck), "Data.pck", "no exe with a pck of its own: the first .pck, as before");
    const named = godotClaim(game("named", [["Game.exe", Buffer.concat([Buffer.from("MZ"), tail])], ["Game.pck", pck()]])).godot;
    assert.equal(path.basename(named.pck), "Game.pck", "a .pck named after the exe wins");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
