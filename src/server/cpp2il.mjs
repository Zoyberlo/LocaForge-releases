// Cpp2IL for newer Unity IL2CPP games, on demand (roadmap U2). Release builds strip type trees; the Unity extractor
// rebuilds the script classes' layouts from the game's code (tools/unity_common.py make_generator). For IL2CPP that is
// the Cpp2IL bundled in TypeTreeGeneratorAPI 0.0.10 (pre-release.19), which reads global-metadata.dat versions 23–31
// only — Unity 6000.3+ writes v39 (Windblown), and its layouts were missing. For such a game LocaForge runs ONE pinned
// newer Cpp2IL (this release, this file, this SHA-256 — the author's approval of 2026-11-28) for dummy DLLs, cached per
// game build (keyed by the metadata's hash), and names their folder in LOCAFORGE_DUMMY_DLLS: the generator loads them
// like a Mono game's Managed folder. Downloaded on the first such game, the way Python is (python.mjs): the extraction
// answers `needCpp2il`, the GUI's dialog downloads it, the extraction goes on (or goes on without it). Not shipped.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { ROOT } from "../root.mjs";
import { downloadFile } from "../download.mjs";

/** The one Cpp2IL LocaForge downloads and runs. Another file (size or hash) is refused, before use as well. */
export const CPP2IL = Object.freeze({
  version: "2022.1.0-pre-release.21",
  url: "https://github.com/SamboyCoding/Cpp2IL/releases/download/2022.1.0-pre-release.21/Cpp2IL-2022.1.0-pre-release.21-Windows.exe",
  size: 15137811,
  sha256: "663fb432433b4371fd1ee0ebc321a8fff2a9aac5ac4230c843f9e03ddee4e04c",
  license: "MIT",
  home: "https://github.com/SamboyCoding/Cpp2IL",
});
export const CPP2IL_DIR = path.join(ROOT, "tools", "cpp2il");          // gitignored, kept by an update, never shipped
export const DUMMY_DLLS_ENV = "LOCAFORGE_DUMMY_DLLS";                    // read by tools/unity_common.py
/** The newest metadata version the generator's own Cpp2IL reads ("We support 23-31", TypeTreeGeneratorAPI 0.0.10). */
export const BUNDLED_MAX_METADATA = 31;
const MAGIC = 0xFAB11BAF;
const EXE = "Cpp2IL.exe", DLLS = "dlls", FAILED = "bundled-failed.json", BUILD = "build.json";
const WIN = process.platform === "win32";
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");   // Cpp2IL colours its log

const exePath = (dir = CPP2IL_DIR) => path.join(dir, EXE);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const rmQuiet = (p) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* left for later */ } };
const sha256File = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

/** global-metadata.dat's version from its first bytes (magic 0xFAB11BAF, then an int32, little-endian) → number, or
 *  null (too short, another magic: encrypted / obfuscated metadata, which no Cpp2IL reads). */
export function metadataVersion(buf) {
  if (!buf || buf.length < 8) return null;
  return buf.readUInt32LE(0) === MAGIC ? buf.readInt32LE(4) : null;
}
/** The version of a metadata file (soft: missing / unreadable → null). */
export function readMetadataVersion(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); const b = Buffer.alloc(8); return metadataVersion(b.subarray(0, fs.readSync(fd, b, 0, 8, 0))); }
  catch { return null; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
}

/** An IL2CPP game's code, as tools/unity_common.py game_code finds it → {root, exeName, metadata} | null (a Mono game:
 *  Managed/*.dll; no GameAssembly; no metadata). */
export function il2cppFiles(dataDir) {
  if (!dataDir) return null;
  try { if (fs.readdirSync(path.join(dataDir, "Managed")).some((f) => f.toLowerCase().endsWith(".dll"))) return null; } catch { /* no Managed */ }
  const root = path.dirname(path.resolve(dataDir));
  const metadata = path.join(dataDir, "il2cpp_data", "Metadata", "global-metadata.dat");
  if (!fs.existsSync(metadata) || !["GameAssembly.dll", "GameAssembly.so"].some((f) => fs.existsSync(path.join(root, f)))) return null;
  return { root, exeName: path.basename(path.resolve(dataDir)).replace(/_Data$/i, ""), metadata };
}

/** THE decision: does a game with this metadata version need the newer Cpp2IL? A version the bundled one can't read
 *  (> 31), or a build whose bundled generator failed before (`bundledFailed`); never an unknown version (no header).
 *  Versions below 24 are older than any Cpp2IL reads: no. */
