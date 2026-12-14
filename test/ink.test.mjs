// inkcpp stories (src/ink/): the binary read and written (strings, the STR / TAG payloads moved), a string's parts, which
// strings are text (the game's own translations decide), a story written with a translation — then the Godot path end to
// end on a .pck built here (extract → install over a slot with the story → read back → removed byte for byte), and the
// real Until Then: the English story with each shipped language's strings written in = that language's file.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { parseInkb, writeInkb, stringUse, COMMANDS } from "../src/ink/inkb.mjs";
import { partsOf, storyLines, writeStory, storyFiles, storyKey, storyGroup, isStoryKey } from "../src/ink/story.mjs";
import { extractGodotText } from "../src/godot/extract.mjs";
import { inkJsonFiles, inkJsonStrings } from "../src/ink/json.mjs";
import { installGodot, uninstallGodot } from "../src/godot/install.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { spawnSync } from "node:child_process";
import { buildPackage } from "../src/package/build.mjs";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";

const STR = 0, NEWLINE = 7, TAG = 10, DIVERT = 11, DONE = 15, START = 71, END = 72;   // Until Then's numbering (inkbin 0)
/** A story as inkcpp writes it (inkbin 0): `code` = [[command, flag, payload?]] — a STR / TAG payload is a string's index. */
function inkb(strings, code) {
  const head = Buffer.from([1, 0, 20, 0, 0, 0, 0, 0, 0, 0]), offs = [];
  let off = 0;
  const table = strings.length ? Buffer.concat(strings.flatMap((s) => { offs.push(off); const b = Buffer.from(s, "utf8"); off += b.length + 1; return [b, Buffer.from([0])]; }).concat([Buffer.from([0])])) : Buffer.from([0]);
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const rest = [u32(0xffffffff), u32(0), u32(0xffffffff), u32(0x1234), u32(0), u32(0xffffffff)];   // no lists · no containers · one hash
  const instr = code.map(([c, f, p]) => (p === undefined ? Buffer.from([c, f]) : Buffer.concat([Buffer.from([c, f]), u32(c === STR || c === TAG ? offs[p] : p)])));
  return Buffer.concat([head, table, ...rest, ...instr]);
}
const SCENE = ["type: \"scene\"", "Louise: How's[.] the deck?", "What do you mean?", "$ say_timed %Mark 2 \"Uh[..]-oh.\"", "$ play_sound Intro", "Mark: Okay.", ":: Back to work."];
const CODE = [[START, 0, 0], [TAG, 0, 0], [STR, 0, 1], [NEWLINE, 0], [STR, 0, 2], [NEWLINE, 0], [STR, 0, 3], [NEWLINE, 0], [STR, 0, 4],
  [NEWLINE, 0], [STR, 0, 5], [DIVERT, 0, 6], [STR, 0, 6], [NEWLINE, 0], [END, 0, 0], [DONE, 0]];
const DE = ["type: \"scene\"", "Louise: Wie läuft[.] die Präsentation?", "Was meinst du?", "$ say_timed %Mark 2 \"Oh[..]-oh.\"", "$ play_sound Intro", "Mark: Okay.", ":: Zurück an die Arbeit."];

test("the binary: strings, the tag and the outputs; a rewrite moves every STR / TAG payload and keeps the rest", () => {
  const b = inkb(SCENE, CODE), p = parseInkb(b);
  assert.deepEqual(p.strings.map((s) => s.text), SCENE);
  const use = stringUse(p);
  assert.deepEqual([[...use.tags], [...use.out].sort()], [[0], [1, 2, 3, 4, 5, 6]]);
  const longer = SCENE.map((s, i) => (i === 1 ? "Louise: a much, much longer line than before" : s));
  const w = writeInkb(b, longer, p), q = parseInkb(w);
  assert.deepEqual(q.strings.map((s) => s.text), longer);
  assert.deepEqual(q.refs.map((r) => r.index), p.refs.map((r) => r.index), "every reference names the same string");
  assert.equal(w.length - b.length, Buffer.byteLength(longer[1]) - Buffer.byteLength(SCENE[1]));
  // empty or NUL-holding strings would end the table: the original stays
  assert.deepEqual(parseInkb(writeInkb(b, SCENE.map((s, i) => (i === 2 ? "" : i === 5 ? "a\u0000b" : s)))).strings.map((s) => s.text), SCENE);
  assert.throws(() => writeInkb(b, SCENE.slice(1)), /7 strings expected/);
});

