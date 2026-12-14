// The project store keeps the translator's work (inventory 4b, 2026-12-04): a re-extraction that finds nothing keeps a
// project with text (DEF-30); a text key regrouped into another file takes everything it had along, so a save, a tick,
// un-skip and clear reach it (DEF-31); a locale name that only becomes Russian on disk ("ru/") is refused, and a copy's
// Russian file is never written back (DEF-32); an unreadable file is moved aside, never written over (DEF-33); an
// imported .json writes only non-empty text (DEF-45); a damaged copy is refused whole (DEF-46); auto-translate's save
// leaves a line translated meanwhile as it is (DEF-51); an unreadable shots.json or team.json is moved aside too (DEF-52).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { isRussian, NO_RUSSIAN } from "../src/translate/russian.mjs";
import { nothingFound } from "../src/server/extract.mjs";
import { ROOT } from "../src/root.mjs";
import * as shots from "../src/shots/store.mjs";
import { teamState } from "../src/team/team.mjs";

const id = (n) => `_test_safety_${n}_${process.pid}`;
const used = [];
const app = (n) => { const a = id(n); used.push(a); return a; };
after(() => {
  for (const a of used) {
    fs.rmSync(store.paths(a).dir, { recursive: true, force: true });
    fs.rmSync(path.join(ROOT, "projects", "_backups", a), { recursive: true, force: true });
  }
});
const line = (view, file, key) => view.files.find((f) => f.file === file)?.entries.find((e) => e.key === key);

test("an extraction that finds nothing keeps a project with text; a first look gets the sample (DEF-30)", () => {
  const A = app("empty");
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "start", source: "Start" }] }] });
  store.setEntry(A, "uk", "UI", "start", "Почати");
  assert.equal(nothingFound(A, "G", {}), true);
  const v = store.buildView(A, "uk");
  assert.deepEqual([v.sample, line(v, "UI", "start").target, store.hasReal(A)], [false, "Почати", true]);
  const B = app("first");
  assert.equal(nothingFound(B, "G", {}), false);
  assert.equal(store.getGame(B).sample, true);
});

test("a text key regrouped into another file takes its translation, ticks, mark and skip along — and the writers reach them (DEF-31)", () => {
  const A = app("regroup");
  const k = store.textKey("Goodbye"), s = store.textKey("Skip me");
  store.setSource(A, "G", { files: [{ file: "Phrases", entries: [{ key: k, source: "Goodbye" }, { key: s, source: "Skip me" }] }] });
  store.setEntry(A, "uk", "Phrases", k, "Бувай", { mt: true });
  store.addProofRound(A, "uk");
  store.setProof(A, "uk", "Phrases", k, 0, true);
  store.setSkip(A, "uk", "Phrases", s, true);
  store.setSource(A, "G", { files: [{ file: "Dialogue", entries: [{ key: k, source: "Goodbye" }, { key: s, source: "Skip me" }] }] });
  const loc = store.getLocale(A, "uk");
  assert.deepEqual([loc.entries.Phrases?.[k], loc.entries.Dialogue?.[k], loc.mt.Dialogue?.[k], loc.proof.Dialogue?.[k], loc.skip.Dialogue?.[s]],
    [undefined, "Бувай", true, [true], true], "moved to the new group");
  store.setEntry(A, "uk", "Dialogue", k, "До зустрічі");
  store.setProof(A, "uk", "Dialogue", k, 0, false);
  store.setSkip(A, "uk", "Dialogue", s, false);
  let v = store.buildView(A, "uk");
  assert.deepEqual([line(v, "Dialogue", k).target, !!line(v, "Dialogue", k).mt, line(v, "Dialogue", k).proof, !!line(v, "Dialogue", s).skip],
    ["До зустрічі", false, [false], false]);
  store.clearLocale(A, "uk", "Dialogue");
  v = store.buildView(A, "uk");
  assert.equal(line(v, "Dialogue", k).target, "");
});

