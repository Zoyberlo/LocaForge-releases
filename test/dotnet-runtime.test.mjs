// BepInEx 6's .NET runtime → the last .NET 6 (tools/install_runtime.py DOTNET_*, 2026-12-15): LBK marked the Windblown
// archive «В архіві є файл із відомою вразливістю» — BepInExPack_IL2CPP 6.0.755 brings .NET 6.0.7 (July 2022) in dotnet/.
// The swap takes the files BepInEx ships from Microsoft's zip, leaves out what BepInEx left out, keeps BepInEx's own
// libraries, and changes nothing when the zip lacks a file. Stand-in runtimes: the real zip is 33 MB.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PY, py } from "./_python.mjs";

const tpy = PY ? test : test.skip;

// A dotnet/ as BepInEx ships it (6.0.7: its deps.json lists api-ms-win-x.dll, which BepInEx left out) and a zip as
// Microsoft's (shared/Microsoft.NETCore.App/6.0.36/ + LICENSE.txt + ThirdPartyNotices.txt at the root).
const FIXTURE = `import io, os, json, zipfile, hashlib, install_runtime as r
def deps(ver, names):
    return json.dumps({"targets": {".NETCoreApp,Version=v6.0": {}, ".NETCoreApp,Version=v6.0/win-x64": {
        "Microsoft.NETCore.App.Runtime.win-x64/" + ver: {"runtime": {n: {} for n in names if n.endswith(".dll") and not n.startswith("mscordaccore_")},
                                                         "native": {n: {} for n in names if n.startswith("mscordaccore_")}}}}})
def old_dotnet(d):
    os.makedirs(d, exist_ok=True)
    files = {"a.dll": "old a", "b.dll": "old b", "mscordaccore_amd64_amd64_6.0.722.32202.dll": "old dac", ".version": "6.0.7",
             "Microsoft.NETCore.App.runtimeconfig.json": "old rc", "Microsoft.Extensions.Logging.dll": "bepinex's own",
             "Microsoft.NETCore.App.deps.json": deps("6.0.7", ["a.dll", "b.dll", "api-ms-win-x.dll", "mscordaccore_amd64_amd64_6.0.722.32202.dll"])}
    for n, t in files.items():
        with open(os.path.join(d, n), "w", encoding="utf-8") as f: f.write(t)
def new_zip(drop=()):
    b = io.BytesIO(); p = "shared/Microsoft.NETCore.App/6.0.36/"
    files = {p + "a.dll": "new a", p + "b.dll": "new b", p + "mscordaccore_amd64_amd64_6.0.3624.51421.dll": "new dac", p + ".version": "6.0.36",
             p + "Microsoft.NETCore.App.runtimeconfig.json": "new rc", p + "api-ms-win-x.dll": "fwd", p + "createdump.exe": "dump",
             p + "Microsoft.NETCore.App.deps.json": deps("6.0.36", ["a.dll", "b.dll", "api-ms-win-x.dll"]),
             "LICENSE.txt": "MIT", "ThirdPartyNotices.txt": "notices", "dotnet.exe": "host", "host/fxr/6.0.36/hostfxr.dll": "fxr"}
    with zipfile.ZipFile(b, "w") as z:
        for n, t in files.items():
            if n.rsplit("/", 1)[-1] not in drop: z.writestr(n, t)
    return b.getvalue()
def tree(d):
    return {n: open(os.path.join(d, n), encoding="utf-8").read() for n in sorted(os.listdir(d))}
`;