test("the binary: refused when it isn't one this reader knows — a command out of range, a STR naming no string, a cut file", () => {
  assert.throws(() => parseInkb(inkb(SCENE, [[99, 0]])), /unknown command 99/);
  const bad = inkb(SCENE, [[STR, 0, 1]]); bad.writeUInt32LE(3, bad.length - 4);                // into the middle of a string
  assert.throws(() => parseInkb(bad), /names no string/);
  assert.throws(() => parseInkb(inkb(SCENE, CODE).subarray(0, -3)), /cut by the end|unknown command/);
  const other = inkb(SCENE, CODE); other.writeUInt32LE(7, 6);
  assert.throws(() => parseInkb(other), /inkbin version 7/);
  assert.ok(COMMANDS[0].length === 2 && COMMANDS[1].length === 1);
});

test("a string's parts: a speaker, a thought, a command's quoted text (closed or left open), a plain line; nothing to translate → null", () => {
  assert.deepEqual(partsOf("Louise: How's[.] the deck?"), { kind: "speaker", prefix: "Louise: ", text: "How's[.] the deck?", suffix: "", speaker: "Louise" });
  assert.deepEqual(partsOf(":: Back to work."), { kind: "thought", prefix: ":: ", text: "Back to work.", suffix: "" });
  assert.deepEqual(partsOf("$ say_timed %Mark 2 \"Uh[..]-oh.\""), { kind: "command", verb: "say_timed", prefix: "$ say_timed %Mark 2 \"", text: "Uh[..]-oh.", suffix: "\"", speaker: "Mark" });
  assert.deepEqual(partsOf("$ KLC_say Eiri \"It's nice meeting you, "), { kind: "command", verb: "KLC_say", prefix: "$ KLC_say Eiri \"", text: "It's nice meeting you, ", suffix: "", speaker: "Eiri" });
  assert.equal(partsOf("$ rw.add_box \"Quick bite\" 0.2").suffix, "\" 0.2");
  assert.deepEqual(partsOf("What do you mean?"), { kind: "text", prefix: "", text: "What do you mean?", suffix: "" });
  for (const s of ["$ play_sound Intro", "$ wait 1.5", "Mark: ", ":: ", "{0}"]) assert.equal(partsOf(s), null, s);
});

test("which strings are text: what the game's own translations changed; a 'name' a translation changed is no speaker", () => {
  const b = inkb(SCENE, CODE);
  const { lines } = storyLines(b, [inkb(DE, CODE)]);
  assert.deepEqual(lines.map((l) => [l.source, l.speaker ?? null]), [
    ["How's[.] the deck?", "Louise"], ["What do you mean?", null], ["Uh[..]-oh.", "Mark"], ["Back to work.", null]]);   // "Mark: Okay." kept by German
  assert.equal(lines[0].key, storyKey("Louise: How's[.] the deck?"));
  assert.equal(lines[2].ctx, "$ say_timed %Mark 2 \"…\"");
  assert.match(lines[3].note, /thought/);
  // no translations: every string with a real word, a command only for its quotes
  assert.deepEqual(storyLines(b).lines.map((l) => l.source), ["How's[.] the deck?", "What do you mean?", "Uh[..]-oh.", "Okay.", "Back to work."]);
  // a translation that changes the "name": the whole string is the text
  const note = ["type", "Note: Remember the deck", "x"], code = [[TAG, 0, 0], [STR, 0, 1], [STR, 0, 2]];
  const r = storyLines(inkb(note, code), [inkb(["type", "Hinweis: Denk an die Folien", "x"], code)]);
  assert.deepEqual(r.lines.map((l) => [l.source, l.speaker ?? null]), [["Note: Remember the deck", null]]);
  // a translation with another number of strings can't be compared by place: a string left as it is in it is no text
  // ("Mark: Okay." stays), the rest is (DEF-159); with no translation at all every string with a word is
  assert.deepEqual(storyLines(b, [inkb(DE.slice(0, 6), CODE.slice(0, 11))]).lines.map((l) => l.source),
    ["How's[.] the deck?", "What do you mean?", "Uh[..]-oh.", "Back to work."]);
});

