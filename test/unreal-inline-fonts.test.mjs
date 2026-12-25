// Fonts inside an Unreal game's packages (DEF-282, 2026-12-23): read out of a `.pak` and out of an IoStore container
// (`.utoc` / `.ucas`: a file list, AES, Zlib blocks, several partitions), listed apart from the `.ufont` files, never replaced.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { readUtoc, TOC_MAGIC } from "../src/unreal/iostore.mjs";
import { scanInlineFonts, scanUnrealFonts, fontOffset } from "../src/unreal/fonts.mjs";
import { findIoFiles, readIoFiles } from "../src/unreal/pakextract.mjs";
import { writePak } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { api as makeApi } from "../src/agent/client.mjs";
import { callCommand } from "../src/agent/cli.mjs";
import { commandArgs } from "../src/agent/mcp.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { ttf } from "./_ttf.mjs";

const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const LATIN = range(0x20, 95), RU = range(0x0410, 64), UK = [0x0406, 0x0456, 0x0407, 0x0457, 0x0404, 0x0454, 0x0490, 0x0491];
const KEY = "0x" + "5a".repeat(32), BS = 65536;
const pad16 = (b) => Buffer.concat([b, Buffer.alloc((16 - (b.length % 16)) % 16)]);
const aes = (b, key) => { const c = crypto.createCipheriv("aes-256-ecb", Buffer.from(key.slice(2), "hex"), null); c.setAutoPadding(false); return Buffer.concat([c.update(pad16(b)), c.final()]); };

/** A container as the engine writes one: files [{path "Game/Content/…", data, zlib?}] → { utoc, ucas: [partition bytes] }. */
function container(files, { key = null, version = 5, partitionSize = null } = {}) {
  const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
  const str = (s) => Buffer.concat([u32(s.length + 1), Buffer.from(s + "\0", "latin1")]);
  const names = [], name = (s) => { const i = names.indexOf(s); return i < 0 ? names.push(s) - 1 : i; }, NO = 0xffffffff;
  const dirs = [[NO, NO, NO, NO]], fl = [], offs = [], blocks = [], parts = [[]], sizes = [0];
  let raw = 0;
  files.forEach((f, idx) => {
    const seg = f.path.split("/"), base = seg.pop();
    let d = 0;
    for (const s of seg) {
      let c = dirs[d][1];
      while (c !== NO && names[dirs[c][0]] !== s) c = dirs[c][2];
      if (c === NO) { c = dirs.push([name(s), NO, dirs[d][1], NO]) - 1; dirs[d][1] = c; }
      d = c;
    }
    fl.push([name(base), dirs[d][3], idx]); dirs[d][3] = idx;
    const o = Buffer.alloc(10); o.writeUIntBE(raw, 0, 5); o.writeUIntBE(f.data.length, 5, 5); offs.push(o);
    for (let p = 0; p < f.data.length; p += BS) {
      const u = f.data.subarray(p, p + BS), c = f.zlib ? zlib.deflateSync(u) : u, stored = key ? aes(c, key) : pad16(c);
      if (partitionSize && sizes.at(-1) + stored.length > partitionSize) { parts.push([]); sizes.push(0); }
      const b = Buffer.alloc(12);
      b.writeUIntLE((parts.length - 1) * (partitionSize || 0) + sizes.at(-1), 0, 5); b.writeUIntLE(c.length, 5, 3); b.writeUIntLE(u.length, 8, 3); b[11] = f.zlib ? 1 : 0;
      blocks.push(b); parts.at(-1).push(stored); sizes[sizes.length - 1] += stored.length;
    }
    raw = Math.ceil((raw + f.data.length) / BS) * BS;
  });
  let dir = Buffer.concat([str("../../../"), u32(dirs.length), ...dirs.map((d) => u32(...d)), u32(fl.length), ...fl.map((f) => u32(...f)), u32(names.length), ...names.map(str)]);
  if (key) dir = aes(dir, key);
  const h = Buffer.alloc(144), seeds = version >= 4 ? 3 : 0, extra = version >= 5 ? 2 : 0;
  h.write(TOC_MAGIC, 0, "latin1"); h[16] = version;
  [[20, 144], [24, files.length], [28, blocks.length], [32, 12], [36, 1], [40, 32], [44, BS], [48, dir.length], [52, parts.length], [84, seeds], [96, extra]].forEach(([o, v]) => h.writeUInt32LE(v, o));
  h[80] = 1 | (key ? 2 : 0) | 8;
  h.writeBigUInt64LE(partitionSize ? BigInt(partitionSize) : 0xffffffffffffffffn, 88);
  const method = Buffer.alloc(32); method.write("Zlib", "latin1");
  return { utoc: Buffer.concat([h, Buffer.alloc(files.length * 12), ...offs, Buffer.alloc((seeds + extra) * 4), ...blocks, method, dir, Buffer.alloc(33 * files.length)]), ucas: parts.map((p) => Buffer.concat(p)) };
}
const asset = (font, head = 700) => Buffer.concat([Buffer.alloc(head, 7), font, Buffer.alloc(40, 9)]);
const rodin = ttf([...LATIN, ...RU], { family: "Rodin" }), sao = ttf(LATIN, { family: "SAO" }), full = ttf([...LATIN, ...RU, ...UK], { family: "Whole" });
const big = ttf([...LATIN, ...RU], { family: "Big", extra: [["zzzz", crypto.randomBytes(200000)]] });
const FILES = [{ path: "InlGame/Content/UI/Font/Rodin.uasset", data: asset(rodin), zlib: true }, { path: "InlGame/Content/UI/Font/SAO.uasset", data: asset(sao) },
  { path: "InlGame/Content/UI/Font/Big.uasset", data: asset(big), zlib: true }, { path: "InlGame/Content/UI/Font/M_FontBlink.uasset", data: Buffer.alloc(9000, 3) },
  { path: "InlGame/Content/Maps/Town.uasset", data: asset(full) }, { path: "Engine/Content/EngineFonts/Roboto.uasset", data: asset(full) }];