export function needsCpp2il(version, bundledFailed = false) {
  if (!Number.isInteger(version) || version < 24) return false;
  return version > BUNDLED_MAX_METADATA || !!bundledFailed;
}

/** A game build's cache key: the first 16 hex digits of the metadata's SHA-256 (an update changes it). */
export function buildKey(metadataFile) { try { return sha256File(metadataFile).slice(0, 16); } catch { return null; } }

/** The folder of this build's dummy DLLs when they were made already, else null. */
export function cachedDlls(key, { dir = CPP2IL_DIR } = {}) {
  if (!key) return null;
  const d = path.join(dir, DLLS, key);
  return readJson(path.join(d, BUILD)) ? d : null;
}

const failedList = (dir) => readJson(path.join(dir, FAILED)) || {};
/** Remember that the bundled Cpp2IL failed on this build (an extraction said so): its next extraction asks for Cpp2IL. */
export function rememberBundledFailed(key, root, { dir = CPP2IL_DIR } = {}) {
  if (!key) return;
  try {
    const list = failedList(dir);
    list[key] = { game: root, at: Date.now() };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, FAILED), JSON.stringify(list, null, 1));
  } catch { /* the next extraction finds out again */ }
}

/** What an IL2CPP game needs → {il2cpp, version, key, need, reason: "metadata" | "bundled" | null, cached: folder | null};
 *  {il2cpp: false, need: false} for any other game. The metadata is hashed only for an IL2CPP game. */
export function cpp2ilNeed(dataDir, { dir = CPP2IL_DIR } = {}) {
  const f = il2cppFiles(dataDir);
  if (!f) return { il2cpp: false, need: false };
  const version = readMetadataVersion(f.metadata);
  const key = Number.isInteger(version) ? buildKey(f.metadata) : null;
  const failed = !!(key && failedList(dir)[key]);
  const need = needsCpp2il(version, failed);
  return { il2cpp: true, version, key, need, reason: need ? (version > BUNDLED_MAX_METADATA ? "metadata" : "bundled") : null,
    cached: need ? cachedDlls(key, { dir }) : null };
}

let verified = null;                                      // {file, size, mtimeMs, ok}: one hash per file state
/** The file is exactly the pinned release (size first, then SHA-256). */
export function verifyPinned(file, pin = CPP2IL) {
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (st.size !== pin.size) return false;
  if (pin === CPP2IL && verified?.file === file && verified.size === st.size && verified.mtimeMs === st.mtimeMs) return verified.ok;
  let ok;
  try { ok = sha256File(file) === pin.sha256; } catch { ok = false; }
  if (pin === CPP2IL) verified = { file, size: st.size, mtimeMs: st.mtimeMs, ok };
  return ok;
}

/** Cpp2IL is here and is the pinned file (Windows only: the release is a Windows exe). */
export function cpp2ilReady({ dir = CPP2IL_DIR } = {}) { return WIN && verifyPinned(exePath(dir)); }
/** It can be installed here (the pinned file is the Windows build; elsewhere such a game goes on without layouts). */
export const cpp2ilInstallable = () => WIN;

/** { installed, ok, version, size, license, home, url, installable, builds, bytes, exe } — Settings → About and the
 *  dialog. ok = the file is the pinned one; builds / bytes = the games' cached dummy DLLs. */
export function cpp2ilStatus({ dir = CPP2IL_DIR } = {}) {
  const exe = exePath(dir), installed = fs.existsSync(exe);
  let builds = 0, bytes = 0;
  try {
    for (const k of fs.readdirSync(path.join(dir, DLLS))) {
      const d = path.join(dir, DLLS, k);
      if (!readJson(path.join(d, BUILD))) continue;
      builds++;
      for (const f of fs.readdirSync(d)) { try { bytes += fs.statSync(path.join(d, f)).size; } catch { /* */ } }
    }
  } catch { /* none */ }
  return { installed, ok: installed && verifyPinned(exe), version: CPP2IL.version, size: CPP2IL.size, license: CPP2IL.license,
    home: CPP2IL.home, url: CPP2IL.url, installable: WIN, builds, bytes, exe: installed ? exe : null, platform: process.platform };
}

/** Download the pinned Cpp2IL into tools/cpp2il (HTTPS only — download.mjs), refuse any other file (size, SHA-256), keep
 *  the games' cached DLLs. `onProgress(percent)`; `signal` cancels. `pin` / `dir` are for the tests (a local stand-in). */