test("a scene whose game translations are an older revision (another string count): ids and expressions are no lines (DEF-159)", () => {
  const en = ["type: \"scene\"", "MarkBorja", "Hey Mark!", "wink", "What now?", "Mark: Okay."], code = [[START, 0, 0], [TAG, 0, 0], [STR, 0, 1], [STR, 0, 2], [STR, 0, 3], [STR, 0, 4], [STR, 0, 5], [DONE, 0]];
  const old = ["type: \"scene\"", "MarkBorja", "Hallo Mark!", "wink", "Was nun?", "Mark: Okay.", "an extra line"], oldCode = [...code.slice(0, 7), [STR, 0, 6], [DONE, 0]];
  const fr = ["type: \"scene\"", "MarkBorja", "Salut Mark !", "wink", "Quoi maintenant ?", "Mark : D'accord.", "encore"];
  const { lines } = storyLines(inkb(en, code), [inkb(old, oldCode), inkb(fr, oldCode)]);
  assert.deepEqual(lines.map((l) => l.source), ["Hey Mark!", "What now?", "Okay."]);   // "Mark: Okay." French changed it
  assert.equal(lines[2].speaker, "Mark");
});

test("a story written with a translation: the line's place only, the speaker and the command kept, a quote in a command as « »", () => {
  const b = inkb(SCENE, CODE), lines = storyLines(b).lines, by = new Map(lines.map((l) => [l.key, l]));
  const tr = { "How's[.] the deck?": "Як там[.] презентація?", "Uh[..]-oh.": "Ой[..]-ой, \"біда\"." };
  const w = writeStory(b, (k) => { const l = by.get(k); return l && tr[l.source] ? { source: l.source, target: tr[l.source] } : null; });
  assert.equal(w.count, 2);
  const out = parseInkb(w.buffer).strings.map((s) => s.text);
  assert.equal(out[1], "Louise: Як там[.] презентація?");
  assert.equal(out[3], "$ say_timed %Mark 2 \"Ой[..]-ой, «біда».\"");
  assert.deepEqual([out[0], out[2], out[4], out[5]], [SCENE[0], SCENE[2], SCENE[4], SCENE[5]]);
  // a line whose source isn't in the string any more (the game changed it): left alone
  assert.equal(writeStory(b, (k) => (k === lines[0].key ? { source: "something else", target: "x" } : null)).count, 0);
  // the text also in the speaker's name or the command: the line's place, not the first match (DEF-37)
  const same = ["Mark: Mark", "$ say Nikki \"Nikki\""], sb = inkb(same, [[START, 0, 0], [STR, 0, 0], [NEWLINE, 0], [STR, 0, 1], [NEWLINE, 0], [END, 0, 0], [DONE, 0]]);
  const sl = new Map(storyLines(sb).lines.map((l) => [l.key, l])), names = { Mark: "Марк", Nikki: "Нікі" };
  const sw = writeStory(sb, (k) => { const l = sl.get(k); return l ? { source: l.source, target: names[l.source] } : null; });
  assert.deepEqual(parseInkb(sw.buffer).strings.map((s) => s.text), ["Mark: Марк", "$ say Nikki \"Нікі\""]);
});