const dirsMade = [];
function game(name, { pak = [], io = null, patch = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inl-")), paks = path.join(root, name, "Content", "Paks");
  dirsMade.push(root);
  fs.mkdirSync(paks, { recursive: true });
  const put = (base, c, files) => {
    fs.writeFileSync(path.join(paks, base + ".pak"), writePak(files));
    if (c) { fs.writeFileSync(path.join(paks, base + ".utoc"), c.utoc); c.ucas.forEach((b, i) => fs.writeFileSync(path.join(paks, `${base}${i ? "_s" + i : ""}.ucas`), b)); }
  };
  put("pakchunk0-Windows", io, [{ path: `${name}/readme.txt`, data: Buffer.from("x") }, ...pak]);
  if (patch) put("pakchunk0-Windows_0_P", patch, [{ path: `${name}/readme.txt`, data: Buffer.from("y") }]);
  return root;
}
after(() => { for (const d of dirsMade) fs.rmSync(d, { recursive: true, force: true }); });
const short = (r) => r.fonts.map((f) => [f.path.split("/").pop(), f.family, f.verdict]);
const THREE = [["Big.uasset", "Big", "missing"], ["Rodin.uasset", "Rodin", "missing"], ["SAO.uasset", "SAO", "none"]];

test("a container's packages: the file list, each one's bytes, every layout the engine wrote", () => {
  for (const o of [{}, { key: KEY }, { version: 3 }, { version: 4, partitionSize: 100000 }, { key: KEY, partitionSize: 100000 }]) {
    const c = container(FILES, o), dir = game("InlGame", { io: c });
    if (o.partitionSize) assert.ok(c.ucas.length > 1, "several .ucas files");
    const { files, locked } = findIoFiles(dir, o.key || "", () => true);
    assert.equal(locked, 0);
    assert.deepEqual(files.map((f) => f.full).sort(), FILES.map((f) => "/" + f.path).sort());
    readIoFiles(dir, o.key || "", files).forEach((b, i) => assert.ok(b.equals(FILES.find((f) => "/" + f.path === files[i].full).data), files[i].full));
    assert.equal(readIoFiles(dir, o.key || "", files, 100)[0].length, 100, "only the start when asked");
    assert.deepEqual(short(scanInlineFonts(dir, o.key || "")), THREE);
  }
});

test("no key or a wrong one: the container is counted, not passed over; a damaged list never throws out of the scan", () => {
  const dir = game("InlGame", { io: container(FILES, { key: KEY }) });
  for (const k of ["", "0x" + "11".repeat(32)]) { const r = scanInlineFonts(dir, k); assert.deepEqual([r.fonts.length, r.locked], [0, 1]); }
  const c = container(FILES);
  assert.equal(readUtoc(Buffer.from("no toc")), null);
  assert.throws(() => readUtoc(c.utoc.subarray(0, 400)));
  assert.deepEqual([scanInlineFonts(game("InlGame", { io: { ...c, utoc: c.utoc.subarray(0, 400) } }), "").locked], [1]);
  const gone = scanInlineFonts(game("InlGame", { io: { ...c, ucas: [] } }), "");
  assert.deepEqual([gone.fonts.length, gone.unread], [0, 4], "the .ucas is missing: its four packages with fonts are said as unread");
});

test("a pak's packages too; a patch container's copy wins; nothing of it reaches what an install replaces", () => {
  const dir = game("InlGame", { pak: [{ path: "InlGame/Content/Fonts/Old.uexp", data: asset(rodin, 90) }, { path: "InlGame/Content/Fonts/Loose.ufont", data: full }],
    io: container(FILES), patch: container([{ path: FILES[0].path, data: asset(full) }]) });
  const r = scanInlineFonts(dir, "");
  assert.deepEqual(short(r).sort(), [["Big.uasset", "Big", "missing"], ["Old.uasset", "Rodin", "missing"], ["Rodin.uasset", "Whole", "ok"], ["SAO.uasset", "SAO", "none"]]);
  assert.ok(r.fonts.every((f) => f.inline));
  assert.deepEqual(scanUnrealFonts(dir, "").map((f) => f.path), ["InlGame/Content/Fonts/Loose.ufont"], "the .ufont list is as it was");
  assert.equal(fontOffset(Buffer.alloc(5000)), -1);
  assert.equal(fontOffset(asset(rodin, 33)), 33);
});

// ── over the routes and the command ──
const G = "_test_inlfont_1";
let server, api, dir;
before(async () => {
  process.env.LOCAFORGE_FONTCACHE = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inl-cache-"));
  dirsMade.push(process.env.LOCAFORGE_FONTCACHE);
  await loadPlugins();
  const locres = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [{ hash: Buffer.from([5, 6, 7, 8]), name: "K", srcHash: 1, value: "Play" }] }] });
  dir = game("InlGame", { pak: [{ path: "InlGame/Content/Localization/Game/en/Game.locres", data: locres }, { path: "InlGame/Content/Fonts/Loose.ufont", data: full }], io: container(FILES) });
  store.setSource(G, "Inline Game", { source: "en", files: [{ file: "Game.locres", entries: [{ key: "NS::K", source: "Play" }] }] });
  store.setEntries(G, "uk", [{ file: "Game.locres", key: "NS::K", value: "Їжа", mt: true }], {});
  server = http.createServer((req, res) => handleRequest(req, res, { version: "t", onBeat() {}, onQuit() {} }));
  const real = makeApi({ base: `http://127.0.0.1:${await listenLoopback(server)}` });
  api = { ...real, get: (p) => (p === "/api/games" ? Promise.resolve([]) : real.get(p)) };   // not the PC's own Steam library
});
after(() => { server?.close(); server?.closeAllConnections?.(); for (const d of [store.paths(G).dir, path.join(ROOT, "projects", "_backups", G)]) fs.rmSync(d, { recursive: true, force: true }); delete process.env.LOCAFORGE_FONTCACHE; });

