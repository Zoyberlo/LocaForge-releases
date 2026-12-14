// Roadmap B7 — the in-game loop: the pseudo-translation installed as a check, the Unity live update (the translation
// file rewritten as the Python installer writes it), screenshot → lines (Windows' text recognition matched to the
// game's lines, a screenshot attached to lines). The OCR test runs on Windows only (a picture drawn by System.Drawing).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { PY, py } from "./_python.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { pseudoText, pseudoView } from "../src/install/pseudo.mjs";
import { pseudoText as describedPseudo } from "../src/described/check.mjs";
import { unityTranslationText, liveUpdateUnity, unityTranslationFile } from "../src/install/unity.mjs";
import { applyTree, readRecord } from "../src/install/record.mjs";
import { matchShot, shotPieces, screenText } from "../src/shots/match.mjs";
import { pickRecognizers, recognizerFor, recognize, ocrLanguages, cachedLangs } from "../src/shots/ocr.mjs";
import * as shots from "../src/shots/store.mjs";
import { serializeLocres, parseLocres, toEntries } from "../src/unreal/locres.mjs";
import { writePak, readPakFlatLite, readRecordFile } from "../src/unreal/pak.mjs";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { readPck, extractEntry } from "../src/godot/pck.mjs";
import { decodeTranslation } from "../src/godot/translation.mjs";
import { jobStatus } from "../src/server/util.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-b7-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("the pseudo-translation: every line with words framed and a third longer, markup kept; a view's every line", () => {
  assert.equal(describedPseudo, pseudoText, "the plugin check and the check in the game share one");
  const p = pseudoText("Hello {0}, welcome back!");
  assert.match(p, /^ЇHello \{0\}, welcome back! [ґєїі]+Є$/);
  assert.ok(p.length >= Math.round("Hello {0}, welcome back!".length * 1.3));
  const v = pseudoView({ source: "en", files: [{ file: "ui", entries: [{ key: "a", source: "Start", target: "" }, { key: "b", source: "42", target: "" }, { key: "c", source: "Quit", target: "Вийти" }] }] });
  assert.deepEqual(v.files[0].entries.map((e) => e.target), [pseudoText("Start"), "", pseudoText("Quit")], "untranslated lines too; a number gets none");
});

test("the live update writes exactly what the Python installer writes", { skip: !PY && "no Python" }, () => {
  const view = { files: [
    { file: "ui", entries: [{ key: "a", source: "Start", target: "Почати" }, { key: "b", source: "Line one\nLine two\r\n", target: "Рядок один\nРядок два" },
      { key: "c", source: "Quit", target: "" }, { key: "d", source: "", target: "x" }] },
    { file: "dlg", entries: [{ key: "e", source: "Start", target: "Старт" }, { key: "f", source: "Back", target: "Назад" }] },
    // an ink line with its speaker: also "STEWART: Jim!" (src/ink/); a speaker on another kind of line adds nothing
    { file: "ink/Engineer", entries: [{ key: "ink_0123456789ab", source: "Jim!", target: "Джиме!", speaker: "STEWART" }, { key: "g", source: "Hi", target: "Привіт", speaker: "ROGER" }] },
    // a Yarn Spinner line (key = its line id): as the game shows it, markers gone, alone and with its character
    { file: "HB_YarnProject", entries: [
      { key: "line:04b64f2", source: "[thought/]Corroded metal.", target: "[thought/]Іржавий метал.", speaker: "Player" },
      { key: "line:0e5b3c1", source: "Muesli \\[1 extra HP slot\\]", target: "Мюслі \\[1 додаткова комірка HP\\]" },
      { key: "line:0d63824", source: "Hey [gesture=Wave/] you!", target: "Агов [gesture=Wave/] ти!", speaker: "Partner" }] },
    // what XUnity reads as syntax (DEF-36): escaped the same way by both writers
    { file: "hostile", entries: [["<color=green>+10%</color> damage", "<color=green>+10%</color> шкоди"], ["Visit", "https://x.ua ///"],
      ["50%3D", "%3D50"], ["One\\nTwo", "Один\\nДва"], ["C:\\Games\\", "C:\\Ігри\\"], ["a\\=b", "а\\=б"], ["🙂\\🙂", "\\🙂"], ["Cut \ud83d", "Обрізано \ud83d"]]
      .map(([source, target], i) => ({ key: `h${i}`, source, target })) },
  ] };
  const dir = path.join(tmp, "pyout");
  py(`import install_runtime as ir, json
view = json.loads(${JSON.stringify(JSON.stringify(view))})
src2tgt = ir.src2tgt_of(view)
ir.write_translation_file(${JSON.stringify(dir)}, "uk", src2tgt)
print(json.dumps(True))`);
  const written = fs.readFileSync(path.join(dir, "BepInEx", "Translation", "uk", "Text", "_LocaForge.txt"), "utf8");
  assert.equal(unityTranslationText(view), written, "byte for byte");
  assert.equal(written.split(/\r?\n/)[0], "Start=Старт", "a later line with the same source wins, in the first one's place");
  assert.ok(written.includes("STEWART: Jim!=STEWART: Джиме!") && !written.includes("ROGER: Hi"), "the speaker form for an ink line only");
  const lines = written.split(/\r?\n/);
  for (const l of ["[thought/]Corroded metal.=[thought/]Іржавий метал.", "Corroded metal.=Іржавий метал.", "Player: Corroded metal.=Player: Іржавий метал.",
    "Muesli [1 extra HP slot]=Мюслі [1 додаткова комірка HP]", "Hey you!=Агов ти!", "Partner: Hey you!=Partner: Агов ти!"]) assert.ok(lines.includes(l), l);
});

