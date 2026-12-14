// The second review of the uncommitted fixes (the GUI, 2026-12-05): four editor slips the fixes of inventory 7 brought.
// Editor.svelte doesn't run in Node: its source is held to the fix, and #2's merge is replayed through the real
// mergeReview (as the editor calls it).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeReview } from "../src/translate/reviewmerge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ed = fs.readFileSync(path.join(ROOT, "gui", "src", "Editor.svelte"), "utf8").replace(/\r\n/g, "\n");   // a CRLF checkout reads as LF (DEF-246)
const body = (sig) => { const i = ed.indexOf(sig); assert.ok(i > -1, sig); return ed.slice(i, ed.indexOf("\n  }\n", i)); };

test("#1 Apply on an AI flag is an edit, not an Ignore: the line is not marked resolved (a later run's flag shows)", () => {
  const apply = body("function applyFix(entry)");
  assert.match(apply, /saveTarget\(entry, r\.fix/);
  assert.doesNotMatch(apply, /resolveReview\(/, "Apply doesn't resolve the line");
  assert.match(body("function dropVerdicts(f, keys)"), /rk\.delete\(k\)/, "the edit takes the line out of resolved");
  // why it matters: a resolved key hides every later flag on that line
  const run2 = mergeReview({ reviewed: ["j"], issues: [], resolved: ["k"] }, { reviewed: ["k"], issues: [{ key: "k", issue: "lost {0}" }] });
  assert.deepEqual(run2.issues, [], "resolved → the new flag would be hidden");
  const fixed = mergeReview({ reviewed: ["j"], issues: [], resolved: [] }, { reviewed: ["k"], issues: [{ key: "k", issue: "lost {0}" }] });
  assert.deepEqual(fixed.issues.map((x) => x.key), ["k"]);
});

test("#2 a line whose text changed since the run began gets no verdict from the editor's merge either (Reset group, a teammate)", () => {
  const partial = body("function applyReviewPartial(p)");
  assert.match(partial, /groupTargets\(runTargets\.file\)/);
  assert.match(partial, /drop: \[\.\.\.runDrop, \.\.\.moved\]/);
  assert.match(body("async function startReview()"), /runTargets = \{ file: g\.file, map: groupTargets\(g\.file\) \}/);
  assert.match(body("async function reattachReview()"), /runTargets = \{ file: f, map: groupTargets\(f\) \}/);
  // the replay: lines a, b, c were reset (emptied) during the run; the editor's merge over runBase drops them
  const runBase = { reviewed: ["a", "b"], issues: [{ key: "a", issue: "old" }] };
  const atStart = new Map([["a", "Грати"], ["b", "Меню"], ["c", "Вийти"]]), now = new Map([["a", ""], ["b", ""], ["c", ""]]);
  const moved = [...atStart].filter(([k, v]) => now.get(k) !== v).map(([k]) => k);
  const m = mergeReview({ ...runBase, resolved: [] }, { reviewed: ["a", "b", "c"], issues: [{ key: "c", issue: "x" }] }, { drop: moved });
  assert.deepEqual([m.reviewed, m.issues], [[], []], "no verdict on the emptied lines");
});

test("#3 Ctrl+M fills a line whose field was cleared; only a change while the engine worked makes the answer a suggestion", () => {
  const tr = body("async function translateRow(entry)");
  assert.match(tr, /const savedAt = entry\.target \?\? "", typedAt = typed\(\);[\s\S]*await machineText\(entry\)/, "taken before the engine is asked");
  assert.match(tr, /if \(\(now\.target \?\? ""\) !== savedAt \|\| typed\(\) !== typedAt\)/, "the line as the project holds it now (below)");
});

test("#4 a line's failed save belongs to its language: a save of the line in another language leaves it", () => {
  const save = body("async function saveTarget(entry, value");
  assert.match(save, /if \(unsaved\[id\]\?\.locale === body\.locale\) \{ const n = \{ \.\.\.unsaved \}; delete n\[id\]/);
  assert.doesNotMatch(save, /if \(id in unsaved\)/);
  for (const sig of ["function fieldChanged(v, e, id)", "async function retryUnsaved()", "async function flushRepeats(e)"]) {
    assert.doesNotMatch(body(sig), /\bid in unsaved\b/, `${sig}: by the language, not the line alone`);
  }
});

test("a failed stage tick undoes only its own stage, and only while no later tick of it was made", () => {
  const sp = body("async function setProof(entry, round, value)");
  assert.match(sp, /proofSeq\.set\(pid, seq\)/);
  assert.match(sp, /if \(!ok && proofSeq\.get\(pid\) === seq\) \{ entry\.proof\[round\] = was;/);
  assert.doesNotMatch(sp, /entry\.proof = before/, "not the whole array put back");
});

// The same review's Unconfirmed #3–#5, confirmed with a replay of the real functions (old vs new) and fixed.
test("a stage ticked while a teammate's change of the focused line waited keeps its tick at the blur", () => {
  assert.match(body("function deferLine(id, fields"), /proofAt: had \? had\.proofAt : \[\.\.\.\(lineIx\.byId\.get\(id\)\?\.e\.proof \|\| \[\]\)\]/);
  const blur = body("function onFieldBlur(e, id)");
  assert.match(blur, /!!cur\[r\] !== !!at\[r\]/, "a stage changed here since the change waited");
  assert.match(blur, /f\.proof = mine\.map\(\(m, r\) => \(m \? !!cur\[r\] : !!f\.proof\[r\]\)\)/, "that stage keeps this editor's tick");
  assert.doesNotMatch(blur, /Object\.assign\(hit\.e, d\.fields\)/, "not the teammate's snapshot as it came");
});

test("a failed save puts back the line as the server holds it, a teammate's change applied meanwhile included", () => {
  assert.match(body("function rebase(id, fields)"), /if \(b\) for \(const k of Object\.keys\(b\)\) if \(k in fields\) b\[k\] = fields\[k\]/);
  assert.match(body("function patchTeamLines(lines)"), /Object\.assign\(e, fields\); rebase\(id, fields\)/);
  assert.match(body("function applyRunLines(lines)"), /const fields = \{ target: l\.value, mt: l\.mt, blank: !!l\.blank \};[\s\S]*Object\.assign\(hit\.e, fields\); rebase\(id, fields\)/);
  assert.match(body("function deferLine(id, fields"), /rebase\(id, fields\)/, "a save on its way while the change waits");
  assert.match(body("function onFieldBlur(e, id)"), /rebase\(id, f\);\s/, "the change event's save at the blur");
});

test("the blur's \"typed\" = a save of the line since the change waited, not the field differing from its text at the focus", () => {
  assert.match(body("function deferLine(id, fields"), /seq: had \? had\.seq : \(saveSeq\.get\(id\) \|\| 0\) - \(baseOf\.has\(id\) \? 1 : 0\)/);
  const blur = body("function onFieldBlur(e, id)");
  assert.match(blur, /const typed = \(saveSeq\.get\(id\) \|\| 0\) !== d\.seq;/);
  assert.doesNotMatch(ed, /focusVal/, "a repeat filled into the field or a retry is no typing");
});

test("Ctrl+M's answer is saved into the line as the project holds it now; a line gone says so", () => {
  const tr = body("async function translateRow(entry)");
  assert.match(tr, /await machineText\(entry\)[\s\S]*const now = lineIndex\(project\?\.files\)\.byId\.get\(id\)\?\.e;/, "looked up again after the engine");
  assert.match(tr, /if \(!now\) \{ toast\(\$t\("ed\.saveFailed"\) \+ ": " \+ \$t\("ed\.saveGone"\), "warning", 6000\); return; \}/);
  assert.match(tr, /await saveTarget\(now, text, \{ mt: true, origin: mtOrigin\(\) \}\)/);
  assert.doesNotMatch(tr, /saveTarget\(entry, text/, "not the entry of a project reloaded since");
});

test("\"not for translation\" after its confirm: the line as the project holds it now, marked only once it was cleared (DEF-123)", () => {
  const sk = body("async function setSkip(entry, value)");
  assert.match(sk, /await confirmDialog\(\$t\("ed\.skipConfirm"\)\)[\s\S]*entry = lineIndex\(project\?\.files\)\.byId\.get\(id\)\?\.e;/, "looked up again after the dialog");
  assert.match(sk, /if \(hasTr\(entry\) && !\(await saveTarget\(entry, ""\)\)\) return;/, "a failed clear stops it (a text or a line left blank on purpose)");
  assert.ok(sk.indexOf("saveTarget(entry") < sk.indexOf('post("/api/skip"'), "cleared before it is marked");
  const save = body("async function saveTarget(entry, value");
  assert.match(save, /if \(fl == null\) return false;/);
  assert.match(save, /unsaved = \{ \.\.\.unsaved, \[id\]: [^\n]*\n\s*project = project;\n\s*return false;/);
  assert.match(save, /retryUnsaved\(\);\n\s*return true;$/);
});
