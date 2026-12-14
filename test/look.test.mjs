// "The look in the game" (Вигляд у грі — the author's plan of 2026-12-11, logs/silksong/look-plan.md): the sizes of a
// translation's texts in the game as settings — the project's (store), the file the plugin reads and its read-back, the
// install (staged, written live, its overflow list read, removal exact), the routes, the agent's commands and tools, the
// plugin's pure classes (compiled with csc and run) and the Install tab's component (compiled). The plugin's hooks run only
// in the game (test/tc-fonts.test.mjs holds their source).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import * as store from "../src/translate/store.mjs";
import {
  lookDefault, normalizeLook, isDefaultLook, changeLook, parseOverrideArg, parseOverrideRef, lookText, parseLookText, parseOverflows, shrinkScale,
  overrideFor, LOOK_LIMITS,
} from "../src/install/look.mjs";
import { LOCALE_SOURCE, LOCALE_LOOK, LOCALE_OVERFLOWS, LOCALE_SYSTEMS, localeGroups, localeLook } from "../src/install/locale.mjs";
import { installUnityRuntime, uninstallUnityRuntime, liveLookUnity, readOverflowsUnity, RUNTIME_OUTPUT } from "../src/install/unity.mjs";
import { readRecord } from "../src/install/record.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { parseArgs, callCommand } from "../src/agent/cli.mjs";
import { TOOLS, wrongTypes, commandArgs } from "../src/agent/mcp.mjs";

const APPID = `_test_look_${process.pid}`, ROUTES = `_test_look_r_${process.pid}`;
const temps = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
after(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  for (const id of [APPID, ROUTES]) {
    fs.rmSync(store.paths(id).dir, { recursive: true, force: true });
    fs.rmSync(path.join(path.dirname(store.paths(id).dir), "_backups", id), { recursive: true, force: true });
  }
});
const put = (dir, rel, data = "") => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const read = (dir, rel) => fs.readFileSync(path.join(dir, ...rel.split("/")), "utf8");
const readSrc = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
function snapshot(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { out[path.relative(base, p).split(path.sep).join("/") + "/"] = "dir"; snapshot(p, base, out); }
    else out[path.relative(base, p).split(path.sep).join("/")] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
  }
  return out;
}
/** The plugin's overflow list as OverflowLog.Text writes it (`count` null = a file the game is writing). */
const overText = (run, rows, count = rows.length) =>
  ["LocaForge.Overflows\t1", `run\t${run}`, ...rows.map((r) => ["O", ...r].join("\t")), ...(count == null ? [] : [`count\t${count}`])].join("\n") + "\n";

// ── the settings (src/install/look.mjs) ──
test("the look's settings: the defaults, numbers clamped, one override per text (the last), changes by flag", () => {
  assert.deepEqual(lookDefault(), { version: 1, scale: 1, weight: 0, fit: { on: true, min: 0.55 }, overrides: [] });
  assert.ok(isDefaultLook(null) && isDefaultLook({ scale: "abc" }) && !isDefaultLook({ scale: 0.9 }) && !isDefaultLook({ weight: 0.2 }));
  assert.deepEqual(normalizeLook({ scale: 9, fit: { on: "yes", min: 0.1 }, overrides: [
    { group: "G", key: "K", scale: 5 }, { path: "  /HUD// Title Large Main \u0001", scale: "80%" }, { group: "G", key: "K", scale: 0.7 },
    { scale: 1 }, { group: "__proto__", key: "a", scale: 1 }, { group: "G", key: "", scale: 1 }, { path: "A", scale: "x" }] }),
  { version: 1, scale: 1.5, weight: 0, fit: { on: true, min: 0.3 }, overrides: [{ path: "/HUD/Title Large Main", scale: 0.8 }, { group: "G", key: "K", scale: 0.7 }] },
  "the scale to its range, a non-boolean fit ignored, the minimum to its range, a path cleaned, a text's last override in its own place, the rest out");
  let l = changeLook(null, { scale: "90%", fit: false, min: 0.6, add: ["Menu|TITLE=0.8,wrap", "HUD/Title Large Main=72%", { group: "Song", key: "S1", scale: 1.2, wrap: false }] });
  assert.deepEqual(l, { version: 1, scale: 0.9, weight: 0, fit: { on: false, min: 0.6 }, overrides: [
    { group: "Menu", key: "TITLE", scale: 0.8, wrap: true }, { path: "HUD/Title Large Main", scale: 0.72 }, { group: "Song", key: "S1", scale: 1.2, wrap: false }] });
  l = changeLook(l, { add: ["Menu|TITLE=0.75"], remove: [{ path: "HUD/Title Large Main" }, "Song|S1"] });
  assert.deepEqual(l.overrides, [{ group: "Menu", key: "TITLE", scale: 0.75 }], "replaced (its wrap goes with it), removed by object and by \"<group>|<key>\"");
  const three = changeLook(null, { add: ["A|1=0.9", "B/2=0.8", "C|3=0.7"] });
  assert.deepEqual(changeLook(three, { add: ["B/2=0.6,nowrap"] }).overrides.map((o) => [o.path || o.key, o.scale, o.wrap]),
    [["1", 0.9, undefined], ["B/2", 0.6, false], ["3", 0.7, undefined]], "a changed override keeps its place (the Install tab's rows don't jump)");
  assert.deepEqual(changeLook(l, { overrides: [{ path: "X", scale: 3 }] }).overrides, [{ path: "X", scale: 2 }], "the whole list replaced");
  assert.equal(changeLook(l, { scale: "abc" }).scale, 0.9, "a non-number keeps the scale");
  // the weight (DEF-252): a dilation of the Ukrainian glyphs, -0.5…0.5, 0 = the game's own
  assert.equal(changeLook(l, { weight: "0.2" }).weight, 0.2);
  assert.equal(changeLook(l, { weight: -2 }).weight, -0.5, "to its range");
  assert.equal(changeLook(changeLook(l, { weight: 0.3 }), { weight: "abc" }).weight, 0.3, "a non-number keeps the weight");
  assert.equal(changeLook(changeLook(l, { weight: 0.3 }), { scale: 1 }).weight, 0.3, "another change keeps it");
  assert.ok(Object.is(normalizeLook({ weight: -0.001 }).weight, 0), "never -0");
  assert.equal(normalizeLook({ weight: 9 }).weight, 0.5);
  assert.deepEqual(parseOverrideArg("Dialog|k=v=0.5"), { group: "Dialog", key: "k=v", scale: 0.5 }, "the value after the LAST =");
  assert.deepEqual(parseOverrideArg("/Canvas/Label=50%,nowrap"), { path: "/Canvas/Label", scale: 0.5, wrap: false });
  for (const bad of ["x", "A|k=abc", "=0.5", ""]) assert.equal(parseOverrideArg(bad), null, bad);
  assert.deepEqual(parseOverrideRef("Menu|A|B"), { group: "Menu", key: "A|B" });
  assert.deepEqual(parseOverrideRef("Root/Label"), { path: "Root/Label" });
  assert.deepEqual(LOOK_LIMITS, { scale: [0.5, 1.5], override: [0.3, 2], min: [0.3, 1], weight: [-0.5, 0.5] });
});

