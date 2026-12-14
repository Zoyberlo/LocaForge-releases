// The player installer run twice: the window can run Install twice in one process (Встановити, then Оновити; a retry
// after a failure). Its per-run .pck state (the cached directory, the planned size) must not outlive a run: a stale
// planned size made the second install fail with "Game.pck змінився під час встановлення" and leave the game
// untranslated (DEF-42's plan-before-write; found by the review of the uncommitted fixes, 2026-12-05). And a removal
// retried after it stopped part-way must not call what the first try already put back "changed by the game" (the
// same review's leftover: `UndoRec` kept the whole record).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { buildPck, buildPlainTranslation } from "./_godot-fixture.mjs";
import { buildPackage } from "../src/package/build.mjs";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const canBuild = process.platform === "win32" && !!findCsc();

// PkgDir / Pkg set as Run sets them; the test's own steps go after.
const harness = (steps) => `using System; using System.IO; using System.Reflection; using System.Text; using System.Web.Script.Serialization;
static class Harness {
  static string Try(Func<string> f) { try { return f(); } catch (Exception e) { return "failed " + e.Message; } }
  static string Install(string game) { return Try(delegate { Setup.Install(game, delegate(string s) { }); return "ok " + new FileInfo(Path.Combine(game, "Game.pck")).Length; }); }
  static string Remove(string game) { return Try(delegate { return "removed, changed: " + (Setup.ChangedNote(Setup.Undo(game)) ?? "none"); }); }
  // a file held open as a game or a scanner may hold it: read and write shared, delete not — the removal's in-use check
  // (open for writing) passes, deleting it or opening it alone fails: the removal stops part-way
  static string Held(string file, string game) { using (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) return Remove(game); }
  static int Main(string[] args) {
    Console.OutputEncoding = new UTF8Encoding(false);
    string game = args[0], dir = AppDomain.CurrentDomain.BaseDirectory;
    var t = typeof(Setup); var f = BindingFlags.NonPublic | BindingFlags.Static;
    t.GetField("PkgDir", f).SetValue(null, dir);
    t.GetField("Pkg", f).SetValue(null, new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(File.ReadAllText(Path.Combine(dir, "package.json"), Encoding.UTF8)));
${steps}
    return 0;
  }
}`;

/** A Godot game (Game.pck with en + de) and its player package (the de slot patched) unpacked → { game, pck, pkg }. */
async function godotPackage(work, appid) {
  await loadPlugins();
  const game = path.join(work, "game"), out = path.join(work, "out"), pkg = path.join(work, "pkg");
  for (const d of [game, out, pkg]) fs.mkdirSync(d, { recursive: true });
  const pck = path.join(game, "Game.pck");
  fs.writeFileSync(path.join(game, "Game.exe"), "MZ");
  fs.writeFileSync(pck, buildPck([
    { path: "loc/text.en.translation", data: buildPlainTranslation("en", [["A", "Hello"], ["B", "World"]]) },
    { path: "loc/text.de.translation", data: buildPlainTranslation("de", [["A", "Hallo"], ["B", "Welt"]]) },
  ]));
  store.setSource(appid, "Twice", { source: "en", locales: ["en", "de"], files: [{ file: "text", entries: [{ key: "A", source: "Hello" }, { key: "B", source: "World" }] }] });
  store.setEntry(appid, "uk", "text", "A", "Привіт"); store.setEntry(appid, "uk", "text", "B", "Світ");
  const analysis = { engine: { name: "Godot" }, root: game, godot: { pck, exe: path.join(game, "Game.exe"), embedded: false } };
  const r = await buildPackage({ appid, name: "Twice", analysis, target: "uk", slot: "de", outDir: out });
  for (const e of readZip(r.zip)) { const f = path.join(pkg, ...e.name.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, e.data); }
  return { game, pck, pkg };
}

/** Compile lfsetup.cs with the harness into the package folder (where Setup looks for package.json) → the exe. */
function compileHarness(work, pkg, steps) {
  const src = path.join(work, "harness.cs"), exe = path.join(pkg, "harness.exe");
  fs.writeFileSync(src, harness(steps));
  execFileSync(findCsc(), ["/nologo", "/codepage:65001", "/target:exe", "/main:Harness", "/r:System.Web.Extensions.dll", "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll", "/out:" + exe, path.join(ROOT, "tools", "lfsetup.cs"), src], { stdio: "pipe" });
  return exe;
}