test("the live update only over LocaForge's own install of that language, never over the pseudo-translation", () => {
  const game = path.join(tmp, "game"), stage = path.join(tmp, "stage");
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(path.join(stage, "BepInEx", "Translation", "uk", "Text"), { recursive: true });
  fs.writeFileSync(path.join(stage, "BepInEx", "Translation", "uk", "Text", "_LocaForge.txt"), "Start=Почати", "utf8");
  const view = { files: [{ file: "ui", entries: [{ key: "a", source: "Start", target: "Розпочати" }] }] };
  assert.deepEqual(liveUpdateUnity(game, "uk", view), { live: false, reason: "not-installed" });
  applyTree(game, stage, { by: "LocaForge", meta: { kind: "unity-runtime", target: "uk", capture: false } });
  assert.deepEqual(liveUpdateUnity(game, "uk", view, { write: false }), { live: true });
  assert.equal(fs.readFileSync(unityTranslationFile(game, "uk"), "utf8"), "Start=Почати", "a probe writes nothing");
  assert.deepEqual(liveUpdateUnity(game, "uk", view), { live: true, lines: 1 });
  assert.equal(fs.readFileSync(unityTranslationFile(game, "uk"), "utf8"), "Start=Розпочати");
  assert.deepEqual(liveUpdateUnity(game, "pl", view), { live: false, reason: "other-target" });
  const rec = readRecord(game);
  fs.writeFileSync(path.join(game, ".locaforge", "install.json"), JSON.stringify({ ...rec, meta: { ...rec.meta, check: true } }));
  assert.deepEqual(liveUpdateUnity(game, "uk", view), { live: false, reason: "check" });
});

test("a Unity install record marked as the check → the install status says so (the game page's warning)", async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  const { getInstaller } = await import("../src/plugins/registry.mjs");
  await loadPlugins();
  const game = path.join(tmp, "game");                                        // the record above: meta.check = true
  assert.deepEqual(await getInstaller("Unity").status({ dataDir: path.join(game, "Game_Data") }), { check: true });
  const rec = readRecord(game);
  fs.writeFileSync(path.join(game, ".locaforge", "install.json"), JSON.stringify({ ...rec, meta: { ...rec.meta, check: undefined } }));
  assert.equal(await getInstaller("Unity").status({ dataDir: path.join(game, "Game_Data") }), true);
});