test("a locale name that only becomes Russian on disk is refused; a copy's Russian file is never written back (DEF-32)", () => {
  for (const c of ["ru/", "r/u", "/ru", "r\\u", " ru "]) assert.equal(isRussian(c), true, c);
  assert.equal(isRussian("uk"), false);
  const A = app("ru");
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "start", source: "Start" }] }] });
  for (const c of ["ru/", "r/u"]) assert.throws(() => store.setEntry(A, c, "UI", "start", "x"), new RegExp(NO_RUSSIAN.slice(0, 20)));
  const dir = store.paths(A).localesDir;
  assert.equal(fs.existsSync(path.join(dir, "ru.json")), false);
  // a file that got here another way is no language of the project, and a re-extraction still works
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "ru.json"), JSON.stringify({ meta: { target: "ru" }, entries: { UI: { start: "x" } } }));
  assert.deepEqual(store.listLocales(A), []);
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "start", source: "Start!" }] }] });
  fs.rmSync(path.join(dir, "ru.json"));
  // a copy carrying locales/ru.json (and its comments) — restored without them
  store.setEntry(A, "uk", "UI", "start", "Почати");
  const copy = store.exportProject(A);
  copy.files["locales/ru.json"] = { meta: { target: "ru" }, entries: { UI: { start: "x" } } };
  copy.files["comments-ru.json"] = { version: 1, lines: {} };
  store.importProject(A, copy);
  assert.deepEqual([fs.existsSync(path.join(dir, "ru.json")), fs.existsSync(path.join(store.paths(A).dir, "comments-ru.json")), store.listLocales(A)],
    [false, false, ["uk"]]);
});

test("an unreadable locale is moved aside, never written over by the next save (DEF-33)", () => {
  const A = app("damaged");
  store.setSource(A, "G", { files: [{ file: "UI", entries: Array.from({ length: 50 }, (_, i) => ({ key: `k${i}`, source: `Line ${i}` })) }] });
  store.setEntries(A, "uk", Array.from({ length: 50 }, (_, i) => ({ file: "UI", key: `k${i}`, value: `Рядок ${i}` })));
  const f = path.join(store.paths(A).localesDir, "uk.json");
  const whole = fs.readFileSync(f);
  fs.writeFileSync(f, whole.subarray(0, whole.length - 20));                     // a file cut off at its end
  const v = store.buildView(A, "uk");
  assert.equal(line(v, "UI", "k0").target, "");
  const aside = fs.readdirSync(store.paths(A).localesDir).filter((n) => n.startsWith("uk.json.damaged-"));
  assert.equal(aside.length, 1);
  store.setEntry(A, "uk", "UI", "k0", "Нове");
  assert.ok(fs.readFileSync(path.join(store.paths(A).localesDir, aside[0])).equals(whole.subarray(0, whole.length - 20)), "every byte kept");
  assert.deepEqual(store.listLocales(A), ["uk"]);
});

// A .json from outside (the game page's ⋯ → import): only a non-empty string is a translation (DEF-45)
test("an imported .json never writes an empty or non-text value over a line, nor reads a string as a group (DEF-45)", () => {
  const A = app("import");
  store.setSource(A, "G", { files: [{ file: "menu", entries: [{ key: "a", source: "Play" }, { key: "b", source: "Quit" }, { key: "c", source: "Back" }, { key: "d", source: "Next" }] }] });
  store.setEntry(A, "uk", "menu", "a", "Грати");
  store.setSkip(A, "uk", "menu", "c", true);
  const r = store.importLocale(A, "uk", { entries: { menu: { a: "", b: 7, c: null, d: "Далі" }, other: "abc" } }, "overlay", { unskip: true });
  assert.equal(r.skipped, 4, "a, b, c and the string group");
  const l = store.getLocale(A, "uk");
  assert.deepEqual(l.entries, { menu: { a: "Грати", d: "Далі" } });
  assert.equal(l.skip?.menu?.c, true, "an empty value does not un-skip a line");
});

