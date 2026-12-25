// Updates (roadmap F3; the author's calls 2026-10-10: one click, a check once a day with a switch, releases in a PUBLIC
// repository). Since 2026-12-25 (the author's call) one public repository holds the builds, the code (GPL-3.0-or-later, one
// snapshot per release — scripts/publish-source.mjs) and the reports: PUBLIC_REPO.
// A release `v<version>` carries the portable build
// `LocaForge-<version>-portable.zip` and its `.sha256`. A packaged Windows build (no .git, a runtime/ folder) downloads
// it, checks the hash, unpacks it into update/stage and, on "Restart", copies it over itself — never touching the user's
// data (projects, plugins, logs, prefs, keys, the Python LocaForge installed) — and starts again. A git checkout (the
// author's) or a Linux build is only told: a new version is out, here is what's new.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { ROOT } from "./util.mjs";
import { downloadFile } from "../download.mjs";
import { unpackCall } from "../unpack.mjs";

// The only place that names them. 0.9.0 asks the old name, Zoyberlo/LocaForge-releases: GitHub answers with this one as long as
// nothing new takes that name (decisions.md → "One public repository").
export const PUBLIC_REPO = "LocaForgeUA/LocaForge";               // a build's source = its tag v<version>
export const SOURCE_URL = `https://github.com/${PUBLIC_REPO}`;
export const SITE_REPO = "LocaForgeUA/locaforgeua.github.io";     // the project page (scripts/site.mjs)
export const SITE_URL = "https://locaforgeua.github.io/";
const DAY = 24 * 3600 * 1000;
const api = () => process.env.LOCAFORGE_UPDATE_API || "https://api.github.com";    // tests point it at a local server
const repo = () => process.env.LOCAFORGE_RELEASES || PUBLIC_REPO;
export const updateDir = (root = ROOT) => path.join(root, "update");

/** Never overwritten or removed by an update: the user's data and what LocaForge downloaded for them. */
const KEEP = [/^projects\//i, /^plugins\//i, /^logs\//i, /^update\//i, /^tools\/python(\.new)?\//i, /^tools\/media\//i, /^tools\/cpp2il\//i,
  /^runtime\/python\//i, /^prefs\.json$/i, /^mt-keys\.json$/i, /^\.git\//i];
/** Copied only when missing: the user's own extraction configs (⚙ diagnose) win over the ones a release ships. */
const KEEP_IF_PRESENT = [/^configs\/plugins\/games\//i];

export function currentVersion(root = ROOT) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version || "0.0.0"; } catch { return "0.0.0"; }
}