test("look.tsv: the line file the plugin reads (no JSON in the game), read back; a file cut short or another file is refused", () => {
  const look = normalizeLook({ scale: 0.95, fit: { on: false, min: 0.6 }, overrides: [
    { group: "Menu", key: "tab\tkey\\with\nbreak", scale: 0.8, wrap: true }, { path: "/Canvas/Title", scale: 1.25 }, { group: "Song", key: "S", scale: 0.5, wrap: false }] });
  const text = lookText(look);
  assert.equal(text, ["LocaForge.Look\t1", "scale\t0.95", "fit\t0", "min\t0.6", "L\tMenu\ttab\\tkey\\\\with\\nbreak\t0.8\t1", "P\t/Canvas/Title\t1.25\t",
    "L\tSong\tS\t0.5\t0", "count\t3", ""].join("\n"));
  assert.deepEqual(parseLookText(text), look);
  assert.deepEqual(parseLookText(text.replace(/\n/g, "\r\n")), look, "CRLF reads too");
  assert.match(parseLookText(text.replace("count\t3\n", "")).error, /incomplete/);
  assert.match(parseLookText(text.split("\n").slice(0, 5).join("\n")).error, /incomplete/, "cut before its count line");
  assert.match(parseLookText("something else").error, /not a LocaForge look file/);
  assert.match(parseLookText(text.replace("P\t/Canvas/Title\t1.25\t", "P\t/Canvas/Title")).error, /4 fields/);
  assert.equal(lookText(null), "LocaForge.Look\t1\nscale\t1\nfit\t1\nmin\t0.55\ncount\t0\n", "the defaults (no weight line: the game's own)");
  // the weight: a line of its own, only when set — the version stays 1 (a plugin from before ignores a line it doesn't know)
  const heavy = normalizeLook({ weight: 0.2 });
  assert.equal(lookText(heavy), "LocaForge.Look\t1\nscale\t1\nfit\t1\nmin\t0.55\nweight\t0.2\ncount\t0\n");
  assert.deepEqual(parseLookText(lookText(heavy)), heavy);
  assert.equal(parseLookText(lookText(normalizeLook({ weight: -0.35 }))).weight, -0.35);
});

test("overflows.tsv: the plugin's list read; the one-button shrink's scale; the override that applies now (place before line)", () => {
  const t = overText("2026-12-11T10:00:00Z", [
    ["Root/HUD/Title Large Main", "Titles", "BOSS_MAIN", "Великий\\tбос", "40", "36", "22", "21.5", "1"],
    ["Root/Menu/Label", "", "", "Label", "30", "30", "25.5", "25.5", "0"]]);
  const r = parseOverflows(t);
  assert.deepEqual(r, { at: "2026-12-11T10:00:00Z", entries: [
    { path: "Root/HUD/Title Large Main", group: "Titles", key: "BOSS_MAIN", text: "Великий\tбос", size: 40, base: 36, fitted: 22, need: 21.5, floored: true },
    { path: "Root/Menu/Label", text: "Label", size: 30, base: 30, fitted: 25.5, need: 25.5, floored: false }] });
  const cut = parseOverflows(overText("2026-12-11T10:00:00Z", [["A", "", "", "x", "1", "1", "1", "1", "0"]], null));
  assert.equal(cut.incomplete, true, "being written: no count line yet");
  assert.equal(cut.entries.length, 1);
  assert.match(parseOverflows("nope").error, /not a LocaForge overflows file/);
  assert.equal(shrinkScale(r.entries[0]), 0.53, "21.5 / 40, rounded DOWN (it must fit)");
  assert.equal(shrinkScale(r.entries[1]), 0.85);
  assert.equal(shrinkScale({ size: 40, need: Infinity, fitted: 30 }), 0.75, "no measure: the fitted size");
  assert.equal(shrinkScale({ size: 40, need: 4 }), 0.3, "within the override's range");
  assert.equal(shrinkScale({ size: 0, need: 4 }), null);
  const look = normalizeLook({ overrides: [{ group: "Titles", key: "BOSS_MAIN", scale: 0.6 }, { path: "Title Large Main", scale: 0.7 },
    { path: "HUD/Title Large Main", scale: 0.65 }, { path: "/HUD/Title Large Main", scale: 0.5 }] });
  assert.equal(overrideFor(look, r.entries[0]).scale, 0.65, "the longest path that matches the end; an anchored one only the whole path");
  assert.equal(overrideFor(normalizeLook({ overrides: [{ group: "Titles", key: "BOSS_MAIN", scale: 0.6 }] }), r.entries[0]).scale, 0.6, "no place: the line's");
  assert.equal(overrideFor(look, r.entries[1]), null);
  assert.equal(overrideFor(normalizeLook({ overrides: [{ path: "/Root/Menu/Label", scale: 0.9 }] }), r.entries[1]).scale, 0.9, "anchored, the whole path");
});