// A copy cut off while it was made: refused whole, nothing written, the copy left as it is (DEF-46)
test("a copy with a damaged file is refused and changes nothing — again on a second try (DEF-46)", () => {
  const A = app("damaged-copy");
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "start", source: "Start" }] }] });
  store.setEntry(A, "uk", "UI", "start", "Почати");
  store.snapshot(A, "test");
  const [copy] = store.listSnapshots(A);
  const dir = path.join(ROOT, "projects", "_backups", A, copy.id);
  fs.writeFileSync(path.join(dir, "locales", "uk.json"), '{"entries": {"UI": {"sta');   // cut off
  store.setEntry(A, "uk", "UI", "start", "Розпочати");
  for (let i = 0; i < 2; i++) assert.throws(() => store.restoreSnapshot(A, copy.id), /damaged \(locales\/uk\.json\)/);
  assert.equal(line(store.buildView(A, "uk"), "UI", "start").target, "Розпочати", "the project's translation untouched");
  assert.ok(fs.existsSync(path.join(dir, "locales", "uk.json")), "the copy's file not moved");
});

test("auto-translate's save (ifEmpty) leaves a line translated meanwhile as it is and says what it holds (DEF-51)", () => {
  const A = app("ifempty");
  const D = "menu", T = store.textKey("Back");
  store.setSource(A, "G", { files: [{ file: D, entries: [{ key: "a", source: "Play" }, { key: "b", source: "Quit" }, { key: T, source: "Back" }] }, { file: "ui", entries: [] }] });
  store.setEntry(A, "uk", D, "a", "Грати");                                  // a teammate's line came in during the run
  store.setEntry(A, "uk", "ui", T, "Назад", { mt: true });                   // a text key's translation in another group
  assert.deepEqual(store.setEntry(A, "uk", D, "a", "Відтворити", { mt: true, ifEmpty: true }), { ok: true, kept: { value: "Грати", mt: false } });
  assert.deepEqual(store.setEntry(A, "uk", D, T, "Повернутися", { mt: true, ifEmpty: true }).kept, { value: "Назад", mt: true }, "found in any group, as the view finds it");
  assert.deepEqual(store.setEntry(A, "uk", D, "b", "Вийти", { mt: true, ifEmpty: true }), { ok: true }, "an empty line is saved");
  const r = store.setEntries(A, "uk", [{ file: D, key: "a", value: "Старт", mt: true }, { file: D, key: "b", value: "Вихід", mt: true }], { ifEmpty: true });
  assert.deepEqual(r, { ok: true, saved: 0, kept: [{ file: D, key: "a", value: "Грати", mt: false }, { file: D, key: "b", value: "Вийти", mt: true }] });
  const l = store.getLocale(A, "uk");
  assert.deepEqual([l.entries[D].a, l.entries[D].b, l.mt?.[D]?.a], ["Грати", "Вийти", undefined], "nothing written over, the mark not changed");
  assert.deepEqual(store.setEntries(A, "uk", [{ file: D, key: "a", value: "Старт" }]), { ok: true, saved: 1 }, "without it a save is a save");
});

test("an unreadable shots.json or team.json is moved aside, as a project's own files are (DEF-52)", () => {
  const A = app("aside");
  store.setSource(A, "G", { files: [{ file: "menu", entries: [{ key: "a", source: "Play" }] }] });
  const dir = store.paths(A).dir, cut = '{"version":1,"shots":{"0123456789ab":{"at":1';
  fs.writeFileSync(path.join(dir, "shots.json"), cut);
  fs.writeFileSync(path.join(dir, "team.json"), cut);
  assert.deepEqual(shots.getShots(A), { shots: {}, lines: {} });
  assert.equal(teamState(A), null);
  const left = fs.readdirSync(dir).filter((n) => n.includes(".damaged-")).sort();
  assert.deepEqual(left.map((n) => n.replace(/\.damaged-.*/, "")), ["shots.json", "team.json"], "moved aside, not left to be written over");
  for (const n of left) assert.equal(fs.readFileSync(path.join(dir, n), "utf8"), cut, "every byte kept");
});