// ---- the check in an Unreal and a Godot game: the installers' own install with every line's pseudo-translation ----
const UE = `_test_b7u_${process.pid}`, GD = `_test_b7g_${process.pid}`;
after(() => { for (const app of [UE, GD]) for (const d of [store.paths(app).dir, path.join(ROOT, "projects", "_installs", app), path.join(ROOT, "projects", "_backups", app)]) fs.rmSync(d, { recursive: true, force: true }); });
const checkMark = (app) => path.join(ROOT, "projects", "_installs", app, "check.json");
async function installed(app) {                                           // the install is a job: its end
  for (let i = 0; i < 400; i++) { const j = jobStatus("install:" + app); if (j.finished) return j; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error("the install job didn't end");
}
async function builtinInstallers() {
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  const { getInstaller } = await import("../src/plugins/registry.mjs");
  await loadPlugins({ dir: path.join(tmp, "no-plugins") });             // the built-ins only
  return getInstaller;
}

test("the pseudo-translation into an Unreal game: every line in our pak, the check marked and reported; a real install, then the removal, take it out", async () => {
  const getInstaller = await builtinInstallers();
  const game = path.join(tmp, "ue"), paks = path.join(game, "RGame", "Content", "Paks");
  fs.mkdirSync(paks, { recursive: true });
  const loc = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
    { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 1, value: "Play" }, { hash: Buffer.from([9, 10, 11, 12]), name: "Quit", srcHash: 2, value: "Quit" }] }] });
  fs.writeFileSync(path.join(paks, "pakchunk0-WindowsClient.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: loc }]));
  store.setSource(UE, "UE", { source: "en", files: [{ file: "Game.locres", entries: [{ key: "NS::Play", source: "Play" }, { key: "NS::Quit", source: "Quit" }] }] });
  store.setEntry(UE, "uk", "Game.locres", "NS::Play", "Грати");               // one line translated, one not
  const ue = getInstaller("Unreal"), b = { appid: UE, target: "uk", analysis: { root: game, unreal: { paksDir: paks }, localization: { encrypted: false } } };
  const ours = () => {                                                       // our pak's uk .locres, read back
    const pak = fs.readdirSync(paks).find((n) => /LocaForge_P\.pak$/.test(n));
    const rec = readPakFlatLite(path.join(paks, pak)).records.find((r) => r.path === "RGame/Content/Localization/Game/uk/Game.locres");
    return Object.fromEntries(toEntries(parseLocres(readRecordFile(path.join(paks, pak), rec))).map((e) => [e.key, e.source]));
  };
  assert.deepEqual(await ue.install({ ...b, pseudo: true }), { installing: true });
  assert.equal((await installed(UE)).error, null);
  assert.deepEqual(ours(), { "NS::Play": pseudoText("Play"), "NS::Quit": pseudoText("Quit") }, "every line, translated or not");
  assert.ok(fs.existsSync(checkMark(UE)));
  assert.deepEqual(await ue.status({ paksDir: paks, appid: UE }), { check: true });
  await ue.install(b);                                                       // the real translation over the check
  assert.equal((await installed(UE)).error, null);
  assert.deepEqual(ours(), { "NS::Play": "Грати", "NS::Quit": "Quit" });
  assert.deepEqual([fs.existsSync(checkMark(UE)), await ue.status({ paksDir: paks, appid: UE })], [false, true]);
  await ue.install({ ...b, pseudo: true });
  await installed(UE);
  assert.deepEqual(await ue.uninstall(b), { uninstalled: true });
  assert.deepEqual([fs.existsSync(checkMark(UE)), await ue.status({ paksDir: paks, appid: UE })], [false, false], "the removal takes the check out");
  assert.deepEqual(fs.readdirSync(paks), ["pakchunk0-WindowsClient.pak"], "the game's own pak alone");
});

