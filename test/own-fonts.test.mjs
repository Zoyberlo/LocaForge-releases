// The person's own font file in the place of a game font (src/fonts/own.mjs, 2026-12-23): kept in the project, checked,
// carried by every install and package of an Unreal game, over the window's routes and the agent's command.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ownFonts, ownFontBytes, ownFontFile, setOwnFont, removeOwnFont, fontRights } from "../src/fonts/own.mjs";
import { fontLines } from "../src/package/build.mjs";
import { api as makeApi } from "../src/agent/client.mjs";
import { callCommand } from "../src/agent/cli.mjs";
import { commandArgs } from "../src/agent/mcp.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import { writePak, readPakFlatLite, readRecordFile } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { wrapUfont, unwrapUfont } from "../src/unreal/fonts.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { ttf } from "./_ttf.mjs";

const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const LATIN = range(0x20, 95), RU = range(0x0410, 64), UK = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];
const A = "_test_ownfont_1";
const wipe = (id) => { for (const d of [store.paths(id).dir, path.join(ROOT, "projects", "_backups", id)]) fs.rmSync(d, { recursive: true, force: true }); };
after(() => wipe(A));
const code = (f) => { try { f(); return null; } catch (e) { return e.code; } };

test("own fonts are kept in the project: one per game font, checked, pruned; a lost file is said by name", () => {
  const mine = ttf([...LATIN, ...RU, ...UK], { family: "Mine", weight: 700, style: "Bold" }), other = ttf([...LATIN, ...RU], { family: "Other" });
  assert.deepEqual(ownFonts(A), [], "no project, no fonts");
  const r = setOwnFont(A, "G/Fonts/Bold.ufont", "C:\\fonts\\mine.ttf", mine);
  assert.deepEqual([r.name, r.family, r.weight, r.ext, r.missingUk], ["mine.ttf", "Mine", 700, "ttf", []]);
  setOwnFont(A, "G/Fonts/Semi.ufont", "mine.ttf", mine);                                   // one file for two game fonts
  assert.deepEqual(ownFonts(A).map((f) => f.path), ["G/Fonts/Bold.ufont", "G/Fonts/Semi.ufont"]);
  assert.ok(ownFontBytes(A, r).equals(mine));
  assert.deepEqual(setOwnFont(A, "g/fonts/bold.ufont", "other.ttf", other).missingUk, ["І", "і", "Ї", "ї", "Є", "є", "Ґ", "ґ"], "taken all the same: the person's choice, shown as lacking");
  assert.equal(ownFonts(A).length, 2, "the same game font in another case is the same font");
  assert.ok(ownFontFile(A, r.id), "still used by Semi");
  assert.equal(removeOwnFont(A, "G/Fonts/Semi.ufont"), true);
  assert.equal(removeOwnFont(A, "G/Fonts/Semi.ufont"), false);
  assert.equal(ownFontFile(A, r.id), null, "its file went with the last use");
  const left = ownFonts(A)[0], file = ownFontFile(A, left.id);
  fs.writeFileSync(file, "changed on disk");
  assert.throws(() => ownFontBytes(A, left), (e) => e.code === "own-font-lost" && /other\.ttf/.test(e.message));
  assert.equal(code(() => setOwnFont(A, "x", "a.png", Buffer.from("not a font at all"))), "not-a-font");
  assert.equal(code(() => setOwnFont(A, "x", "a.ttc", Buffer.concat([Buffer.from("ttcf"), mine]))), "collection");
  assert.equal(code(() => setOwnFont(A, "x", "a.ttf", mine.subarray(0, 14))), "not-a-font", "a cut file");
});