export async function installCpp2il({ onProgress = () => {}, signal, dir = CPP2IL_DIR, pin = CPP2IL } = {}) {
  const part = path.join(dir, `${EXE}.download`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    await downloadFile(pin.url, part, { signal, onProgress: (got, total) => onProgress(Math.min(99, Math.round((got / (total || pin.size)) * 100))) });
    if (!verifyPinned(part, pin)) throw new Error("the downloaded Cpp2IL is not the expected file");
    fs.rmSync(exePath(dir), { force: true });
    fs.renameSync(part, exePath(dir));
    fs.writeFileSync(path.join(dir, "SOURCE.txt"), `Cpp2IL ${pin.version}\n${pin.url}\nSHA-256 ${pin.sha256}\nLicence: ${pin.license}\n${pin.home}\n`);
    verified = null;
    onProgress(100);
    return cpp2ilStatus({ dir });
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
}

/** Remove Cpp2IL and every cached game build (Settings → About). */
export function removeCpp2il({ dir = CPP2IL_DIR } = {}) { verified = null; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }

/** The arguments of one run: dummy DLLs with the game's own attributes ([SerializeField] — without the attribute
 *  analyzer v39's dummy DLLs carry none, and every private serialized field was missing from the layouts). */
export function cpp2ilArgs(game, outDir) {
  const exeKnown = fs.existsSync(path.join(game.root, `${game.exeName}.exe`));
  return ["--game-path", game.root, ...(exeKnown ? ["--exe-name", game.exeName] : []),
    "--use-processor", "attributeanalyzer", "--output-as", "dummydll", "--output-to", outDir];
}

/** This game build's dummy DLLs: the cached folder, or made now by the pinned Cpp2IL (~6 s, ~11 MB for Windblown) →
 *  the folder. Throws when Cpp2IL is missing / not the pinned file or makes nothing. A new build of the same game
 *  replaces the old one's folder. */
export async function dummyDlls(dataDir, { dir = CPP2IL_DIR, signal, timeout = 10 * 60e3 } = {}) {
  const game = il2cppFiles(dataDir);
  if (!game) throw new Error("not an IL2CPP game");
  const key = buildKey(game.metadata);
  const have = cachedDlls(key, { dir });
  if (have) return have;
  const exe = exePath(dir);
  if (!verifyPinned(exe)) throw new Error("Cpp2IL is missing or not the expected file");
  const out = path.join(dir, DLLS, key), tmp = `${out}.${process.pid}.new`;
  rmQuiet(tmp);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const log = await new Promise((resolve, reject) => {
      // cwd = Cpp2IL's own folder: it loads plugins from "<cwd>/Plugins" — never the game's or ours
      const cp = spawn(exe, cpp2ilArgs(game, tmp), { cwd: dir, windowsHide: true, signal });
      let text = "";
      const keep = (d) => { text = (text + d).slice(-4000); };
      cp.stdout.on("data", keep); cp.stderr.on("data", keep);
      const timer = setTimeout(() => cp.kill(), timeout);
      cp.on("error", (e) => { clearTimeout(timer); reject(e); });
      cp.on("close", (code) => { clearTimeout(timer); resolve({ code, text: text.replace(ANSI, "") }); });
    });
    const dlls = fs.readdirSync(tmp).filter((f) => f.toLowerCase().endsWith(".dll"));
    if (log.code !== 0 || !dlls.length) throw new Error(`Cpp2IL made no DLLs (exit ${log.code}): ${log.text.trim().slice(-300)}`);
    fs.writeFileSync(path.join(tmp, BUILD), JSON.stringify({ game: game.root, metadata: readMetadataVersion(game.metadata),
      cpp2il: CPP2IL.version, dlls: dlls.length, at: Date.now() }, null, 1));
    rmQuiet(out);
    fs.renameSync(tmp, out);
  } catch (e) { rmQuiet(tmp); throw e; }
  for (const k of fs.readdirSync(path.join(dir, DLLS))) {   // the same game's older builds go
    const d = path.join(dir, DLLS, k);
    if (d !== out && readJson(path.join(d, BUILD))?.game === game.root) rmQuiet(d);
  }
  return out;
}

/** The environment that hands a Unity tool this game's cached dummy DLLs ({} when there are none) — the Text tab's
 *  diagnose, the Inspector and its preview never run Cpp2IL themselves; the extraction does. */
export function dummyDllsEnv(dataDir, opts) {
  const c = cpp2ilNeed(dataDir, opts);
  return c.cached ? { [DUMMY_DLLS_ENV]: c.cached } : {};
}
