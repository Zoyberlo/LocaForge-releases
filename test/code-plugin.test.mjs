// Games with code (roadmap D2): a plugin's registerGame(spec) — its own read / write — goes through the same core as a
// description: the spec checked (never Russian), the game folder only, the install backed up and read back with the
// plugin's own read (a write that doesn't round-trip is taken out again), the removal byte for byte, the one-click check,
// and the registration as an engine. The game here is a made-up one: "KEY|text" lines, UTF-16 LE with a BOM.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { validateSpec, codeAdapter, gameIO, decodeText, encodeText } from "../src/described/code.mjs";
import { installSlot, removeSlot, installedBy } from "../src/described/install.mjs";
import { checkDescribed } from "../src/described/check.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registry, clear } from "../src/plugins/registry.mjs";

const SEP = "\u0000";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-codegame-"));
const LANGS = { EN: "en", DE: "de", RU: "ru", JP: "ja" };
const file = (lang) => `Data/Text/${lang}.lng`;

// the made-up format: one "KEY|text" per line, UTF-16 LE with a BOM; "\n" in a text is written as the two characters \n
const parse = (s) => s.split(/\r?\n/).filter((l) => l.includes("|")).map((l) => { const i = l.indexOf("|"); return [l.slice(0, i), l.slice(i + 1).replace(/\\n/g, "\n")]; });
const spec = (over = {}) => ({
  name: "Made-up Game", engine: "Homebrew engine",
  match: { files: ["Game.exe", "Data/Text/EN.lng"] },
  source: "EN", languages: LANGS,
  read(r, lang, io) {
    const t = io.text(file(lang));
    return t == null ? [] : parse(t).map(([key, text]) => ({ group: "Text", key, text }));
  },
  write(r, lang, texts, io) {
    const src = parse(io.text(file("EN")));
    const body = src.map(([key]) => `${key}|${(texts.get(`Text${SEP}${key}`) ?? "").replace(/\n/g, "\\n")}`).join("\r\n");
    return [{ path: file(lang), data: io.encode(body + "\r\n", "utf16le", { bom: true }) }];
  },
  ...over,
});
const sha = (p) => crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
const tree = () => {
  const out = {};
  const walk = (d, rel = "") => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out[r] = sha(path.join(d, e.name)); } };
  walk(root);
  return out;
};