// inventory 10a (2026-12-05): a locked file, a copy's damaged locale, a removed line's marks, "__proto__" / "constructor"
test("a file that is there but won't open (EBUSY) is not read as empty: tried again, then the save fails and nothing is written over (DEF-136)", () => {
  const A = app("locked");
  store.setSource(A, "G", { files: [{ file: "UI", entries: Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, source: `Line ${i}` })) }] });
  store.setEntries(A, "uk", Array.from({ length: 5 }, (_, i) => ({ file: "UI", key: `k${i}`, value: `Рядок ${i}` })));
  const f = path.resolve(store.paths(A).localesDir, "uk.json"), real = fs.readFileSync;
  let busy = 0;
  fs.readFileSync = function (p, ...rest) {
    if (busy > 0 && path.resolve(String(p)) === f) { busy--; throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" }); }
    return real.call(this, p, ...rest);
  };
  try {
    busy = 2;                                                     // a lock gone in a moment: read on the third try
    store.setEntry(A, "uk", "UI", "k0", "Нове");
    busy = 1000;                                                  // a lock that stays
    assert.throws(() => store.setEntry(A, "uk", "UI", "k1", "Інше"), /could not read uk\.json \(EBUSY\)/);
    assert.doesNotThrow(() => store.listProjects("uk"), "the library leaves a held project out, it doesn't fail");
  } finally { fs.readFileSync = real; }
  const l = store.getLocale(A, "uk");
  assert.deepEqual([Object.keys(l.entries.UI).length, l.entries.UI.k0, l.entries.UI.k1], [5, "Нове", "Рядок 1"]);
  assert.deepEqual(fs.readdirSync(store.paths(A).localesDir).filter((n) => n.includes(".damaged-")), [], "a held file is not moved aside");
  assert.deepEqual(store.getLocale(A, "fr").entries, {}, "a missing file is still an empty locale");
});