// ── the project's copy (src/translate/store.mjs) ──
test("the store: look-<locale>.json per language, in the project's copies, an override by line follows a re-keyed line", () => {
  store.setSource(APPID, "Look", { files: [{ file: "Menu", system: "tc", entries: [{ key: "OLD_TITLE", source: "Start the game" }, { key: "B", source: "Quit" }] }] });
  assert.deepEqual(store.getLook(APPID, "uk"), lookDefault(), "nothing set: the defaults");
  const saved = store.setLook(APPID, "uk", changeLook(null, { scale: 0.9, add: ["Menu|OLD_TITLE=0.8", "Menu|B=0.7", "HUD/Title=0.6"] }));
  assert.deepEqual(store.getLook(APPID, "uk"), saved);
  assert.ok(JSON.parse(fs.readFileSync(path.join(store.paths(APPID).dir, "look-uk.json"), "utf8")).updated > 0);
  const copy = store.exportProject(APPID);
  assert.deepEqual(copy.files["look-uk.json"].overrides, saved.overrides, "in the project's copy");
  store.setLook(APPID, "uk", lookDefault());
  store.importProject(APPID, copy);
  assert.deepEqual(store.getLook(APPID, "uk"), saved, "restored from the copy");
  // a new extraction gives the line a new key: its override goes with it; a line whose key stays keeps its own
  store.setSource(APPID, "Look", { files: [{ file: "Menu", system: "tc", entries: [{ key: "start_game", source: "Start the game" }, { key: "B", source: "Quit" }] }] });
  assert.deepEqual(store.getLook(APPID, "uk").overrides, [{ path: "HUD/Title", scale: 0.6 }, { group: "Menu", key: "B", scale: 0.7 }, { group: "Menu", key: "start_game", scale: 0.8 }]);
});

