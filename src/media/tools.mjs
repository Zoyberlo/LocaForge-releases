// The external tools behind video subtitles, downloaded on demand into tools/media/ (gitignored — fetched from their
// publishers for the user, never bundled or redistributed by us):
//   ffmpeg + ffprobe — BtbN's GPL shared build (GitHub releases): read streams, pull subtitle tracks and audio, burn in
//   whisper.cpp      — the official ggml-org build for the CPU or NVIDIA (CUDA 12): speech → timed text
//   models           — ggml Whisper models (Hugging Face) + the Silero VAD model that keeps music and silence out
// A tool already on PATH is used as is.
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { ROOT } from "../root.mjs";
import { downloadFile } from "../download.mjs";
import { pins, pinnedAsset, pinnedFirst } from "../pins.mjs";
import { detectGpu } from "../translate/ollama-manage.mjs";

export const MEDIA_DIR = path.join(ROOT, "tools", "media");
const WIN = process.platform === "win32";
const EXE = WIN ? ".exe" : "";
const MODELS_DIR = path.join(MEDIA_DIR, "models");

// size = bytes of the ggml file; `tier` orders the list: the recommended one is picked by hardware (recommend()).
export const MODELS = [
  { name: "large-v3-turbo", size: 1625e6, tier: "gpu" },
  { name: "large-v3-turbo-q8_0", size: 874e6, tier: "gpu" },
  { name: "large-v3-turbo-q5_0", size: 574e6, tier: "cpu" },
  { name: "small", size: 488e6, tier: "fast" },
  { name: "base", size: 148e6, tier: "fast" },
];
const MODEL_URL = (n) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${n}.bin`;
const VAD = { file: "ggml-silero-v5.1.2.bin", url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin" };
export const modelPath = (name) => path.join(MODELS_DIR, `ggml-${name}.bin`);
export const vadPath = () => path.join(MODELS_DIR, VAD.file);
export const knownModel = (name) => MODELS.some((m) => m.name === name);

function onPath(name) {
  try {
    const out = execFileSync(WIN ? "where" : "which", [name], { encoding: "utf8", windowsHide: true, timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/)[0].trim() || null;
  } catch { return null; }
}
/** First `file` under `dir` (archives unpack into versioned folders), depth-limited. */
function findIn(dir, file, depth = 4) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) if (e.isFile() && e.name.toLowerCase() === file.toLowerCase()) return path.join(dir, e.name);
  if (depth > 0) for (const e of ents) if (e.isDirectory()) { const r = findIn(path.join(dir, e.name), file, depth - 1); if (r) return r; }
  return null;
}

export function ffmpegPaths() {
  const local = findIn(path.join(MEDIA_DIR, "ffmpeg"), "ffmpeg" + EXE);
  const ffmpeg = local || onPath("ffmpeg");
  if (!ffmpeg) return null;
  const sib = path.join(path.dirname(ffmpeg), "ffprobe" + EXE);
  return { ffmpeg, ffprobe: fs.existsSync(sib) ? sib : onPath("ffprobe"), local: !!local };
}
export function whisperPath() {
  for (const variant of ["cuda", "cpu"]) {
    const exe = findIn(path.join(MEDIA_DIR, "whisper-" + variant), "whisper-cli" + EXE);
    if (exe) return { exe, variant, local: true, build: readText(path.join(MEDIA_DIR, "whisper-" + variant, "BUILD")) };
  }
  const exe = onPath("whisper-cli");
  return exe ? { exe, variant: "path", local: false, build: "" } : null;
}
const readText = (p) => { try { return fs.readFileSync(p, "utf8").trim(); } catch { return ""; } };

let ffVer = null;
function ffmpegVersion(exe) {
  if (ffVer?.exe === exe) return ffVer.v;
  let v = "";
  try { v = (execFileSync(exe, ["-version"], { encoding: "utf8", windowsHide: true, timeout: 8000 }).split("\n")[0].match(/version (\S+)/) || [])[1] || ""; } catch { /* soft */ }
  ffVer = { exe, v };
  return v;
}

/** The model to suggest for this machine: the full turbo on an NVIDIA GPU with room for it, else the q5 turbo. */
export function recommend(gpu = detectGpu()) {
  const cuda = gpu.vendor === "nvidia";
  return { whisper: cuda ? "cuda" : "cpu", model: cuda && gpu.vramGB >= 4 ? "large-v3-turbo" : "large-v3-turbo-q5_0" };
}

export function mediaStatus() {
  const ff = ffmpegPaths(), wh = whisperPath(), gpu = detectGpu();
  return {
    ffmpeg: ff ? { path: ff.ffmpeg, local: ff.local, version: ffmpegVersion(ff.ffmpeg), probe: !!ff.ffprobe } : null,
    whisper: wh ? { path: wh.exe, variant: wh.variant, local: wh.local, build: wh.build } : null,
    models: MODELS.map((m) => ({ ...m, installed: fs.existsSync(modelPath(m.name)) })),
    vad: fs.existsSync(vadPath()),
    gpu, recommended: recommend(gpu), dir: MEDIA_DIR, platform: process.platform,
  };
}

// ── installers ──
async function githubJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": "LocaForge", Accept: "application/vnd.github+json" } });
  if (!r.ok) throw new Error(`GitHub API ${r.status} (${url})`);
  return r.json();
}
// Windows' own bsdtar by its full path: Git's GNU tar earlier on PATH can't read a zip and takes "C:\…" for host:file —
// as python.mjs (decisions.md → the Python install; inventory 32)
const winTar = () => { if (process.platform !== "win32") return "tar"; const t = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"); return fs.existsSync(t) ? t : "tar"; };
/** Unpack a .zip / .tar.* into `dir` with the system tar (bsdtar on Windows 10+ reads zip too). */
function unpack(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  return new Promise((resolve, reject) => {
    const cp = spawn(winTar(), ["-xf", archive, "-C", dir], { windowsHide: true });
    let err = "";
    cp.stderr.on("data", (d) => (err += d));
    cp.on("error", (e) => reject(new Error("tar not found: " + e.message)));
    cp.on("close", (code) => (code === 0 ? resolve() : reject(new Error("unpack failed: " + err.slice(-300)))));
  });
}
/** The size and SHA-256 GitHub publishes for a release asset (`size`, `digest` = "sha256:<hex>" when the API gives one)
 *  against the downloaded file: a cut-off or damaged download is refused before it is unpacked (`download-damaged`).
 *  DEF-186, the part that needs no decision: the same server, so it catches a broken download, not a swapped file —
 *  which source to trust for that (a pinned list?) and the Hugging Face models are still the author's call. */
export async function checkAsset(file, asset) {
  const bad = (why) => Object.assign(new Error(`the download of ${asset.name || path.basename(file)} is damaged (${why}) — try again`), { code: "download-damaged" });
  if (asset.size && fs.statSync(file).size !== asset.size) throw bad(`${fs.statSync(file).size} bytes, ${asset.size} expected`);
  const want = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || "")?.[1]?.toLowerCase();
  if (!want) return;
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  if (h.digest("hex") !== want) throw bad("SHA-256 differs");
}
/** Download `asset` and unpack it into MEDIA_DIR/<name>, replacing a previous install only once the new one is in. */
async function installArchive(asset, name, onProgress, signal) {
  const dl = path.join(MEDIA_DIR, "_dl");
  fs.mkdirSync(dl, { recursive: true });
  const file = path.join(dl, asset.name);
  await downloadFile(asset.browser_download_url, file, { signal, onProgress: (got, total) => onProgress?.(total ? Math.round((got / total) * 95) : 0) });
  const tmp = path.join(MEDIA_DIR, name + ".new");
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    await checkAsset(file, asset);   // before anything is unpacked or moved (DEF-186)
    await unpack(file, tmp);
    // the old tool moves aside first, whole, and comes back if the new one can't go in: it was deleted first, so a file
    // held open (a running ffmpeg) left half a tool and no new one (DEF-195)
    const dest = path.join(MEDIA_DIR, name), old = dest + ".old";
    fs.rmSync(old, { recursive: true, force: true });
    const had = fs.existsSync(dest);
    if (had) fs.renameSync(dest, old);
    try { fs.renameSync(tmp, dest); } catch (e) { if (had) fs.renameSync(old, dest); throw e; }
    fs.rmSync(old, { recursive: true, force: true });
    onProgress?.(100);
    return dest;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(file, { force: true });
    try { fs.rmdirSync(dl); } catch { /* another download still uses it */ }
  }
}

/** ffmpeg + ffprobe, GPL shared (has libass for burn-in and libx264): the pinned BtbN build (`src/pins.json`, DEF-186);
 *  BtbN prunes its daily builds, so when the pinned one is gone, its newest numbered release, checked against the digest
 *  that release publishes → `pinned: false` (the window says so). */
export async function installFfmpeg(onProgress, signal) {
  const pin = pinnedAsset(pins().ffmpeg, WIN ? /-win64-gpl-shared-[\d.]+\.zip$/ : /-linux64-gpl-shared-[\d.]+\.tar\.xz$/);
  const done = (asset) => { ffVer = null; if (!ffmpegPaths()?.local) throw new Error("ffmpeg was unpacked but ffmpeg" + EXE + " is missing"); return { name: asset.name }; };
  return pinnedFirst(pin && (async () => { await installArchive(pin, "ffmpeg", onProgress, signal); return done(pin); }), async () => {
    const rel = await githubJson("https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest");
    const re = WIN ? /^ffmpeg-n(\d+)\.(\d+)-latest-win64-gpl-shared-\d+\.\d+\.zip$/ : /^ffmpeg-n(\d+)\.(\d+)-latest-linux64-gpl-shared-\d+\.\d+\.tar\.xz$/;
    const ver = (a) => { const m = re.exec(a.name); return m ? +m[1] * 1000 + +m[2] : -1; };
    const asset = (rel.assets || []).filter((a) => ver(a) >= 0).sort((a, b) => ver(b) - ver(a))[0];
    if (!asset) throw new Error("no ffmpeg build for this system in the BtbN release");
    await installArchive(asset, "ffmpeg", onProgress, signal);
    return done(asset);
  });
}

/** whisper.cpp: the newest build carrying binaries (version tags have none) — CPU or NVIDIA CUDA 12 — + the VAD model. */
export async function installWhisper(variant, onProgress, signal) {
  if (!["cpu", "cuda"].includes(variant)) throw new Error("variant must be cpu or cuda");
  if (!WIN && variant === "cuda") throw new Error("the CUDA build is published for Windows only");
  const re = !WIN ? /^whisper-bin-ubuntu-x64\.tar\.gz$/ : variant === "cuda" ? /^whisper-cublas-12[\d.]*-bin-x64\.zip$/ : /^whisper-bin-x64\.zip$/;
  const put = async (asset, tag) => {
    const dest = await installArchive(asset, "whisper-" + variant, (p) => onProgress?.(Math.round(p * 0.98)), signal);
    fs.writeFileSync(path.join(dest, "BUILD"), tag);
    // the VAD model's own 404 is not "the pinned whisper.cpp release is gone": without its status it never takes the
    // newest-build fallback (review 7)
    if (!fs.existsSync(vadPath())) {
      try { await downloadModel("vad", null, signal); }
      catch (e) { throw Object.assign(new Error(e.message), { code: e.code, name: e.name }); }
    }
    if (!whisperPath()) throw new Error("whisper.cpp was unpacked but whisper-cli" + EXE + " is missing");
    onProgress?.(100);
    return { name: asset.name, build: tag };
  };
  // the pinned build (`src/pins.json`, DEF-186); only when GitHub no longer has it, the newest carrying binaries
  const pin = pinnedAsset(pins().whisper, re);
  return pinnedFirst(pin && (() => put(pin, pin.tag)), async () => {
    const rels = await githubJson("https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10");
    for (const rel of rels) {
      const asset = (rel.assets || []).find((a) => re.test(a.name));
      if (asset) return put(asset, rel.tag_name);
    }
    throw new Error("no whisper.cpp release with a " + variant + " build found");
  });
}

/** A Whisper model by name (MODELS), or "vad" for the Silero VAD model. */
export async function downloadModel(name, onProgress, signal) {
  const vad = name === "vad";
  if (!vad && !knownModel(name)) throw new Error("unknown model " + name);
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const dest = vad ? vadPath() : modelPath(name);
  // the file of a pinned Hugging Face commit, refused unless its size and SHA-256 are the pinned ones (DEF-186)
  const pin = vad ? pins().vad : pins().models?.[name];
  await downloadFile(pin?.url || (vad ? VAD.url : MODEL_URL(name)), dest, { signal, expect: pin || null, onProgress: (got, total) => onProgress?.(total ? Math.round((got / total) * 100) : 0) });
  return { path: dest };
}
export function removeModel(name) {
  if (!knownModel(name)) throw new Error("unknown model " + name);
  fs.rmSync(modelPath(name), { force: true });
  return { ok: true };
}
/** Remove a downloaded tool ("ffmpeg" | "whisper"); a copy on PATH stays. */
export function removeTool(tool) {
  if (tool === "ffmpeg") { fs.rmSync(path.join(MEDIA_DIR, "ffmpeg"), { recursive: true, force: true }); ffVer = null; }
  else if (tool === "whisper") for (const v of ["cpu", "cuda"]) fs.rmSync(path.join(MEDIA_DIR, "whisper-" + v), { recursive: true, force: true });
  else throw new Error("unknown tool " + tool);
  return { ok: true };
}
