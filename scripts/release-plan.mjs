// Is this push a release? The rules of the release workflow's first job (.github/workflows/release.yml):
//   - a run by hand is a trial: it builds and checks, and doesn't publish — unless its field `again` names exactly the version of
//     package.json: a release whose checks failed and were fixed by a later push (that push raises nothing);
//   - a push to main publishes when it RAISES the version in package.json;
//   - a raised version needs docs/releases/<version>.md («Що нового», Ukrainian — what people read in the app and on GitHub)
//     and docs/verified-games.json naming it as the release: scripts/bump.mjs does both. Otherwise the run is red before
//     anything is built: a stray bump releases nothing.
//
//   node scripts/release-plan.mjs   (EVENT, BEFORE = the commit before the push, WANTED = the version of a trial, AGAIN)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import { compareVersions } from "../src/server/update.mjs";

export const notesPath = (version) => `docs/releases/${version}.md`;
const PLAIN = /^\d+\.\d+\.\d+$/;

/** What is wrong with a version's notes and page data, or null. */
export function notReady({ version, notes, listed }) {
  if (!PLAIN.test(version)) return `not a version: ${version}`;
  if (!notes || notes.trim().length < 40) return `no ${notesPath(version)} («Що нового»): nothing is released without it`;
  if (listed !== version) return `docs/verified-games.json says the release is ${listed}, not ${version}: raise the version with node scripts/bump.mjs`;
  return null;
}

/** → { go, publish, version, why } ; throws when a raised version isn't ready. `before` = null: the commit before is unknown. */
export function releasePlan({ event, now, before, notes, listed, wanted = "", again = "" }) {
  if (event === "workflow_dispatch" && again) {
    if (again !== now) throw new Error(`package.json says ${now}, not ${again}: nothing to publish again`);
    const problem = notReady({ version: now, notes, listed });
    if (problem) throw new Error(problem);
    return { go: true, publish: true, version: now, why: `${now} once more, by hand` };
  }
  if (event === "workflow_dispatch") {
    const [a, b, c] = now.split(".").map(Number);
    const version = wanted || `${a}.${b}.${c + 1}`;
    if (!PLAIN.test(version)) throw new Error(`not a version: ${version}`);
    return { go: true, publish: false, version, why: "a trial: nothing is published" };
  }
  if (!before) return { go: false, publish: false, version: now, why: "the version before this push is unknown: not a release" };
  const d = compareVersions(now, before);
  if (d === 0) return { go: false, publish: false, version: now, why: `the version is still ${now}` };
  if (d < 0) throw new Error(`the version went down: ${before} → ${now}`);
  const problem = notReady({ version: now, notes, listed });
  if (problem) throw new Error(problem);
  return { go: true, publish: true, version: now, why: `the version was raised: ${before} → ${now}` };
}

const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), "utf8"); } catch { return ""; } };
function versionAt(commit) {
  if (!/^[0-9a-f]{40}$/.test(commit || "") || /^0+$/.test(commit)) return null;   // a new branch has no "before"
  try { return JSON.parse(execFileSync("git", ["show", `${commit}:package.json`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).version; } catch { return null; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const now = JSON.parse(read("package.json")).version;
    const plan = releasePlan({ event: process.env.EVENT, now, before: versionAt(process.env.BEFORE), notes: read(notesPath(now)),
      listed: JSON.parse(read("docs/verified-games.json")).release, wanted: (process.env.WANTED || "").trim(), again: (process.env.AGAIN || "").trim() });
    console.log(`${plan.why}${plan.go ? ` — version ${plan.version}` : ""}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `go=${plan.go}\npublish=${plan.publish}\nversion=${plan.version}\n`);
  } catch (e) { console.error(`release-plan: ${e.message}`); process.exit(1); }
}
