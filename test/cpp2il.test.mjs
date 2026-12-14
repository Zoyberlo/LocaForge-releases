// Cpp2IL for newer Unity IL2CPP games, on demand (roadmap U2, src/server/cpp2il.mjs): the metadata version read from
// global-metadata.dat's header, the "needs it / doesn't" decision, the pin (a file with another size or SHA-256 is
// refused — at the download and before every use), the cached DLLs per game build, and the generator taking the folder
// the server names (tools/unity_common.py). Fixtures only: a local stand-in server, never the network, never Cpp2IL run.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import {
  CPP2IL, BUNDLED_MAX_METADATA, DUMMY_DLLS_ENV, metadataVersion, readMetadataVersion, il2cppFiles, needsCpp2il, cpp2ilNeed,
  buildKey, cachedDlls, rememberBundledFailed, verifyPinned, cpp2ilReady, cpp2ilStatus, installCpp2il, removeCpp2il,
  dummyDlls, dummyDllsEnv, cpp2ilArgs,
} from "../src/server/cpp2il.mjs";
import { UNITYPY, py } from "./_python.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const tmp = path.join(os.tmpdir(), `lf-cpp2il-${process.pid}`);
const tools = path.join(tmp, "cpp2il");                 // stands in for tools/cpp2il
const header = (v, magic = 0xFAB11BAF) => { const b = Buffer.alloc(64); b.writeUInt32LE(magic, 0); b.writeInt32LE(v, 4); return b; };

/** A game folder: <name>/<name>.exe, GameAssembly.dll and <name>_Data/il2cpp_data/Metadata/global-metadata.dat
 *  (`version`), or a Mono one (Managed/*.dll). → its data dir. */
function game(name, { version = 39, mono = false, body = "" } = {}) {
  const root = path.join(tmp, "games", name), data = path.join(root, `${name}_Data`);
  fs.mkdirSync(path.join(data, "il2cpp_data", "Metadata"), { recursive: true });
  fs.writeFileSync(path.join(root, `${name}.exe`), "MZ");
  if (mono) { fs.mkdirSync(path.join(data, "Managed"), { recursive: true }); fs.writeFileSync(path.join(data, "Managed", "Assembly-CSharp.dll"), "MZ"); }
  else fs.writeFileSync(path.join(root, "GameAssembly.dll"), "MZ");
  fs.writeFileSync(path.join(data, "il2cpp_data", "Metadata", "global-metadata.dat"), Buffer.concat([header(version), Buffer.from(body + name)]));
  return data;
}

before(() => fs.mkdirSync(tools, { recursive: true }));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("the metadata version comes from the header: the magic, then an int32 (little-endian)", () => {
  assert.equal(metadataVersion(header(39)), 39);
  assert.equal(metadataVersion(header(31)), 31);
  assert.equal(metadataVersion(header(39, 0x12345678)), null, "another magic: encrypted / obfuscated metadata");
  assert.equal(metadataVersion(Buffer.from([0xaf, 0x1b, 0xb1, 0xfa])), null, "too short");
  assert.equal(metadataVersion(null), null);
  const f = path.join(tmp, "global-metadata.dat");
  fs.writeFileSync(f, Buffer.from("af1bb1fa27000000", "hex"));    // Windblown's first 8 bytes (Unity 6000.3, v39)
  assert.equal(readMetadataVersion(f), 39);
  assert.equal(readMetadataVersion(path.join(tmp, "none.dat")), null, "missing → null, never a throw");
});

test("the decision: only a version the bundled Cpp2IL can't read, or a build whose bundled generator failed", () => {
  assert.equal(BUNDLED_MAX_METADATA, 31);
  assert.equal(needsCpp2il(39), true, "Unity 6000.3+ (Windblown)");
  assert.equal(needsCpp2il(35), true);
  for (const v of [24, 27, 29, 31]) assert.equal(needsCpp2il(v), false, `v${v}: the bundled Cpp2IL reads it (GTFO, Chained Echoes, Sea of Stars, VRising)`);
  assert.equal(needsCpp2il(31, true), true, "it failed on this build before");
  assert.equal(needsCpp2il(null), false, "no header: no Cpp2IL reads it");
  assert.equal(needsCpp2il(null, true), false);
  assert.equal(needsCpp2il(23, true), false, "older than any Cpp2IL reads");
});