// ── the plugin's pure classes (no Unity: compiled with the .NET Framework csc and run) ──
test("the plugin's look classes: look.tsv parsed as LocaForge writes it, overrides by line and by place, lines found by their text, the overflow list; FitMath's look sizes", { skip: !findCsc() && "no .NET Framework csc here" }, () => {
  const cs = readSrc(LOCALE_SOURCE);
  const block = (from, to) => { const a = cs.indexOf(from), b = cs.indexOf(to); assert.ok(a > 0 && b > a, from); return cs.slice(a, b); };
  const look = block("    // ---- the pure look classes", "    // ---- end of the pure look classes ----");
  const fit = block("    // ---- the pure fit math", "    // ---- end of the pure fit math ----");
  for (const b of [look, fit]) assert.ok(!/UnityEngine|Plugin\.|Time\.|TmpText/.test(b), "no Unity, no plugin");
  const pre = cs.slice(0, cs.indexOf("    // ---- the pure look classes"));
  assert.equal((pre.match(/^#if /gm) || []).length, (pre.match(/^#endif/gm) || []).length, "the look classes sit outside every system's #if: every build has them");
  const dir = tmp("lf-look-cs-"), file = (n) => path.join(dir, n);
  fs.writeFileSync(file("t.cs"), `using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
namespace T
{
${look}
${fit}
    static class Program
    {
        static CultureInfo inv = CultureInfo.InvariantCulture;
        static string N(double d) { return d.ToString("R", inv); }
        static string R(LookRule r) { return r == null ? "null" : (r.Path ?? (r.Group + "|" + r.Key)) + " " + N(r.Scale) + " " + r.Wrap; }
        static Func<int, string> At(string path) { string[] s = path.Split('/'); return delegate (int i) { return i < s.Length ? s[s.Length - 1 - i] : null; }; }
        static string Refs(List<LineRef> l) { if (l == null) return "null"; var o = new List<string>(); foreach (LineRef r in l) o.Add(r.Group + "|" + r.Key); return string.Join(",", o.ToArray()); }
        static int Main(string[] args)
        {
            var o = new StringBuilder();
            string err;
            LookSettings s = LookSettings.Parse(File.ReadAllText(args[0], Encoding.UTF8), out err);
            o.Append("summary\\t" + s.Summary() + "\\n");
            o.Append("nums\\t" + N(s.Scale) + " " + s.Fit + " " + N(s.Min) + " " + s.Count + " " + s.Plain + " " + N(s.Weight) + "\\n");
            o.Append("line\\t" + R(s.ForLine("Menu", "TITLE")) + "\\n");
            o.Append("line2\\t" + R(s.ForLine("Menu", "tab\\tkey")) + "\\n");
            o.Append("noline\\t" + R(s.ForLine("Menu", "OTHER")) + "\\n");
            foreach (string p in new string[] { "Root/HUD/Title Large Main", "Other/Title Large Main", "HUD/Title Large Main", "Root/Menu/Label", "Label", "Root/Deep/Menu/Label" })
                o.Append("path " + p + "\\t" + R(s.ForPath(At(p))) + "\\n");
            for (int i = 1; i <= 3; i++) { LookSettings b = LookSettings.Parse(File.ReadAllText(args[i], Encoding.UTF8), out err); o.Append("bad" + i + "\\t" + (b == null ? err : "parsed") + "\\n"); }
            var ix = new LineIndex();
            ix.Add("Menu", "A", "Hello world"); ix.Add("Menu", "B", "Hello world"); ix.Add("Song", "S", "Sing.<page>Again"); ix.Add("X", "E", "");
            o.Append("index\\t" + ix.Count + " " + Refs(ix.Find("Hello world")) + " " + Refs(ix.Find("Hello <b>world</b>\\n")) + " " + Refs(ix.Find("Sing.\\nAgain"))
                + " " + Refs(ix.Find("Sing. Again")) + " " + Refs(ix.Find("Nope")) + " " + Refs(ix.Find("")) + "\\n");
            var log = new OverflowLog();
            log.Run = "2026-12-11T10:00:00Z";
            bool a = log.Put("Root/HUD/Title", "Titles", "BOSS_MAIN", "Big\\tboss", 40, 36, 22, 21.5, true);
            bool b2 = log.Put("Root/HUD/Title", "Titles", "BOSS_MAIN", "Big\\tboss", 40, 36, 22, 21.5, true);
            bool c = log.Put("Root/Menu/Label", null, null, "Label", 30, 30, 25.5, 25.5, false);
            bool d = log.Put("Root/Menu/Label", null, null, "Label", 30, 30, 26, 26, false);
            bool e = log.Drop("Root/Nope", "x");
            log.Put("Root/Gone", null, null, "gone", 10, 10, 9, 9, false);
            bool f = log.Drop("Root/Gone", "gone");
            o.Append("log\\t" + a + " " + b2 + " " + c + " " + d + " " + e + " " + f + " " + log.Count + "\\n");
            File.WriteAllText(args[4], log.Text(), new UTF8Encoding(false));
            bool fl;
            o.Append("fit\\t" + N(FitMath.Fit(36, 22, 40, 0.5, out fl)) + " " + fl + " " + N(FitMath.Fit(36, 22, 40, 0.8, out fl)) + " " + fl
                + " " + N(FitMath.Fit(12, 22, 40, 0.2, out fl)) + " " + fl + " " + N(FitMath.Fit(36, 22, 40, 1.5, out fl)) + " " + N(FitMath.Fit(36, 22, 40, -1, out fl)) + "\\n");
            o.Append("scaled\\t" + N(FitMath.Scaled(40, 0.9, false)) + " " + N(FitMath.Scaled(31, 0.9, true)) + " " + N(FitMath.Scaled(1, 0.3, true)) + "\\n");
            o.Append("whole\\t" + FitMath.WholeIn(25.7, 28, 17.05) + " " + FitMath.WholeIn(10, 28, 17.05) + " " + FitMath.WholeIn(40, 28, 17.05) + " " + FitMath.WholeIn(3, 12, 17) + "\\n");
            o.Append("runs\\t" + FitMath.Runs(35, 36, 40) + " " + FitMath.Runs(35.8, 36, 40) + " " + FitMath.Runs(double.PositiveInfinity, 36, 40) + "\\n");
            o.Append("target\\t" + N(FitMath.Target(40, 40, 0.5, out fl)) + " " + fl + " " + FitMath.Whole(10, 31) + "\\n");
            File.WriteAllText(args[5], o.ToString(), new UTF8Encoding(false));
            return 0;
        }
    }
}
`);
  const c = spawnSync(findCsc(), ["/nologo", "/target:exe", `/out:${file("t.exe")}`, file("t.cs")], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stdout + c.stderr);
  const good = lookText(normalizeLook({ scale: 0.9, weight: 0.25, fit: { on: true, min: 0.6 }, overrides: [
    { group: "Menu", key: "TITLE", scale: 0.8, wrap: true }, { group: "Menu", key: "tab\tkey", scale: 0.7 },
    { path: "Title Large Main", scale: 0.75 }, { path: "HUD/Title Large Main", scale: 0.65, wrap: false }, { path: "/Root/Menu/Label", scale: 1.2 }, { path: "Label", scale: 3 }] }));
  // a key of a newer LocaForge (as "weight" is to a plugin from before it) is ignored, not refused
  fs.writeFileSync(file("good.tsv"), good.replace(/count\t/, "future\tsomething\ncount\t"));
  fs.writeFileSync(file("cut.tsv"), good.replace(/count\t\d+\n/, ""));
  fs.writeFileSync(file("other.tsv"), "LocaForge.Look\t2\nscale\t1\ncount\t0\n");
  fs.writeFileSync(file("fields.tsv"), "LocaForge.Look\t1\nL\tMenu\tK\t0.5\ncount\t1\n");
  const run = spawnSync(file("t.exe"), [file("good.tsv"), file("cut.tsv"), file("other.tsv"), file("fields.tsv"), file("over.tsv"), file("out.txt")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const out = Object.fromEntries(fs.readFileSync(file("out.txt"), "utf8").trim().split("\n").map((l) => l.split("\t")));
  assert.equal(out.summary, "scale 90%, the fit on (down to 60% of a text's own size), weight +0.25, 6 override(s) (2 by line, 4 by path)");
  assert.equal(out.nums, "0.9 True 0.6 6 False 0.25");
  assert.equal(out.line, "Menu|TITLE 0.8 1");
  assert.equal(out.noline, "null");
  assert.equal(out["path Root/HUD/Title Large Main"], "HUD/Title Large Main 0.65 0", "the longest path that matches the end");
  assert.equal(out["path Other/Title Large Main"], "Title Large Main 0.75 -1");
  assert.equal(out["path HUD/Title Large Main"], "HUD/Title Large Main 0.65 0");
  assert.equal(out["path Root/Menu/Label"], "/Root/Menu/Label 1.2 -1", "anchored at the root: the whole path");
  assert.equal(out["path Label"], "Label 2 -1", "a scale past the range clamped (2)");
  assert.equal(out["path Root/Deep/Menu/Label"], "Label 2 -1", "the anchored one doesn't match a deeper text");
  assert.match(out.bad1, /incomplete: 6 overrides, -1 expected/, "a file cut short: refused, the settings before it stay");
  assert.match(out.bad2, /not a LocaForge look file/);
  assert.match(out.bad3, /an override by line has 5 fields/);
  assert.equal(out.index, "3 Menu|A,Menu|B Menu|A,Menu|B Song|S Song|S null null", "exact, then loose (tags out, breaks and <page> as a space); a blank line isn't indexed");
  assert.equal(out.log, "True False True True False True 2", "added, unchanged, added, updated, nothing to drop, dropped");
  assert.deepEqual(parseOverflows(fs.readFileSync(file("over.tsv"), "utf8")), { at: "2026-12-11T10:00:00Z", entries: [
    { path: "Root/HUD/Title", group: "Titles", key: "BOSS_MAIN", text: "Big\tboss", size: 40, base: 36, fitted: 22, need: 21.5, floored: true },
    { path: "Root/Menu/Label", text: "Label", size: 30, base: 30, fitted: 26, need: 26, floored: false }] }, "what LocaForge reads is what the plugin wrote");
  assert.equal(out.fit, "22 True 32 False 12 True 36 40", "floored at the look's minimum; the fit's size; an override below the minimum stands; never above the look's size; not ours: as it is");
  assert.equal(out.scaled, "36 28 1");
  assert.equal(out.whole, "25 18 28 12");
  assert.equal(out.runs, "True False False", "past the screen at the look's size by more than 1% of its own");
  assert.equal(out.target, "22 True 18", "Target / Whole as before (the fit's tests in tc-fonts hold them)");
  // the tab inside a key: the line above split it, so read that row whole
  const row = fs.readFileSync(file("out.txt"), "utf8").split("\n").find((l) => l.startsWith("line2\t"));
  assert.equal(row, "line2\tMenu|tab\tkey 0.7 -1", "a key with a tab, escaped in look.tsv, matched as it is");
});

// ── the install: the file staged, written live, the overflow list read, removal exact ──
function mscorlib() {
  const v = Buffer.alloc(12); v.write("v4.0.30319", "latin1");
  const head = Buffer.alloc(16); head.write("BSJB", 0, "latin1"); head.writeUInt32LE(12, 12);
  return Buffer.concat([Buffer.alloc(300, 1), head, v, Buffer.alloc(64)]);
}
/** A minimal .NET assembly defining these types (as test/separate-locale.test.mjs makes it — localeSystems reads them). */
function fakeAssembly(types) {
  const strs = [0]; const at = {};
  const str = (s) => { if (!(s in at)) { at[s] = strs.length; strs.push(...Buffer.from(s, "utf8"), 0); } return at[s]; };
  const defs = ["<Module>", ...types].map((t) => { const i = t.lastIndexOf("."); return { ns: i > 0 ? str(t.slice(0, i)) : 0, name: str(i > 0 ? t.slice(i + 1) : t) }; });
  str("Fake.dll");
  const tbl = Buffer.alloc(24 + 8 + 10 + defs.length * 14);
  tbl[4] = 2; tbl.writeBigUInt64LE(0b101n, 8);
  tbl.writeUInt32LE(1, 24); tbl.writeUInt32LE(defs.length, 28);
  tbl.writeUInt16LE(at["Fake.dll"], 32 + 2);
  defs.forEach((d, i) => { const o = 42 + i * 14; tbl.writeUInt16LE(d.name, o + 4); tbl.writeUInt16LE(d.ns, o + 6); });
  const strings = Buffer.from(strs.concat(Array((4 - (strs.length % 4)) % 4).fill(0)));
  const md = Buffer.alloc(32 + 12 + 20); md.write("BSJB", 0, "latin1"); md.writeUInt32LE(12, 12); md.write("v4.0.30319", 16, "latin1");
  md.writeUInt16LE(2, 30);
  const tOff = md.length, sOff = tOff + tbl.length;
  md.writeUInt32LE(tOff, 32); md.writeUInt32LE(tbl.length, 36); md.write("#~", 40, "latin1");
  md.writeUInt32LE(sOff, 44); md.writeUInt32LE(strings.length, 48); md.write("#Strings", 52, "latin1");
  const cli = Buffer.alloc(72); cli.writeUInt32LE(72, 0); cli.writeUInt32LE(0x2000 + 72, 8);
  const body = Buffer.concat([cli, md, tbl, strings]);
  const head = Buffer.alloc(0x200); head.write("MZ", 0, "latin1"); head.writeUInt32LE(0x80, 0x3c); head.write("PE\0\0", 0x80, "latin1");
  head.writeUInt16LE(1, 0x86); head.writeUInt16LE(224, 0x94); head.writeUInt16LE(0x10b, 0x98);
  head.writeUInt32LE(0x2000, 0x98 + 208); head.writeUInt32LE(72, 0x98 + 212);
  const sec = 0x98 + 224; head.write(".text", sec, "latin1");
  head.writeUInt32LE(body.length, sec + 8); head.writeUInt32LE(0x2000, sec + 12); head.writeUInt32LE(body.length, sec + 16); head.writeUInt32LE(0x200, sec + 20);
  return Buffer.concat([head, body]);
}
const TC_DLLS = { "TeamCherry.Localization.dll": ["TeamCherry.Localization.Language", "TeamCherry.Localization.LanguageCode"],
  "TeamCherry.SharedUtils.dll": ["TeamCherry.SharedUtils.Encryption"], "Assembly-CSharp.dll": ["GameManager", "UnityEngine.UI.MenuLanguageSetting", "TMProOld.TMP_FontAsset"] };
/** A Unity Mono game folder: Team Cherry's DLLs (`tc`), else Unity Localization's placeholders. */
function monoGame(tc = true) {
  const game = tmp("lf-look-game-");
  put(game, "Game.exe", "MZ");
  const m = "Game_Data/Managed/";
  put(game, m + "mscorlib.dll", mscorlib());
  for (const n of ["UnityEngine.dll", "UnityEngine.CoreModule.dll", "System.dll", "System.Core.dll", "netstandard.dll",
    ...(tc ? [] : ["Unity.Localization.dll", "Unity.ResourceManager.dll", "Unity.Addressables.dll"])]) put(game, m + n, "placeholder");
  if (tc) for (const [n, types] of Object.entries(TC_DLLS)) put(game, m + n, fakeAssembly(types));
  return { game, dataDir: path.join(game, "Game_Data") };
}
function fakeCsc(define) {
  const f = path.join(tmp("lf-look-csc-"), "csc.mjs");
  fs.writeFileSync(f, ["import fs from 'node:fs';", "const args = process.argv.slice(2).flatMap((a) => a.startsWith('@') ? fs.readFileSync(a.slice(1), 'utf8').replace(/^\\uFEFF/, '').split(/\\r?\\n/).filter(Boolean).map((l) => l.replace(/^(\\/\\w+:)?\"(.*)\"$/, '$1$2')) : [a]);",   // the response file, as csc reads it
    `if (!args.some((a) => a === '/define:${define}')) { console.log('no ${define}'); process.exit(2); }`,
    "fs.writeFileSync(args.find((a) => a.startsWith('/out:')).slice(5), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126)]));"].join("\n"));
  return [process.execPath, f];
}
const fakeStager = () => async (_g, _v, target) => {
  const stage = tmp("lf-look-stage-");
  put(stage, "BepInEx/core/BepInEx.dll", "bepinex"); put(stage, "BepInEx/core/0Harmony.dll", "harmony"); put(stage, "winhttp.dll", "doorstop");
  put(stage, "BepInEx/plugins/XUnity.AutoTranslator/XUnity.dll", "xuat"); put(stage, `BepInEx/Translation/${target}/Text/_LocaForge.txt`, "Play=Грати");
  return { stage, result: { bepinex: true, xuat: true, translations: 1, errors: [] } };
};
const tcView = () => ({ source: "en", locales: ["en", "de", "ru"], files: [
  { file: "Titles", system: "tc", entries: [{ key: "BOSS_MAIN", source: "Great Boss", target: "Великий бос" }] },
  { file: "Song", system: "tc", entries: [{ key: "SONG_1", source: "Sing", target: "Співай" }] }] });
const ulView = () => ({ source: "en", locales: ["en", "de"], files: [{ file: "GUI", system: "ul", entries: [{ key: "1", source: "Open", target: "Відкрити" }] }] });
async function installTc(look) {
  const { game, dataDir } = monoGame(true), v = tcView();
  const before = snapshot(game);
  const r = await installUnityRuntime(game, "-", "uk", { locale: { dataDir, view: v, groups: localeGroups(v, ""), csc: fakeCsc("LF_TC"), look }, stageRuntime: fakeStager() });
  return { game, dataDir, before, r };
}

test("the install: the project's look staged next to the plugin for a system that sizes its texts, read back, in the record", async () => {
  assert.equal(LOCALE_SYSTEMS.tc.look, true);
  for (const s of ["ul", "i2", "ds"]) assert.notEqual(LOCALE_SYSTEMS[s].look, true, `${s}: its TextMeshPro isn't sized yet (deferred-work.md)`);
  assert.deepEqual([localeLook(["tc"]), localeLook(["ul"]), localeLook(["ul", "tc"]), localeLook([])], [true, false, true, false]);
  assert.ok(RUNTIME_OUTPUT.includes(LOCALE_OVERFLOWS), "the plugin's overflow list is runtime output: it goes with the install");
  const look = changeLook(null, { scale: 0.9, add: ["Titles|BOSS_MAIN=0.7"] });
  const { game, before, r } = await installTc(look);
  assert.equal(r.separateLocale.readBack.ok, true);
  assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)), look, "the project's look, as the plugin reads it");
  assert.ok(readRecord(game).created.includes(LOCALE_LOOK));
  assert.deepEqual(readRecord(game).meta.separateLocale, { systems: ["tc"], lines: 2, tables: 2, overlay: false }, "the record's meta as before");
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before);
  // without a look given: the defaults (gamecheck's install, an older caller)
  const d = await installTc(undefined);
  assert.deepEqual(parseLookText(read(d.game, LOCALE_LOOK)), lookDefault());
  uninstallUnityRuntime(d.game);
  // a system the plugin doesn't size: no look file, and the live write says why
  const u = monoGame(false);
  await installUnityRuntime(u.game, "-", "uk", { locale: { dataDir: u.dataDir, view: ulView(), groups: localeGroups(ulView(), ""), csc: fakeCsc("LF_UL"), look }, stageRuntime: fakeStager() });
  assert.equal(fs.existsSync(path.join(u.game, ...LOCALE_LOOK.split("/"))), false);
  assert.deepEqual(liveLookUnity(u.game, "uk", look), { live: false, reason: "no-look" });
  uninstallUnityRuntime(u.game);
});

test("the live write and the overflow list: into LocaForge's own install only; the plugin's files go with the removal", async () => {
  const { game, before } = await installTc(lookDefault());
  const next = changeLook(null, { scale: 1.1, fit: false, add: ["HUD/Title Large Main=0.6,nowrap"] });
  assert.deepEqual(liveLookUnity(game, "uk", next, { write: false }), { live: true }, "it could");
  assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)), lookDefault(), "…and wrote nothing");
  assert.deepEqual(liveLookUnity(game, "uk", next), { live: true });
  assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)), next, "rewritten whole, as the plugin reads it");
  assert.deepEqual(fs.readdirSync(path.join(game, ...LOCALE_LOOK.split("/").slice(0, -1))).filter((f) => f.endsWith(".tmp")), [], "no temporary file left");
  assert.deepEqual(liveLookUnity(game, "de", next), { live: false, reason: "other-target" });
  assert.deepEqual(liveLookUnity(tmp("lf-look-none-"), "uk", next), { live: false, reason: "not-installed" });
  assert.deepEqual(liveLookUnity(null, "uk", next), { live: false, reason: "not-installed" });
  // the overflow list: none before the game ran; the plugin's list as it writes it; one being written read again, then said
  assert.deepEqual(readOverflowsUnity(game, "uk"), { installed: true, at: null, entries: [] });
  put(game, LOCALE_OVERFLOWS, overText("2026-12-11T10:00:00Z", [["Root/HUD/Title Large Main", "Titles", "BOSS_MAIN", "Великий бос", "40", "36", "22", "21.5", "1"]]));
  const r = readOverflowsUnity(game, "uk");
  assert.equal(r.at, "2026-12-11T10:00:00Z");
  assert.deepEqual(r.entries.map((e) => [e.group, e.key, e.need]), [["Titles", "BOSS_MAIN", 21.5]]);
  put(game, LOCALE_OVERFLOWS, overText("2026-12-11T10:00:00Z", [["A", "", "", "x", "1", "1", "1", "1", "0"]], null));
  assert.equal(readOverflowsUnity(game, "uk").incomplete, true);
  assert.equal(readOverflowsUnity(game, "de").installed, false);
  // the game ran: the plugin wrote its list and BepInEx its config — the removal takes them with the rest
  put(game, LOCALE_OVERFLOWS, overText("2026-12-11T10:00:00Z", []));
  uninstallUnityRuntime(game);
  assert.deepEqual(snapshot(game), before, "every file and folder as before");
});