test("the pseudo-translation into a Godot game: every line in the slot, the check marked and reported; a real install, then the removal, take it out", async () => {
  const getInstaller = await builtinInstallers();
  const pck = path.join(tmp, "godot", "game.pck");
  fs.mkdirSync(path.dirname(pck), { recursive: true });
  const original = buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
  ]);
  fs.writeFileSync(pck, original);
  store.setSource(GD, "Godot", { source: "en", files: [{ file: "text.en.translation", entries: [{ key: "A", source: "Hello" }, { key: "B", source: "World" }] }] });
  store.setEntry(GD, "uk", "text.en.translation", "A", "Привіт");
  const gd = getInstaller("Godot"), b = { appid: GD, target: "uk", slot: "de", analysis: { godot: { pck }, root: path.dirname(pck) } };
  const slot = () => decodeTranslation(extractEntry(pck, readPck(pck).entries.find((e) => e.path === "loc/text.de.translation"))).entries.map((e) => e.source).sort();
  assert.deepEqual(await gd.install({ ...b, pseudo: true }), { installing: true });
  assert.equal((await installed(GD)).error, null);
  assert.deepEqual(slot(), [pseudoText("Hello"), pseudoText("World")].sort(), "every line, matched by its source text");
  assert.deepEqual(await gd.status({ appid: GD }), { check: true });
  await gd.install(b);                                                       // the real translation: the check comes out first
  assert.equal((await installed(GD)).error, null);
  assert.ok(slot().includes("Привіт") && !slot().some((s) => s.startsWith("Ї")), slot().join(" | "));
  assert.deepEqual([fs.existsSync(checkMark(GD)), await gd.status({ appid: GD })], [false, true]);
  await gd.install({ ...b, pseudo: true });
  await installed(GD);
  assert.deepEqual(await gd.uninstall(b), { uninstalled: true });
  assert.deepEqual([fs.existsSync(checkMark(GD)), await gd.status({ appid: GD })], [false, false]);
  assert.ok(fs.readFileSync(pck).equals(original) || slot().join() === ["Hallo", "Welt"].join(), "the game's German is back");
});

test("the recognizer list: a failed first answer is asked again, a good one is kept; two asks at once share one", async () => {
  let calls = 0;
  const answers = [{ error: "timed out" }, { langs: ["en-US", "ru"] }, { langs: ["ja"] }];
  const langs = cachedLangs(async () => answers[calls++]);
  assert.deepEqual(await langs(), [], "this time: none");
  assert.deepEqual(await langs(), ["en-US", "ru"], "asked again");
  assert.deepEqual(await langs(), ["en-US", "ru"]);
  assert.equal(calls, 2, "kept once answered");
  let n = 0;
  const once = cachedLangs(async () => { n++; return { langs: ["en"] }; });
  assert.deepEqual(await Promise.all([once(), once()]), [["en"], ["en"]]);
  assert.equal(n, 1);
  assert.deepEqual(await cachedLangs(() => { throw new Error("no PowerShell"); })(), [], "a throw is no answer either");
});

// ---- screenshot → lines ----
const units = (list, via = "source") => list.map(([key, text], i) => ({ file: i % 2 ? "ui" : "dlg", key, text, via }));

test("matching: a line read whole, a wrapped line joined, markup out, recognition slips tolerated, the same text in two lines", () => {
  const game = units([
    ["died", "You died while playing in Death Game mode,"], ["deleted", "Your save data has been deleted."],
    ["light", "<b>Standard Light Attacks</b>"], ["light2", "Standard Light Attacks"],
    ["legend", "I've heard all about that legend... About...how the \"true death\"...leads to reincarnation...and how it will guide us."],
    ["map", "Map"], ["menu", "Main Menu"], ["gold", "You found {0} gold!"], ["other", "Search for the monster that stole the money."],
  ]);
  const lines = [
    { text: "You died while playing in Death Game mode,", x: 900, y: 700, w: 760, h: 40 },
    { text: "Your save data has been deleted.", x: 980, y: 745, w: 600, h: 40 },
    { text: "Standard Light Attacks", x: 100, y: 100, w: 300, h: 30 },
    { text: "I've heard all about that legend..", x: 200, y: 1300, w: 700, h: 42 },
    { text: "About...how the \"true death\"...leads to reincarnation...and how it wiII guide us.", x: 200, y: 1346, w: 1500, h: 42 },
    { text: "@Map", x: 2300, y: 60, w: 80, h: 30 }, { text: "O Main Menu", x: 2300, y: 100, w: 180, h: 30 },
    { text: "You found 120 gold!", x: 1000, y: 200, w: 400, h: 36 },
    { text: "oo", x: 5, y: 5, w: 10, h: 10 },
  ];
  const got = Object.fromEntries(matchShot(lines, game).map((m) => [m.key, m]));
  assert.deepEqual(Object.keys(got).sort(), ["deleted", "died", "gold", "legend", "light", "light2", "map", "menu"].sort(), "not the line that isn't shown");
  assert.equal(got.died.percent, 100);
  assert.deepEqual(got.legend.ocr, [3, 4], "the wrapped line matched as one");
  assert.ok(got.legend.percent >= 90);
  assert.deepEqual([got.light.ocr, got.light2.ocr], [[2], [2]], "two lines with the same text share the recognized one");
  assert.ok(got.gold.percent >= 65 && got.menu.percent >= 65 && got.map.percent >= 65);
  assert.equal(screenText("<color=#fff>Hi</color> {0}"), "Hi");
});

