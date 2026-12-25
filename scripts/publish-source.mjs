// Publish the source of a release to the PUBLIC code repository (the author's call 2026-12-11; since 2026-12-25 it holds the builds too).
// This repository stays private: its history holds the agents' knowledge base, internal plans and research, and old
// commit e-mails. The public one, LocaForgeUA/LocaForge (PUBLIC_REPO), gets ONE commit per release, tagged
// v<version>: the files of the commit the build came from, minus what stays private (isPrivate: .agent/, .claude/,
// every CLAUDE.md, and every file in docs/ that PUBLIC_DOCS doesn't list — a new doc is private until someone lists it).
// The commit is made from git objects (nothing checked out, so file modes stay), its only parent is the public main,
// and it is pushed by explicit refs to that repository's URL, never to origin. The snapshot is checked first: the GNU
// GPL v3 as its LICENSE, no e-mail this history's commits carry but a noreply one, no path of this PC's user folder, no
// public doc pointing at a private file; with --test (always with --publish) the tests run in an unpacked copy.
// Without --publish it is a dry run that says what it would do: publishing is the author's call, every time.
//
//   node scripts/publish-source.mjs [--commit <rev>] [--test] [--keep <dir>] [--check] [--publish]
//   --check: a dry run that ends with an error when something isn't ready; --tested: the tests of this commit's snapshot
//   passed in the job before (the release workflow publishes in a job that installs nothing)
//
// A release: build → this script with --publish → scripts/release.mjs --publish (it checks the tag here holds the
// snapshot of HEAD). .agent/processes/release.md has the whole order.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import { PUBLIC_REPO, SOURCE_URL } from "../src/server/update.mjs";

/** The docs that go public: the user guides and the guides for authors of configs and plugins. The rest of docs/
 *  (history, roadmap, research, strategy, audits, the beta checklist) stays private, and so does any doc added later
 *  until it is listed here. */
export const PUBLIC_DOCS = ["GUIDE.md", "GETTING-STARTED.md", "LINUX.md", "RUNTIME-INSTALL.md", "EXTRACTION-CONFIG.md",
  "GAME-DESCRIPTION.md", "PLUGIN-SDK.md", "GUI-SETUP.md", "DESIGN.md", "verified-games.json"];

