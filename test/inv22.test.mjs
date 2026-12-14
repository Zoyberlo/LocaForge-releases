// Inventory 22 (2026-12-11): the exchange formats. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readXliff } from "../src/exchange/xliff.mjs";
import { readCsv } from "../src/exchange/csv.mjs";
import { previewImport } from "../src/exchange/rows.mjs";

const xlf = (units) => Buffer.from(`<?xml version="1.0"?><xliff version="1.2"><file original="g" source-language="en" target-language="uk"><body>${units}</body></file></xliff>`);

test("inventory 22: an XLIFF unit a tool marked not translated yet doesn't import its source as the translation", () => {
  const rows = readXliff(xlf(`<trans-unit id="a"><source>Start</source><target state="new">Start</target></trans-unit>
    <trans-unit id="b"><source>Quit</source><target state="needs-translation">Вийти</target></trans-unit>
    <trans-unit id="c"><source>Go</source><target state="needs-adaptation">Іти</target></trans-unit>
    <trans-unit id="d"><source>Ok</source><target state="translated">Гаразд</target></trans-unit>`));
  assert.deepEqual(rows.map((r) => [r.translation, r.state]), [["", "machine"], ["Вийти", "machine"], ["Іти", "machine"], ["Гаразд", "translated"]]);
});

test("inventory 22: XLIFF inline <x/> keeps its equiv-text; UTF-16 XLIFF and CSV are read", () => {
  const [r] = readXliff(xlf(`<trans-unit id="a"><source>Hello <x id="1" equiv-text="{0}"/>, you have <g id="2">3</g> coins</source>
    <target state="translated">Привіт <x id="1" equiv-text="{0}"/>, у вас <g id="2">3</g> монет<bx id="3"/></target></trans-unit>`));
  assert.equal(r.source, "Hello {0}, you have 3 coins");
  assert.equal(r.translation, "Привіт {0}, у вас 3 монет");
  const bom = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]);
  assert.equal(readXliff(bom(xlf(`<trans-unit id="a"><source>Hi</source><target state="translated">Привіт</target></trans-unit>`).toString()))[0].translation, "Привіт");
  // Excel's "Unicode Text": UTF-16 LE, tab-separated
  assert.deepEqual(readCsv(bom("key\tsource\ttranslation\r\nk\tHi\tПривіт\r\n")).map((r) => [r.key, r.source, r.translation]), [["k", "Hi", "Привіт"]]);
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("key,translation\nk,Так\n", "utf16le").swap16()]);
  assert.equal(readCsv(be)[0].translation, "Так");
});

test("inventory 22: a non-UTF-8 CSV in the code page of the translation's script", () => {
  const csv = (bytes) => Buffer.concat([Buffer.from("key,source,translation\r\nk,x,"), Buffer.from(bytes), Buffer.from("\r\n")]);
  assert.equal(readCsv(csv([0x47, 0x72, 0xf6, 0xdf, 0x65]), { locale: "de" })[0].translation, "Größe");
  assert.equal(readCsv(csv([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]), { locale: "uk" })[0].translation, "Привіт");
  assert.equal(readCsv(csv([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]))[0].translation, "Привіт", "uk by default");
});

test("inventory 22: a cell's LF line ends against a CRLF line — the same text, and an added one gets CRLF", () => {
  const view = { files: [{ file: "g", entries: [{ key: "k", source: "a\r\nb", target: "а\r\nб" }, { key: "n", source: "c\r\nd", target: "" },
    { key: "l", source: "e\nf", target: "" }] }] };
  const p = previewImport(view, [{ group: "g", key: "k", translation: "а\nб" }, { group: "g", key: "n", translation: "в\nг" },
    { group: "g", key: "l", translation: "є\nж" }], { lang: "uk" });
  assert.equal(p.same, 1);
  assert.equal(p.changed.length, 0);
  assert.deepEqual(p.added.map((c) => c.incoming), ["в\r\nг", "є\nж"]);
});

test("inventory 22: the exchange routes refuse Russian with a 400", async () => {
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { listenLoopback } = await import("../src/server/port.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const post = async (p, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return [r.status, (await r.json()).russian];
  };
  try {
    for (const p of ["/api/exchange/export", "/api/exchange/preview", "/api/exchange/import"]) {
      assert.deepEqual(await post(p, { appid: "inv22-none", locale: "ru", format: "csv", data: "" }), [400, true], p);
    }
  } finally { server.closeAllConnections?.(); server.close(); }
});