(canBuild ? test : test.skip)("the player installer: a second install in the same window works (no stale .pck plan)", async () => {
  const appid = "_test_lfsetup_twice";
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lf-twice-"));
  try {
    const { game, pkg } = await godotPackage(work, appid);
    const m = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
    assert.ok(m.install.patches.length > 0, "the package patches the .pck");
    const exe = compileHarness(work, pkg, "    Console.WriteLine(Install(game)); Console.WriteLine(Install(game));");
    const lines = spawnSync(exe, [game], { encoding: "utf8" }).stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, 2, lines.join(" | "));
    assert.match(lines[0], /^ok \d+$/, "install 1");
    assert.equal(lines[1], lines[0], "install 2 (Оновити) works and leaves the same .pck");
  } finally {
    fs.rmSync(store.paths(appid).dir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});

(canBuild ? test : test.skip)("the player installer: a removal retried after it stopped part-way names only what the game changed", async () => {
  const appid = "_test_lfsetup_retry";
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lf-retry-"));
  try {
    const { game, pck, pkg } = await godotPackage(work, appid);
    // the package also adds a file and replaces two of the game's (a .pck patch, a created file, replaced files)
    const mf = path.join(pkg, "package.json"), m = JSON.parse(fs.readFileSync(mf, "utf8"));
    const add = (rel, text) => {
      fs.writeFileSync(path.join(pkg, "files", rel), text);
      m.install.files.push({ path: rel, size: Buffer.byteLength(text), sha1: crypto.createHash("sha1").update(text).digest("hex") });
    };
    fs.mkdirSync(path.join(pkg, "files"), { recursive: true });
    add("lf-new.txt", "ours, new"); add("Game.cfg", "ours, cfg"); add("Game2.cfg", "ours, cfg 2");
    fs.writeFileSync(mf, JSON.stringify(m));
    fs.writeFileSync(path.join(game, "Game.cfg"), "the game's cfg"); fs.writeFileSync(path.join(game, "Game2.cfg"), "the game's cfg 2");
    const pckBefore = fs.readFileSync(pck);
    const exe = compileHarness(work, pkg, [
      "    Console.WriteLine(Install(game));",
      "    File.WriteAllText(Path.Combine(game, \"Game2.cfg\"), \"an update's cfg 2\");   // the game changed this one since",
      "    Console.WriteLine(Held(Path.Combine(game, \"Game.pck\"), game));     // stops at the patch: nothing put back",
      "    Console.WriteLine(Held(Path.Combine(game, \"lf-new.txt\"), game));   // the patch and Game.cfg put back, lf-new.txt left",
      "    Console.WriteLine(Remove(game));                                     // the retry",
    ].join("\n"));
    const lines = spawnSync(exe, [game], { encoding: "utf8" }).stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, 4, lines.join(" | "));
    assert.match(lines[0], /^ok \d+$/, "installed");
    assert.match(lines[1], /^failed .*запис про встановлення збережено/, `the .pck held: the removal stops, its record kept: ${lines[1]}`);
    assert.match(lines[2], /^failed .*запис про встановлення збережено/, `a created file held: the removal stops part-way: ${lines[2]}`);
    assert.match(lines[3], /^removed, changed: /, "the retry finishes");
    assert.ok(lines[3].includes("Game2.cfg"), `the file the game changed is still named: ${lines[3]}`);
    assert.ok(!lines[3].includes("Game.pck") && !lines[3].includes("Game.cfg"), `what the first try put back is not "changed": ${lines[3]}`);
    assert.ok(fs.readFileSync(pck).equals(pckBefore), "the .pck is the game's again");
    assert.equal(fs.readFileSync(path.join(game, "Game.cfg"), "utf8"), "the game's cfg");
    assert.equal(fs.readFileSync(path.join(game, "Game2.cfg"), "utf8"), "an update's cfg 2");
    assert.ok(!fs.existsSync(path.join(game, "lf-new.txt")) && !fs.existsSync(path.join(game, ".locaforge")), "nothing of ours left");
  } finally {
    fs.rmSync(store.paths(appid).dir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});