test("a font's own words on its rights go along; the README tells the free donor from the author's files", () => {
  const f = ttf(LATIN, { names: [[0, "Copyright 2026 Someone"], [13, "SIL Open Font License 1.1"], [14, "https://openfontlicense.org"]] });
  assert.equal(fontRights(f, "mine.ttf"), "mine.ttf\r\n\r\nCopyright 2026 Someone\r\nSIL Open Font License 1.1\r\nhttps://openfontlicense.org\r\n");
  assert.equal(fontRights(ttf(LATIN), "bare.ttf"), null);
  const both = fontLines([{ was: "Bebas", donor: "Noto Sans" }, { was: "Mont", donor: "mine.ttf", own: true }]);
  assert.match(both[0], /\(Bebas\) замінено вільним шрифтом Noto Sans/);
  assert.match(both[1], /\(Mont\) замінено шрифтами, які додали автори перекладу: mine\.ttf/);
  assert.deepEqual(fontLines([]), []);
});

// ── an Unreal game, over the routes and the command ──
const G = "_test_ownfont_2", P = "OwnGame/Content/", BOLD = P + "UI/Bold.ufont", SEMI = P + "UI/Semi.ufont";
let dir, server, base, api, analysis;
const gameFont = ttf([...LATIN, ...RU, ...UK], { family: "Game Bold", weight: 700 }), mine = ttf([...LATIN, ...RU, ...UK, 0x2019], { family: "Mine", names: [[0, "Copyright Me"]] });
before(async () => {
  process.env.LOCAFORGE_FONTCACHE = fs.mkdtempSync(path.join(os.tmpdir(), "lf-ownf-cache-"));
  await loadPlugins();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-ownf-"));
  const locres = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [{ hash: Buffer.from([5, 6, 7, 8]), name: "K", srcHash: 1, value: "Play now" }] }] });
  fs.mkdirSync(path.join(dir, P, "Paks"), { recursive: true });
  fs.writeFileSync(path.join(dir, P, "Paks", "pakchunk0-Windows.pak"), writePak([{ path: P + "Localization/Game/en/Game.locres", data: locres },
    { path: BOLD, data: wrapUfont(gameFont, true) }, { path: SEMI, data: ttf([...LATIN, ...RU, ...UK], { family: "Game Semi" }) }]));
  store.setSource(G, "Own Game", { source: "en", files: [{ file: "Game.locres", entries: [{ key: "NS::K", source: "Play now" }] }] });
  store.setEntries(G, "uk", [{ file: "Game.locres", key: "NS::K", value: "Грати м’яко", mt: true }], {});
  server = http.createServer((req, res) => handleRequest(req, res, { version: "t", onBeat() {}, onQuit() {} }));
  base = `http://127.0.0.1:${await listenLoopback(server)}`;
  const real = makeApi({ base });                           // the PC's own Steam library isn't read: it takes seconds, and the game is a folder
  api = { ...real, get: (p) => (p === "/api/games" ? Promise.resolve([]) : real.get(p)) };
  analysis = await api.get(`/api/analyze?path=${encodeURIComponent(dir)}&appid=${G}`);
});
after(() => { server?.close(); server?.closeAllConnections?.(); wipe(G); for (const d of [dir, process.env.LOCAFORGE_FONTCACHE]) if (d) fs.rmSync(d, { recursive: true, force: true }); delete process.env.LOCAFORGE_FONTCACHE; });
const cmd = (name, a = {}) => callCommand(api, { ...commandArgs(name, { game: dir, appid: G, ...a }), locale: "uk" });
const ourPak = () => { const d = path.join(dir, P, "Paks"), f = fs.readdirSync(d).find((n) => /LocaForge_P\.pak$/.test(n)); return f && path.join(d, f); };
const inPak = (p) => { const rec = readPakFlatLite(ourPak()).records.find((r) => r.path === p); return rec ? readRecordFile(ourPak(), rec) : null; };

