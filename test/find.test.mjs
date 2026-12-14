// The editor's search as Ctrl+F (gui/src/lib/find.js, 2026-12-13 — the author picked variants B + C): the query with
// its options, the matches in the list's order, the next / previous one, the source cut around them, the side list and
// the marks beside the scrollbar. Silksong's prologue verse is the example the author sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findRegex, rangesIn, lineHasMatch, findMatches, nearestMatch, stepMatch, hitParts, snippet, matchesByGroup, tickMarks }
  from "../gui/src/lib/find.js";

const row = (file, key, e, i) => ({ f: { file }, e: { key, ...e }, i, id: `${file}\0${key}` });
const ROWS = [
  row("General", "PROLOGUE_EXCERPT_02", { source: "Burning the eyes of those that see", target: "Палить очі тим, хто бачать" }, 0),
  row("General", "PROLOGUE_EXCERPT_03", { source: "Rare are those who see it", target: "Рідко ті, що бачать" }, 1),
  row("General", "PROLOGUE_EXCERPT_05", { source: "Few will ever see", target: "Мало хто побачать" }, 2),
  row("Journal", "J_42", { source: "The see-er", target: "Він рідко бачать", note: "see the act 2 note" }, 0),
];

test("findRegex: plain text is literal, any case; the options; a bad expression is an error, not a throw", () => {
  assert.equal(findRegex("").re, null);
  assert.equal(findRegex("   ").re, null);
  const plain = findRegex("a.b").re;
  assert.ok(plain.test("xA.Bx"));
  assert.ok(!findRegex("a.b").re.test("axb"));
  assert.ok(!findRegex("Бачать", { caseSensitive: true }).re.test("бачать"));
  const word = findRegex("бачать", { word: true }).re;
  assert.equal(rangesIn("хто бачать, побачать", word).length, 1, "whole word: Cyrillic letters around it count (\\b is ASCII-only)");
  assert.deepEqual(rangesIn("a1 b22", findRegex("\\d+", { regex: true }).re), [{ s: 1, e: 2 }, { s: 4, e: 6 }]);
  const bad = findRegex("(", { regex: true });
  assert.equal(bad.re, null);
  assert.ok(bad.error);
  assert.deepEqual(rangesIn("aaa", findRegex("x*", { regex: true }).re), [], "an empty match is no match");
});

test("findMatches: every match in the list's order, by the scope's fields; lineHasMatch agrees", () => {
  const re = findRegex("бачать").re;
  const all = findMatches(ROWS, re, "all");
  assert.deepEqual(all.map((m) => [m.ri, m.field]), [[0, "target"], [1, "target"], [2, "target"], [3, "target"]]);
  assert.equal(findMatches(ROWS, findRegex("бачать", { word: true }).re, "target").length, 3);
  const see = findRegex("see").re;
  assert.deepEqual(findMatches(ROWS, see, "source").map((m) => m.ri), [0, 1, 2, 3]);
  assert.deepEqual(findMatches(ROWS, see, "key").map((m) => [m.ri, m.field]), [[3, "note"]], "key and context ⊇ the note");
  assert.equal(findMatches(ROWS, see, "all").length, 5);
  assert.ok(lineHasMatch(ROWS[3].e, see, "key"));
  assert.ok(!lineHasMatch(ROWS[0].e, see, "key"));
  assert.ok(lineHasMatch(ROWS[0].e, null), "no query: every line");
  assert.deepEqual(findMatches(ROWS, null), []);
});

test("nearestMatch / stepMatch: from the selected line on, wrapping like a browser's find", () => {
  const ms = findMatches(ROWS, findRegex("see").re, "all");      // rows 0 1 2 3 3
  assert.equal(nearestMatch(ms, 2), 2);
  assert.equal(nearestMatch(ms, 9), 0, "past the last: the first");
  assert.equal(nearestMatch([], 0), -1);
  assert.equal(stepMatch(5, 4, 1), 0);
  assert.equal(stepMatch(5, 0, -1), 4);
  assert.equal(stepMatch(5, -1, 1), 0);
  assert.equal(stepMatch(5, -1, -1), 4);
  assert.equal(stepMatch(0, 0, 1), -1);
});

test("hitParts: a source piece between markup chips cut around the matches, the current one marked", () => {
  const text = "Rare are those who see it";
  const ranges = rangesIn(text, findRegex("are").re);              // "Rare" and "are"
  assert.deepEqual(hitParts(text, ranges, 5), [
    { t: "R", hit: false, cur: false }, { t: "are", hit: true, cur: false }, { t: " ", hit: false, cur: false },
    { t: "are", hit: true, cur: true }, { t: " those who see it", hit: false, cur: false }]);
  // a piece that starts at 10 in the field (after a chip) sees only its own part of a match
  assert.deepEqual(hitParts("ose who", [{ s: 8, e: 12 }], -1, 10), [{ t: "os", hit: true, cur: false }, { t: "e who", hit: false, cur: false }]);
  assert.deepEqual(hitParts("", []), [{ t: "", hit: false, cur: false }]);
});

test("snippet: the match in its words, cut at a space, line breaks as spaces", () => {
  const t = "One two three four five six seven eight nine ten\neleven twelve thirteen fourteen fifteen";
  const s = t.indexOf("eleven");
  const sn = snippet(t, s, s + 6, 12, 10);
  assert.equal(sn.hit, "eleven");
  assert.ok(sn.cutL && sn.cutR);
  assert.ok(!sn.pre.startsWith("e ") && sn.pre.endsWith("ten "), sn.pre);
  assert.equal(sn.post, " twelve");
  assert.deepEqual(snippet("see", 0, 3), { pre: "", hit: "see", post: "", cutL: false, cutR: false });
});

test("matchesByGroup: groups in the list's order, each line once with its count; tickMarks: one mark a bucket", () => {
  const ms = findMatches(ROWS, findRegex("see").re, "all");
  const g = matchesByGroup(ms, ROWS);
  assert.deepEqual(g.map((x) => [x.file, x.n, x.lines.length]), [["General", 3, 3], ["Journal", 2, 1]]);
  assert.deepEqual(g[1].lines[0], { id: "Journal\0J_42", ri: 3, at: 3, first: ms[3], n: 2 });
  const marks = tickMarks(ms, 4, 4);
  assert.deepEqual(marks.map((m) => m.at), [0, 1, 2, 3], "the line's two matches share its mark");
  assert.ok(marks[3].cur, "the current match lights its line's mark");
  assert.equal(tickMarks(ms, 4, -1, 2).length, 2, "two buckets: two marks");
  assert.deepEqual(tickMarks([], 4), []);
});