test("a game's need: IL2CPP + v39 asks; v31 doesn't until its bundled generator failed; a Mono game never", () => {
  const v39 = game("Breeze"), v31 = game("Calm", { version: 31 }), mono = game("Still", { mono: true });
  const n = cpp2ilNeed(v39, { dir: tools });
  assert.deepEqual({ ...n, key: undefined }, { il2cpp: true, version: 39, key: undefined, need: true, reason: "metadata", cached: null });
  assert.match(n.key, /^[0-9a-f]{16}$/);
  assert.equal(n.key, crypto.createHash("sha256").update(fs.readFileSync(il2cppFiles(v39).metadata)).digest("hex").slice(0, 16));
  assert.deepEqual(il2cppFiles(v39), { root: path.dirname(v39), exeName: "Breeze", metadata: path.join(v39, "il2cpp_data", "Metadata", "global-metadata.dat") });

  const c = cpp2ilNeed(v31, { dir: tools });
  assert.equal(c.need, false);
  rememberBundledFailed(c.key, path.dirname(v31), { dir: tools });
  assert.deepEqual([cpp2ilNeed(v31, { dir: tools }).need, cpp2ilNeed(v31, { dir: tools }).reason], [true, "bundled"]);

  assert.deepEqual(cpp2ilNeed(mono, { dir: tools }), { il2cpp: false, need: false });
  assert.deepEqual(cpp2ilNeed(path.join(tmp, "nowhere_Data"), { dir: tools }), { il2cpp: false, need: false });
  assert.deepEqual(cpp2ilNeed(null), { il2cpp: false, need: false });
});

test("the run: dummy DLLs WITH the game's attributes ([SerializeField] — the attribute analyzer), the exe named", () => {
  const g = il2cppFiles(game("Gust"));
  assert.deepEqual(cpp2ilArgs(g, "OUT"), ["--game-path", g.root, "--exe-name", "Gust", "--use-processor", "attributeanalyzer",
    "--output-as", "dummydll", "--output-to", "OUT"]);
  fs.rmSync(path.join(g.root, "Gust.exe"));
  assert.equal(cpp2ilArgs(g, "OUT").includes("--exe-name"), false, "no such exe: Cpp2IL finds it itself");
});