test("the command puts a file in a game font's place; an install carries it, wrapped as the original, until it is taken off", async () => {
  assert.equal(analysis.engine.name, "Unreal");
  const file = path.join(dir, "мій шрифт.ttf");
  fs.writeFileSync(file, mine);
  await assert.rejects(cmd("ownfont", { for: "Nope", file }), (e) => e.code === 2 && e.extra.fonts.length === 2);
  await assert.rejects(cmd("ownfont", { for: "Bold" }), (e) => e.code === 2);
  const r = await cmd("ownfont", { for: "Bold", file });                                   // the game's fonts are read on the way
  assert.equal(r.for, BOLD);
  assert.deepEqual(r.own.map((f) => [f.for, f.file, f.family, f.lacks]), [[BOLD, "мій шрифт.ttf", "Mine", ""]]);
  const i = await cmd("install");
  assert.deepEqual(i.result.ownFonts, [{ font: BOLD, file: "мій шрифт.ttf" }]);
  const got = unwrapUfont(inPak(BOLD));
  assert.ok(got.wrapped && got.font.equals(mine), "the person's file, in the game font's wrapping");
  assert.equal(inPak(SEMI), null, "the others as they are");
  await cmd("install", { noFonts: true });
  assert.equal(inPak(BOLD), null, "--no-fonts: not the own ones either");
  assert.deepEqual((await cmd("ownfont", { off: BOLD })).own, []);
  await cmd("install");
  assert.equal(inPak(BOLD), null);
});

test("the window's routes: refusals with a code, the preview's file, the letters it lacks; a package carries the font and its rights", async () => {
  const put = (body) => api.post("/api/fonts/own", { appid: G, engine: "Unreal", ...body }), data = mine.toString("base64");
  const refused = async (p) => { try { await p; return null; } catch (e) { return [e.status, e.body?.code]; } };
  assert.deepEqual(await refused(put({ path: "no/such.ufont", name: "a.ttf", data })), [400, "no-such-font"]);
  assert.deepEqual(await refused(put({ path: SEMI, name: "a.ttf", data: Buffer.from("text").toString("base64") })), [400, "not-a-font"]);
  assert.deepEqual(await refused(api.post("/api/fonts/own", { appid: G, engine: "Godot", path: SEMI, name: "a.ttf", data })), [400, "not-supported"]);
  const r = await put({ path: SEMI.toUpperCase(), name: "bare.ttf", data: ttf([...LATIN, ...RU, ...UK], { names: [[0, "Copyright Me"]] }).toString("base64") });
  assert.equal(r.font.path, SEMI, "the game's own spelling of the path");
  assert.equal((await fetch(`${base}/api/fonts/own-file?appid=${G}&id=${r.font.id}`)).status, 200);
  assert.equal((await fetch(`${base}/api/fonts/own-file?appid=${G}&id=${"0".repeat(40)}`)).status, 404);
  const l = await api.get(`/api/fonts/letters?appid=${G}&engine=Unreal&locale=uk`);
  assert.deepEqual(l.own.map((f) => [f.path, f.lacks]), [[SEMI, [{ ch: "’", lines: 1 }]]], "the translation's ’ isn't in this file");
  const stageDir = path.join(dir, "stage");
  const part = await registry.installers.get("Unreal").package({ appid: G, analysis, target: "uk", fonts: [SEMI] }, { stageDir });
  assert.deepEqual(part.fontsReplaced, [{ was: "Game Semi", donor: "bare.ttf", own: true }], "the own file goes before the free donor, though the font is ticked too");
  assert.deepEqual(part.notices.map((n) => n.name.replace(/\([0-9a-f]{6}\)/, "(id)")), ["licenses/bare.ttf (id).txt"], "no Noto Sans in it, so no OFL");
  assert.match(part.notices[0].data.toString("utf8"), /Copyright Me/);
  // an update took the game's font away: the install says which, nothing is written quietly without it
  store.setGameMeta(G, {});
  const own = JSON.parse(fs.readFileSync(path.join(store.paths(G).dir, "own-fonts", "own.json"), "utf8"));
  own.fonts[0].path = P + "UI/Gone.ufont";
  fs.writeFileSync(path.join(store.paths(G).dir, "own-fonts", "own.json"), JSON.stringify(own));
  await api.post("/api/install-unreal", { appid: G, analysis, target: "uk", slot: "uk" });
  let s; do { await new Promise((ok) => setTimeout(ok, 30)); s = await api.get(`/api/install-progress?appid=${G}`); } while (!s.finished);
  assert.deepEqual([s.code, /Gone\.ufont \(bare\.ttf\)/.test(s.error)], ["own-font-gone", true]);
});
