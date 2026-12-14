// LocaForge never works with Russian (the author's rule, 2026-10-10; src/translate/russian.mjs): never a source, a
// target or an install slot — the automatic source picks of Unity / Unreal / Godot, a game description, the store and
// the routes through the real route table.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { isRussian, notRussian, NO_RUSSIAN } from "../src/translate/russian.mjs";
import { pickSource } from "../src/server/extract.mjs";
import { chooseSource } from "../src/unreal/pakextract.mjs";
import { pickSourceTranslation } from "../src/godot/extract.mjs";
import { validateDescription } from "../src/described/describe.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const APP = `_test_no_russian_${process.pid}`;
let server, base;
before(async () => {
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test("what counts as Russian: ru in any form, rus, the name — not Rusyn, Rundi or Romanian", () => {
  for (const c of ["ru", "RU", "ru-RU", "ru_RU", "rus", "Russian", " ru "]) assert.equal(isRussian(c), true, c);
  for (const c of ["uk", "uk-UA", "rue", "run", "ro", "en", "", null, undefined]) assert.equal(isRussian(c), false, String(c));
  // a display name as a game or a tool may give it (DEF-50): with a region, in Russian itself
  for (const c of ["Russian (Russia)", "russian russia", "Русский", "русский (Россия)", "Русский язык"]) assert.equal(isRussian(c), true, c);
  for (const c of ["Rusyn", "Ruthenian", "Українська", "Ukrainian (Ukraine)"]) assert.equal(isRussian(c), false, c);
  // its name in other languages, a compact code (inventory 20) — tools/raw_lang.py is_russian the same
  for (const c of ["ruRU", "Russia", "Russe", "Russo", "Ruso", "Russisch", "Russkij", "Russkiy", "Rusia", "Rosyjski", "Російська", "Russe (Russie)"]) assert.equal(isRussian(c), true, c);
  for (const c of ["rumu", "RUNS", "Rust", "Rumantsch", "Rundi", "enUS", "Prussian"]) assert.equal(isRussian(c), false, c);
  assert.equal(isRussian("1", "ru"), true, "a game's own slot code with the ISO code beside it");
  assert.deepEqual(notRussian(["en", "ru", "ru-RU", "uk", "rus"]), ["en", "uk"]);
});

test("the automatic source is never Russian: Unity, Unreal (not even the user's old pick or the native culture), Godot", () => {
  assert.equal(pickSource(["ru", "de"]), "de");
  assert.equal(pickSource(["ru", "en-US"]), "en");
  assert.equal(pickSource(["ru"]), "en");
  assert.deepEqual(chooseSource(["ru", "de"], { sourceCulture: "ru", nativeCulture: "ru" }), { source: "de", guessed: true });
  assert.deepEqual(chooseSource(["ru-RU", "fr", "en"], { nativeCulture: "ru-RU" }), { source: "en", guessed: false });
  assert.equal(chooseSource(["ru"]).source, "en");
  const t = (l) => ({ path: `loc/text.${l}.translation` });
  assert.equal(pickSourceTranslation([t("ru"), t("fr")]).path, "loc/text.fr.translation");
  assert.equal(pickSourceTranslation([t("ru"), t("en")]).path, "loc/text.en.translation");
  assert.equal(pickSourceTranslation([t("ru")]), null);
});

test("a game description: a Russian source is refused, a Russian slot is never offered", () => {
  const desc = (patch) => ({ format: "locaforge-game", version: 1, name: "T", match: { files: ["a.txt"] }, source: "en",
    languages: { en: "en", de: "de", ru: "ru", r2: "ru" }, text: [{ files: "t_{lang}.txt", format: "keyvalue" }], ...patch });
  assert.deepEqual(validateDescription(desc()).desc.slots, ["de"], "the default slots: every language but the source and Russian");
  assert.deepEqual(validateDescription(desc({ slots: ["ru", "de", "r2"] })).desc.slots, ["de"], "listed, still not offered");
  assert.match(validateDescription(desc({ source: "ru" })).errors.join(" | "), /never Russian/);
  assert.match(validateDescription(desc({ slots: ["ru"] })).errors.join(" | "), /Russian was the only one/);
});

test("the store never writes a Russian translation", () => {
  store.setSource(APP, "No Russian", { source: "en", files: [{ file: "g", entries: [{ key: "k", source: "Hello" }] }] });
  assert.throws(() => store.setEntry(APP, "ru", "g", "k", "x"), { message: NO_RUSSIAN });
  assert.ok(store.setEntry(APP, "uk", "g", "k", "Привіт"));
  assert.equal(fs.existsSync(path.join(store.paths(APP).localesDir, "ru.json")), false);
});

test("HTTP: a Russian source, target or slot is refused with the reason", async () => {
  const refused = (r) => { assert.equal(r.status, 400); assert.equal(r.body.russian, true); assert.equal(r.body.error, NO_RUSSIAN); };
  refused(await post("/api/source-language", { appid: APP, source: "ru" }));
  refused(await post("/api/translate", { text: "Привет", from: "ru", to: "uk" }));
  refused(await post("/api/translate", { text: "Hello", from: "en", to: "ru" }));
  const get = await fetch(`${base}/api/translate?text=x&from=ru-RU`);
  assert.equal(get.status, 400);
  refused(await post("/api/translate-batch", { texts: ["Hello"], from: "en", to: "ru" }));
  refused(await post("/api/project", { appid: APP, target: "ru" }));
  refused(await post("/api/save", { appid: APP, locale: "ru", file: "g", key: "k", value: "x" }));
  refused(await post("/api/save-many", { appid: APP, locale: "ru", items: [] }));
  refused(await post("/api/install-runtime", { appid: APP, analysis: {}, target: "uk", slot: "ru" }));
  refused(await post("/api/install-unreal", { appid: APP, analysis: {}, target: "uk", slot: "ru-RU" }));
  refused(await post("/api/install-check", { appid: APP, analysis: {}, slot: "rus" }));
  assert.equal(store.getGame(APP).sourceOverride, undefined, "the refused pick isn't stored");
});