before(() => {
  fs.mkdirSync(path.join(root, "Data", "Text"), { recursive: true });
  fs.writeFileSync(path.join(root, "Game.exe"), "MZ");
  fs.writeFileSync(path.join(root, file("EN")), encodeText("HELLO|Hello, hero!\r\nBYE|Farewell.\\nSee you.\r\nEMPTY|\r\n", "utf16le", { bom: true }));
  fs.writeFileSync(path.join(root, file("DE")), encodeText("HELLO|Hallo, Held!\r\nBYE|Lebewohl.\r\nEMPTY|\r\n", "utf16le", { bom: true }));
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("the spec: what is needed, never Russian, slots default to the other languages", () => {
  assert.equal(validateSpec(spec()).ok, true);
  assert.deepEqual(validateSpec(spec()).spec.slots, ["DE", "JP"], "Russian dropped from the default slots");
  assert.deepEqual(validateSpec(spec({ slots: ["RU", "JP"] })).spec.slots, ["JP"]);
  assert.match(validateSpec(spec({ slots: ["RU"] })).errors.join(), /Russian was the only one/);
  assert.match(validateSpec(spec({ source: "RU" })).errors.join(), /never Russian/);
  assert.match(validateSpec(spec({ read: null })).errors.join(), /read\(root/);
  assert.match(validateSpec(spec({ match: { files: ["../x"] } })).errors.join(), /inside the game folder/);
  assert.throws(() => codeAdapter(spec({ write: undefined })), /registerGame: write/);
  assert.match(validateSpec(spec({ builds: ["build 7"] })).errors.join(), /builds/);
  assert.deepEqual(codeAdapter(spec({ builds: [9218157, "100"] })).builds, ["9218157", "100"], "the builds it was checked on");
  assert.deepEqual(codeAdapter(spec()).builds, []);
});

test("io: the game folder only; UTF-16 / UTF-8 with or without a BOM", () => {
  const io = gameIO(root);
  assert.throws(() => io.read("../outside.txt"), /outside the game folder/);
  assert.equal(io.read("nope.txt"), null);
  assert.ok(io.list("Data").some((e) => e.name === "Text" && e.dir));
  assert.equal(decodeText(encodeText("Їжак", "utf16le", { bom: true })), "Їжак");
  assert.equal(decodeText(encodeText("Їжак", "utf16be", { bom: true })), "Їжак");
  assert.equal(decodeText(encodeText("Їжак", "utf8", { bom: true })), "Їжак");
  assert.equal(decodeText(Buffer.from("Їжак")), "Їжак");
});

test("extract, install with read-back, removal byte for byte", () => {
  const g = codeAdapter(spec());
  assert.equal(g.matches(root), true);
  const ex = g.extract(root);
  assert.deepEqual(ex.files, [{ file: "Text", entries: [{ key: "HELLO", source: "Hello, hero!" }, { key: "BYE", source: "Farewell.\nSee you." }] }]);
  assert.equal(ex.system, "plugin: Made-up Game");
  const before = tree();
  const tr = new Map([[`Text${SEP}HELLO`, "Привіт, героє!"], [`Text${SEP}BYE`, "Прощавай.\nДо зустрічі."]]);
  const r = installSlot(g, root, "DE", tr, { by: "plugin:made-up" });
  assert.deepEqual(r, { slot: "DE", count: 2, files: 1, lines: 2 });
  assert.deepEqual(g.lines(root, "DE").map((l) => l.text), ["Привіт, героє!", "Прощавай.\nДо зустрічі.", ""]);
  assert.equal(installedBy(root, "plugin:made-up").slot, "DE");
  assert.equal(removeSlot(root, "plugin:made-up").uninstalled, true);
  assert.deepEqual(tree(), before, "the game byte for byte");
});

test("a write that doesn't read back is taken out again; a bad path never reaches the game", () => {
  const before = tree();
  const lossy = codeAdapter(spec({
    write(r, lang, texts, io) { return [{ path: file(lang), data: io.encode([...texts].map(([id, t]) => `${id.split(SEP)[1]}|${t.toUpperCase()}`).join("\r\n"), "utf16le", { bom: true }) }]; },
  }));
  assert.throws(() => installSlot(lossy, root, "DE", new Map([[`Text${SEP}HELLO`, "Привіт"]]), { by: "plugin:lossy" }), /does not read back/);
  assert.deepEqual(tree(), before);
  const evil = codeAdapter(spec({ write: () => [{ path: "../evil.txt", data: "x" }] }));
  assert.throws(() => evil.build(root, "DE", new Map()), /outside the game folder/);
  const record = codeAdapter(spec({ write: () => [{ path: ".locaforge/install.json", data: "{}" }] }));
  assert.throws(() => record.build(root, "DE", new Map()), /may not touch/);
  assert.throws(() => codeAdapter(spec()).build(root, "RU", new Map()), /not a language this game can take/);
  assert.ok(!fs.existsSync(path.join(root, "..", "evil.txt")));
  assert.deepEqual(tree(), before);
});

test("the one-click check: pseudo-translation in, read back, out, the files as before", () => {
  const before = tree();
  const c = checkDescribed(codeAdapter(spec()), root, { slot: "JP", by: "plugin:made-up" });
  assert.equal(c.ok, true, JSON.stringify(c.steps));
  assert.deepEqual(c.steps.map((s) => s.id), ["match", "extract", "free", "hash", "install", "readBack", "remove", "same"]);
  assert.deepEqual(tree(), before, "JP.lng was created and is gone again");
});

test("host.registerGame: an engine plugin:<id> with a detector, an extractor and an installer; one game per plugin", async () => {
  clear();
  const { registerCodeGame } = await import("../src/described/plugin.mjs");
  const logs = [];
  const host = createHost("made-up", { builtins: {}, log: (m) => logs.push(m), registerGame: registerCodeGame });
  host.registerGame(spec());
  host.registerGame(spec());
  assert.match(logs.join("\n"), /one game per plugin/);
  const det = registry.engineDetectors.find((d) => d.name === "plugin:made-up");
  assert.equal(det.label, "Homebrew engine");
  const claim = det.detect(root);
  assert.deepEqual(claim.described.slots, ["DE", "JP"]);
  assert.deepEqual(claim.described.formats, ["code"]);
  assert.ok(registry.extractors.has("plugin:made-up") && registry.installers.has("plugin:made-up"));
  const without = createHost("no-games", { builtins: {}, log: (m) => logs.push(m) });
  without.registerGame(spec());
  assert.match(logs.join("\n"), /only by a loaded plugin/);
  clear();
});