/** Does this repository path stay private: never in the public source, never in a package? ("/" or "\") */
export function isPrivate(rel) {
  const r = String(rel).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (/^\.(agent|claude)(\/|$)/i.test(r)) return true;
  if (/(^|\/)CLAUDE\.md$/i.test(r)) return true;
  if (/^docs\//i.test(r)) return !PUBLIC_DOCS.includes(r.slice(5));
  if (/^\.github\/workflows\/release\.ya?ml$/i.test(r)) return true;   // it releases from THIS repository; in the public one it would start too
  return false;
}

const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0" };   // a repository that isn't there must fail, not ask for a password
function git(args, { cwd = ROOT, input, env, allowFail = false } = {}) {
  try {
    return execFileSync("git", args, { cwd, input, encoding: "utf8", maxBuffer: 256 << 20,
      env: env ? { ...process.env, ...env } : process.env, stdio: ["pipe", "pipe", "pipe"] });
  } catch (e) {
    if (allowFail) return null;
    throw e;
  }
}

/** Every file of the commit: [{ mode, type, sha, path }] (ls-tree's own records, so modes and symlinks stay). */
export function treeEntries(commit, cwd = ROOT) {
  return git(["ls-tree", "-r", "-z", "--full-tree", commit], { cwd }).split("\0").filter(Boolean).map((rec) => {
    const tab = rec.indexOf("\t");
    const [mode, type, sha] = rec.slice(0, tab).split(" ");
    return { mode, type, sha, path: rec.slice(tab + 1) };
  });
}

/** Run `fn(env)` with a throwaway index holding `entries` — this checkout's own index is never touched. */
function withIndex(entries, cwd, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-source-index-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    git(["update-index", "-z", "--index-info"], { cwd, env, input: entries.map((e) => `${e.mode} ${e.type} ${e.sha}\t${e.path}\0`).join("") });
    return fn(env);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const publicEntries = (commit, cwd) => treeEntries(commit, cwd).filter((e) => !isPrivate(e.path));

/** The tree of the public snapshot of `commit`, written into this repository's object store (nothing checked out). */
export function snapshotTree(commit = "HEAD", cwd = ROOT) {
  return withIndex(publicEntries(commit, cwd), cwd, (env) => git(["write-tree"], { cwd, env }).trim());
}

/** Write the public snapshot of `commit` into the folder `dir` (for its tests, or to look at) byte for byte as git holds
 *  it — LF, as the public repository and its CI on Linux have it; this checkout's core.autocrlf would make CRLF. */
export function unpackSnapshot(commit, dir, cwd = ROOT) {
  fs.mkdirSync(dir, { recursive: true });
  withIndex(publicEntries(commit, cwd), cwd, (env) => git(["-c", "core.autocrlf=false", "-c", "core.eol=lf", "checkout-index", "-a", "-f",
    `--prefix=${dir.replace(/\\/g, "/").replace(/\/?$/, "/")}`], { cwd, env }));
}

/** The e-mails this repository's commits carry, except the noreply ones (GitHub's, Anthropic's): none may go public. */
export function privateEmails(cwd = ROOT) {
  const all = (git(["log", "--all", "--format=%ae%n%ce"], { cwd, allowFail: true }) || "").split("\n").map((s) => s.trim().toLowerCase());
  return [...new Set(all)].filter((e) => e.includes("@") && !/noreply/.test(e));
}

export const maskEmail = (e) => `${e[0]}…@${e.split("@")[1]}`;
const ere = (s) => s.replace(/[.[\](){}*+?|^$\\]/g, "\\$&");
const list = (a, n = 5) => a.slice(0, n).join(", ") + (a.length > n ? ` … (+${a.length - n})` : "");

/** The user-folder names that must not appear in a path: this PC's, and the author's from the private .agent/private-names.txt
 *  (one a line) — on GitHub's machine the home folder is another one, and the check would look for nobody's name. */
export function privateNames(cwd = ROOT) {
  let kept = [];
  try { kept = fs.readFileSync(path.join(cwd, ".agent", "private-names.txt"), "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")); } catch { /* the public copy has none */ }
  return [...new Set([path.basename(os.homedir()), ...kept])];
}

/** What keeps the snapshot tree from going public (problems), and what is worth a look (notes).
 *  emails: the addresses that must not appear; homeName: a user-folder name, or several; privatePaths: what was dropped. */
export function checkSnapshot(tree, { cwd = ROOT, emails = [], homeName = "", privatePaths = [] } = {}) {
  const problems = [], notes = [];
  const grep = (args, paths = []) => (git(["grep", "-I", ...args, tree, "--", ...paths], { cwd, allowFail: true }) || "")
    .split("\n").filter(Boolean).map((l) => l.slice(tree.length + 1));

  const license = git(["cat-file", "-p", `${tree}:LICENSE`], { cwd, allowFail: true }) || "";
  if (!/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(license)) {
    problems.push("its LICENSE is not the GNU GPL v3: only the GPL code goes public (decisions → «The public code is release snapshots»)");
  }
  for (const e of emails) {
    const hits = grep(["-l", "-i", "-F", "-e", e]);
    if (hits.length) problems.push(`it names the e-mail ${maskEmail(e)}: ${list(hits)}`);
  }
  for (const name of [homeName].flat().filter((n) => n.length >= 3)) {
    const hits = grep(["-l", "-i", "-E", "-e", `(users|home)[/\\\\]+${ere(name)}([^A-Za-z0-9._-]|$)`]);
    if (hits.length) problems.push(`it names a user folder (${name}): ${list(hits)}`);
  }
  const docNames = privatePaths.filter((p) => /^docs\//i.test(p)).map((p) => path.posix.basename(p));
  // .agent/ and .claude/ of this repository, not a home folder's (`~/.claude/skills` is where an agent keeps skills)
  const pat = ["(^|[^~]/|[^/])\\.(agent|claude)/", "CLAUDE\\.md", ...docNames.map(ere)].join("|");
  const links = grep(["-n", "-E", "-e", pat], ["*.md"]).map((l) => l.split(":").slice(0, 2).join(":"));
  if (links.length) problems.push(`its docs point at private files: ${list(links, 8)}`);
  const code = grep(["-c", "-E", "-e", pat], [":(exclude)*.md"]).map((l) => Number(l.split(":").pop()) || 0);
  if (code.length) notes.push(`${code.reduce((a, b) => a + b, 0)} lines in ${code.length} code files mention a private doc (comments: they stay)`);
  return { problems, notes };
}

function dropSummary(paths) {
  const n = (re) => paths.filter((p) => re.test(p)).length;
  const docs = paths.filter((p) => /^docs\//i.test(p)).map((p) => p.slice(5));
  return [n(/^\.agent\//) && `.agent/ (${n(/^\.agent\//)})`, n(/^\.claude\//) && `.claude/ (${n(/^\.claude\//)})`,
    n(/(^|\/)CLAUDE\.md$/i) && `CLAUDE.md ×${n(/(^|\/)CLAUDE\.md$/i)}`, docs.length && `docs: ${docs.join(", ")}`].filter(Boolean).join(" · ");
}

function main() {
  const args = process.argv.slice(2);
  const has = (n) => args.includes(n);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const die = (msg) => { console.error("publish-source: " + msg); process.exit(1); };
  const publish = has("--publish");

  const sha = git(["rev-parse", "--verify", "--quiet", `${opt("--commit") || "HEAD"}^{commit}`], { allowFail: true })?.trim();
  if (!sha) die(`no such commit: ${opt("--commit") || "HEAD"}`);
  let version = null;
  try { version = JSON.parse(git(["show", `${sha}:package.json`])).version; } catch { /* below */ }
  if (!version) die("that commit's package.json has no version");
  const tag = "v" + version;
  const sourceGit = `${SOURCE_URL}.git`;

  // never this checkout's own remote: the private history must not land in the public repository
  const norm = (u) => String(u).trim().toLowerCase().replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "").replace(/\/+$/, "");
  const origin = git(["remote", "get-url", "origin"], { allowFail: true });
  if (origin && norm(origin) === norm(SOURCE_URL)) die(`origin is ${origin.trim()}: this checkout's history would go public — point origin at the private repository first`);

  const all = treeEntries(sha);
  const dropped = all.filter((e) => isPrivate(e.path)).map((e) => e.path);
  const tree = snapshotTree(sha);
  const { problems, notes } = checkSnapshot(tree, { emails: privateEmails(), homeName: privateNames(), privatePaths: dropped });

  const name = (git(["config", "user.name"], { allowFail: true }) || "").trim();
  const email = (git(["config", "user.email"], { allowFail: true }) || "").trim();
  if (!name || !/@users\.noreply\.github\.com$/i.test(email)) {
    problems.push(`the commit would carry ${email ? maskEmail(email) : "no e-mail"}: set git config user.email to your GitHub noreply address`);
  }
  const dirty = sha === git(["rev-parse", "HEAD"]).trim() && git(["status", "--porcelain", "--untracked-files=no"]).trim() !== "";
  if (dirty) notes.push("this checkout has uncommitted changes: a build made now would not be this snapshot");

  // the public repository, only read
  let visibility = null;
  try {
    visibility = execFileSync("gh", ["repo", "view", PUBLIC_REPO, "--json", "visibility", "--jq", ".visibility"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* not there, or gh missing */ }
  let parent = null;
  if (!visibility) problems.push(`${PUBLIC_REPO} doesn't exist or isn't reachable: create it (the author's step), gh repo create ${PUBLIC_REPO} --public`);
  else if (visibility !== "PUBLIC") problems.push(`${PUBLIC_REPO} is ${visibility.toLowerCase()}`);
  else {
    const refs = (git(["ls-remote", sourceGit, "refs/heads/main", `refs/tags/${tag}`], { env: NO_PROMPT, allowFail: true }) || "")
      .split("\n").filter(Boolean).map((l) => l.split(/\s+/));
    if (refs.some((r) => r[1] === `refs/tags/${tag}`)) {
      git(["fetch", "--no-tags", "--quiet", sourceGit, `refs/tags/${tag}`], { env: NO_PROMPT });
      if (publish && git(["rev-parse", "FETCH_HEAD^{tree}"]).trim() === tree) {   // a run that stopped later is started again
        console.log(`${PUBLIC_REPO} already has ${tag} with exactly these files`);
        return;
      }
      problems.push(`${PUBLIC_REPO} already has ${tag}`);
    }
    parent = refs.find((r) => r[1] === "refs/heads/main")?.[0] || null;
    if (parent) {
      git(["fetch", "--no-tags", "--quiet", sourceGit, "refs/heads/main"], { env: NO_PROMPT });
      if (git(["rev-parse", "FETCH_HEAD"]).trim() !== parent) die(`${PUBLIC_REPO}'s main moved while it was read — run again`);
      if (git(["rev-parse", `${parent}^{tree}`]).trim() === tree) problems.push(`nothing changed since ${PUBLIC_REPO}'s last snapshot`);
    }
  }

  const subject = git(["log", "-1", "--format=%s", sha]).trim();
  console.log(`LocaForge ${version} → ${PUBLIC_REPO} ${tag}`);
  console.log(`  from ${sha.slice(0, 7)} «${subject}»`);
  console.log(`  ${all.length - dropped.length} files public, ${dropped.length} stay private: ${dropSummary(dropped)}`);
  console.log(`  parent: ${parent ? parent.slice(0, 7) + ` (${PUBLIC_REPO} main)` : "none — the first snapshot"} · tree ${tree.slice(0, 7)}`);
  for (const n of notes) console.log(`  note: ${n}`);

  if (has("--test") || (publish && !has("--tested"))) {
    const keep = opt("--keep") ? path.resolve(opt("--keep")) : null;
    if (keep && fs.existsSync(keep) && fs.readdirSync(keep).length) die(`${keep} is not empty`);
    const dir = keep || fs.mkdtempSync(path.join(os.tmpdir(), `lf-source-${version}-`));
    unpackSnapshot(sha, dir);
    // the tests import the dev dependencies: svelte's stores from the root's (Svelte 5) and from the interface's
    // gui/node_modules (Svelte 4, by path) — this checkout's, linked in, never copied
    const links = ["node_modules", "gui/node_modules"].filter((d) => fs.existsSync(path.join(ROOT, d)) && !fs.existsSync(path.join(dir, d)))
      .map((d) => { const l = path.join(dir, d); fs.symlinkSync(path.join(ROOT, d), l, process.platform === "win32" ? "junction" : "dir"); return l; });
    console.log(`  tests: running in ${dir} …`);
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=dot", "test/*.test.mjs"], { cwd: dir, stdio: "inherit", env: { ...process.env, LOCAFORGE_NO_OPEN: "1" } });
    for (const l of links) fs.unlinkSync(l);   // the links only, before anything is removed: never this checkout's node_modules
    if (r.status !== 0) problems.push("the tests fail in the snapshot");
    else console.log("  tests: pass in the snapshot");
    if (!keep) fs.rmSync(dir, { recursive: true, force: true });
  } else if (opt("--keep")) {
    const keep = path.resolve(opt("--keep"));
    if (fs.existsSync(keep) && fs.readdirSync(keep).length) die(`${keep} is not empty`);
    unpackSnapshot(sha, keep);
    console.log(`  unpacked into ${keep}`);
  }

  if (problems.length) console.log(problems.map((p) => `  NOT READY — ${p}`).join("\n"));
  if (!publish) {
    console.log("Dry run — nothing published. Add --publish to push the snapshot.");
    if (has("--check") && problems.length) process.exit(1);   // for the release workflow: not ready = red
    return;
  }
  if (dirty) problems.push("commit first: this checkout has uncommitted changes");
  if (problems.length) die("nothing published");

  const date = git(["log", "-1", "--format=%cI", sha]).trim();
  const message = `LocaForge ${version}\n\nThe source of the release ${tag}: https://github.com/${PUBLIC_REPO}/releases/tag/${tag}\n`;
  const commit = git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"], { input: message,
    env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email } }).trim();
  // only the snapshot itself goes out: no commit of this repository's history rides along
  const outgoing = git(["rev-list", commit, ...(parent ? ["--not", parent] : [])]).trim().split("\n");
  if (outgoing.length !== 1 || outgoing[0] !== commit) die("the snapshot would carry other commits: nothing pushed");
  execFileSync("git", ["push", sourceGit, `${commit}:refs/heads/main`, `${commit}:refs/tags/${tag}`], { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...NO_PROMPT } });
  const back = (git(["ls-remote", sourceGit, `refs/tags/${tag}`], { env: NO_PROMPT, allowFail: true }) || "").split(/\s+/)[0];
  if (back !== commit) die(`pushed, but ${PUBLIC_REPO}'s ${tag} reads back as ${back || "nothing"}, not ${commit.slice(0, 7)}`);
  console.log(`Published: ${SOURCE_URL}/tree/${tag} (${commit.slice(0, 7)}, read back)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