test("the story files of a package: each story with its translations under locales/<lang>/; a translation without its story left out", () => {
  const { bases, mirrors } = storyFiles([{ path: "assets/story/1/a.inkb" }, { path: "assets/story/locales/de/1/a.inkb" }, { path: "assets/story/locales/fil/1/a.inkb" },
    { path: "assets/story/locales/de/1/orphan.inkb" }, { path: "assets/story/notes.txt" }]);
  assert.deepEqual([...bases.keys()], ["assets/story/1/a.inkb"]);
  assert.deepEqual([...mirrors.get("assets/story/1/a.inkb").keys()], ["de", "fil"]);
  assert.equal(mirrors.size, 1);
  assert.equal(storyGroup("assets/story/1/a.inkb"), "assets/story/1/a");
});

// ---- the Godot path end to end on a .pck built here ----
const dir = path.join(os.tmpdir(), `lf-ink-${process.pid}`), pck = path.join(dir, "Game.pck");
const sha = () => crypto.createHash("sha1").update(fs.readFileSync(pck)).digest("hex");
before(() => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "Game.exe"), "MZ");
  fs.writeFileSync(pck, buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["START", "Start"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["START", "Starten"]]) },
    { path: "assets/story/1/a.inkb", data: inkb(SCENE, CODE) },
    { path: "assets/story/locales/de/1/a.inkb", data: inkb(DE, CODE) },
  ]));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("Godot: the story's lines join the .translation's; installed over a slot with the story, read back, removed byte for byte", () => {
  const godot = { pck };
  const ex = extractGodotText(godot);
  assert.match(ex.system, /\.translation .* \+ ink story \(inkcpp, 1 scenes\)/);
  const story = ex.files.find((f) => f.file === "assets/story/1/a");
  assert.deepEqual(story.entries.map((e) => e.source), ["How's[.] the deck?", "What do you mean?", "Uh[..]-oh.", "Back to work."]);
  assert.equal(story.entries[0].speaker, "Louise");

  const before = sha();
  const map = new Map(story.entries.map((e) => [`${story.file}\u0000${e.key}`, { source: e.source, target: e.source === "What do you mean?" ? "Що ти маєш на увазі?" : null }]));
  const r = installGodot(godot, { Start: "Почати" }, { slot: "de", story: map });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.count, r.storyCount, r.stories], [1, 1, 1]);
  const p = readPck(pck), slotStory = parseInkb(extractEntry(pck, p.entries.find((e) => e.path === "assets/story/locales/de/1/a.inkb")));
  assert.equal(slotStory.strings[2].text, "Що ти маєш на увазі?");
  assert.equal(slotStory.strings[1].text, SCENE[1], "an untranslated line is the source's, not the slot's German");
  assert.equal(uninstallGodot(godot, r.backup).uninstalled, true);
  assert.equal(sha(), before, "the .pck is byte for byte the game's again");
  // no story line translated: the slot keeps its own story (the .translation alone goes in)
  const u = installGodot(godot, { Start: "Почати" }, { slot: "de", story: new Map() });
  assert.deepEqual([u.stories, u.storyCount], [0, 0]);
  uninstallGodot(godot, u.backup);
  assert.equal(sha(), before);
});