test("matching: pieces only join lines of one paragraph; translations matched as such", () => {
  const p = shotPieces([{ text: "Inventory", x: 0, y: 0, w: 200, h: 30 }, { text: "Far below, another block", x: 0, y: 500, w: 400, h: 30 }, { text: "x" }]);
  assert.deepEqual(p.map((x) => x.ocr), [[0], [1]], "a line 470 px below isn't the same paragraph; one letter isn't looked up");
  const m = matchShot([{ text: "ЗАВЕРШЁННЫЕ ФРАГМЕНТЫ" }, { text: "Головне меню" }], units([["menu", "Головне меню"]], "target"));
  assert.deepEqual(m.map((x) => [x.key, x.via, x.percent]), [["menu", "target", 100]]);
});

test("the recognizers: the source's own, a Cyrillic one for a Cyrillic target (Russian standing in for Ukrainian)", () => {
  const langs = ["en-US", "ja", "ru"];
  assert.equal(recognizerFor(langs, "en"), "en-US");
  assert.equal(recognizerFor(langs, "zh-Hans"), null);
  assert.deepEqual(pickRecognizers(langs, "en", "uk"), { source: "en-US", target: "ru", latinTarget: false });
  assert.deepEqual(pickRecognizers(langs, "ja", "pl"), { source: "ja", target: null, latinTarget: true });
  assert.deepEqual(pickRecognizers(langs, "ru", "uk"), { source: "ru", target: null, latinTarget: false }, "the source's reading already reads Cyrillic");
  assert.deepEqual(pickRecognizers(["en-US"], "en", "uk"), { source: "en-US", target: null, latinTarget: false });
});

test("Windows' text recognition reads a drawn line and it matches", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  const langs = await ocrLanguages();
  if (!langs.some((l) => /^en/i.test(l))) return;                         // no English recognizer on this PC
  const png = path.join(tmp, "drawn.png");
  const ps = `Add-Type -AssemblyName System.Drawing
$b = New-Object System.Drawing.Bitmap 900, 160
$g = [System.Drawing.Graphics]::FromImage($b)
$g.Clear([System.Drawing.Color]::Black)
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$f = New-Object System.Drawing.Font("Arial", 30)
$g.DrawString("Your save data has been deleted.", $f, [System.Drawing.Brushes]::White, 20, 50)
$b.Save("${png.replace(/\\/g, "\\\\")}", [System.Drawing.Imaging.ImageFormat]::Png)`;
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const read = await recognize(png, "en");
  assert.equal(read.error, undefined);
  assert.deepEqual([read.width, read.height], [900, 160]);
  const m = matchShot(read.lines, units([["deleted", "Your save data has been deleted."], ["other", "Your save is ready."]]));
  assert.deepEqual(m.map((x) => x.key), ["deleted"]);
  assert.ok(m[0].percent >= 90, `${m[0].percent}%: ${read.lines.map((l) => l.text).join(" | ")}`);
});

