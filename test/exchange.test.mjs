// Exchange (roadmap B4): csv / xlsx / xliff / po written and read back without losing a character, tables the way other
// tools save them (European Excel's semicolons, Ukrainian headers, shared strings, rich text, skipped cells), the
// import preview (by key, by text, conflicts, broken placeholders) and the routes (export → preview → import with a copy).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { FORMATS, formatOf } from "../src/exchange/formats.mjs";
import { parseCsv } from "../src/exchange/csv.mjs";
import { readSheet } from "../src/exchange/xlsx.mjs";
import { exportRows, previewImport, importOverlay, findColumns, COLUMNS } from "../src/exchange/rows.mjs";
import { zipBuffer, readZip as readZipEntries } from "../src/package/zip.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const TRICKY = [
  { group: "Dialogue", key: "7:1", source: "He said \"no\", then left.", translation: "Він сказав «ні», а тоді пішов.", state: "translated" },
  { group: "Dialogue", key: "7:2", source: "- Hey!\nWait…", translation: "- Гей!\nСтривай…", state: "machine" },
  { group: "UI text", key: "menu|back", source: "=Back", translation: "=Назад", state: "proofread" },
  { group: "UI text", key: "x", source: "Tab\there & <b>bold</b> \u0001 _x0041_", translation: "Таб\tтут & <b>жирний</b> \u0001 _x0041_", state: "translated" },
  { group: "UI text", key: "007", source: "Emoji 🎮 ' ʼ", translation: "", state: "untranslated" },
  { group: "UI text", key: "buff", source: "'-5 to strength", translation: "''+5 до сили", state: "translated" },   // the text's own ' before - / +
  { group: "UI text", key: "ls", source: "Line separator paragraph", translation: "Рядок роздільник абзац", state: "translated" },   // "." in a regex doesn't match these (DEF-27)
];
const rowsOf = (list) => list.map((r) => ({ ...r, context: "Dr. Lee → Player | Lab", limit: 30, problems: "" }));

for (const id of Object.keys(FORMATS)) {
  test(`${id}: every character of a line survives the round trip`, () => {
    const back = FORMATS[id].read(FORMATS[id].write(rowsOf(TRICKY), { source: "en", target: "uk", game: "Test" }));
    const want = TRICKY.map(({ group, key, source, translation }) => ({ group, key, source, translation }));
    assert.deepEqual(back.map(({ group, key, source, translation }) => ({ group, key, source, translation })), want);
    if (id !== "po") assert.equal(back[1].state, "machine", "the machine mark travels");
    if (id === "po") assert.equal(back[1].state, "machine", "fuzzy = machine");
  });
}

test("csv: Excel-safe (BOM, CRLF, a protected formula cell); a table as European Excel or a team saves it", () => {
  const csv = FORMATS.csv.write(rowsOf(TRICKY)).toString("utf8");
  assert.ok(csv.startsWith("\uFEFF\"group\",\"key\""));
  assert.match(csv, /"'=Назад"/, "a cell starting with = is not a formula");
  assert.match(csv, /"'- Гей!\nСтривай…"/);
  assert.match(csv, /"''-5 to strength","'''\+5 до сили"/, "the text's own apostrophes before - / + get the mark too (the reader drops one)");
  assert.equal(FORMATS.csv.read(FORMATS.csv.write(rowsOf([{ group: "g", key: "k", source: "'quoted'", translation: "'цитата'" }])))[0].translation, "'цитата'",
    "an apostrophe before anything else is the text's: no mark, nothing dropped");
  const euro = "\uFEFFКлюч;Оригінал;Переклад\r\nmenu.back;Back;\"Назад; повернутися\"\r\nmenu.ok;OK;Гаразд\r\n";
  assert.deepEqual(FORMATS.csv.read(Buffer.from(euro)), [
    { group: undefined, key: "menu.back", source: "Back", translation: "Назад; повернутися", state: undefined },
    { group: undefined, key: "menu.ok", source: "OK", translation: "Гаразд", state: undefined }]);
  assert.throws(() => FORMATS.csv.read(Buffer.from("a,b\n1,2\n")), /no translation column/);
  assert.deepEqual(parseCsv("a,\"b \"\"c\"\"\nd\",e\n", ","), [["a", "b \"c\"\nd", "e"]]);
});