// ---- the real Until Then: its shipped translations are the check of the writer ----
const UT = "A:/games/steam/steamapps/common/Until Then/UntilThen.pck";
test("Until Then (only read): every story parses; the English with a language's strings written in = that language's file", { skip: !fs.existsSync(UT) && "Until Then is not installed here" }, () => {
  const p = readPck(UT), { bases, mirrors } = storyFiles(p.entries);
  let pairs = 0, same = 0, other = 0, lines = 0;
  for (const [file, e] of bases) {
    const en = extractEntry(UT, e), pe = parseInkb(en);                 // throws on a story this reader gets wrong
    for (const [, m] of mirrors.get(file) || []) {
      const tr = extractEntry(UT, m), pt = parseInkb(tr);
      if (pt.strings.length !== pe.strings.length) continue;           // the compiler shared two strings: not comparable
      pairs++;
      if (writeInkb(en, pt.strings.map((s) => s.text), pe).equals(tr)) { same++; continue; }
      // the only other way: the translation's instructions are not the English's (a line moved by its translators)
      const code = (b, q) => b.subarray(q.instrStart).length;
      if (code(tr, pt) === code(en, pe)) other++;
    }
    lines += storyLines(en, [...(mirrors.get(file) || new Map()).values()].map((m) => extractEntry(UT, m))).lines.length;
  }
  assert.ok(bases.size > 1000 && pairs > 8000, `${bases.size} stories, ${pairs} pairs`);
  assert.ok(same / pairs > 0.995, `${same} of ${pairs} byte for byte`);
  assert.equal(same + other, pairs, "every pair that differs has the same length of instructions — a structural change of the translation");
  assert.ok(lines > 20000, `${lines} lines`);
});

