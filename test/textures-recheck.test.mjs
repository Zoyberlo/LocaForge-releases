// Textures after a game update (the author's call, 2026-12-05): a scan of another build reads the marked textures'
// originals again, a changed one gets a mark and the two actions — take the new original, or keep the one edited over.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import * as tex from "../src/textures/store.mjs";
import { recheckOriginals } from "../src/textures/scan.mjs";

const ID = "t95texrecheck";
const A = "aaaaaaaaaaaa", B = "bbbbbbbbbbbb", C = "cccccccccccc", D = "dddddddddddd";
const clean = () => fs.rmSync(store.paths(ID).dir, { recursive: true, force: true });
// an edited copy is a PNG (a copy that isn't is never installed — inventory 29)
const PIC = (s) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(s)]);
const item = (id, name) => ({ id, name, w: 4, h: 4, format: "RGBA32", src: { file: "sharedassets0.assets" }, pathId: "1" + id.charCodeAt(0) });

// the Python tool faked: `export` writes what the new build holds, `same` answers by the pixels given
function fakeRun(newBuild, samePixels = new Set()) {
  const calls = [];
  return { calls, run: async (script, args) => {
    calls.push(args[0]);
    if (args[0] === "export") {
      const want = JSON.parse(fs.readFileSync(args[3], "utf8"));
      fs.mkdirSync(path.join(args[2], "orig"), { recursive: true });
      for (const w of want) if (newBuild[w.id]) fs.writeFileSync(path.join(args[2], "orig", `${w.id}.png`), newBuild[w.id]);
      return { exported: want.filter((w) => newBuild[w.id]).map((w) => w.id), failed: want.filter((w) => !newBuild[w.id]).map((w) => ({ id: w.id, error: "not found" })) };
    }
    if (args[0] === "same") {
      const ids = JSON.parse(fs.readFileSync(args[3], "utf8"));
      return { same: ids.filter((i) => samePixels.has(i)), differ: ids.filter((i) => !samePixels.has(i)) };
    }
    return { error: "unknown" };
  } };
}

test("a scan of another build: an unchanged original keeps its place, a changed one waits beside it with a mark", async () => {
  clean();
  try {
    const P = tex.texPaths(ID);
    tex.writeIndex(ID, { version: 1, at: 1, buildid: "200", items: [item(A, "Logo"), item(B, "Sign"), item(C, "Menu")] });   // D: not in the new build's scan
    fs.mkdirSync(P.orig, { recursive: true });
    for (const id of [A, B, C, D]) fs.writeFileSync(tex.origFile(ID, id), `old ${id}`);
    tex.recordOriginals(ID, [A, B, C, D], "100");
    // the user edited Sign: its copy differs from the original
    fs.mkdirSync(P.edit, { recursive: true });
    fs.writeFileSync(tex.editFile(ID, item(B, "Sign")), PIC("my Sign"));
    const f = fakeRun({ [A]: `old ${A}`, [B]: `new ${B}`, [C]: `repacked ${C}` }, new Set([C]));
    const r = await recheckOriginals(ID, "X:/game_Data", { buildid: "200", run: f.run });
    assert.deepEqual(r.changed, [B]);
    assert.equal(r.checked, 3);
    assert.deepEqual(f.calls, ["export", "same"]);                  // only C (other bytes) asked by its pixels
    const st = (id, name) => tex.texState(ID, item(id, name));
    assert.equal(st(A, "Logo").changed, false);
    assert.equal(st(B, "Sign").changed, true);
    assert.equal(st(C, "Menu").changed, false);
    assert.equal(fs.readFileSync(tex.origFile(ID, B), "utf8"), `old ${B}`);   // the original stays until the user takes the new one
    assert.equal(fs.readFileSync(tex.imagePath(ID, B, "newer"), "utf8"), `new ${B}`);
    assert.equal(tex.origBuilds(ID)[A].buildid, "200");
    assert.equal(tex.origBuilds(ID)[D].buildid, "100");             // not in the new build: left as it was
    assert.ok(!fs.existsSync(path.join(P.dir, "recheck")));
    // the install hears of it: an edited texture over an old picture
    const staged = tex.stageTextures(ID, "uk", path.join(P.dir, "stage"));
    assert.deepEqual([staged.staged, staged.changed], [1, ["Sign"]]);
    // the same build again: nothing read
    const g = fakeRun({});
    assert.equal((await recheckOriginals(ID, "X:/game_Data", { buildid: "200", run: g.run })).checked, 0);
    assert.deepEqual(g.calls, []);
  } finally { clean(); }
});

test("take the new original: the edit is kept aside, the copy starts over; keep mine: the mark goes, the original stays", async () => {
  clean();
  try {
    const P = tex.texPaths(ID);
    tex.writeIndex(ID, { version: 1, at: 1, buildid: "300", items: [item(A, "Logo"), item(B, "Sign")] });
    fs.mkdirSync(P.orig, { recursive: true });
    for (const id of [A, B]) fs.writeFileSync(tex.origFile(ID, id), `old ${id}`);
    tex.recordOriginals(ID, [A, B], "100");
    fs.mkdirSync(P.edit, { recursive: true });
    fs.writeFileSync(tex.editFile(ID, item(A, "Logo")), PIC("my Logo"));
    fs.writeFileSync(tex.editFile(ID, item(B, "Sign")), PIC("my Sign"));
    const f = fakeRun({ [A]: `new ${A}`, [B]: `new ${B}` });
    assert.deepEqual((await recheckOriginals(ID, "X:/game_Data", { buildid: "300", run: f.run })).changed.sort(), [A, B]);

    const took = tex.takeNewOriginal(ID, A);
    assert.equal(took.changed, false);
    assert.equal(took.edited, false);                                // nothing edited over the new picture yet
    assert.equal(fs.readFileSync(tex.origFile(ID, A), "utf8"), `new ${A}`);
    assert.deepEqual(fs.readFileSync(took.oldEdit), PIC("my Logo"));  // the user's work is not lost
    assert.equal(tex.origBuilds(ID)[A].buildid, "300");

    const kept = tex.keepOldOriginal(ID, B);
    assert.equal(kept.changed, false);
    assert.equal(kept.edited, true);                                 // the edit still goes in
    assert.equal(fs.readFileSync(tex.origFile(ID, B), "utf8"), `old ${B}`);
    assert.equal(tex.imagePath(ID, B, "newer"), null);
    assert.equal(tex.origBuilds(ID)[B].buildid, "300");              // the next scan of this build doesn't ask again
    assert.equal(tex.takeNewOriginal(ID, B), null);                  // nothing newer to take
  } finally { clean(); }
});
