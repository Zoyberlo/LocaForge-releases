// The public code is one snapshot per release in the public repository (the author's call 2026-12-11):
// scripts/publish-source.mjs drops what stays private, keeps file modes, and refuses a snapshot that is not GPL, names a
// committer's e-mail or this PC's user folder, or has a public doc pointing at a private file.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isPrivate, PUBLIC_DOCS, snapshotTree, checkSnapshot, treeEntries, privateEmails, privateNames, maskEmail } from "../scripts/publish-source.mjs";
import { PUBLIC_REPO } from "../src/server/update.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hasGit = spawnSync("git", ["--version"]).status === 0;
const isCheckout = hasGit && fs.existsSync(path.join(REPO, ".git"));
const git = (cwd, args, input) => execFileSync("git", args, { cwd, input, encoding: "utf8" });

test("publish-source: what stays private", () => {
  for (const p of [".agent/INDEX.md", ".agent/context/decisions.md", ".claude/launch.json", "CLAUDE.md", "src/plugins/CLAUDE.md",
    "gui/CLAUDE.md", "docs/HISTORY.md", "docs/ROADMAP.md", "docs/RESEARCH-LBK-GUIDES-2026-12.md", "docs/BETA.md", "docs/SOMETHING-NEW.md",
    "docs\\STRATEGY-2026-10.md", "docs/sub/x.md", ".github/workflows/release.yml"]) {
    assert.equal(isPrivate(p), true, p);
  }
  for (const p of ["README.md", "LICENSE", "src/server/update.mjs", "docs", "docs/", "skill/locaforge/SKILL.md", "test/qa.test.mjs",
    ".github/workflows/ci.yml", "examples/game-borderlands-2/lzo.mjs", ...PUBLIC_DOCS.map((d) => `docs/${d}`)]) {
    assert.equal(isPrivate(p), false, p);
  }
  assert.equal(PUBLIC_REPO, "LocaForgeUA/LocaForge");
  assert.equal(maskEmail("someone@example.org"), "s…@example.org");
});

test("publish-source: the snapshot tree drops the private files, keeps modes, and its checks catch what must not go public", { skip: !hasGit && "no git" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-source-test-"));
  try {
    const put = (rel, data) => { const f = path.join(dir, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
    git(dir, ["init", "-q"]);
    put("LICENSE", "                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007\n");
    put("LocaForge.sh", "#!/bin/sh\necho hi\n");
    put("src/a.mjs", "// why: .agent/context/decisions.md\nexport const a = 1;\n");
    put("src/x/CLAUDE.md", "file table\n");
    put("CLAUDE.md", "rules\n");
    put(".agent/INDEX.md", "index\n");
    put(".claude/launch.json", "{}\n");
    put("docs/GUIDE.md", "The code: [src/x/](../src/x/). The skill goes to `~/.claude/skills`.\n");
    put("docs/HISTORY.md", "history\n");
    put("docs/NOTES-2026.md", "notes\n");
    git(dir, ["add", "-A"]);
    git(dir, ["update-index", "--chmod=+x", "LocaForge.sh"]);
    const source = git(dir, ["write-tree"]).trim();
    const privatePaths = treeEntries(source, dir).filter((e) => isPrivate(e.path)).map((e) => e.path);
    assert.deepEqual(privatePaths.sort(), [".agent/INDEX.md", ".claude/launch.json", "CLAUDE.md", "docs/HISTORY.md", "docs/NOTES-2026.md", "src/x/CLAUDE.md"]);

    const tree = snapshotTree(source, dir);
    const kept = treeEntries(tree, dir);
    assert.deepEqual(kept.map((e) => e.path).sort(), ["LICENSE", "LocaForge.sh", "docs/GUIDE.md", "src/a.mjs"]);
    assert.equal(kept.find((e) => e.path === "LocaForge.sh").mode, "100755", "the launcher stays executable");
    const clean = checkSnapshot(tree, { cwd: dir, emails: ["someone@example.org"], homeName: "tester", privatePaths });
    assert.deepEqual(clean.problems, []);
    assert.match(clean.notes.join(" "), /1 lines in 1 code files mention a private doc/);

    // now everything that must stop it
    put("LICENSE", "MIT License\n");
    put("docs/GUIDE.md", "What's new: [history](HISTORY.md).\n\nWhy: [decisions](../.agent/context/decisions.md).\n");
    put("src/b.mjs", "// mail Someone@Example.org\n");
    put("src/c.mjs", "const p = \"C:\\\\Users\\\\tester\\\\Desktop\";\n");
    git(dir, ["add", "-A"]);
    // another machine's home folder, then the author's kept name: GitHub builds the release, not the author's PC
    put(".agent/private-names.txt", "# names\r\ntester\r\n\r\n");
    assert.deepEqual(privateNames(dir), [...new Set([path.basename(os.homedir()), "tester"])]);
    const bad = checkSnapshot(snapshotTree(git(dir, ["write-tree"]).trim(), dir), { cwd: dir, emails: ["someone@example.org"], homeName: ["runneradmin", "tester"], privatePaths });
    const all = bad.problems.join("\n");
    assert.equal(bad.problems.length, 4, all);
    assert.match(all, /LICENSE is not the GNU GPL v3/);
    assert.match(all, /e-mail s…@example\.org: src\/b\.mjs/);
    assert.match(all, /user folder \(tester\): src\/c\.mjs/);
    assert.match(all, /docs point at private files: docs\/GUIDE\.md:1, docs\/GUIDE\.md:3/);
    assert.doesNotMatch(all, /someone@/i, "the address itself is never printed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("publish-source: the public snapshot of this checkout passes its own checks", { skip: !isCheckout && "not a git checkout" }, () => {
  // the tracked files as they are now (a stash commit that no ref holds: nothing in the checkout changes), else HEAD
  // git exits 1 without a word when a file has only a new time, not new content (every CI run, DEF-275): HEAD then too
  const stash = spawnSync("git", ["stash", "create"], { cwd: REPO, encoding: "utf8" });
  assert.ok(stash.status === 0 || !stash.stderr.trim(), stash.stderr);
  const source = stash.stdout.trim() || "HEAD";
  const tree = snapshotTree(source, REPO);
  assert.deepEqual(treeEntries(tree, REPO).filter((e) => isPrivate(e.path)).map((e) => e.path), []);
  const privatePaths = treeEntries(source, REPO).filter((e) => isPrivate(e.path)).map((e) => e.path);
  const { problems } = checkSnapshot(tree, { cwd: REPO, emails: privateEmails(REPO), homeName: privateNames(REPO), privatePaths });
  assert.deepEqual(problems, []);
});
