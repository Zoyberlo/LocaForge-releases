// The player installer (tools/lfsetup.cs) keeps record.mjs's rules (DEF-140): a folder it made for a described game's slot
// files keeps the game's own files at the removal (DEF-132), a player's read-only file is replaced and put back read-only
// (DEF-131), a replaced file the game's update deleted is not brought back (DEF-135), and a read-only backup doesn't keep
// the record (the game read as still translated).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findCsc } from "../src/unreal/csc.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const canBuild = process.platform === "win32" && !!findCsc();
const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const put = (dir, files) => { for (const [rel, data] of Object.entries(files)) { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } };
const readOnly = (f) => !(fs.statSync(f).mode & 0o200);

const harness = `using System; using System.IO; using System.Reflection; using System.Text; using System.Web.Script.Serialization;
static class Harness {
  static string Try(Func<string> f) { try { return f(); } catch (Exception e) { return "failed " + e.Message; } }
  static int Main(string[] args) {
    Console.OutputEncoding = new UTF8Encoding(false);
    string game = args[0], dir = AppDomain.CurrentDomain.BaseDirectory;
    var t = typeof(Setup); var f = BindingFlags.NonPublic | BindingFlags.Static;
    t.GetField("PkgDir", f).SetValue(null, dir);
    t.GetField("Pkg", f).SetValue(null, new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(File.ReadAllText(Path.Combine(dir, "package.json"), Encoding.UTF8)));
    if (args[1] == "install") Console.WriteLine(Try(delegate { Setup.Install(game, delegate(string s) { }); return "installed"; }));
    else Console.WriteLine(Try(delegate { return "removed, changed: " + (Setup.ChangedNote(Setup.Undo(game)) ?? "none"); }));
    return 0;
  }
}`;

/** A package of `ours` ({path: text}) with `install` fields, its installer compiled with the harness → run(game, "install" | "remove"). */
function playerPackage(work, ours, install) {
  const pkg = path.join(work, "pkg");
  put(path.join(pkg, "files"), ours);
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ id: "t", game: { name: "T", check: ["game.exe"] }, translation: { version: "1" },
    install: { files: Object.entries(ours).map(([p, d]) => ({ path: p, sha1: sha1(d) })), groups: [], keepIfForeign: [], patches: [], fetch: [], ...install } }));
  const src = path.join(work, "harness.cs"), exe = path.join(pkg, "harness.exe");
  fs.writeFileSync(src, harness);
  execFileSync(findCsc(), ["/nologo", "/codepage:65001", "/target:exe", "/main:Harness", "/r:System.Web.Extensions.dll", "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll", "/out:" + exe, path.join(ROOT, "tools", "lfsetup.cs"), src], { stdio: "pipe" });
  return (game, what) => execFileSync(exe, [game, what], { encoding: "utf8" }).trim();
}

(canBuild ? test : test.skip)("the player installer: a folder it made keeps the game's own files, a read-only file goes back read-only, a deleted original stays out (DEF-140)", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lfsetup-record-"));
  try {
    const game = path.join(work, "game");
    put(game, { "game.exe": "MZ", "Data/t.txt": "original t", "Data/gone.txt": "original gone" });
    fs.chmodSync(path.join(game, "Data", "t.txt"), 0o444);                       // the player's read-only file
    const run = playerPackage(work, { "lang/uk.txt": "our uk", "Data/t.txt": "our t", "Data/gone.txt": "our gone" }, { checkCreated: true });
    assert.equal(run(game, "install"), "installed");
    assert.equal(fs.readFileSync(path.join(game, "Data", "t.txt"), "utf8"), "our t");
    put(game, { "lang/de.txt": "the game's German" });                          // a game update: a file in the folder we made…
    fs.rmSync(path.join(game, "Data", "gone.txt"));                              // …and one of the replaced files deleted
    const out = run(game, "remove");
    assert.match(out, /^removed, changed: .*Data\/gone\.txt/);
    assert.equal(fs.readFileSync(path.join(game, "lang", "de.txt"), "utf8"), "the game's German", "the game's own file in our folder stays");
    assert.equal(fs.existsSync(path.join(game, "lang", "uk.txt")), false, "ours is gone");
    assert.equal(fs.readFileSync(path.join(game, "Data", "t.txt"), "utf8"), "original t");
    assert.equal(readOnly(path.join(game, "Data", "t.txt")), true, "read-only again");
    assert.equal(fs.existsSync(path.join(game, "Data", "gone.txt")), false, "the deleted original is not brought back");
    assert.equal(fs.existsSync(path.join(game, ".locaforge")), false, "the record and its read-only backup are gone");
  } finally {
    for (const f of [path.join(work, "game", "Data", "t.txt")]) try { fs.chmodSync(f, 0o666); } catch { /* */ }
    fs.rmSync(work, { recursive: true, force: true });
  }
});

(canBuild ? test : test.skip)("the player installer: another mod's settings and scripts in our BepInEx stay, BepInEx's own runtime output goes (DEF-140, DEF-134)", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lfsetup-record-"));
  try {
    const game = path.join(work, "game");
    put(game, { "game.exe": "MZ" });
    const run = playerPackage(work, { "BepInEx/core/BepInEx.dll": "core", "BepInEx/plugins/XUnity.AutoTranslator/x.dll": "x" },
      { keepIfForeign: ["BepInEx/plugins/", "BepInEx/patchers/", "BepInEx/config/", "BepInEx/scripts/"], runtimeOutput: ["BepInEx/config/BepInEx.cfg", "BepInEx/config/AutoTranslatorConfig.ini"] });
    assert.equal(run(game, "install"), "installed");
    put(game, { "BepInEx/config/BepInEx.cfg": "written at the first start", "BepInEx/config/AutoTranslatorConfig.ini": "xunity's",
      "BepInEx/LogOutput.log": "log", "BepInEx/config/com.foo.cfg": "a player's mod", "BepInEx/scripts/s.cs": "a script", "BepInEx/plugins/Foo/foo.dll": "foo" });
    assert.equal(run(game, "remove"), "removed, changed: none");
    const left = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else left.push(path.relative(game, f).split(path.sep).join("/")); } };
    walk(game);
    assert.deepEqual(left.sort(), ["BepInEx/config/com.foo.cfg", "BepInEx/plugins/Foo/foo.dll", "BepInEx/scripts/s.cs", "game.exe"]);
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});