test("xlsx: a workbook the way Excel / Sheets write it — shared strings, rich text, numbers, skipped cells", () => {
  const xml = (s) => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  const ns = "xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"";
  const book = zipBuffer([
    { name: "[Content_Types].xml", data: xml("<Types/>") },
    { name: "xl/workbook.xml", data: xml(`<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Аркуш1" sheetId="1" r:id="rId3"/></sheets></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", data: xml("<Relationships><Relationship Id=\"rId3\" Type=\"x\" Target=\"/xl/worksheets/sheet7.xml\"/></Relationships>") },
    { name: "xl/sharedStrings.xml", data: xml(`<sst ${ns}><si><t>Key</t></si><si><t>Translation (uk)</t></si><si><r><rPr><b/></rPr><t>Нова </t></r><r><t xml:space="preserve">гра</t></r><rPh><t>x</t></rPh></si><si><t>Source</t></si><si><t>New game</t></si></sst>`) },
    { name: "xl/worksheets/sheet7.xml", data: xml(`<worksheet ${ns}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>3</v></c><c r="D1" t="s"><v>1</v></c></row>`
      + "<row r=\"2\"><c r=\"A2\"><v>42</v></c><c r=\"C2\" t=\"s\"><v>4</v></c><c r=\"D2\" t=\"s\"><v>2</v></c></row><row r=\"3\"/></sheetData></worksheet>") },
  ]);
  assert.deepEqual(readSheet(book), [["Key", "", "Source", "Translation (uk)"], ["42", "", "New game", "Нова гра"]]);
  assert.deepEqual(FORMATS.xlsx.read(book), [{ group: undefined, key: "42", source: "New game", translation: "Нова гра", state: undefined }]);
  const ours = readSheet(FORMATS.xlsx.write(rowsOf(TRICKY)));
  assert.deepEqual(ours[0], COLUMNS, "our header");
  assert.equal(ours[5][1], "007", "a key that looks like a number stays text");
});

test("an .xlsx that says it unpacks to gigabytes is refused before anything is inflated", () => {
  const book = zipBuffer([{ name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }]);
  const cd = book.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  book.writeUInt32LE(0xfffffff0, cd + 24);                                        // the central directory's size: ~4 GB
  assert.throws(() => readSheet(book), /unpacks to \d+ MB/);
});

test("a CR never reaches XML raw (every parser turns it into LF): &#13; in .xlsx and XLIFF; attributes keep tabs and breaks", () => {
  const rows = rowsOf([{ group: "G\tx", key: "k\n1", source: "One\r\nTwo", translation: "Один\r\nДва", state: "translated" }]);
  const shared = readZipText(FORMATS.xlsx.write(rows), "xl/sharedStrings.xml");
  const xliff = FORMATS.xliff.write(rows).toString("utf8");
  for (const xml of [shared, xliff]) {
    assert.ok(!xml.includes("\r"), "no raw CR");
    assert.match(xml, /Один&#13;\nДва/);
  }
  assert.match(xliff, /original="G&#9;x"/);
  assert.match(xliff, /id="k&#10;1"/);
  assert.deepEqual(FORMATS.xliff.read(Buffer.from(xliff)).map((r) => [r.group, r.key, r.translation]), [["G\tx", "k\n1", "Один\r\nДва"]]);
});
function readZipText(buf, name) { return readZipEntries(buf).find((e) => e.name === name).data.toString("utf8"); }

test("a file's format: by its name, else by its first bytes", () => {
  assert.equal(formatOf("t.XLSX", Buffer.from("")), "xlsx");
  assert.equal(formatOf("team.tsv", Buffer.from("")), "csv");
  assert.equal(formatOf("", Buffer.from("PK\u0003\u0004")), "xlsx");
  assert.equal(formatOf("x.bin", Buffer.from("<?xml version=\"1.0\"?><xliff version=\"1.2\">")), "xliff");
  assert.equal(formatOf("x", Buffer.from("# comment\nmsgid \"\"")), "po");
  assert.throws(() => FORMATS.xliff.read(Buffer.from("<xliff version=\"2.0\"></xliff>")), /XLIFF 2/);
});

test("headers as Crowdin names its columns (Identifier, Source Phrase — also its API's source_phrase / sourcePhrase), and Source string", () => {
  assert.deepEqual(findColumns(["Identifier", "Source Phrase", "Translation", "Context", "Max. Length"]), { group: -1, key: 0, source: 1, translation: 2, state: -1 });
  assert.deepEqual(findColumns(["source_phrase", "translation"]), { group: -1, key: -1, source: 0, translation: 1, state: -1 });
  assert.deepEqual(findColumns(["StringID", "sourcePhrase", "Translation (uk)", "Status"]), { group: -1, key: 0, source: 1, translation: 2, state: 3 });
  assert.equal(findColumns(["Key", "Source string", "Ukrainian"]).source, 1);
  const crowdin = "\uFEFFIdentifier,Source Phrase,Translation,Context,Max. Length\r\nmenu.back,Back,Назад,Main menu,10\r\n";
  assert.deepEqual(FORMATS.csv.read(Buffer.from(crowdin)), [{ group: undefined, key: "menu.back", source: "Back", translation: "Назад", state: undefined }]);
});

test("XLIFF: a tool's suggestions (<alt-trans>) are not the translation — before or after the unit's own target", () => {
  const unit = (id, body) => `<trans-unit id="${id}"><source>Hello</source>${body}</trans-unit>`;
  const alt = "<alt-trans match-quality=\"92\" origin=\"TM\"><source>Hello!</source><target>ПАМ'ЯТЬ</target></alt-trans>";
  const xml = `<?xml version="1.0"?><xliff version="1.2"><file original="UI"><body>${unit("none", alt)}${unit("after", alt + "<target state=\"translated\">Привіт</target>")}`
    + `${unit("before", "<target state=\"needs-review-translation\">Вітаю</target>" + alt)}${unit("empty", "<alt-trans/>")}</body></file></xliff>`;
  assert.deepEqual(FORMATS.xliff.read(Buffer.from(xml)).map(({ key, source, translation, state }) => [key, source, translation, state]), [
    ["none", "Hello", "", undefined], ["after", "Hello", "Привіт", "translated"], ["before", "Hello", "Вітаю", "machine"], ["empty", "Hello", "", undefined]]);
});

test("a Machine line whose text the file keeps but marks as checked becomes the translator's — PO without fuzzy, XLIFF translated / final, a table's state", () => {
  const view = { files: [{ file: "UI", entries: [
    { key: "a", source: "Back", target: "Назад", mt: true },
    { key: "b", source: "Quit", target: "Вийти", mt: true },
    { key: "c", source: "Load", target: "Завантажити", mt: true, stale: true },   // made for an older source text
    { key: "d", source: "Save", target: "Зберегти", mt: true, skip: true },
    { key: "e", source: "Help", target: "Довідка" },                              // the translator's already
  ] }] };
  const rows = view.files[0].entries.map((e) => ({ group: "UI", key: e.key, source: e.source, translation: e.target, state: "machine" }));
  const ids = (list) => list.map((c) => c.id.split("\u0000")[1]);

  // Poedit: "fuzzy" cleared on a, c and d (c: the file shows the line's current source, so the check counts)
  const po = FORMATS.po.write(rows).toString("utf8").split("\n\n").map((x) => (/"UI\|[acd]"/.test(x) ? x.replace("#, fuzzy\n", "") : x)).join("\n\n");
  let p = previewImport(view, FORMATS.po.read(Buffer.from(po)));
  assert.deepEqual([ids(p.confirmed), p.same, p.added.length, p.changed.length], [["a", "c"], 3, 0, 0], "not d: not for translation; b: still fuzzy");
  const o = importOverlay(p, "all");
  assert.deepEqual([o.entries, o.mt, o.count, o.replaced, o.confirmed], [{ UI: { a: "Назад", c: "Завантажити" } }, {}, 2, 0, 2], "the same text, no machine mark");

  // XLIFF: a translated, b final (signed off), c still needs review
  const xlf = FORMATS.xliff.write(rows).toString("utf8")
    .replace(/(id="a"[\s\S]*?state=")needs-review-translation/, "$1translated").replace(/(id="b"[\s\S]*?state=")needs-review-translation/, "$1final");
  p = previewImport(view, FORMATS.xliff.read(Buffer.from(xlf)));
  assert.deepEqual(ids(p.confirmed), ["a", "b"]);

  // a table: its state column (any letter case); without a source column a stale line isn't confirmed; another source isn't
  p = previewImport(view, FORMATS.csv.read(Buffer.from("Key,Translation,State\r\na,Назад,Translated\r\nc,Завантажити,proofread\r\n")));
  assert.deepEqual([ids(p.confirmed), p.same], [["a"], 1]);
  p = previewImport(view, FORMATS.csv.read(Buffer.from("Key,Source,Translation,State\r\na,Go back,Назад,translated\r\nb,Quit,Вийти,machine\r\n")));
  assert.deepEqual([ids(p.confirmed), p.same], [[], 2], "a: checked against another text; b: still machine");
});

const VIEW = { source: "en", files: [
  { file: "Dialogue", entries: [
    { key: "1", source: "Hello", target: "Привіт" },
    { key: "2", source: "Bye", target: "" },
    { key: "3", source: "Gold: {0}", target: "Золото: {0}" },
    { key: "4", source: "OK", target: "Гаразд", skip: false },
  ] },
  { file: "UI", entries: [{ key: "1", source: "OK", target: "" }, { key: "u2", source: "Back", target: "", speaker: "A", max: 9 }] },
] };

test("the preview: by group + key, by a unique key, by text; added / changed / same / unknown / broken", () => {
  const p = previewImport(VIEW, [
    { group: "Dialogue", key: "1", translation: "Вітаю" },                // changed
    { group: "Dialogue", key: "2", translation: "Бувай", state: "machine" }, // added, machine
    { key: "u2", translation: "Назад" },                                    // a unique key without its group
    { source: "ok", translation: "Гаразд" },                                // by text: two lines — one same, one added
    { group: "Dialogue", key: "3", translation: "Золото" },                 // changed, the placeholder lost
    { group: "Nope", key: "9", translation: "?" },                          // unknown
    { group: "Dialogue", key: "1", translation: "Ще раз" },                 // the same line again
    { group: "UI", key: "1", translation: " " },                            // empty
  ], { lang: "uk" });
  assert.deepEqual(p.added.map((c) => c.id), ["Dialogue\u00002", "UI\u0000u2", "UI\u00001"]);
  assert.equal(p.added[0].mt, true);
  assert.deepEqual(p.changed.map((c) => [c.id, c.current, c.incoming]), [["Dialogue\u00001", "Привіт", "Вітаю"], ["Dialogue\u00003", "Золото: {0}", "Золото"]]);
  assert.deepEqual([p.same, p.unknown, p.empty, p.dupes, p.byText], [1, 1, 1, 1, 1]);
  assert.deepEqual(p.broken, [{ id: "Dialogue\u00003", kinds: ["placeholders"] }]);
  const some = importOverlay(p, new Set(["Dialogue\u00001"]));
  assert.deepEqual(some.entries, { Dialogue: { 2: "Бувай", 1: "Вітаю" }, UI: { u2: "Назад", 1: "Гаразд" } });
  assert.deepEqual([some.count, some.replaced, some.mt], [4, 1, { Dialogue: { 2: true } }]);
  assert.equal(importOverlay(p, "all").replaced, 2);
  assert.deepEqual(exportRows(VIEW, { ids: ["UI\u0000u2"] }), [{ group: "UI", key: "u2", source: "Back", translation: "", context: "A", limit: 9, state: "untranslated", problems: "" }]);
});

// ---- the routes ----
const APPID = "_test_exchange_9595";
let server, base;
before(async () => {
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
  store.setSource(APPID, "Exchange Test", { source: "en", files: [{ file: "Dialogue", entries: [
    { key: "1", source: "Hello" }, { key: "2", source: "Bye" }, { key: "3", source: "Gold: {0}" }] }] });
  store.setEntry(APPID, "uk", "Dialogue", "1", "Привіт");
  store.setEntry(APPID, "uk", "Dialogue", "3", "Золото: {0}");
  store.setSkip(APPID, "uk", "Dialogue", "2", true);
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APPID), { recursive: true, force: true });
});
const post = (p, body) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("routes: export a file, preview it edited, import with a choice — a copy first, the line un-skipped", async () => {
  let r = await post("/api/exchange/export", { appid: APPID, locale: "uk", format: "xlsx" });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /filename\*=UTF-8''Exchange%20Test%20%E2%80%94%20uk\.xlsx/);
  const rows = FORMATS.xlsx.read(Buffer.from(await r.arrayBuffer()));
  assert.deepEqual(rows.map((x) => [x.key, x.translation, x.state]), [["1", "Привіт", "translated"], ["2", "", "skip"], ["3", "Золото: {0}", "translated"]]);
  rows[0].translation = "Вітаю"; rows[1].translation = "Бувай"; rows[2].translation = "Золото";
  const data = FORMATS.csv.write(rows.map((x) => ({ ...x, context: "", limit: "", problems: "" }))).toString("base64");
  r = await post("/api/exchange/preview", { appid: APPID, locale: "uk", name: "team.csv", data });
  const p = await r.json();
  assert.deepEqual([p.format, p.rows, p.added, p.changedCount, p.broken], ["csv", 3, 1, 2, 1]);
  assert.deepEqual(p.changed.map((c) => c.incoming), ["Вітаю", "Золото"]);
  r = await post("/api/exchange/import", { appid: APPID, locale: "uk", name: "team.csv", data, take: [p.changed[0].id] });
  assert.deepEqual(await r.json(), { format: "csv", imported: 2, replaced: 1, added: 1, confirmed: 0 });
  const view = store.buildView(APPID, "uk").files[0].entries;
  assert.deepEqual(view.map((e) => [e.target, !!e.skip]), [["Вітаю", false], ["Бувай", false], ["Золото: {0}", false]], "kept the line not taken");
  assert.equal(store.listSnapshots(APPID)[0].reason, "import", "a copy before the import");
  r = await post("/api/exchange/preview", { appid: APPID, locale: "uk", name: "t.csv", data: Buffer.from("a,b\n1,2\n").toString("base64") });
  assert.equal(r.status, 400);
  assert.equal((await post("/api/exchange/export", { appid: APPID, format: "docx" })).status, 400);
});

test("routes: a PO from Poedit with \"fuzzy\" cleared — the machine line becomes the translator's, its text and stages as they were", async () => {
  store.setEntry(APPID, "uk", "Dialogue", "2", "Бувай", { mt: true });
  let r = await post("/api/exchange/export", { appid: APPID, locale: "uk", format: "po" });
  const po = (await r.text()).replace(/#, fuzzy\n(?=msgctxt "Dialogue\|2")/, "");
  const data = Buffer.from(po).toString("base64");
  r = await post("/api/exchange/preview", { appid: APPID, locale: "uk", name: "uk.po", data });
  const p = await r.json();
  assert.deepEqual([p.added, p.changedCount, p.confirmed], [0, 0, 1]);
  r = await post("/api/exchange/import", { appid: APPID, locale: "uk", name: "uk.po", data, take: "all" });
  assert.deepEqual(await r.json(), { format: "po", imported: 1, replaced: 0, added: 0, confirmed: 1 });
  const line = store.buildView(APPID, "uk").files[0].entries.find((e) => e.key === "2");
  assert.deepEqual([line.target, !!line.mt, (line.proof || []).some(Boolean)], ["Бувай", false, false]);
});

// ---- inventory 11 (DEF-141, DEF-143..146) ----
const cp1251 = (s) => Buffer.from([...s].map((c) => { const n = c.charCodeAt(0); return n < 128 ? n : n >= 0x410 && n <= 0x44f ? n - 0x410 + 0xc0 : 63; }));
const mkv = (list) => ({ files: [{ file: "ui", entries: list.map(([key, source, target]) => ({ key, source, target: target || "" })) }] });

test("DEF-141: a CSV saved by Excel in windows-1251 reads as real text, not U+FFFD; a UTF-8 file (with or without a BOM) is unchanged", () => {
  const head = "group,key,source,translation\r\n";
  const rows = FORMATS.csv.read(cp1251(`${head}ui,start,Start,Почати\r\nui,quit,Quit,Вийти\r\n`));
  assert.deepEqual(rows.map((r) => r.translation), ["Почати", "Вийти"]);
  const utf = Buffer.from(`${head}ui,start,Start,Почати «ї»\r\n`, "utf8");
  assert.equal(FORMATS.csv.read(utf)[0].translation, "Почати «ї»");
  assert.equal(FORMATS.csv.read(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf]))[0].translation, "Почати «ї»");
});

test("DEF-144: a PO group holding | is read back whole (and an old file's group without escapes still reads)", () => {
  const row = { group: "Dialogue|NPC", key: "he|llo", source: "Hello", translation: "Привіт", state: "translated", context: "", limit: "", problems: "" };
  const back = FORMATS.po.read(FORMATS.po.write([row, { ...row, group: "C:\\a", key: "k" }], { target: "uk" }));
  assert.deepEqual(back.map((r) => [r.group, r.key]), [["Dialogue|NPC", "he|llo"], ["C:\\a", "k"]]);
  const old = FORMATS.po.read(Buffer.from('msgctxt "ui|start"\nmsgid "Start"\nmsgstr "Почати"\n\nmsgctxt "C:\\\\a|k"\nmsgid "S"\nmsgstr "П"\n', "utf8"));
  assert.deepEqual(old.map((r) => [r.group, r.key]), [["ui", "start"], ["C:\\a", "k"]]);
});

test("DEF-145: an exact group + key row wins over a source-text row for the same line, whatever the order", () => {
  const v = mkv([["btn_back", "Back"], ["other_back", "Back"]]);
  const p = previewImport(v, [{ group: "old", key: "gone", source: "Back", translation: "Спина" }, { group: "ui", key: "btn_back", source: "Back", translation: "Назад" }]);
  const o = importOverlay(p, "all");
  assert.equal(o.entries.ui.btn_back, "Назад");
  assert.equal(o.entries.ui.other_back, "Спина");
});

test("DEF-146: an XLIFF's raw CRLF / CR line ends read as LF (a CR written as &#13; stays)", () => {
  const x = '<?xml version="1.0"?>\r\n<xliff version="1.2"><file original="ui"><body>\r\n<trans-unit id="a"><source>One\r\nTwo</source>\r\n<target state="translated">Раз\r\nДва\rТри&#13;Чотири</target></trans-unit>\r\n</body></file></xliff>\r\n';
  const r = FORMATS.xliff.read(Buffer.from(x, "utf8"))[0];
  assert.equal(r.source, "One\nTwo");
  assert.equal(r.translation, "Раз\nДва\nТри\rЧотири");
});

test("DEF-143: a row whose source differs from the line's current text is imported with the row's source snapshot, so the line comes up stale", () => {
  const v = mkv([["start", "Start the game now"], ["quit", "Quit"]]);
  const p = previewImport(v, [{ group: "ui", key: "start", source: "Start", translation: "Почати" }, { group: "ui", key: "quit", source: "Quit", translation: "Вийти" }, { group: "ui", key: "start2", translation: "x" }]);
  const o = importOverlay(p, "all");
  assert.equal(o.entries.ui.start, "Почати");
  assert.deepEqual(o.src, { ui: { start: store.textHash("Start") } });
});
