// Publish a LocaForge release to the PUBLIC repository (roadmap F3) — the one the app's update check reads
// (src/server/update.mjs). Takes the portable build scripts/build.ps1 made (dist/LocaForge-portable.zip), checks it is
// this version and carries none of a user's data, names it LocaForge-<version>-portable.zip next to its .sha256 in
// dist/release/, and — only with --publish — creates the GitHub release v<version> with both files. Without --publish
// it is a dry run that says what it would do: publishing is the author's call, every time.
// LocaForge is GPL-3.0-or-later (the author's call 2026-10-11): a build goes out with LICENSE, THIRD-PARTY-NOTICES.txt and
// Node's LICENSE, and with its source: the public code repository (PUBLIC_REPO, one snapshot per release — the author's
// call 2026-12-11) has the tag v<version>, and its tree is the public snapshot of HEAD, the commit the build came from.
// This script only CHECKS that (scripts/publish-source.mjs --publish pushes it, first); the notes get the source's link.
//
//   node scripts/release.mjs [--notes <file.md>] [--prerelease] [--publish]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { ROOT } from "../src/root.mjs";
import { readZip } from "../src/package/zip.mjs";
import { PUBLIC_REPO, SOURCE_URL } from "../src/server/update.mjs";
import { snapshotTree } from "./publish-source.mjs";

const args = process.argv.slice(2);
const has = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const die = (msg) => { console.error("release: " + msg); process.exit(1); };

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const tag = "v" + version;
const src = path.join(ROOT, "dist", "LocaForge-portable.zip");
if (!fs.existsSync(src)) die("no dist/LocaForge-portable.zip — run build.bat (scripts/build.ps1) first");
let lastCommit = 0;
try { lastCommit = Number(execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: ROOT, encoding: "utf8" }).trim()) * 1000; } catch { /* not a checkout */ }
if (lastCommit && fs.statSync(src).mtimeMs < lastCommit) die("dist/LocaForge-portable.zip is older than the last commit — build again");

// the build must be THIS version, a whole app, and hold nothing of a user's
const zipEntries = readZip(src);
const names = zipEntries.map((e) => e.name);
const pkg = zipEntries.find((e) => e.name === "LocaForge/package.json");
if (!pkg) die("the zip has no LocaForge/package.json — not a portable build");
const built = JSON.parse(pkg.data.toString("utf8")).version;
if (built !== version) die(`the zip is version ${built}, package.json says ${version} — build again`);
for (const need of ["LocaForge/serve.mjs", "LocaForge/LocaForge.exe", "LocaForge/gui/dist/index.html", "LocaForge/LICENSE", "LocaForge/THIRD-PARTY-NOTICES.txt",
  "LocaForge/tools/pickfolder.exe", "LocaForge/tools/oodle.exe", "LocaForge/tools/aesscan.exe", "LocaForge/tools/localeplugin/il2cpp/bin/LocaForge.Locale.IL2CPP.dll",
  ...(names.includes("LocaForge/runtime/node/node.exe") ? ["LocaForge/runtime/node/LICENSE"] : [])]) {
  if (!names.includes(need)) die(`the zip has no ${need}`);
}
// build.ps1 falls back to a launcher stub of a few KB when cargo is missing: not what a release is
if (zipEntries.find((e) => e.name === "LocaForge/LocaForge.exe").data.length < 1e6) die("LocaForge.exe is the launcher stub, not the native window — build with cargo (build.ps1 -Strict)");
if (!/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(zipEntries.find((e) => e.name === "LocaForge/LICENSE").data.toString("utf8"))) {
  die("the zip's LICENSE is not the GNU GPL v3 — build again");
}
const PRIVATE = /^LocaForge\/(projects|logs|plugins|update)\/|^LocaForge\/(prefs|mt-keys)\.json$|^LocaForge\/tools\/(python|media)\/|^LocaForge\/tools\/oodle-dll\.json$/i;
const leak = names.filter((n) => PRIVATE.test(n) && !/^LocaForge\/plugins\/?$/.test(n));
if (leak.length) die(`the zip holds user data: ${leak.slice(0, 5).join(", ")}${leak.length > 5 ? " …" : ""}`);