// ---- the player package with a story: many entries of one .pck patched by the installer, removed byte for byte ----
const canBuildInstaller = process.platform === "win32" && !!findCsc();
test("player package with the story: every scene a patch; the installer puts them all in, reads them back, takes them out", { skip: !canBuildInstaller && "the installer needs csc (Windows)" }, async () => {
  await loadPlugins();
  const APPID = `_test_inkpkg_${process.pid}`, game = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inkpkg-")), out = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inkpkgo-"));
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inkpkgu-")), gp = path.join(game, "Game.pck");
  try {
    fs.writeFileSync(path.join(game, "Game.exe"), "MZ");
    const scenes = ["1/a", "1/b", "2/c"];
    fs.writeFileSync(gp, buildPck([
      { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["START", "Start"]]) },
      { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["START", "Starten"]]) },
      ...scenes.flatMap((s) => [{ path: `assets/story/${s}.inkb`, data: inkb(SCENE, CODE) }, { path: `assets/story/locales/de/${s}.inkb`, data: inkb(DE, CODE) }]),
    ]));
    const analysis = { engine: { name: "Godot" }, root: game, godot: { pck: gp, exe: path.join(game, "Game.exe"), embedded: false } };
    const ex = extractGodotText(analysis.godot);
    store.setSource(APPID, "Ink Test", { source: "en", locales: ["en", "de"], files: ex.files });
    for (const f of ex.files) for (const e of f.entries) if (e.source === "What do you mean?" || e.source === "Start") store.setEntry(APPID, "uk", f.file, e.key, e.source === "Start" ? "Почати" : `Що ти маєш на увазі? (${f.file.slice(-1)})`);
    const r = await buildPackage({ appid: APPID, name: "Ink Test", analysis, target: "uk", slot: "de", outDir: out });
    for (const e of readZip(r.zip)) { const f = path.join(unpacked, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
    const m = JSON.parse(fs.readFileSync(path.join(unpacked, "package.json"), "utf8"));
    assert.equal(m.install.patches.length, 1 + scenes.length, "the .translation + one patch a scene");
    const exe = path.join(unpacked, "Встановити українську.exe"), before = crypto.createHash("sha1").update(fs.readFileSync(gp)).digest("hex");
    const inst = spawnSync(exe, ["/S", `/DIR=${game}`], { encoding: "utf8" });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    const p = readPck(gp);
    for (const s of scenes) {
      const st = parseInkb(extractEntry(gp, p.entries.find((e) => e.path === `assets/story/locales/de/${s}.inkb`))).strings.map((x) => x.text);
      assert.equal(st[2], `Що ти маєш на увазі? (${s.slice(-1)})`, s);
    }
    const un = spawnSync(exe, ["/S", "/uninstall", `/DIR=${game}`], { encoding: "utf8" });
    assert.equal(un.status, 0, un.stdout + un.stderr);
    assert.equal(crypto.createHash("sha1").update(fs.readFileSync(gp)).digest("hex"), before, "the .pck byte for byte as before");
  } finally {
    for (const d of [game, out, unpacked, store.paths(APPID).dir]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// ---- ink's own JSON (a Unity game's TextAssets, src/ink/json.mjs) ----
const story = (lines, version = 16) => JSON.stringify({ inkVersion: version, root: ["done", { Addict: [
  ...lines.flatMap((l) => (Array.isArray(l) ? ["^" + l[0], "ev", { "VAR?": "n" }, "out", "/ev", "^" + l[1], "\n"] : ["^" + l, "\n"])), "done"] }] });
const EN = ["STEWART: Hey dude.", "JUNKIE: …", ["You have ", " unread message"], "s8_check_jim", "What do you want?"];
test("ink JSON: a story's translations found by their shape; the English named or guessed; what they changed is text", () => {
  const de = ["STEWART: Hey, Alter.", "JUNKIE: …", ["Du hast ", " ungelesene Nachricht"], "s8_check_jim", "Was willst du?"];
  const fr = ["STEWART : Salut, mec.", "TOXICO : ...", ["Tu as ", " message"], "s8_check_jim", "Tu veux quoi ?"];
  const r = inkJsonFiles([{ name: "de", text: story(de) }, { name: "eng", text: story(EN) }, { name: "fr", text: story(fr) }, { name: "x", text: "{\"not\":1}" }]);
  assert.deepEqual([r.stories, r.sources, r.skipped], [3, 1, 1]);
  assert.equal(r.files[0].file, "ink/Addict", "named by its first knot");
  assert.deepEqual(r.files[0].entries.map((e) => [e.source, e.speaker ?? null, !!e.note]), [
    ["Hey dude.", "STEWART", false],                        // French "STEWART : …" keeps the name: a speaker
    ["JUNKIE: …", null, false],                              // a translation renamed him: the whole string is text
    ["You have ", null, true], [" unread message", null, false], // the game puts a number between: a note on the first part
    ["What do you want?", null, false]]);                    // "s8_check_jim" no language changed: not text
  // no name says English: the most English-looking story of the group is the source; a lone German one gives nothing
  assert.equal(inkJsonFiles([{ name: "a", text: story(de) }, { name: "b", text: story(EN) }]).files[0].entries[0].source, "Hey dude.");
  assert.equal(inkJsonFiles([{ name: "de", text: story(de) }]).files.length, 0);
  assert.throws(() => inkJsonStrings("{\"root\":[]}"), /not a compiled ink story/);
});

test("a story line's key is ink_ + 12 hex; a game's own key that starts with ink_ is not one (DEF-162)", () => {
  assert.ok(isStoryKey(storyKey("Mark: Okay.")));
  for (const k of ["ink_pen", "ink_", "INK_X", "ui_ok", "ink_0123456789abcd", "ink_0123456789AB"]) assert.equal(isStoryKey(k), false, k);
});

test("ink JSON: a choice's text is complete; the text of a v21 tag is no line (DEF-163)", () => {
  const j = { inkVersion: 21, root: [["ev", "str", "^Go left", "/str", "/ev", { "*": ".^.c-0", flg: 20 }, { "c-0": ["\n", ["^You go left.", "\n", "#", "^mood:happy", "/#", { "->": "x" }]] }], "done",
    { x: ["^Hello there.", "#", "^speaker:mark", "/#", "\n", "^Hi ", "ev", { "VAR?": "name" }, "out", "/ev", "^!", "\n", "end"] }] };
  assert.deepEqual(inkJsonStrings(j).strings, [{ text: "Go left", fragment: false }, { text: "You go left.", fragment: false },
    { text: "Hello there.", fragment: false }, { text: "Hi ", fragment: true }, { text: "!", fragment: false }]);
});