// ── the routes ──
test("the routes: GET / POST /api/look (saved, written into the installed game at once), /api/look/overflows with the fix; never Russian", async () => {
  await loadPlugins();                                                   // the built-in Unity installer
  const { game, dataDir } = await installTc(lookDefault());
  const analysis = { engine: { name: "Unity" }, unity: { dataDir } };
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  const port = await listenLoopback(server);
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  const post = (p, b) => fetch(url(p), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  try {
    let res = await fetch(url(`/api/look?appid=${ROUTES}&locale=uk`));
    let j = await res.json();
    assert.deepEqual(j.look, lookDefault());
    assert.deepEqual(j.systems, ["tc"], "the systems whose texts the plugin sizes (the editor offers the field there)");
    assert.deepEqual(j.limits, LOOK_LIMITS);
    assert.equal((await fetch(url("/api/look?locale=uk"))).status, 400, "no appid");
    assert.equal((await fetch(url(`/api/look?appid=${ROUTES}&locale=ru`))).status, 400, "never Russian");
    assert.equal((await post("/api/look", { appid: ROUTES, locale: "ru-RU", scale: 0.9 })).status, 400);
    // a change without the game: saved only
    j = await (await post("/api/look", { appid: ROUTES, locale: "uk", scale: 0.9 })).json();
    assert.equal(j.look.scale, 0.9);
    assert.equal(j.game, undefined);
    assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)), lookDefault(), "the game untouched without its analysis");
    // with it: written at once (the installer's live update, look: true)
    j = await (await post("/api/look", { appid: ROUTES, locale: "uk", fit: false, min: 0.6, add: ["Titles|BOSS_MAIN=0.7"], analysis })).json();
    assert.deepEqual(j.game, { live: true });
    assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)), j.look);
    assert.deepEqual([j.look.scale, j.look.fit, j.look.overrides], [0.9, { on: false, min: 0.6 }, [{ group: "Titles", key: "BOSS_MAIN", scale: 0.7 }]]);
    assert.deepEqual(store.getLook(ROUTES, "uk"), j.look, "the project's");
    j = await (await post("/api/install-live", { appid: ROUTES, analysis, target: "uk", look: true, probe: true })).json();
    assert.deepEqual(j, { supported: true, live: true }, "the Install tab's and the agent's question: would a change reach the game");
    // the plugin's list → each text with the override that applies and the shrink's scale
    put(game, LOCALE_OVERFLOWS, overText("2026-12-11T10:00:00Z", [
      ["Root/HUD/Title Large Main", "Titles", "BOSS_MAIN", "Великий бос", "40", "28", "22", "21.5", "0"], ["Root/Menu/Label", "", "", "Label", "30", "27", "25.5", "25.5", "0"]]));
    j = await (await post("/api/look/overflows", { appid: ROUTES, analysis, target: "uk" })).json();
    assert.equal(j.supported, true); assert.equal(j.installed, true); assert.equal(j.at, "2026-12-11T10:00:00Z");
    assert.deepEqual(j.entries.map((e) => [e.path, e.suggest, e.override?.scale ?? null]), [["Root/HUD/Title Large Main", 0.53, 0.7], ["Root/Menu/Label", 0.85, null]]);
    assert.equal((await post("/api/look/overflows", { appid: ROUTES, analysis, target: "ru" })).status, 400);
    j = await (await post("/api/look", { appid: ROUTES, locale: "uk", remove: ["Titles|BOSS_MAIN"], analysis })).json();
    assert.deepEqual(parseLookText(read(game, LOCALE_LOOK)).overrides, [], "removed, in the game too");
  } finally {
    server.close();
    uninstallUnityRuntime(game);
  }
});