tpy(".NET: BepInEx's 6.0.7 files become 6.0.36's; what BepInEx left out stays out, its own libraries stay", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-dotnet-"));
  try {
    const r = py(`${FIXTURE}
D = os.path.join(${JSON.stringify(dir)}, "dotnet"); old_dotnet(D)
res = r.swap_dotnet(D, new_zip())
t = tree(D); t.pop("Microsoft.NETCore.App.deps.json")
print(json.dumps({"res": res, "tree": t, "version": r.runtime_version(D)}))`);
    assert.deepEqual(r.res, { from: "6.0.7", to: "6.0.36", files: 8 });
    assert.equal(r.version, "6.0.36", "the deps.json a scanner reads says 6.0.36");
    assert.deepEqual(r.tree, {
      ".version": "6.0.36", "LICENSE.txt": "MIT", "Microsoft.Extensions.Logging.dll": "bepinex's own",
      "Microsoft.NETCore.App.runtimeconfig.json": "new rc", "ThirdPartyNotices.txt": "notices", "a.dll": "new a", "b.dll": "new b",
      "mscordaccore_amd64_amd64_6.0.3624.51421.dll": "new dac",
    }, "the DAC under its new name, the old one gone; no api-ms-win-*, createdump.exe, dotnet.exe or hostfxr");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy(".NET: a zip without one of BepInEx's runtime files changes nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-dotnet-"));
  try {
    const r = py(`${FIXTURE}
D = os.path.join(${JSON.stringify(dir)}, "dotnet"); old_dotnet(D)
before = tree(D)
out = {}
for drop in ("b.dll", "ThirdPartyNotices.txt"):
    try: r.swap_dotnet(D, new_zip(drop=(drop,))); out[drop] = "swapped"
    except ValueError as e: out[drop] = str(e)
print(json.dumps({"out": out, "same": tree(D) == before}))`);
    assert.match(r.out["b.dll"], /has no b\.dll/);
    assert.match(r.out["ThirdPartyNotices.txt"], /has no ThirdPartyNotices\.txt/);
    assert.equal(r.same, true, "every file read from the zip before the first write");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy(".NET: only an older 6.0 is swapped; --no-download without a cached zip keeps BepInEx's; the pin is Microsoft's https zip", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-dotnet-"));
  try {
    const r = py(`${FIXTURE}
os.environ["LOCAFORGE_RUNTIME_CACHE"] = os.path.join(${JSON.stringify(dir)}, "cache")
D = os.path.join(${JSON.stringify(dir)}, "dotnet"); old_dotnet(D)
before = tree(D)
kept = r.update_dotnet(D, True)
print(json.dumps({"older": {v: r.dotnet_older(v) for v in ("6.0.7", "6.0.35", "6.0.36", "6.0.40", "8.0.1", "6.0", "x")},
                  "none": r.dotnet_older(None), "kept": kept, "same": tree(D) == before,
                  "url": r.DOTNET_URL, "pin": r.PINNED[r.DOTNET_URL]}))`);
    assert.deepEqual(r.older, { "6.0.7": true, "6.0.35": true, "6.0.36": false, "6.0.40": false, "8.0.1": false, "6.0": false, x: false });
    assert.equal(r.none, false);
    assert.deepEqual(r.kept, { from: "6.0.7", to: "6.0.7", files: 0, kept: "no-download" });
    assert.equal(r.same, true);
    assert.equal(r.url, "https://builds.dotnet.microsoft.com/dotnet/Runtime/6.0.36/dotnet-runtime-6.0.36-win-x64.zip");
    assert.deepEqual(r.pin, [33057872, "c077ccc342c5571ceb7a3c06d1dfbc99b989ed5a6e0f3a0b0b450531c1259615"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy("the staging step leaves out what the install never uses (XUnity's translators, docs, MsQuic, the debugger's DLLs) — never from the game itself", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-unused-"));
  try {
    const r = py(`import io, os, json, contextlib, install_runtime as r
T = ${JSON.stringify(dir)}
FILES = ["BepInEx/plugins/XUnity.AutoTranslator/Translators/GoogleTranslate.dll",
         "BepInEx/plugins/XUnity.AutoTranslator/Translators/FullNET/Common.ExtProtocol.dll",
         "BepInEx/plugins/XUnity.AutoTranslator/Translators/FullNET/Lec.ExtProtocol.exe",
         "BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll", "BepInEx/plugins/XUnity.AutoTranslator/ExIni.dll",
         "BepInEx/plugins/README (AutoTranslator).md", "BepInEx/core/BepInEx.Core.xml", "BepInEx/core/BepInEx.Core.dll",
         "BepInEx/core/BepInEx.Unity.IL2CPP.dll.config", "BepInEx/core/dobby.dll",
         "dotnet/msquic.dll", "dotnet/System.Net.Quic.dll", "dotnet/mscordbi.dll", "dotnet/dbgshim.dll", "dotnet/mscordaccore.dll",
         "dotnet/mscordaccore_amd64_amd64_6.0.3624.51421.dll", "dotnet/Microsoft.DiaSymReader.Native.amd64.dll",
         "dotnet/coreclr.dll", "dotnet/clrjit.dll", "winhttp.dll"]
def fill(root):
    for f in FILES:
        p = os.path.join(root, *f.split("/")); os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as h: h.write("x")
def tree(root):
    return sorted(os.path.relpath(os.path.join(a, f), root).replace(os.sep, "/") for a, _d, fs in os.walk(root) for f in fs)
stage = os.path.join(T, "stage"); fill(stage)
gone = r.drop_unused(stage)
game = os.path.join(T, "Game"); fill(game); open(os.path.join(game, "GameAssembly.dll"), "wb").close()
sys.argv = ["install_runtime.py", game, "-", "uk", "--no-download", "--no-xunity"]
buf = io.StringIO()
with contextlib.redirect_stdout(buf): r.main()
res = json.loads(buf.getvalue().split(r.RESULT_BEGIN)[1].split(r.RESULT_END)[0])
print(json.dumps({"gone": gone, "kept": tree(stage), "game": tree(game), "unused": res["unused"]}))`);
    assert.deepEqual(r.gone, [
      "BepInEx/core/BepInEx.Core.xml", "BepInEx/plugins/README (AutoTranslator).md",
      "BepInEx/plugins/XUnity.AutoTranslator/Translators/FullNET/Common.ExtProtocol.dll",
      "BepInEx/plugins/XUnity.AutoTranslator/Translators/FullNET/Lec.ExtProtocol.exe",
      "BepInEx/plugins/XUnity.AutoTranslator/Translators/GoogleTranslate.dll",
      "dotnet/Microsoft.DiaSymReader.Native.amd64.dll", "dotnet/dbgshim.dll", "dotnet/mscordaccore.dll",
      "dotnet/mscordaccore_amd64_amd64_6.0.3624.51421.dll", "dotnet/mscordbi.dll", "dotnet/msquic.dll"]);
    assert.deepEqual(r.kept, [
      "BepInEx/core/BepInEx.Core.dll", "BepInEx/core/BepInEx.Unity.IL2CPP.dll.config", "BepInEx/core/dobby.dll",
      "BepInEx/plugins/XUnity.AutoTranslator/ExIni.dll", "BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll",
      "dotnet/System.Net.Quic.dll", "dotnet/clrjit.dll", "dotnet/coreclr.dll", "winhttp.dll"], "System.Net.Quic.dll (managed: System.Net.Http refers to it) stays");
    assert.equal(r.game.length, 21, "written straight into a game (no --stage): nothing of it is touched");
    assert.equal(r.unused, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy("XUnity is in a game by its core DLL: the empty Translators folder it leaves after a removal doesn't count (DEF-278)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-xunity-"));
  try {
    const r = py(`import io, os, json, contextlib, install_runtime as r
game, stage = os.path.join(${JSON.stringify(dir)}, "Game"), os.path.join(${JSON.stringify(dir)}, "stage")
plugin = os.path.join(game, "BepInEx", "plugins", "XUnity.AutoTranslator")
os.makedirs(os.path.join(plugin, "Translators")); os.makedirs(stage); open(os.path.join(game, "GameAssembly.dll"), "wb").close()
def run():
    sys.argv = ["install_runtime.py", game, "-", "uk", "--stage", stage, "--no-download"]
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf): r.main()
    return json.loads(buf.getvalue().split(r.RESULT_BEGIN)[1].split(r.RESULT_END)[0])["xuat"]
left = run()
open(os.path.join(plugin, "XUnity.AutoTranslator.Plugin.Core.dll"), "wb").close()
print(json.dumps({"left": left, "real": run()}))`);
    assert.deepEqual(r, { left: false, real: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

tpy(".NET: the staging step swaps a staged BepInEx 6 from the cached zip (RESULT.dotnet); a cached file that isn't the pin is not used", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-dotnet-"));
  try {
    const r = py(`${FIXTURE}
import contextlib
T = ${JSON.stringify(dir)}
cache = os.path.join(T, "cache"); os.makedirs(cache)
os.environ["LOCAFORGE_RUNTIME_CACHE"] = cache
data = new_zip()
zpath = os.path.join(cache, r.DOTNET_URL.rsplit("/", 1)[1])
game = os.path.join(T, "Game"); os.makedirs(game); open(os.path.join(game, "GameAssembly.dll"), "wb").close()
def run(tag):
    stage = os.path.join(T, "stage-" + tag); old_dotnet(os.path.join(stage, "dotnet"))
    sys.argv = ["install_runtime.py", game, "-", "uk", "--stage", stage, "--no-download", "--no-xunity"]
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf): r.main()
    res = json.loads(buf.getvalue().split(r.RESULT_BEGIN)[1].split(r.RESULT_END)[0])
    return {"dotnet": res["dotnet"], "version": r.runtime_version(os.path.join(stage, "dotnet"))}
with open(zpath, "wb") as f: f.write(data)
wrong = run("wrong")                                   # the stand-in zip is not the pinned file: not used
r.PINNED[r.DOTNET_URL] = (len(data), hashlib.sha256(data).hexdigest())
right = run("right")
print(json.dumps({"wrong": wrong, "right": right}))`);
    assert.deepEqual(r.wrong, { dotnet: { from: "6.0.7", to: "6.0.7", files: 0, kept: "no-download" }, version: "6.0.7" });
    assert.deepEqual(r.right, { dotnet: { from: "6.0.7", to: "6.0.36", files: 8 }, version: "6.0.36" });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