test("the pin: the release's size and SHA-256 in code; another file is refused", () => {
  assert.match(CPP2IL.url, /^https:\/\/github\.com\/SamboyCoding\/Cpp2IL\/releases\/download\/2022\.1\.0-pre-release\.21\//);
  assert.equal(CPP2IL.size, 15137811);
  assert.equal(CPP2IL.sha256, "663fb432433b4371fd1ee0ebc321a8fff2a9aac5ac4230c843f9e03ddee4e04c");   // computed once, 2026-11-28
  const f = path.join(tmp, "x.exe"), body = Buffer.from("not Cpp2IL");
  fs.writeFileSync(f, body);
  const pin = { size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") };
  assert.equal(verifyPinned(f, pin), true);
  assert.equal(verifyPinned(f, { ...pin, sha256: "0".repeat(64) }), false, "same size, another hash");
  assert.equal(verifyPinned(f, { ...pin, size: pin.size + 1 }), false, "another size");
  assert.equal(verifyPinned(f), false, "not the pinned release");
  assert.equal(verifyPinned(path.join(tmp, "none.exe"), pin), false);
});

test("the download: a wrong hash is refused and nothing is left; the right file is installed, kept apart from use", async () => {
  const body = Buffer.from("a stand-in for Cpp2IL.exe");
  const srv = http.createServer((req, res) => { res.writeHead(200, { "Content-Length": body.length }); res.end(body); });
  await listenLoopback(srv);
  const url = `http://127.0.0.1:${srv.address().port}/Cpp2IL.exe`;
  const dir = path.join(tmp, "dl");
  try {
    const good = { ...CPP2IL, url, size: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") };
    await assert.rejects(installCpp2il({ dir, pin: { ...good, sha256: "f".repeat(64) } }), /not the expected file/);
    assert.deepEqual(fs.readdirSync(dir), [], "no exe, no partial download");
    await assert.rejects(installCpp2il({ dir, pin: { ...good, size: good.size + 5 } }), /not the expected file/);
    const pcts = [];
    const st = await installCpp2il({ dir, pin: good, onProgress: (p) => pcts.push(p) });
    assert.equal(st.installed, true);
    assert.equal(pcts.at(-1), 100);
    assert.deepEqual(fs.readFileSync(path.join(dir, "Cpp2IL.exe")), body);
    assert.match(fs.readFileSync(path.join(dir, "SOURCE.txt"), "utf8"), /MIT/);
    assert.equal(st.ok, false, "it is not THE pinned release: never run");
    assert.equal(cpp2ilReady({ dir }), false);
    await assert.rejects(installCpp2il({ dir, pin: { ...good, url: url.replace("http:", "ftp:") } }), /not https/);
  } finally { srv.close(); }
  removeCpp2il({ dir });
  assert.equal(fs.existsSync(dir), false);
});

test("the DLLs: a cached build is used as it is (no Cpp2IL needed); none cached + no pinned exe → refused", async () => {
  const data = game("Squall"), key = buildKey(il2cppFiles(data).metadata);
  assert.equal(cachedDlls(key, { dir: tools }), null);
  fs.writeFileSync(path.join(tools, "Cpp2IL.exe"), "MZ — not the release");
  await assert.rejects(dummyDlls(data, { dir: tools }), /missing or not the expected file/, "the exe is checked before it runs");
  const d = path.join(tools, "dlls", key);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "Assembly-CSharp.dll"), "MZ");
  assert.equal(cachedDlls(key, { dir: tools }), null, "no build.json: an interrupted run, not a build");
  fs.writeFileSync(path.join(d, "build.json"), JSON.stringify({ game: path.dirname(data), dlls: 1 }));
  assert.equal(await dummyDlls(data, { dir: tools }), d);
  assert.equal(cpp2ilNeed(data, { dir: tools }).cached, d);
  assert.deepEqual(dummyDllsEnv(data, { dir: tools }), { [DUMMY_DLLS_ENV]: d });
  assert.deepEqual(dummyDllsEnv(game("Lull", { version: 31 }), { dir: tools }), {}, "a game that doesn't need them");
  const st = cpp2ilStatus({ dir: tools });
  assert.equal(st.builds, 1);
  assert.equal(st.installed, true);
  assert.equal(st.ok, false);
});

const tu = UNITYPY ? test : test.skip;
tu("the generator: the named DLL folder first for an IL2CPP game, the bundled Cpp2IL after it; never for a Mono game", () => {
  const il2 = game("Zephyr"), mono = game("Doldrums", { mono: true });
  const dlls = path.join(tmp, "dummy"); fs.mkdirSync(dlls, { recursive: true }); fs.writeFileSync(path.join(dlls, "Game.dll"), "MZ");
  const out = py(`import os, unity_common as u
import UnityPy.helpers.TypeTreeGenerator as T
calls = []
class Fake:
    fail_dlls = False
    def __init__(self, ver, backend): pass
    def load_local_dll_folder(self, d):
        calls.append(["folder", os.path.basename(d)])
        if Fake.fail_dlls and os.path.basename(d) == "dummy": raise AssertionError("failed to load dll")
    def load_il2cpp(self, a, m): calls.append(["il2cpp"])
T.TypeTreeGenerator = Fake
res = []
os.environ.pop(u.DUMMY_DLLS_ENV, None)
res.append([u.dummy_dll_dir(), u.make_generator(${JSON.stringify(il2)}).lf_source])
os.environ[u.DUMMY_DLLS_ENV] = ${JSON.stringify(path.join(tmp, "empty"))}
res.append(u.dummy_dll_dir())
os.environ[u.DUMMY_DLLS_ENV] = ${JSON.stringify(dlls)}
res.append(u.make_generator(${JSON.stringify(il2)}).lf_source)
res.append(u.make_generator(${JSON.stringify(mono)}).lf_source)
Fake.fail_dlls = True
res.append(u.make_generator(${JSON.stringify(il2)}).lf_source)
print(json.dumps([res, calls]))`);
  assert.deepEqual(out, [[[null, "il2cpp"], null, "dlls", "mono", "il2cpp"],
    [["il2cpp"], ["folder", "dummy"], ["folder", "Managed"], ["folder", "dummy"], ["il2cpp"]]]);
});