test("`locaforge fonts` names them with the letters they lack; they can't be replaced; a scan from before is read again", async () => {
  const cmd = (name, a = {}) => callCommand(api, { ...commandArgs(name, { game: dir, appid: G, ...a }), locale: "uk" });
  const r = await cmd("fonts");
  assert.deepEqual(r.fonts.map((f) => [f.family, f.lacks, f.replaced]), [["Whole", "", false]]);
  assert.deepEqual(r.inline.map((f) => [f.family, f.verdict, f.lacks, "replaced" in f]), [["Big", "missing", "Ї", false], ["Rodin", "missing", "Ї", false], ["SAO", "none", "Їжа", false]]);
  await assert.rejects(cmd("install", { font: [r.inline[0].path] }), (e) => e.code === 2 && /not a font of this game/.test(e.message));
  const cache = path.join(store.paths(G).dir, "fonts.json"), old = JSON.parse(fs.readFileSync(cache, "utf8"));
  delete old.inline;
  fs.writeFileSync(cache, JSON.stringify(old));
  assert.equal((await api.get(`/api/fonts?appid=${G}&engine=Unreal`)).fonts.old, true);
  const again = await cmd("fonts");
  assert.deepEqual([again.scanned, again.inline.length], ["now", 3]);
  assert.equal((await cmd("fonts")).scanned, "before");
});