/** -1 / 0 / 1 for "0.9.0" vs "v0.10.0-beta.2": numbers compared as numbers; a pre-release comes before its release. */
export function compareVersions(a, b) {
  const parse = (v) => { const m = String(v || "").trim().replace(/^v/i, "").match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?/); return m ? { n: m[1].split(".").map(Number), pre: m[2] || "" } : { n: [0], pre: "" }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) {
    const d = (x.n[i] || 0) - (y.n[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) > 0 ? 1 : -1;
}

/** A packaged Windows build can replace itself; a git checkout or another OS is only told. */
export function canApply(root = ROOT) {
  return process.platform === "win32" && !fs.existsSync(path.join(root, ".git")) && fs.existsSync(path.join(root, "runtime"));
}

/** How this copy gets a new version: "self" (one click), "git" (a checkout: git pull), "manual" (download and unpack). */
export function updateHow(root = ROOT) { return canApply(root) ? "self" : fs.existsSync(path.join(root, ".git")) ? "git" : "manual"; }

const pickAsset = (assets) => {
  const zip = (assets || []).find((a) => /^LocaForge-\d[^/]*-portable\.zip$/i.test(a.name));
  if (!zip) return null;
  const sum = (assets || []).find((a) => a.name.toLowerCase() === zip.name.toLowerCase() + ".sha256");
  return { name: zip.name, size: zip.size || 0, url: zip.browser_download_url, sha256Url: sum?.browser_download_url || null };
};

let cache = null;
const cacheFile = (root) => path.join(updateDir(root), "last-check.json");
/**
 * Is a newer LocaForge out? At most once a day unless `force` (the user's button): the last answer is kept in memory and
 * in update/last-check.json. → { current, latest, newer, name, notes, url, published, asset, canApply, checkedAt } or
 * { current, error } (offline, rate-limited — soft).
 */
export async function checkUpdate({ force = false, root = ROOT, now = Date.now() } = {}) {
  const current = currentVersion(root);
  if (!cache) { try { cache = JSON.parse(fs.readFileSync(cacheFile(root), "utf8")); } catch { cache = null; } }
  if (!force && cache?.checkedAt && now - cache.checkedAt < DAY && !cache.error) {
    return { ...cache, current, newer: !!cache.latest && compareVersions(cache.latest, current) > 0, canApply: canApply(root), how: updateHow(root) };
  }
  let r;
  try {
    const res = await fetch(`${api()}/repos/${repo()}/releases/latest`, {
      headers: { "User-Agent": `LocaForge/${current}`, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15000) });
    if (res.status === 404) r = { latest: null };                    // no release published yet
    else if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    else {
      const j = await res.json();
      r = { latest: String(j.tag_name || "").replace(/^v/i, "") || null, name: j.name || "", notes: String(j.body || "").slice(0, 20000),
        url: j.html_url || `https://github.com/${repo()}/releases`, published: j.published_at || null, asset: pickAsset(j.assets) };
    }
  } catch (e) {
    return { current, error: e.message, canApply: canApply(root), how: updateHow(root), checkedAt: now };
  }
  cache = { ...r, checkedAt: now };
  try { fs.mkdirSync(updateDir(root), { recursive: true }); fs.writeFileSync(cacheFile(root), JSON.stringify(cache)); } catch { /* soft */ }
  return { ...cache, current, newer: !!r.latest && compareVersions(r.latest, current) > 0, canApply: canApply(root), how: updateHow(root) };
}
export function resetUpdateCache() { cache = null; }

const sha256File = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

/**
 * Download the newer release, check its SHA-256, unpack it into update/stage and check it is that version of LocaForge →
 * update/ready.json. `onProgress(percent)`; `signal` cancels. → { ready: true, version }.
 */
export async function downloadUpdate({ info, onProgress = () => {}, signal, root = ROOT } = {}) {
  info ||= await checkUpdate({ force: true, root });
  if (!info?.newer) throw new Error("no newer version");
  if (!info.asset?.url) throw new Error("the release has no portable build");
  if (!info.asset.sha256Url) throw new Error("the release has no .sha256 — not installing an unchecked file");
  const dir = updateDir(root), zip = path.join(dir, info.asset.name), stage = path.join(dir, "stage");
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(path.join(dir, "ready.json"), { force: true });
  fs.rmSync(stage, { recursive: true, force: true });
  try {
    await downloadFile(info.asset.url, zip, { signal, onProgress: (got, total) => onProgress(Math.round(((got / (total || info.asset.size || got || 1)) * 85))) });
    const sumFile = zip + ".sha256";
    await downloadFile(info.asset.sha256Url, sumFile, { signal });
    const want = (fs.readFileSync(sumFile, "utf8").match(/\b[0-9a-f]{64}\b/i) || [""])[0].toLowerCase();
    fs.rmSync(sumFile, { force: true });
    if (!want) throw new Error("the .sha256 file holds no hash");
    if (sha256File(zip) !== want) throw new Error("the download is damaged (SHA-256 differs) — try again");
    onProgress(90);
    fs.mkdirSync(stage, { recursive: true });
    const t = unpackCall(zip, stage);
    execFileSync(t.cmd, t.args, t.opts);
    const top = fs.readdirSync(stage);                              // the portable zip holds one LocaForge\ folder
    const appDir = fs.existsSync(path.join(stage, "serve.mjs")) ? stage
      : top.length === 1 && fs.existsSync(path.join(stage, top[0], "serve.mjs")) ? path.join(stage, top[0]) : null;
    if (!appDir) throw new Error("the download is not a LocaForge build");
    const v = currentVersion(appDir);
    if (compareVersions(v, info.latest) !== 0) throw new Error(`the download is version ${v}, not ${info.latest}`);
    fs.rmSync(zip, { force: true });
    fs.writeFileSync(path.join(dir, "ready.json"), JSON.stringify({ version: v, dir: path.relative(dir, appDir), at: new Date().toISOString() }));
    onProgress(100);
    return { ready: true, version: v };
  } catch (e) {
    fs.rmSync(zip, { force: true });
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

/** The update downloaded and checked, waiting for a restart: { version } or null. */
export function pendingUpdate(root = ROOT) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(updateDir(root), "ready.json"), "utf8"));
    return fs.existsSync(path.join(updateDir(root), r.dir, "serve.mjs")) ? r : null;
  } catch { return null; }
}

