// Game descriptions (roadmap D1, src/described/): a plugin's JSON says where a game keeps its text, and the core extracts
// it, installs a translation over one of the game's languages (reversibly) and checks the whole loop with one click.
// Synthetic games in a temp folder (a keyvalue one and a json one), the registry, the HTTP routes; then the two pilot
// descriptions on COPIES of the real games' files (skipped when the games aren't installed). No game is ever written to.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { validateDescription, readDescription, matches, expand, extractDescribed, linesOf, slotFiles, touchable } from "../src/described/describe.mjs";
import { readKeyValue, writeKeyValue, oneLine } from "../src/described/keyvalue.mjs";
import { stringSpans, replaceStrings, parseLoose } from "../src/described/jsoncols.mjs";
import { installSlot, removeSlot, installedBy, readBack } from "../src/described/install.mjs";
import { checkDescribed, pseudoText, looseFonts } from "../src/described/check.mjs";
import { deriveCapabilities } from "../src/plugins/manifest.mjs";
import { ROOT } from "../src/root.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const BOM = String.fromCharCode(0xfeff), NUL = String.fromCharCode(0), SEP = String.fromCharCode(0);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-described-"));
const sha = (p) => crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
function tree(dir, base = dir, out = new Map()) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tree(p, base, out); else out.set(path.relative(base, p).split(path.sep).join("/"), sha(p));
  }
  return out;
}
const sameTree = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const put = (root, rel, data) => { const p = path.join(root, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };

// ---- the synthetic games ----
const KV = path.join(tmp, "kvgame"), JS = path.join(tmp, "jsgame");
const KV_DESC = { format: "locaforge-game", version: 1, name: "KV Game", engine: "GameMaker",
  match: { files: ["Game.exe", "Text/main_eng.txt"] }, source: "eng", languages: { eng: "en", ger: "de", spa: "es" }, slots: ["ger", "spa"],
  text: [{ files: "Text/main_{lang}.txt", format: "keyvalue", comment: "#", newline: "#" },
    { files: "Text/cut/{lang}/*_{lang}.txt", format: "keyvalue" }] };
const JS_DESC = { format: "locaforge-game", version: 1, name: "JSON Game", match: { files: ["loc.json"] }, source: "en",
  languages: { en: "en", de: "de", pl: "pl" }, slots: ["pl", "de"],
  text: [{ files: "loc.json", format: "json", entries: "*.*", groupBy: 1, columns: { en: 2, de: 3, pl: [4, 5] }, note: 6 }] };
before(() => {
  put(KV, "Game.exe", "MZ");
  put(KV, "Text/main_eng.txt", `${BOM}# the main texts\r\nHELLO=Hello there\r\n\r\nNAME = Knight\r\nPAUSE=Wait###go\r\nEMPTY=\r\nHELLO=duplicate\r\nEQ=a=b\r\n`);
  put(KV, "Text/main_ger.txt", `${BOM}# die Haupttexte\r\nHELLO=Hallo\r\nNAME = Ritter\r\nPAUSE=Warte###los\r\nEMPTY=\r\nEQ=a=b\r\nGER_ONLY=nur deutsch\r\n`);
  put(KV, "Text/main_spa.txt", "HELLO=Hola\nNAME = Caballero\n");
  put(KV, "Text/cut/eng/intro_eng.txt", "[Tama]|Come on!\nLINE2=[Tama]|Go!\n");
  put(KV, "Text/cut/ger/intro_ger.txt", "LINE2=[Tama]|Los!\n");
  put(KV, "Text/cut/eng/outro_eng.txt", "END=The end\n");
  put(KV, "Text/cut/ger/outro_ger.txt", "END=Ende\n");
  put(KV, "Fonts/ui.ttf", "not a font");
  const loc = { Menu: { start: ["Menu", "start", "Start \"now\"", "Starten", "Zacznij", "Zacznij!", "on the title screen"],
    quit: ["Menu", "quit", "Quit\nnow", "Beenden", "Wyjdź", "Wyjdź", ""], blank: ["Menu", "blank", "", "", "", "", ""] },
  Dialog: { a1: ["Dialog", "a1", "Hi {0}!", "Hallo {0}!", "Cześć {0}!", "Cześć {0}!", "a greeting"] }, version: 3 };
  put(JS, "loc.json", JSON.stringify(loc, null, "\t") + NUL);
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
const kv = () => validateDescription(KV_DESC).desc;
const js = () => validateDescription(JS_DESC).desc;

test("a description is validated: format, paths inside the game, the source's place, slots", () => {
  assert.equal(validateDescription(KV_DESC).ok, true);
  assert.deepEqual(validateDescription({ ...JS_DESC, slots: undefined }).desc.slots, ["de", "pl"]);     // default: all but the source
  const bad = (patch) => validateDescription({ ...KV_DESC, ...patch }).errors.join(" | ");
  assert.match(bad({ format: "x" }), /format/);
  assert.match(bad({ match: { files: ["../evil.exe"] } }), /match\.files/);
  assert.match(bad({ match: { files: ["C:/Windows/x.exe"] } }), /match\.files/);
  assert.match(bad({ source: "fra" }), /source "fra"/);
  assert.match(bad({ slots: ["eng"] }), /slot "eng"/);
  assert.match(bad({ text: [{ files: "Text/main.txt", format: "keyvalue" }] }), /\{lang\}/);
  assert.match(bad({ text: [{ files: "Text/main_{lang}.txt", format: "keyvalue", newline: "a\nb" }] }), /newline/);
  assert.match(bad({ text: [{ files: "../x_{lang}.txt", format: "keyvalue" }] }), /files/);
  assert.match(validateDescription({ ...JS_DESC, text: [{ files: "loc.json", format: "json", columns: { de: 3 } }] }).errors.join(), /source language's column/);
  // the plugin's own file: inside its folder, valid JSON
  fs.writeFileSync(path.join(tmp, "game.json"), JSON.stringify(KV_DESC));
  assert.equal(readDescription(tmp, "game.json").ok, true);
  assert.match(readDescription(tmp, "../game.json").errors[0], /inside the plugin folder/);
  assert.match(readDescription(tmp, "nope.json").errors[0], /not found/);
  fs.writeFileSync(path.join(tmp, "broken.json"), "{ nope");
  assert.match(readDescription(tmp, "broken.json").errors[0], /not valid JSON/);
  // a description is a capability of its own on the consent screen
  assert.deepEqual(deriveCapabilities({ contributes: { game: "game.json" } }), ["game-files"]);
});

test("keyvalue: read keeps the first of a repeated key; write changes values only (BOM, CRLF, comments, spacing kept)", () => {
  const text = fs.readFileSync(path.join(KV, "Text/main_eng.txt"), "utf8");
  const rows = readKeyValue(text, { comment: "#" });
  assert.deepEqual(rows.map((r) => [r.key, r.value]), [["HELLO", "Hello there"], ["NAME", "Knight"], ["PAUSE", "Wait###go"], ["EMPTY", ""], ["EQ", "a=b"]]);
  // the same values back = the same bytes
  assert.equal(writeKeyValue(text, new Map(rows.map((r) => [r.key, r.value])), { comment: "#" }).text, text);
  const w = writeKeyValue(text, new Map([["NAME", "Лицар"], ["NEW", "нове"], ["HELLO", "Привіт\nвсім"]]), { comment: "#", newline: "#" });
  assert.equal(w.text, `${BOM}# the main texts\r\nHELLO=Привіт#всім\r\n\r\nNAME = Лицар\r\nPAUSE=Wait###go\r\nEMPTY=\r\nHELLO=duplicate\r\nEQ=a=b\r\nNEW=нове\r\n`);
  assert.deepEqual([w.replaced, w.appended], [2, 1]);
  assert.equal(oneLine("a\r\nb\nc"), "a\\nb\\nc");             // the default mark: the two characters \n
});

test("json columns: strings replaced in place — every other byte kept, the NUL tail too", () => {
  const text = fs.readFileSync(path.join(JS, "loc.json"), "utf8");
  const spans = stringSpans(parseLoose(text).body);
  assert.ok(spans.has(JSON.stringify(["Menu", "start", 2])));
  const r = replaceStrings(text, [{ path: ["Menu", "start", 4], value: "Почати «зараз»" }, { path: ["Menu", "start", 4], value: "Почати" },
    { path: ["Dialog", "a1", 4], value: "Привіт {0}!\nЯк ти?" }, { path: ["Nope", 1], value: "x" }]);
  assert.equal(r.replaced, 2);                                    // a later change of the same string wins; unknown paths skip
  const { data, tail } = parseLoose(r.text);
  assert.equal(tail, NUL);
  assert.equal(data.Menu.start[4], "Почати");
  assert.equal(data.Dialog.a1[4], "Привіт {0}!\nЯк ти?");
  // outside the two literals, nothing moved
  const before = parseLoose(text).body, afterBody = parseLoose(r.text).body;
  const cut = (s, from, to) => s.slice(0, from) + s.slice(to);
  const [s1, e1] = spans.get(JSON.stringify(["Menu", "start", 4])), [s2, e2] = spans.get(JSON.stringify(["Dialog", "a1", 4]));
  const lit1 = JSON.stringify("Почати"), lit2 = JSON.stringify("Привіт {0}!\nЯк ти?");
  const [first, second] = s1 < s2 ? [[s1, e1, lit1], [s2, e2, lit2]] : [[s2, e2, lit2], [s1, e1, lit1]];
  const expected = before.slice(0, first[0]) + first[2] + before.slice(first[1], second[0]) + second[2] + before.slice(second[1]);
  assert.equal(afterBody, expected);
  assert.equal(cut("abc", 1, 2), "ac");
});

test("files of a pattern: {lang} and * (any part of a name), case-insensitive, sorted", () => {
  assert.deepEqual(expand(KV, "Text/cut/{lang}/*_{lang}.txt", "eng").map((f) => [f.rel, f.caps]), [["Text/cut/eng/intro_eng.txt", ["intro"]], ["Text/cut/eng/outro_eng.txt", ["outro"]]]);
  assert.deepEqual(expand(KV, "TEXT/MAIN_{lang}.TXT", "ger").map((f) => f.rel), ["Text/main_ger.txt"]);
  assert.equal(matches(kv(), KV), true);
  assert.equal(matches(kv(), JS), false);
});

test("extraction: the source language's lines as groups (the source file / the json path), empty ones left out, notes kept", () => {
  const k = extractDescribed(kv(), KV);
  assert.equal(k.source, "en");
  assert.deepEqual(k.locales, ["en", "de", "es"]);
  assert.deepEqual(k.files.map((f) => [f.file, f.entries.map((e) => e.key)]), [
    ["Text/main_eng.txt", ["HELLO", "NAME", "PAUSE", "EQ"]],
    ["Text/cut/eng/intro_eng.txt", ["LINE2"]],                     // "[Tama]|Come on!" has no "=": not a line
    ["Text/cut/eng/outro_eng.txt", ["END"]]]);
  const j = extractDescribed(js(), JS);
  assert.deepEqual(j.files.map((f) => [f.file, f.entries.map((e) => e.key)]), [["Menu", ["start", "quit"]], ["Dialog", ["a1"]]]);
  assert.equal(j.files[0].entries[0].source, "Start \"now\"");
  assert.equal(j.files[0].entries[0].note, "on the title screen");
  assert.equal(j.files[0].entries[1].note, undefined);           // an empty note isn't one
  assert.equal(j.system, "plugin: JSON Game");
});

test("install into a slot: read back as the game reads it, an update replaces the first, removal = the game byte for byte", () => {
  const d = kv(), t0 = tree(KV);
  const tr = new Map([[`Text/main_eng.txt${SEP}HELLO`, "Привіт\nтам"], [`Text/cut/eng/outro_eng.txt${SEP}END`, "Кінець"]]);
  const r = installSlot(d, KV, "ger", tr, { by: "plugin:t" });
  assert.deepEqual([r.slot, r.count, r.files, r.lines], ["ger", 2, 3, 6]);
  const ger = fs.readFileSync(path.join(KV, "Text/main_ger.txt"), "utf8");
  assert.equal(ger, `${BOM}# die Haupttexte\r\nHELLO=Привіт#там\r\nNAME = Knight\r\nPAUSE=Wait###go\r\nEMPTY=\r\nEQ=a=b\r\nGER_ONLY=nur deutsch\r\n`);
  assert.deepEqual(installedBy(KV, "plugin:t"), { ...installedBy(KV, "plugin:t"), slot: "ger", lines: 2 });
  // someone else's install is left alone
  assert.throws(() => installSlot(d, KV, "spa", tr, { by: "plugin:other" }), /another translation is installed/);
  assert.match(removeSlot(KV, "plugin:other").error, /installed by plugin:t/);
  // an update into another slot: the first slot comes back first
  installSlot(d, KV, "spa", tr, { by: "plugin:t" });
  assert.equal(fs.readFileSync(path.join(KV, "Text/main_ger.txt"), "utf8").includes("Hallo"), true);
  assert.equal(fs.existsSync(path.join(KV, "Text/cut/spa/outro_spa.txt")), true);   // a slot file the game lacks is created
  const rm = removeSlot(KV, "plugin:t");
  assert.equal(rm.uninstalled, true);
  assert.equal(sameTree(t0, tree(KV)), true, "the game's files are as before");
  assert.equal(removeSlot(KV, "plugin:t").missing, true);
});

test("a slot file the game lacks takes its folders as they are on disk, not as the pattern spells them (DEF-16)", () => {
  const root = path.join(tmp, "casegame");
  put(root, "Data/Loc/eng/menu_eng.txt", "START=Start\n");
  put(root, "Data/Loc/GER/readme.txt", "the German folder, no menu file yet");
  put(root, "Data/Chapter1/talk_eng.txt", "HI=Hi\n");
  const d = validateDescription({ format: "locaforge-game", version: 1, name: "Case Game", match: { files: ["Data/Loc/eng/menu_eng.txt"] },
    source: "eng", languages: { eng: "en", ger: "de", spa: "es" },
    text: [{ files: "data/loc/{lang}/menu_{lang}.txt", format: "keyvalue" }, { files: "DATA/*/talk_{lang}.txt", format: "keyvalue" }] }).desc;
  const rels = (slot) => slotFiles(d, root, slot, new Map()).files.map((f) => f.rel);
  // the language's own folder: an existing one in its case ("GER"), else the pattern's ("spa"); the rest as the source's
  assert.deepEqual(rels("ger"), ["Data/Loc/GER/menu_ger.txt", "Data/Chapter1/talk_ger.txt"]);
  assert.deepEqual(rels("spa"), ["Data/Loc/spa/menu_spa.txt", "Data/Chapter1/talk_spa.txt"]);
  // installed and read back there, removed byte for byte
  const t0 = tree(root);
  installSlot(d, root, "spa", new Map([[`Data/Loc/eng/menu_eng.txt${SEP}START`, "Почати"]]), { by: "plugin:case" });
  assert.equal(fs.readFileSync(path.join(root, "Data", "Loc", "spa", "menu_spa.txt"), "utf8"), "START=Почати\n");
  removeSlot(root, "plugin:case");
  assert.equal(sameTree(t0, tree(root)), true);
});

test("json install writes every column of the slot, and readBack catches a wrong line", () => {
  const d = js(), t0 = tree(JS);
  const tr = new Map([[`Menu${SEP}start`, "Почати"], [`Dialog${SEP}a1`, "Привіт {0}!"]]);
  installSlot(d, JS, "pl", tr, { by: "plugin:j" });
  const { data, tail } = parseLoose(fs.readFileSync(path.join(JS, "loc.json"), "utf8"));
  assert.deepEqual(data.Menu.start.slice(2, 6), ["Start \"now\"", "Starten", "Почати", "Почати"]);
  assert.deepEqual(data.Menu.quit.slice(4, 6), ["Quit\nnow", "Quit\nnow"]);      // untranslated → the source text
  assert.deepEqual(data.Menu.blank.slice(4, 6), ["", ""]);                        // nothing to translate → untouched
  assert.equal(tail, NUL);
  const built = slotFiles(d, JS, "pl", tr);
  assert.equal(readBack(d, JS, "pl", built.expect).wrong.length, 0);
  built.expect.set(`Menu${SEP}start`, "something else");
  assert.deepEqual(readBack(d, JS, "pl", built.expect).wrong.map((w) => w.id), [`Menu${SEP}start`]);
  removeSlot(JS, "plugin:j");
  assert.equal(sameTree(t0, tree(JS)), true);
});

test("the one-click check: pseudo-translation in, read back, out, the game as before; `keep` leaves it in", () => {
  for (const [d, root] of [[kv(), KV], [js(), JS]]) {
    const t0 = tree(root);
    const r = checkDescribed(d, root, { by: "plugin:c" });
    assert.equal(r.ok, true, JSON.stringify(r.steps.filter((s) => !s.ok)));
    assert.deepEqual(r.steps.map((s) => s.id), ["match", "extract", "free", "hash", "install", "readBack", "remove", "same"]);
    assert.equal(sameTree(t0, tree(root)), true);
    const k = checkDescribed(d, root, { by: "plugin:c", keep: true });
    assert.deepEqual([k.ok, k.kept, k.steps.at(-1).id], [true, true, "kept"]);
    assert.equal(installedBy(root, "plugin:c").check, true);
    const again = checkDescribed(d, root, { by: "plugin:c" });                  // an install is in: refused, nothing touched
    assert.deepEqual([again.ok, again.steps.at(-1).id, again.steps.at(-1).by], [false, "free", "plugin:c"]);
    removeSlot(root, "plugin:c");
    assert.equal(sameTree(t0, tree(root)), true);
  }
  const wrong = checkDescribed(kv(), JS, { by: "plugin:c" });
  assert.deepEqual([wrong.ok, wrong.steps.length, wrong.steps[0].id], [false, 1, "match"]);
  assert.deepEqual(looseFonts(KV), []);                           // a .ttf that isn't a font is not listed
});

test("pseudo-translation: framed by Ukrainian letters, about a third longer; numbers and identifiers left alone", () => {
  const p = pseudoText("Hello {0}, welcome back to the castle!");
  assert.match(p, /^ЇHello \{0\}, welcome back to the castle! [ґєїі]+Є$/);
  assert.ok(p.length >= 1.3 * 38 && p.length <= 1.4 * 38 + 4);
  for (const s of ["ITEM_02", "{0}", "42", "", "  "]) assert.equal(pseudoText(s), s);
});

test("touchable: every file a translation in any slot could change (the check hashes them)", () => {
  assert.deepEqual(touchable(kv(), KV).sort(), ["Text/cut/ger/intro_ger.txt", "Text/cut/ger/outro_ger.txt", "Text/main_ger.txt", "Text/main_spa.txt"]);
  assert.deepEqual(touchable(js(), JS), ["loc.json"]);
  assert.equal(linesOf(kv(), KV, "ger").find((l) => l.key === "GER_ONLY").group, "Text/main_eng.txt");
});

// ---- the plugin: registry + routes (the real route table, a described game registered next to the built-ins) ----
const APPID = "_test_described_7171";
let server, base;
before(async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { createHost } = await import("../src/plugins/host.mjs");
  const { registerDescribed } = await import("../src/described/plugin.mjs");
  await loadPlugins();
  registerDescribed(createHost("test-kv", { builtins: {}, log() {}, plugin: { name: "Test KV game", version: "1.2.0" } }), kv());
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  const store = await import("../src/translate/store.mjs");
  for (const d of [store.paths(APPID).dir, path.join(ROOT, "projects", "_backups", APPID)]) fs.rmSync(d, { recursive: true, force: true });
});
const get = async (p) => (await fetch(base + p)).json();
const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const finished = async (p) => { for (let i = 0; i < 300; i++) { const s = await get(p); if (s.finished) return s; await new Promise((r) => setTimeout(r, 50)); } throw new Error("job did not finish: " + p); };
const q = encodeURIComponent;

test("as a plugin: detected as plugin:<id> with its real engine as the label; extract, install, status, check, remove over HTTP", async () => {
  const { engineLabel, quickEngine } = await import("../src/plugins/registry.mjs");
  assert.equal(quickEngine(KV), "plugin:test-kv");
  assert.equal(engineLabel("plugin:test-kv"), "GameMaker");
  const a = await get(`/api/analyze?path=${q(KV)}&appid=${APPID}&fresh=1`);
  assert.deepEqual([a.engine.name, a.engine.label, a.recommendation.supported, a.described.slots], ["plugin:test-kv", "GameMaker", true, ["ger", "spa"]]);
  assert.deepEqual([a.described.pluginName, a.described.pluginVersion], ["Test KV game", "1.2.0"]);   // which plugin supports it (D2)
  assert.deepEqual(a.localization.locales, ["en", "de", "es"]);
  const t0 = tree(KV);

  assert.equal((await post("/api/project", { appid: APPID, name: "KV Test", analysis: a, target: "uk" })).body.extracting, true);
  assert.equal((await finished(`/api/extract-progress?appid=${APPID}`)).error, null);
  const view = (await post("/api/project", { appid: APPID, name: "KV Test", analysis: a, target: "uk" })).body.project;
  assert.equal(view.files.reduce((n, f) => n + f.entries.length, 0), 6);
  assert.equal((await post("/api/save", { appid: APPID, locale: "uk", file: "Text/main_eng.txt", key: "NAME", value: "Лицар пʼятий" })).status, 200);

  const status = () => get(`/api/install-status?appid=${APPID}&engine=${q(a.engine.name)}&root=${q(KV)}`);
  assert.deepEqual(await status(), { installed: false });
  assert.equal((await post("/api/install-runtime", { appid: APPID, analysis: a, target: "uk", slot: "spa" })).body.installing, true);
  const job = await finished(`/api/install-progress?appid=${APPID}`);
  assert.equal(job.error, null);
  assert.deepEqual([job.result.slot, job.result.count], ["spa", 1]);
  assert.match(fs.readFileSync(path.join(KV, "Text/main_spa.txt"), "utf8"), /^NAME = Лицар п’ятий$/m);   // ʼ goes into the game as ’
  const s = await status();
  assert.deepEqual([s.installed, s.info.slot, s.info.lines], [true, "spa", 1]);
  // the check refuses while a translation is in
  assert.equal((await post("/api/install-check", { appid: APPID, analysis: a, slot: "ger" })).body.checking, true);
  const busy = await finished(`/api/install-check-progress?appid=${APPID}`);
  assert.deepEqual([busy.result.ok, busy.result.steps.at(-1).id], [false, "free"]);
  assert.equal((await post("/api/uninstall-runtime", { appid: APPID, analysis: a })).body.uninstalled, true);
  assert.equal(sameTree(t0, tree(KV)), true);
  // now the check runs through
  await post("/api/install-check", { appid: APPID, analysis: a, slot: "ger" });
  const ok = await finished(`/api/install-check-progress?appid=${APPID}`);
  assert.equal(ok.result.ok, true, JSON.stringify(ok.result.steps));
  assert.equal(sameTree(t0, tree(KV)), true);
  // an engine without a check says so
  assert.deepEqual((await post("/api/install-check", { appid: APPID, analysis: { engine: { name: "Unity" } } })).body, { supported: false });
});

// ---- the pilot descriptions on COPIES of the real games' files (the games are only read) ----
const PILOTS = [
  { plugin: "game-morbid", root: "a:/games/steam/steamapps/common/Morbid", copy: ["morbid_localisation.txt"], stub: ["Morbid - The Seven Acolytes.exe"], lines: 995, groups: 51 },
  { plugin: "game-sword-of-the-necromancer", root: "a:/games/steam/steamapps/common/SwordOfTheNecromancer", copy: ["Texts"], stub: ["SOTN.exe"], lines: 1696, groups: 22 },
];
for (const g of PILOTS) {
  test(`pilot ${g.plugin}: the real text is found, and the check passes in every slot on a copy`, { skip: !fs.existsSync(g.root) }, () => {
    const r = readDescription(path.join(ROOT, "examples", g.plugin), "game.json");
    assert.equal(r.ok, true, r.errors.join("; "));
    const copy = path.join(tmp, g.plugin);
    for (const c of g.copy) fs.cpSync(path.join(g.root, c), path.join(copy, c), { recursive: true });
    for (const s of g.stub) put(copy, s, "");
    const ex = extractDescribed(r.desc, copy);
    assert.deepEqual([ex.files.reduce((n, f) => n + f.entries.length, 0), ex.files.length], [g.lines, g.groups]);
    const t0 = tree(copy);
    for (const slot of r.desc.slots) {
      const c = checkDescribed(r.desc, copy, { slot, by: "plugin:pilot" });
      assert.equal(c.ok, true, `${slot}: ${JSON.stringify(c.steps.filter((s) => !s.ok))}`);
    }
    assert.equal(sameTree(t0, tree(copy)), true);
  });
}

test("DEF-147: a translation starting with a space in a `KEY = value` file reads back as written", () => {
  const tpl = "A = Hello\nB = (dead)\nC=Quit\n";
  for (const v of [" (мертвий)", "(мертвий)", "(мертвий) ", "  two", " ", ""]) {
    const w = writeKeyValue(tpl, new Map([["B", v], ["C", v]]));
    const back = new Map(readKeyValue(w.text).map((r) => [r.key, r.value]));
    assert.equal(back.get("B"), v, JSON.stringify(v) + " in `B = `");
    assert.equal(back.get("C"), v, JSON.stringify(v) + " in `C=`");
  }
});