// ── the agent's commands and tools ──
test("the command: `look` shows and changes (repeatable --override / --remove, refused numbers asked wrongly), `overflows` gives each text its fix", async () => {
  const a = parseArgs(["look", "G", "--set", "scale=0.9", "--override", "A|k=0.8", "--override=HUD/T=0.7,wrap", "--remove", "A|old", "--fit", "off", "--min", "60%"]);
  assert.deepEqual([a.set, a.override, a.remove, a.fit, a.min], [["scale=0.9"], ["A|k=0.8", "HUD/T=0.7,wrap"], ["A|old"], "off", "60%"]);
  const posts = [];
  const api = (game) => ({
    async get(p) {
      if (p === "/api/games") return [game];
      if (p.startsWith("/api/analyze")) return { engine: { name: "Unity" }, unity: { dataDir: "D" } };
      if (p.startsWith("/api/look?")) return { look: lookDefault(), limits: LOOK_LIMITS };
      throw new Error("unexpected " + p);
    },
    async post(p, b) {
      posts.push([p, b]);
      if (p === "/api/look") return { look: changeLook(null, b), ...(b.analysis ? { game: { live: true } } : {}) };
      if (p === "/api/install-live") return { supported: true, live: false, reason: "no-look" };
      if (p === "/api/look/overflows") return { supported: true, installed: true, at: "T", entries: [
        { path: "Root/T", group: "Titles", key: "BOSS", text: "x", size: 40, base: 40, fitted: 30, need: 31.3, floored: false, suggest: 0.78 },
        { path: "Root/L", text: "y", size: 30, base: 30, fitted: 25, need: 25, floored: false, suggest: 0.83 }] };
      throw new Error("unexpected " + p);
    },
  });
  const noPath = api({ appid: "1", name: "Game", path: null });
  let r = await callCommand(noPath, a);
  assert.deepEqual(posts[0], ["/api/look", { appid: "1", locale: "uk", scale: 0.9, fit: false, min: 0.6,
    add: [{ group: "A", key: "k", scale: 0.8 }, { path: "HUD/T", scale: 0.7, wrap: true }], remove: [{ group: "A", key: "old" }] }], "no game folder here: saved only");
  assert.equal(r.changed, true); assert.equal(r.look.scale, 0.9); assert.equal(r.game, undefined);
  posts.length = 0;
  r = await callCommand(noPath, parseArgs(["look", "G"]));
  assert.deepEqual([posts.length, r.look, r.limits], [0, lookDefault(), LOOK_LIMITS], "no flag: shown, nothing written");
  const here = api({ appid: "1", name: "Game", path: os.tmpdir() });
  r = await callCommand(here, parseArgs(["look", "G"]));
  assert.deepEqual(r.game, { live: false, reason: "no-look" }, "would a change reach the game: asked, nothing written");
  assert.deepEqual(posts.at(-1)[1].probe, true);
  r = await callCommand(here, parseArgs(["look", "G", "--set", "fit=on"]));
  assert.equal(posts.at(-1)[1].analysis.unity.dataDir, "D", "the game here: the change goes into it at once");
  assert.deepEqual(r.game, { live: true });
  for (const bad of [["--set", "scale=2"], ["--set", "size=1"], ["--fit", "maybe"], ["--min", "abc"], ["--override", "x"], ["--override", "A|k=9"], ["--remove", " "]]) {
    await assert.rejects(callCommand(noPath, parseArgs(["look", "G", ...bad])), (e) => e.code === 2, bad.join(" "));
  }
  r = await callCommand(here, parseArgs(["overflows", "G"]));
  assert.deepEqual(r.entries.map((e) => e.fix), ["Titles|BOSS=0.78", "Root/L=0.83"], "the line's override when known, else the place's");
  assert.deepEqual([r.supported, r.installed, r.run, r.texts], [true, true, "T", 2]);
  await assert.rejects(callCommand(noPath, parseArgs(["look", "G", "--locale", "ru"])), (e) => e.code === 2, "never Russian");
});