function listFiles(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out); else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out;
}

/**
 * Copy the staged build over the app. A file Windows won't let us overwrite (LocaForge.exe and runtime\node\node.exe are
 * running) is renamed to "<name>.old" first — Windows allows renaming a running exe — and removed at the next start
 * (cleanupAfterUpdate). → { version, copied, renamed: [paths], kept: [paths] }.
 */
export function applyUpdate({ root = ROOT, copy = fs.copyFileSync } = {}) {
  const ready = pendingUpdate(root);
  if (!ready) throw new Error("no update is waiting");
  const src = path.join(updateDir(root), ready.dir);
  // Each file the copy replaces is first copied to update/rollback, each one it adds is noted: a copy that fails part-way
  // (a full disk) puts them back and the update stays waiting. Before, the app was left half old, half new, its
  // package.json maybe already the new version — so the check said "no newer version" (DEF-199).
  const rb = path.join(updateDir(root), "rollback");
  fs.rmSync(rb, { recursive: true, force: true });
  const undo = [];                                                   // { to, backup } | { to, added: true }
  let copied = 0;
  const renamed = [], kept = [];
  try {
    for (const rel of listFiles(src)) {
      if (KEEP.some((re) => re.test(rel))) { kept.push(rel); continue; }
      const to = path.join(root, ...rel.split("/"));
      if (KEEP_IF_PRESENT.some((re) => re.test(rel)) && fs.existsSync(to)) { kept.push(rel); continue; }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to)) {                                       // a running exe can be read, so it is copied too
        const backup = path.join(rb, ...rel.split("/"));
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        fs.copyFileSync(to, backup);
        undo.push({ to, backup });
      } else undo.push({ to, added: true });
      try { copy(path.join(src, ...rel.split("/")), to); }
      catch (e) {
        if (!["EBUSY", "EPERM", "EACCES"].includes(e.code) || !fs.existsSync(to)) throw e;
        let old = to + ".old";
        for (let i = 1; fs.existsSync(old); i++) {                  // an .old from an update still running
          try { fs.rmSync(old, { force: true }); } catch { old = `${to}.old${i}`; }
        }
        fs.renameSync(to, old);
        copy(path.join(src, ...rel.split("/")), to);
        renamed.push(rel);
      }
      copied++;
    }
  } catch (e) {
    // newest first; a renamed exe's place now holds the new file (not running), so its old bytes go back over it and the
    // ".old" is removed at the next start as usual
    const left = [];
    for (const u of undo.reverse()) {
      try { if (u.added) fs.rmSync(u.to, { force: true }); else fs.copyFileSync(u.backup, u.to); }
      catch { left.push(path.relative(root, u.to)); }
    }
    if (!left.length) fs.rmSync(rb, { recursive: true, force: true });
    e.message = `${e.message} — the update was not applied; ` + (left.length
      ? `${left.length} file(s) could not be put back (${left.slice(0, 5).join(", ")}): their old copies are in ${rb}`
      : "the files it had copied were put back");
    throw e;
  }
  fs.rmSync(rb, { recursive: true, force: true });
  fs.rmSync(path.join(updateDir(root), "ready.json"), { force: true });
  try { fs.writeFileSync(path.join(updateDir(root), "applied.json"), JSON.stringify({ version: ready.version, at: new Date().toISOString(), copied, renamed })); } catch { /* soft */ }
  try { fs.rmSync(path.join(updateDir(root), "stage"), { recursive: true, force: true }); } catch { /* removed at the next start */ }
  resetUpdateCache();
  return { version: ready.version, copied, renamed, kept };
}

/** At start: remove what the last update left — the renamed exes ("<name>.old…") and an unused stage. Soft. */
export function cleanupAfterUpdate(root = ROOT) {
  const dirs = [root, path.join(root, "runtime", "node")];
  for (const d of dirs) {
    let names;
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) if (/\.(exe|dll|node)\.old\d*$/i.test(n)) { try { fs.rmSync(path.join(d, n), { force: true }); } catch { /* still running */ } }
  }
  if (!pendingUpdate(root)) { try { fs.rmSync(path.join(updateDir(root), "stage"), { recursive: true, force: true }); } catch { /* soft */ } }
}
