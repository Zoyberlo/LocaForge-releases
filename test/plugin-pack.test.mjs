// A plugin in one file (roadmap D2): a folder packed into a .lfplugin and installed elsewhere byte for byte, an update in
// one rename, and what a file from someone else is refused for (not a zip, a path out of the folder, no / a bad manifest,
// too many files, a file twice, an id that isn't one; the limits read from the zip's directory before anything is
// inflated, an entry bigger than it says cut off). The consent covers the files: a same-version .lfplugin with other
// files runs nothing until it is approved again. And the "new game plugin" template: a valid game that installs and
// comes out cleanly.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { packPlugin, readPluginFile, installPluginFile } from "../src/plugins/pack.mjs";
import { loadPlugins, approvePlugin, loadState, pluginLog } from "../src/plugins/load.mjs";
import { zipBuffer, readZip } from "../src/package/zip.mjs";
import { validateSpec, codeAdapter } from "../src/described/code.mjs";
import { installSlot, removeSlot } from "../src/described/install.mjs";
import { registry as coreRegistry } from "../src/plugins/registry.mjs";
import { ROOT } from "../src/root.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-pack-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const mk = (dir, files) => { for (const [rel, data] of Object.entries(files)) { const p = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); } };
const read = (dir) => {
  const out = {};
  const walk = (d, rel = "") => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out[r] = fs.readFileSync(path.join(d, e.name), "utf8"); } };
  walk(dir);
  return out;
};
const manifest = (version = "1.0.0", id = "game-test") => JSON.stringify({ id, name: "Test game", version, main: "index.mjs" });

test("pack → install elsewhere: the same files; an update replaces the folder; no leftovers", () => {
  const from = path.join(tmp, "from"), to = path.join(tmp, "to");
  mk(path.join(from, "game-test"), { "manifest.json": manifest(), "index.mjs": "export function register() {}\n", "lib/util.mjs": "export const x = 1;\n",
    "node_modules/big/index.js": "skipped", ".git/HEAD": "skipped" });
  const p = packPlugin("game-test", { dir: from });
  assert.equal(p.name, "game-test-1.0.0.lfplugin");
  const { hash, ...r } = installPluginFile(p.data, { dir: to });
  assert.deepEqual(r, { id: "game-test", name: "Test game", version: "1.0.0", replaced: false, files: 3, approved: false });
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(read(path.join(to, "game-test")), { "index.mjs": "export function register() {}\n", "lib/util.mjs": "export const x = 1;\n", "manifest.json": manifest() });
  mk(path.join(from, "game-test"), { "manifest.json": manifest("1.1.0") });
  fs.rmSync(path.join(from, "game-test", "lib"), { recursive: true });
  const u = installPluginFile(packPlugin("game-test", { dir: from }).data, { dir: to });
  assert.equal(u.replaced, true);
  assert.equal(u.version, "1.1.0");
  assert.ok(!fs.existsSync(path.join(to, "game-test", "lib")), "the old version's files are gone");
  assert.deepEqual(fs.readdirSync(to), ["game-test"], "no .new / .old left");
  assert.throws(() => packPlugin("../from", { dir: from }), /no plugin/);
});

test("a .lfplugin with one top folder installs too", () => {
  const z = zipBuffer([{ name: "game-top/manifest.json", data: Buffer.from(manifest("2.0.0", "game-top")) }, { name: "game-top/index.mjs", data: Buffer.from("//") }]);
  const r = readPluginFile(z);
  assert.equal(r.manifest.id, "game-top");
  assert.deepEqual(r.files.map((f) => f.rel).sort(), ["index.mjs", "manifest.json"]);
});

test("refused: not a zip, a path out of the folder, no manifest, a bad manifest, too many files", () => {
  assert.throws(() => readPluginFile(Buffer.from("hello")), /not a \.lfplugin/);
  const z = (entries) => zipBuffer(entries.map(([name, data]) => ({ name, data: Buffer.from(data) })));
  assert.throws(() => readPluginFile(z([["manifest.json", manifest()], ["../evil.mjs", "x"]])), /outside its folder/);
  assert.throws(() => readPluginFile(z([["manifest.json", manifest()], ["C:/evil.mjs", "x"]])), /outside its folder/);
  assert.throws(() => readPluginFile(z([["index.mjs", "x"]])), /no manifest\.json/);
  assert.throws(() => readPluginFile(z([["manifest.json", "{ not json"]])), /not valid JSON/);
  assert.throws(() => readPluginFile(z([["manifest.json", JSON.stringify({ id: "a/b", name: "x", version: "1" })]])), /manifest/);
  assert.throws(() => readPluginFile(z([["manifest.json", manifest()], ...Array.from({ length: 2001 }, (_, i) => [`f${i}.txt`, "x"])])), /at most 2000/);
  const dir = path.join(tmp, "refused");
  assert.throws(() => installPluginFile(z([["../evil.mjs", "x"], ["manifest.json", manifest()]]), { dir }));
  assert.ok(!fs.existsSync(path.join(tmp, "evil.mjs")));
  assert.throws(() => readPluginFile(z([["manifest.json", manifest()], ["index.mjs:hidden", "x"]])), /outside its folder/);   // an NTFS stream
  assert.throws(() => readPluginFile(z([["manifest.json", manifest()], ["index.mjs", "a"], ["INDEX.mjs", "b"]])), /twice/);
});