test("the copies' list leaves a copy's cut-off locale where it is; a copy with a moved-aside file is refused (DEF-137)", () => {
  const A = app("copy-aside");
  store.setSource(A, "G", { files: [{ file: "UI", entries: [{ key: "start", source: "Start" }] }] });
  store.setEntry(A, "uk", "UI", "start", "Почати");
  store.snapshot(A, "test");
  const [copy] = store.listSnapshots(A);
  const loc = path.join(ROOT, "projects", "_backups", A, copy.id, "locales", "uk.json"), whole = fs.readFileSync(loc);
  fs.writeFileSync(loc, whole.subarray(0, whole.length - 10));            // cut off
  store.setEntry(A, "uk", "UI", "start", "Розпочати");
  store.snapshot(A, "merge");                                              // lists the copies to prune them
  assert.ok(fs.existsSync(loc), "the copy's file is where it was");
  assert.equal(store.listSnapshots(A).find((c) => c.id === copy.id).damaged, true);
  assert.throws(() => store.restoreSnapshot(A, copy.id), /damaged \(locales\/uk\.json\)/);
  fs.renameSync(loc, `${loc}.damaged-20261205-000000000`);                // moved aside by an older LocaForge
  assert.throws(() => store.restoreSnapshot(A, copy.id), /damaged \(locales\/uk\.json\.damaged-/);
  assert.equal(line(store.buildView(A, "uk"), "UI", "start").target, "Розпочати", "the project's translation untouched");
});

test("a removed line's skip, dismissed checks, AI-review mark and comments stay off other groups' lines of the same text; the same line keeps them (DEF-138)", () => {
  const A = app("marks"), EXIT = store.textKey("Exit");
  store.setSource(A, "G", { files: [
    { file: "Debug", entries: [{ key: "back", source: "Back" }, { key: "reset", source: "Reset" }, { key: "close", source: "Close" }] },
    { file: "Menu", entries: [{ key: "m_back", source: "Back" }, { key: "m_reset", source: "Reset" }, { key: "m_close", source: "Close" }] },
    { file: "Old", entries: [{ key: "hint", source: "Hint" }, { key: EXIT, source: "Exit" }] }] });
  store.setSkip(A, "uk", "Debug", "back", true);
  store.setSkip(A, "uk", "Debug", "reset", true);
  store.setEntry(A, "uk", "Debug", "close", "Закрити");
  store.setQa(A, "uk", { ignore: { "Debug|reset": ["placeholders"], "Old|hint": ["numbers"] } });
  store.setReviewFile(A, "uk", "Debug", { reviewed: ["close"] });
  store.commentLine(A, "uk", "Debug", "back", { add: { text: "debug only" } });
  store.setSkip(A, "uk", "Old", "hint", true);
  store.setSkip(A, "uk", "Old", EXIT, true);
  store.setSource(A, "G", { files: [
    { file: "Menu", entries: [{ key: "m_back", source: "Back" }, { key: "m_reset", source: "Reset" }, { key: "m_close", source: "Close" }] },
    { file: "UI/Old", entries: [{ key: "hint", source: "Hint" }] },                // the group renamed: the same key
    { file: "Main", entries: [{ key: "exit", source: "Exit" }] }] });             // a text key's line given its real key
  const v = store.buildView(A, "uk"), qa = store.getQa(A, "uk").ignore;
  assert.deepEqual([line(v, "Menu", "m_back").skip, line(v, "Menu", "m_reset").skip], [undefined, undefined], "the menu's lines are still work");
  assert.deepEqual([qa["Menu|m_reset"], store.getReviews(A, "uk").Menu, store.getComments(A, "uk")["Menu\u0000m_back"]], [undefined, undefined, undefined]);
  assert.equal(line(v, "Menu", "m_close").target, "Закрити", "the translation is still offered there");
  assert.deepEqual([line(v, "UI/Old", "hint").skip, qa["UI/Old|hint"], line(v, "Main", "exit").skip], [true, ["numbers"], true], "the same line keeps them");
  assert.equal(store.progress(A, "uk").total, 3);
});

test("a key named constructor or toString is not read as translated; a \"__proto__\" group or key never reaches Object.prototype (DEF-139)", () => {
  const A = app("proto");
  store.setSource(A, "G", { files: [{ file: "a", entries: [{ key: "constructor", source: "Build" }, { key: "toString", source: "Text" }, { key: "x", source: "X" }] }] });
  store.setEntry(A, "uk", "a", "x", "Ікс");
  const v = store.buildView(A, "uk");
  assert.deepEqual([line(v, "a", "constructor").target, line(v, "a", "toString").target, line(v, "a", "constructor").proof], ["", "", []]);
  assert.deepEqual([store.progress(A, "uk").translated, store.translatedLines(A, "uk").length], [1, 1]);
  const r = store.importLocale(A, "uk", JSON.parse('{"entries":{"__proto__":{"polluted":"yes"},"a":{"__proto__":"no","toString":"Текст"}}}'));
  assert.equal(({}).polluted, undefined, "Object.prototype untouched");
  assert.equal(r.skipped, 2);
  assert.equal(line(store.buildView(A, "uk"), "a", "toString").target, "Текст");
  assert.equal(store.setEntry(A, "uk", "__proto__", "polluted", "так"), null);
  assert.equal(store.setSkip(A, "uk", "__proto__", "polluted", true), null);
  assert.equal(({}).polluted, undefined);
  store.importLocale(A, "uk", { entries: { a: { constructor: "Збудувати" } } }, "fill");
  assert.equal(line(store.buildView(A, "uk"), "a", "constructor").target, "Збудувати", "fill: an Object key is not \"already translated\"");
  // a re-extraction: "valueOf" re-keyed inside its group does not come out "not for translation" (Object's function)
  store.setSource(A, "G", { files: [{ file: "a", entries: [{ key: "constructor", source: "Build" }, { key: "toString", source: "Text" }, { key: "x", source: "X" }, { key: "valueOf", source: "Value" }] }] });
  store.setSource(A, "G", { files: [{ file: "a", entries: [{ key: "constructor", source: "Build" }, { key: "toString", source: "Text" }, { key: "x", source: "X" }, { key: "k_value", source: "Value" }] }] });
  assert.deepEqual([line(store.buildView(A, "uk"), "a", "k_value").skip, store.getLocale(A, "uk").src.a?.k_value], [undefined, undefined]);
});