const outDir = path.join(ROOT, "dist", "release");
fs.mkdirSync(outDir, { recursive: true });
const asset = path.join(outDir, `LocaForge-${version}-portable.zip`);
fs.copyFileSync(src, asset);
const sha = crypto.createHash("sha256").update(fs.readFileSync(asset)).digest("hex");
fs.writeFileSync(asset + ".sha256", `${sha}  ${path.basename(asset)}\n`);

const notesFile = opt("--notes");
if (notesFile && !fs.existsSync(notesFile)) die(`no such notes file: ${notesFile}`);
const notes = (notesFile ? fs.readFileSync(notesFile, "utf8").trimEnd() : `LocaForge ${version}.`)
  + `\n\n---\nLocaForge — вільна програма: GNU GPL v3 або новіша. Вихідний код цієї версії: ${SOURCE_URL}/tree/${tag}\n`;

// the source the GPL promises with the build: the code repository public, its tag v<version> = the public snapshot of
// HEAD (scripts/publish-source.mjs). Only read: the tag is fetched into FETCH_HEAD to compare the trees.
const run = (cmd, a) => { try { return execFileSync(cmd, a, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim(); } catch { return null; } };
const visibility = run("gh", ["repo", "view", PUBLIC_REPO, "--json", "visibility", "--jq", ".visibility"]);
const hasTag = visibility === "PUBLIC" && !!run("git", ["ls-remote", `${SOURCE_URL}.git`, `refs/tags/${tag}`]);
const tagTree = hasTag && run("git", ["fetch", "--no-tags", "--quiet", `${SOURCE_URL}.git`, `refs/tags/${tag}`]) !== null ? run("git", ["rev-parse", "FETCH_HEAD^{tree}"]) : null;
let headTree = null;
try { headTree = snapshotTree("HEAD"); } catch { /* not a checkout */ }
const sourceProblems = [
  visibility !== "PUBLIC" ? `${PUBLIC_REPO} is ${visibility ? visibility.toLowerCase() : "not reachable"} — a GPL build needs its source public` : null,
  visibility !== "PUBLIC" ? null
    : !hasTag ? `${PUBLIC_REPO} has no tag ${tag} — publish this build's source first: node scripts/publish-source.mjs --publish`
    : !tagTree || tagTree !== headTree ? `the tag ${tag} in ${PUBLIC_REPO} holds other files than the public snapshot of HEAD, the commit this build came from` : null,
].filter(Boolean);

let exists = false;
try { execFileSync("gh", ["release", "view", tag, "--repo", PUBLIC_REPO], { stdio: "ignore" }); exists = true; } catch { /* no such release */ }
if (exists) {
  // a run that stopped later is started again: the same build is no error, another one is
  let there = "";
  try { there = execFileSync("gh", ["release", "download", tag, "--repo", PUBLIC_REPO, "--pattern", "*-portable.zip.sha256", "--output", "-"], { encoding: "utf8" }); } catch { /* no hash there */ }
  if (has("--publish") && there.includes(sha)) { console.log(`${PUBLIC_REPO} already has ${tag} with exactly this build`); process.exit(0); }
  die(`${PUBLIC_REPO} already has ${tag}`);
}

console.log(`LocaForge ${version} → ${PUBLIC_REPO} ${tag}${has("--prerelease") ? " (pre-release)" : ""}`);
console.log(`  ${path.basename(asset)}  ${(fs.statSync(asset).size / 1e6).toFixed(1)} MB  sha256 ${sha}`);
console.log(`  notes: ${notesFile || "(default)"} — ${notes.split("\n")[0]}`);
console.log(`  source: ${sourceProblems.length ? sourceProblems.map((p) => "NOT READY — " + p).join("\n          ") : `${SOURCE_URL}/tree/${tag} (public, = the snapshot of HEAD)`}`);
if (!has("--publish")) {
  console.log("Dry run — nothing published. Add --publish to create the release.");
  process.exit(0);
}
if (sourceProblems.length) die(`the source isn't ready: ${sourceProblems.join("; ")}`);
const notesPath = path.join(outDir, `notes-${version}.md`);
fs.writeFileSync(notesPath, notes);
execFileSync("gh", ["release", "create", tag, "--repo", PUBLIC_REPO, "--title", `LocaForge ${version}`, "--notes-file", notesPath,
  ...(has("--prerelease") ? ["--prerelease"] : []), asset, asset + ".sha256"], { stdio: "inherit" });
console.log(`Published: https://github.com/${PUBLIC_REPO}/releases/tag/${tag}`);