test("the MCP tools: look (numbers, a boolean, lists of overrides) and overflows, typed as the schema says", () => {
  const look = TOOLS.find((t) => t.name === "look"), over = TOOLS.find((t) => t.name === "overflows");
  assert.ok(look && over);
  assert.deepEqual(Object.keys(look.inputSchema.properties).sort(), ["appid", "fit", "game", "locale", "min", "override", "remove", "scale", "weight"]);
  assert.deepEqual(wrongTypes(look, { scale: "0.9", fit: "false", override: "A|k=0.8" }).map((x) => x.name), ["scale", "fit", "override"]);
  assert.deepEqual(wrongTypes(look, { weight: "0.2" }).map((x) => x.name), ["weight"], "the weight a number");
  assert.deepEqual(commandArgs("look", { game: "G", weight: -0.2 }), { _: ["look", "G"], weight: "-0.2" });
  assert.deepEqual(wrongTypes(look, { scale: 0.9, min: 0.6, fit: true, override: ["A|k=0.8"], remove: ["A|j"] }), []);
  assert.deepEqual(wrongTypes(look, { scale: Number.NaN }).map((x) => x.name), ["scale"]);
  assert.deepEqual(commandArgs("look", { game: "G", scale: 0.9, fit: false, override: ["A|k=0.8"] }), { _: ["look", "G"], scale: "0.9", fit: false, override: ["A|k=0.8"] });
  assert.equal(over.annotations.readOnlyHint, true);
});

