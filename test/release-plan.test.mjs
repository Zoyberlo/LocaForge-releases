// The release workflow's rules: a trial never publishes, only a raised version with its «Що нового» does, and the publishing
// token never meets anyone else's code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { releasePlan, notReady, notesPath } from "../scripts/release-plan.mjs";
import { ROOT } from "../src/root.mjs";

const NOTES = "Що нового: програма вміє робити окрему «Українську» в меню гри.";
const push = (o) => releasePlan({ event: "push", now: "0.9.3", before: "0.9.2", notes: NOTES, listed: "0.9.3", ...o });

test("a raised version with its notes is published", () => {
  assert.deepEqual([push().go, push().publish, push().version], [true, true, "0.9.3"]);
  assert.equal(push({ now: "0.10.0", before: "0.9.9", listed: "0.10.0" }).publish, true, "numbers, not text");
});

test("a push that doesn't raise the version releases nothing", () => {
  for (const o of [{ now: "0.9.2" }, { before: null }]) assert.deepEqual([push(o).go, push(o).publish], [false, false]);
});

test("a stray bump is an error before anything is built", () => {
  assert.throws(() => push({ notes: "" }), /no docs\/releases\/0\.9\.3\.md/);
  assert.throws(() => push({ notes: "  \n" }), /no docs\/releases/);
  assert.throws(() => push({ listed: "0.9.0" }), /verified-games\.json says the release is 0\.9\.0/);
  assert.throws(() => push({ now: "0.9.1" }), /went down/);
  assert.throws(() => push({ now: "0.9.3-beta.1", listed: "0.9.3-beta.1" }), /not a version/);
  assert.equal(notReady({ version: "1.0.0", notes: NOTES, listed: "1.0.0" }), null);
  assert.equal(notesPath("1.0.0"), "docs/releases/1.0.0.md");
});

test("a run by hand is a trial, whatever the version, unless it names the version to publish again", () => {
  const trial = (o) => releasePlan({ event: "workflow_dispatch", now: "0.9.2", before: "0.9.1", notes: NOTES, listed: "0.9.2", ...o });
  assert.deepEqual(trial(), { go: true, publish: false, version: "0.9.3", why: "a trial: nothing is published" });
  assert.deepEqual([trial({ wanted: "1.0.0" }).version, trial({ wanted: "1.0.0" }).publish], ["1.0.0", false]);
  assert.throws(() => trial({ wanted: "1.0; rm" }), /not a version/);
  // a release whose checks failed: only by naming the very version, and with everything a release needs
  assert.deepEqual([trial({ again: "0.9.2" }).publish, trial({ again: "0.9.2" }).version], [true, "0.9.2"]);
  assert.throws(() => trial({ again: "0.9.3" }), /package\.json says 0\.9\.2, not 0\.9\.3/);
  assert.throws(() => trial({ again: "0.9.2", notes: "" }), /no docs\/releases/);
});

const yml = path.join(ROOT, ".github", "workflows", "release.yml");
test("the workflow: publishing only in the last job, only for a raised version; its token where no outside code runs", { skip: !fs.existsSync(yml) && "the public copy has none" }, () => {
  const code = fs.readFileSync(yml, "utf8").split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
  const [head, ...rest] = code.split(/^ {2}(?=(?:plan|build|publish):$)/m);
  const jobs = Object.fromEntries(rest.map((j) => [j.slice(0, j.indexOf(":")), j]));
  assert.deepEqual(Object.keys(jobs), ["plan", "build", "publish"]);
  assert.match(head, /permissions:\n {2}contents: read/);
  assert.doesNotMatch(code, /:\s*write\b/, "the repository's own token writes nowhere");
  assert.match(jobs.publish, /needs: \[plan, build\]\n {4}if: needs\.plan\.outputs\.publish == 'true'/);
  assert.doesNotMatch(jobs.plan + jobs.build, /--publish\b|gh release create/, "the checks publish nothing");
  assert.doesNotMatch(jobs.build, /secrets\./, "the build runs npm's and cargo's code: no secret there");
  assert.doesNotMatch(jobs.plan + jobs.publish, /npm |cargo|build\.ps1|npm test|dotnet/, "nothing from outside runs beside the token");
  for (const m of code.matchAll(/node (scripts\/[\w-]+\.mjs)/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1]);
});