// A zip written by hand: each entry's method, packed body, CRC and declared size as given (zipBuffer would tell the truth).
function craftZip(entries) {
  const parts = [], dir = [];
  let pos = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(e.method, 8);
    h.writeUInt32LE(e.crc >>> 0, 14); h.writeUInt32LE(e.body.length, 18); h.writeUInt32LE(e.size, 22); h.writeUInt16LE(name.length, 26);
    dir.push({ name, e, off: pos });
    parts.push(h, name, e.body);
    pos += 30 + name.length + e.body.length;
  }
  const start = pos;
  for (const { name, e, off } of dir) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(e.method, 10);
    c.writeUInt32LE(e.crc >>> 0, 16); c.writeUInt32LE(e.body.length, 20); c.writeUInt32LE(e.size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push(c, name);
    pos += 46 + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length, 8); end.writeUInt16LE(dir.length, 10);
  end.writeUInt32LE(pos - start, 12); end.writeUInt32LE(start, 16);
  return Buffer.concat([...parts, end]);
}
const stored = (name, text) => { const body = Buffer.from(text); return { name, method: 0, body, crc: zlib.crc32(body), size: body.length }; };

test("a .lfplugin's limits come from the zip's directory, before anything is inflated; an entry is never bigger than it says", () => {
  const MB = 1024 * 1024, junk = Buffer.from([0xff, 0xff, 0xff, 0xff]);    // not a deflate stream: inflating it would throw
  const big = (i) => ({ name: `big${i}.bin`, method: 8, body: junk, crc: 0, size: 100 * MB });
  // declared 300 MB of junk → refused by the declared sizes (inflating first would have said "invalid …")
  assert.throws(() => readPluginFile(craftZip([stored("manifest.json", manifest()), big(1), big(2), big(3)])), /unpacks to 300 MB \(at most 200\)/);
  const many = Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}.bin`, method: 8, body: junk, crc: 0, size: 1 }));
  assert.throws(() => readPluginFile(craftZip([stored("manifest.json", manifest()), ...many])), /holds 2002 files \(at most 2000\)/);
  // a bomb: 64 MB of zeros declared as 1 000 bytes → cut off at 1 000, never inflated whole
  const bomb = { name: "bomb.bin", method: 8, body: zlib.deflateRawSync(Buffer.alloc(64 * MB)), crc: 0, size: 1000 };
  assert.throws(() => readZip(craftZip([bomb])), /bigger than the zip says: bomb\.bin/);
  assert.throws(() => readPluginFile(craftZip([stored("manifest.json", manifest()), bomb])), /bigger than the zip says/);
  // a stored entry whose declared size lies
  assert.throws(() => readZip(craftZip([{ ...stored("a.txt", "hello"), size: 3 }])), /not the size the zip says: a\.txt/);
  assert.deepEqual(readZip(craftZip([stored("a.txt", "hello")])).map((e) => e.data.toString()), ["hello"]);   // an honest one reads
});

test("an id that isn't one (state.json) is refused: plugins/state.json stays a file, every consent kept", () => {
  const dir = path.join(tmp, "ids");
  fs.mkdirSync(dir, { recursive: true });
  const state = JSON.stringify({ "game-x": { enabled: true, consentedVersion: "1.0.0" } });
  fs.writeFileSync(path.join(dir, "state.json"), state);
  for (const id of ["state.json", "."]) {
    assert.throws(() => installPluginFile(zipBuffer([{ name: "manifest.json", data: Buffer.from(JSON.stringify({ id, name: "S", version: "1" })) }]), { dir }), /manifest.*id/);
  }
  assert.equal(fs.readFileSync(path.join(dir, "state.json"), "utf8"), state);
});

test("the consent covers the files: a same-version .lfplugin with other files runs nothing until approved again", async () => {
  const dir = path.join(tmp, "consent");
  const file = (marker) => zipBuffer([
    { name: "manifest.json", data: Buffer.from(JSON.stringify({ id: "game-c", name: "C", version: "1.0.0", main: "index.mjs" })) },
    { name: "index.mjs", data: Buffer.from(`export function register(host) { host.log("ran ${marker}"); }\n`) },
  ]);
  const ran = (m) => pluginLog("game-c").some((l) => l.endsWith(`ran ${m}`));
  const a = installPluginFile(file("A"), { dir });
  assert.equal(a.approved, false, "a new plugin waits for its consent");
  await loadPlugins({ dir });
  assert.ok(!ran("A"), "no code before the consent");
  assert.deepEqual(approvePlugin("game-c", { dir, hash: a.hash }), { ok: true, id: "game-c", version: "1.0.0" });
  assert.equal(loadState(dir)["game-c"].consentedHash, a.hash, "the consent records the files (the folder hashes like the file)");
  await loadPlugins({ dir });
  assert.ok(ran("A"));
  assert.equal(installPluginFile(file("A"), { dir }).approved, true, "the same files again: the consent stays");
  // other files under the same version: the consent goes before they land, and the code waits (the audit's case)
  const b = installPluginFile(file("B"), { dir });
  assert.equal(b.approved, false);
  assert.equal(loadState(dir)["game-c"].consentedVersion, null);
  const { plugins } = await loadPlugins({ dir });
  assert.ok(!ran("B"), "B's code didn't run");
  assert.equal(plugins.find((p) => p.id === "game-c").consented, false, "Settings asks again");
  // the dialog was opened for A's files, B's are there now → nothing approved
  assert.deepEqual(approvePlugin("game-c", { dir, hash: a.hash }), { changed: true });
  assert.equal(loadState(dir)["game-c"].consentedVersion, null);
  assert.equal(approvePlugin("game-c", { dir, hash: b.hash }).ok, true);
  await loadPlugins({ dir });
  assert.ok(ran("B"));
  // a consent from before the hashes (the version only) doesn't cover a file either
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ "game-c": { enabled: true, consentedVersion: "1.0.0" } }));
  assert.equal(installPluginFile(file("B"), { dir }).approved, false);
  assert.equal(loadState(dir)["game-c"].consentedVersion, null);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["game-c", "state.json"], "no .new / .old left");
});

test("the new game plugin template: a valid game that installs and comes out cleanly", async () => {
  const src = fs.readFileSync(new URL("../src/plugins/templates/game/index.mjs", import.meta.url), "utf8")
    .replaceAll("__ID__", "my-game").replaceAll("__NAME__", "My Game");
  const file = path.join(tmp, "template-index.mjs");
  fs.writeFileSync(file, src);
  const mod = await import("file:///" + file.replace(/\\/g, "/"));
  let spec;
  mod.register({ registerGame: (s) => { spec = s; }, log() {} });
  assert.equal(validateSpec(spec).ok, true);
  const game = path.join(tmp, "template-game");
  mk(game, { "Game.exe": "MZ", "Text/en.txt": "HELLO=Hello\r\nBYE=Bye\r\n", "Text/de.txt": "HELLO=Hallo\r\nBYE=Tschüss\r\n" });
  const before = read(game);
  const g = codeAdapter(spec);
  assert.deepEqual(g.extract(game).files[0].entries, [{ key: "HELLO", source: "Hello" }, { key: "BYE", source: "Bye" }]);
  const r = installSlot(g, game, "de", new Map([["Text\u0000HELLO", "Привіт"]]), { by: "plugin:my-game" });
  assert.equal(r.count, 1);
  assert.equal(fs.readFileSync(path.join(game, "Text", "de.txt"), "utf8"), "HELLO=Привіт\r\nBYE=Bye\r\n");
  removeSlot(game, "plugin:my-game");
  assert.deepEqual(read(game), before);
});

test("Reload takes a changed module of the plugin's own too — and never a second copy of a core module", async () => {
  const dir = path.join(tmp, "reload"), coreUrl = pathToFileURL(path.join(ROOT, "src", "plugins", "registry.mjs")).href;
  globalThis.__lfCoreRegistry = coreRegistry;
  mk(path.join(dir, "game-reload"), {
    "manifest.json": JSON.stringify({ id: "game-reload", name: "Reload", version: "1.0.0", main: "index.mjs" }),
    "index.mjs": `import { word } from "./lib/word.mjs";\nimport { registry } from "${coreUrl}";\n`
      + "export function register() { globalThis.__lfReload = [word, registry === globalThis.__lfCoreRegistry]; }\n",
    "lib/word.mjs": "export const word = \"one\";\n",
  });
  assert.equal(approvePlugin("game-reload", { dir }).ok, true);
  await loadPlugins({ dir });
  assert.deepEqual(globalThis.__lfReload, ["one", true]);
  fs.writeFileSync(path.join(dir, "game-reload", "lib", "word.mjs"), "export const word = \"two\";\n");
  await loadPlugins({ dir });
  assert.deepEqual(globalThis.__lfReload, ["two", true]);                         // the edit is seen; the core is the same one
  await loadPlugins();                                                            // the app's own plugins again
});