// ── the skills and the window ──
test("the skills say when to use them; the Install tab's component compiles, its words in both languages", async () => {
  const skill = readSrc(path.join(ROOT, "skill", "locaforge", "SKILL.md")), engines = readSrc(path.join(ROOT, "skill", "locaforge", "references", "engines.md"));
  assert.match(skill, /locaforge look <game>/); assert.match(skill, /locaforge overflows <game>/);
  assert.match(skill, /Never ask for code/);
  assert.match(engines, /### The look in the game/);
  // .claude/ stays private: the public source snapshot (scripts/publish-source.mjs) runs the tests without it
  const gameCheck = path.join(ROOT, ".claude", "skills", "game-check", "SKILL.md");
  if (fs.existsSync(gameCheck)) assert.match(readSrc(gameCheck), /overflows <game>/, "the game check reads the list after a run");
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, "gui", "i18n", "en.json"), "utf8")), uk = JSON.parse(fs.readFileSync(path.join(ROOT, "gui", "i18n", "uk.json"), "utf8"));
  for (const f of ["LookPane.svelte", "Editor.svelte"]) {
    const src = readSrc(path.join(ROOT, "gui", "src", f));
    const keys = [...src.matchAll(/\$t\("(look\.[\w.]+)"/g)].map((m) => m[1]);
    assert.ok(keys.length > (f === "Editor.svelte" ? 3 : 20), f);
    for (const k of keys) { assert.ok(en[k], `${f}: en ${k}`); assert.ok(uk[k], `${f}: uk ${k}`); }
  }
  for (const k of [...Object.keys(en), ...Object.keys(uk)].filter((x) => x.startsWith("look."))) assert.ok(en[k] && uk[k], k);
  const compiler = path.join(ROOT, "gui", "node_modules", "svelte", "src", "compiler", "index.js");
  if (!fs.existsSync(compiler)) return;                                  // the GUI's packages not installed here
  const { compile } = await import(pathToFileURL(compiler).href);
  const r = compile(fs.readFileSync(path.join(ROOT, "gui", "src", "LookPane.svelte"), "utf8"), { filename: "LookPane.svelte" });
  assert.deepEqual(r.warnings.map((w) => w.code), [], "no warnings (a11y included)");
});
