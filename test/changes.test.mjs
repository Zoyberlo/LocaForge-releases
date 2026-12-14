// A game's history of changes (docs/PLAN-GAME-PAGE-2026-12.md step 5): the line journal summed per day and origin,
// the events log, and what changed since the last package.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendEvent, readEvents, changes, sincePackage, originGroup, dayOf, EVENTS_FILE } from "../src/translate/changes.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-changes-"));
const noon = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();   // local time: a day is the server's date
const journal = (dir, recs) => fs.writeFileSync(path.join(dir, "history-uk.jsonl"), recs.map((r) => JSON.stringify(r)).join("\n") + "\n");

test("origins are grouped: machine engines together, memory with repeats, each agent apart", () => {
  assert.equal(originGroup("mt:google"), "mt");
  assert.equal(originGroup("mt"), "mt");
  assert.equal(originGroup("repeat"), "tm");
  assert.equal(originGroup("team:0123abcd"), "team");
  assert.equal(originGroup("agent:claude"), "agent:claude");
  assert.equal(originGroup("ai"), "ai");
  assert.equal(originGroup("something-else"), "own");
  assert.equal(originGroup(undefined), "own");
});

test("the journal is summed per day and origin as DISTINCT lines, newest day first; events join their day", () => {
  const dir = tmp();
  journal(dir, [
    { t: noon(2026, 12, 11, 9), f: "A", k: "1", v: "x", o: "mt:google" },
    { t: noon(2026, 12, 11, 10), f: "A", k: "2", v: "y", o: "mt:gemini" },
    { t: noon(2026, 12, 11, 11), f: "A", k: "1", v: "x2", o: "mt:google" },   // the same line again: counted once
    { t: noon(2026, 12, 12, 9), f: "A", k: "1", v: "z", o: "agent:claude" },
    { t: noon(2026, 12, 12, 10), f: "B", k: "1", v: "w", o: "own" },
  ]);
  appendEvent(dir, { k: "extract", t: noon(2026, 12, 11, 8), diff: { added: 3, changed: 1, removed: 0 } });
  appendEvent(dir, { k: "install", t: noon(2026, 12, 12, 15), locale: "uk", separateLocale: true });
  appendEvent(dir, { k: "install", t: noon(2026, 12, 12, 16), locale: "de" });       // another language: not this history
  const h = changes(dir, "uk");
  assert.equal(h.total, 2);
  assert.deepEqual(h.days.map((d) => d.day), [dayOf(noon(2026, 12, 12)), dayOf(noon(2026, 12, 11))]);
  assert.deepEqual(h.days[1].lines, { mt: 2 });
  assert.deepEqual(h.days[0].lines, { "agent:claude": 1, own: 1 });
  assert.deepEqual(h.days[0].events.map((e) => e.k), ["install"]);
  assert.equal(h.days[1].events[0].diff.added, 3);
  assert.equal(changes(dir, "uk", { days: 1 }).days.length, 1);
});

test("an event of an unknown kind is refused; a torn last line is skipped and the next starts on its own line", () => {
  const dir = tmp();
  assert.equal(appendEvent(dir, { k: "bogus" }), false);
  assert.equal(appendEvent(null, { k: "reset" }), false);
  fs.writeFileSync(path.join(dir, EVENTS_FILE), '{"t":1,"k":"reset"}\n{"t":2,"k":"rem');   // a crash cut it
  assert.equal(appendEvent(dir, { k: "remove", t: 3 }), true);
  assert.deepEqual(readEvents(dir).map((e) => e.t), [1, 3]);
  assert.deepEqual(changes(path.join(dir, "none"), "uk"), { days: [], total: 0 });          // no files: nothing, no throw
});

test("since the last package: the lines changed after it, per group, and the text found again", () => {
  const dir = tmp();
  journal(dir, [
    { t: noon(2026, 12, 10), f: "A", k: "1", v: "a", o: "mt:google" },
    { t: noon(2026, 12, 12, 9), f: "A", k: "1", v: "b", o: "own" },
    { t: noon(2026, 12, 12, 10), f: "A", k: "2", v: "c", o: "agent:claude" },
    { t: noon(2026, 12, 12, 11), f: "A", k: "2", v: "d", o: "own" },
  ]);
  appendEvent(dir, { k: "package", t: noon(2026, 12, 11), locale: "uk", version: "1.0" });
  appendEvent(dir, { k: "extract", t: noon(2026, 12, 10), diff: { added: 9 } });            // before the package: not counted
  appendEvent(dir, { k: "extract", t: noon(2026, 12, 12, 8), diff: { added: 2, changed: 5, removed: 1 } });
  const s = sincePackage(dir, "uk");
  assert.deepEqual(s.package, { t: noon(2026, 12, 11), version: "1.0" });
  assert.equal(s.lines, 2);
  assert.deepEqual(s.byGroup, { own: 2, "agent:claude": 1 });
  assert.deepEqual(s.text, { extracts: 1, added: 2, changed: 5, removed: 1 });
  const none = sincePackage(tmp(), "uk");
  assert.equal(none.package, null);
  assert.equal(none.lines, 0);
});
