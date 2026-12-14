// Refresh src/pins.json — the pinned downloads (DEF-186, src/pins.mjs). Reads only the services' APIs (no file is
// downloaded): Hugging Face's tree of a commit (each file's LFS SHA-256 and size), GitHub's releases (each asset's
// `digest`), a file's git blob SHA-1 at a pinned commit and python.org's release files (size + checksum). Run: `node scripts/pins.mjs` (GITHUB_TOKEN raises GitHub's
// hourly limit); then read the diff and commit it with the version that ships it.
import fs from "node:fs";

const OUT = new URL("../src/pins.json", import.meta.url);
const MODELS = ["large-v3-turbo", "large-v3-turbo-q8_0", "large-v3-turbo-q5_0", "small", "base"];   // src/media/tools.mjs MODELS
const VAD = "ggml-silero-v5.1.2.bin";

async function json(url) {
  const gh = url.startsWith("https://api.github.com/");
  const res = await fetch(url, { headers: { "User-Agent": "LocaForge", ...(gh ? { Accept: "application/vnd.github+json" } : {}),
    ...(gh && process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}
const digest = (a) => /^sha256:([0-9a-f]{64})$/i.exec(a.digest || "")?.[1]?.toLowerCase();

async function hfFiles(repo, files) {
  const sha = (await json(`https://huggingface.co/api/models/${repo}`)).sha;
  const tree = await json(`https://huggingface.co/api/models/${repo}/tree/${sha}`);
  const out = {};
  for (const f of files) {
    const e = tree.find((x) => x.path === f);
    if (!e?.lfs?.oid || !e.lfs.size) throw new Error(`${repo}: no LFS entry for ${f}`);
    out[f] = { url: `https://huggingface.co/${repo}/resolve/${sha}/${f}`, size: e.lfs.size, sha256: e.lfs.oid.toLowerCase() };
  }
  return out;
}
function release(repo, rel, keep) {
  const assets = {};
  for (const a of rel.assets || []) if (keep.some((re) => re.test(a.name))) {
    const sha256 = digest(a);
    if (!sha256) throw new Error(`${repo} ${rel.tag_name}: ${a.name} has no digest`);
    assets[a.name] = { size: a.size, sha256 };
  }
  return { repo, tag: rel.tag_name, assets };
}

const hf = await hfFiles("ggerganov/whisper.cpp", MODELS.map((m) => `ggml-${m}.bin`));
const vad = (await hfFiles("ggml-org/whisper-vad", [VAD]))[VAD];

// whisper.cpp: the newest release carrying the three builds (src/media/tools.mjs installWhisper)
const W = [/^whisper-bin-x64\.zip$/, /^whisper-cublas-12[\d.]*-bin-x64\.zip$/, /^whisper-bin-ubuntu-x64\.tar\.gz$/];
const wrel = (await json("https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10"))
  .find((r) => W.every((re) => (r.assets || []).some((a) => re.test(a.name))));
if (!wrel) throw new Error("no whisper.cpp release with all three builds");

// ffmpeg: BtbN's newest DATED build (`autobuild-…`; its `latest` is a rolling tag — its files change every day, so a
// pin of it would be refused the next day) — the highest numbered GPL shared one per system, not master (installFfmpeg)
const frel = (await json("https://api.github.com/repos/BtbN/FFmpeg-Builds/releases?per_page=10")).find((r) => /^autobuild-/.test(r.tag_name));
if (!frel) throw new Error("no dated BtbN build");
const F = [/^ffmpeg-n(\d+)\.(\d+)[\w.-]*-win64-gpl-shared-\d+\.\d+\.zip$/, /^ffmpeg-n(\d+)\.(\d+)[\w.-]*-linux64-gpl-shared-\d+\.\d+\.tar\.xz$/];
const best = F.map((re) => (frel.assets || []).filter((a) => re.test(a.name))
  .sort((a, b) => { const v = (x) => { const m = re.exec(x.name); return +m[1] * 1000 + +m[2]; }; return v(b) - v(a); })[0]);
if (best.some((a) => !a)) throw new Error("BtbN's release lacks a GPL shared build");

// get-pip.py: the last commit that changed it, and its git blob there
const gpPath = "public/get-pip.py";
const commit = (await json(`https://api.github.com/repos/pypa/get-pip/commits?path=${gpPath}&per_page=1`))[0].sha;
const blob = await json(`https://api.github.com/repos/pypa/get-pip/contents/${gpPath}?ref=${commit}`);

// the embeddable Python (src/server/python.mjs PY_VERSION): python.org's API gives each file's size and checksum — a
// SHA-256 for newer releases, only an MD5 for 3.12.8 (still a refusal of any other file: no second preimage of MD5 is known)
const PY = /PY_VERSION = "([\d.]+)"/.exec(fs.readFileSync(new URL("../src/server/python.mjs", import.meta.url), "utf8"))?.[1];
if (!PY) throw new Error("no PY_VERSION in src/server/python.mjs");
const pyRel = /\/release\/(\d+)\/?$/.exec((await json(`https://www.python.org/api/v2/downloads/release/?name=${encodeURIComponent("Python " + PY)}`))[0]?.resource_uri || "")?.[1];
if (!pyRel) throw new Error(`python.org has no release Python ${PY}`);
const pyUrl = `https://www.python.org/ftp/python/${PY}/python-${PY}-embed-amd64.zip`;
const pyFile = (await json(`https://www.python.org/api/v2/downloads/release_file/?release=${pyRel}`)).find((f) => f.url === pyUrl);
if (!pyFile?.filesize || !(pyFile.sha256_sum || pyFile.md5_sum)) throw new Error(`python.org lists no size and checksum for ${pyUrl}`);

const pins = {
  note: "Written by scripts/pins.mjs — DEF-186, src/pins.mjs. Do not edit by hand.",
  updated: new Date().toISOString().slice(0, 10),
  models: Object.fromEntries(MODELS.map((m) => [m, hf[`ggml-${m}.bin`]])),
  vad,
  whisper: release("ggml-org/whisper.cpp", wrel, W),
  ffmpeg: release("BtbN/FFmpeg-Builds", frel, best.map((a) => new RegExp(`^${a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))),
  getPip: { url: `https://raw.githubusercontent.com/pypa/get-pip/${commit}/${gpPath}`, size: blob.size, gitBlob: blob.sha },
  python: { version: PY, url: pyUrl, size: pyFile.filesize,
    ...(pyFile.sha256_sum ? { sha256: pyFile.sha256_sum.toLowerCase() } : { md5: pyFile.md5_sum.toLowerCase() }) },
};
fs.writeFileSync(OUT, JSON.stringify(pins, null, 2) + "\n");
console.log(`src/pins.json: whisper.cpp ${pins.whisper.tag}, ffmpeg ${pins.ffmpeg.tag} (${Object.keys(pins.ffmpeg.assets).join(", ")}), get-pip ${commit.slice(0, 10)}, Python ${PY}`);