// ---- the screenshots of a project, the routes ----
const APP = `_test_b7_${process.pid}`;
let server, base;
before(async () => {
  store.setSource(APP, "B7", { source: "en", files: [{ file: "ui", entries: [{ key: "a", source: "Start" }, { key: "b", source: "Quit" }] }] });
  const { handleRequest } = await import("../src/server/routes.mjs");
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APP).dir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, "projects", "_backups", APP), { recursive: true, force: true });
});
const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
// the smallest valid PNG (1×1)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("a screenshot attached to lines: kept once under its hash, listed per line, out of the project's copies; detached → gone", async () => {
  assert.equal(shots.saveTemp(Buffer.from("not a picture")), null);
  const t = shots.saveTemp(PNG);
  assert.match(t.id, /^[0-9a-f]{12}$/);
  assert.equal(shots.tempShot(t.id), t.file);
  assert.equal((await post("/api/shots/attach", { appid: APP, id: "nope", lines: [{ file: "ui", key: "a" }] })).status, 400);
  const r = await post("/api/shots/attach", { appid: APP, id: t.id, lines: [{ file: "ui", key: "a" }, { file: "ui", key: "b" }], width: 1, height: 1 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.lines, { "ui\u0000a": [t.id], "ui\u0000b": [t.id] });
  assert.ok(fs.existsSync(path.join(store.paths(APP).dir, "shots", `${t.id}.png`)));
  const listed = await (await fetch(`${base}/api/shots?appid=${APP}`)).json();
  assert.deepEqual([listed.shots[t.id].ext, listed.ocr], ["png", process.platform === "win32"]);
  const img = await fetch(`${base}/api/shots/image?appid=${APP}&id=${t.id}`);
  assert.deepEqual([img.status, img.headers.get("content-type")], [200, "image/png"]);
  // the copies hold the translation work, not the pictures
  const copy = store.exportProject(APP);
  assert.ok(!Object.keys(copy.files).some((f) => /shots/.test(f)), Object.keys(copy.files).join(","));
  // off one line: still there for the other; off the last: the picture goes
  const d1 = await post("/api/shots/detach", { appid: APP, id: t.id, file: "ui", key: "a" });
  assert.deepEqual(d1.body.lines, { "ui\u0000b": [t.id] });
  const d2 = await post("/api/shots/detach", { appid: APP, id: t.id, file: "ui", key: "b" });
  assert.deepEqual([d2.body.lines, d2.body.shots], [{}, {}]);
  assert.ok(!fs.existsSync(path.join(store.paths(APP).dir, "shots", `${t.id}.png`)));
});

test("/api/shots/read refuses what isn't a picture; /api/shots/steam lists nothing for a game without screenshots", async () => {
  const bad = await post("/api/shots/read", { appid: APP, image: "data:text/plain;base64,aGVsbG8=" });
  assert.deepEqual([bad.status, bad.body.error], [400, "not a PNG or JPEG picture"]);
  assert.equal((await post("/api/shots/read", { appid: "_nope_", image: "x" })).status, 400);
  // a picture dropped on the desktop window comes as its path (DEF-244): only a PNG / JPEG by its bytes is read
  const txt = path.join(tmp, "notes.png");
  fs.writeFileSync(txt, "a text file named .png");
  for (const p of [txt, path.join(tmp, "gone.png"), tmp]) {
    const r = await post("/api/shots/read", { appid: APP, path: p });
    assert.deepEqual([r.status, r.body.code], [400, "not-image"], p);
  }
  const pic = path.join(tmp, "shot.png");
  fs.writeFileSync(pic, PNG);
  const ok = await post("/api/shots/read", { appid: APP, path: pic });
  assert.deepEqual([ok.status, ok.body.id], [200, shots.saveTemp(PNG).id], "read (or no recognizer here), under the picture's hash");
  const shown = await fetch(`${base}/api/shots/temp-image?id=${ok.body.id}`);
  assert.deepEqual([shown.status, shown.headers.get("content-type")], [200, "image/png"], "the dialog shows the server's copy");
  assert.equal((await fetch(`${base}/api/shots/temp-image?id=..%2Fx`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/api/shots/steam?appid=${APP}`)).json(), { shots: [] });
  assert.equal(shots.steamShotPath("123", "..\\secret.jpg"), null);
  assert.equal((await fetch(`${base}/api/shots/steam-image?appid=123&name=..%2F..%2Fx.jpg`)).status, 404);
});

test("/api/install-live: an engine with no live update says so; Unity without LocaForge's install can't", async () => {
  const godot = await post("/api/install-live", { appid: APP, analysis: { engine: { name: "Godot" } }, probe: true });
  assert.deepEqual(godot.body, { supported: false });
  const unity = await post("/api/install-live", { appid: APP, analysis: { engine: { name: "Unity" }, unity: { dataDir: path.join(tmp, "nogame", "X_Data") } }, probe: true });
  assert.deepEqual(unity.body, { supported: true, live: false, reason: "not-installed" });
});
