// Roadmap B9 — team work through a shared folder: each member appends their changes to their own log, reads the others'
// and applies what is newer (the last change wins per line and field). Two members are two projects here (two appids
// on one machine — `checkGame: false`), sharing one folder.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import * as store from "../src/translate/store.mjs";
import { ROOT } from "../src/root.mjs";
import { lineHistory } from "../src/translate/history.mjs";
import * as team from "../src/team/team.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const A = `_test_b9a_${process.pid}`, B = `_test_b9b_${process.pid}`, C = `_test_b9c_${process.pid}`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lf-team-"));
const source = { source: "en", files: [{ file: "ui", entries: [{ key: "start", source: "Start" }, { key: "quit", source: "Quit" }, { key: "back", source: "Back" }] },
  { file: "dlg", entries: [{ key: "hi", source: "Hi there" }, { key: "bye", source: "Bye" }] }] };
for (const app of [A, B, C]) store.setSource(app, "Team test", source);
after(() => {
  for (const app of [A, B, C]) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  fs.rmSync(folder, { recursive: true, force: true });
});
const view = (app) => Object.fromEntries(store.buildView(app, "uk").files.flatMap((f) => f.entries.map((e) => [`${f.file}.${e.key}`, e])));
const logOf = (app) => fs.readFileSync(path.join(folder, "log", `${team.teamState(app).me.id}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("a team is started from a project as it is: the folder, the member, the log with the project's lines", () => {
  store.setEntry(A, "uk", "ui", "start", "Почати");
  store.setEntry(A, "uk", "ui", "quit", "Вийти", { mt: true });
  store.addProofRound(A, "uk", "Вичитка");
  store.setProof(A, "uk", "ui", "start", 0, true);
  store.commentLine(A, "uk", "ui", "quit", { add: { text: "Чи не «Вихід»?", kind: "question", author: "Ann" } });
  assert.throws(() => team.createTeam(A, folder, { name: "" }), /name/);
  const v = team.createTeam(A, folder, { name: "Ann", locale: "uk" });
  assert.equal(v.linked, true);
  assert.deepEqual(v.members.map((m) => [m.name, m.translated]), [["Ann", 2]]);
  assert.equal(team.readTeam(folder).appid, A);
  assert.throws(() => team.createTeam(A, folder, { name: "Ann" }), /taken/, "one team a folder");
  const ops = logOf(A);
  assert.deepEqual(ops.filter((o) => o.op === "v").map((o) => [o.k, o.v, !!o.mt]).sort(), [["quit", "Вийти", true], ["start", "Почати", false]]);
  assert.ok(ops.some((o) => o.op === "p" && o.k === "start" && o.r === 0 && o.x));
  assert.ok(ops.some((o) => o.op === "g" && o.names[0] === "Вичитка"));
  assert.ok(ops.some((o) => o.op === "c" && o.act === "add" && o.c.kind === "question"));
  // a change made now goes into the log as it happens
  store.setEntry(A, "uk", "ui", "back", "Назад");
  assert.deepEqual(logOf(A).at(-1), { ...logOf(A).at(-1), op: "v", f: "ui", k: "back", v: "Назад" });
});

test("joining: another game's team is refused; the team's work arrives, the joiner's own lines go to the team", () => {
  assert.throws(() => team.joinTeam(C, folder, { name: "Cy" }), (e) => e.message === "other-game" && e.game === "Team test");
  store.setEntry(B, "uk", "dlg", "hi", "Привіт");                     // B's own line, before joining
  const v = team.joinTeam(B, folder, { name: "Bo", checkGame: false });
  assert.deepEqual(v.members.map((m) => m.name), ["Bo", "Ann"], "me first");
  const b = view(B);
  assert.deepEqual([b["ui.start"].target, b["ui.quit"].target, b["ui.quit"].mt, b["ui.back"].target, b["dlg.hi"].target], ["Почати", "Вийти", true, "Назад", "Привіт"]);
  assert.deepEqual(b["ui.start"].proof, [true]);
  assert.deepEqual(store.buildView(B, "uk").stageNames, ["Вичитка"]);
  assert.equal(store.getComments(B, "uk")["ui\u0000quit"][0].kind, "question");
  assert.match(lineHistory(store.paths(B).dir, "uk", "ui", "start")[0].o, /^team:[0-9a-f]{8}$/, "whose it is");
  team.syncTeam(A);
  assert.equal(view(A)["dlg.hi"].target, "Привіт", "the joiner's line reached the team");
});

test("edits both ways; the same line changed by both: the later change wins everywhere", () => {
  store.setEntry(B, "uk", "dlg", "bye", "Бувай");
  const r = team.syncTeam(A);
  assert.equal(view(A)["dlg.bye"].target, "Бувай");
  assert.deepEqual(r.lines.find((l) => l.key === "bye"), { file: "dlg", key: "bye", target: "Бувай", mt: false, proof: [], skip: false, changed: false, by: team.teamState(B).me.id });
  store.setEntry(B, "uk", "ui", "start", "Розпочати");                // B first…
  store.setEntry(A, "uk", "ui", "start", "Старт");                    // …A later
  team.syncTeam(A); team.syncTeam(B);
  assert.deepEqual([view(A)["ui.start"].target, view(B)["ui.start"].target], ["Старт", "Старт"]);
  // the earlier wording stays in the line's history on both PCs — under the current one, for anyone to restore
  const versions = (app) => lineHistory(store.paths(app).dir, "uk", "ui", "start").map((v) => v.v);
  assert.deepEqual(versions(A), ["Старт", "Розпочати", "Почати"], "A never had B's wording: it came as an older version");
  assert.deepEqual(versions(B), ["Старт", "Розпочати", "Почати"]);
  assert.match(lineHistory(store.paths(A).dir, "uk", "ui", "start")[1].o, /^team:[0-9a-f]{8}$/);
  assert.deepEqual(view(B)["ui.start"].proof, [true], "a proofread line that changes keeps its tick…");
  assert.equal(view(B)["ui.start"].changed, true, "…and is flagged, as the editor's own save does");
  // an applied change is not sent back: B's log has no "Старт"
  assert.ok(!logOf(B).some((o) => o.v === "Старт"));
});

test("stage ticks, not for translation, stages, comments resolved and removed — and not brought back", () => {
  store.setProof(B, "uk", "dlg", "hi", 0, true);
  store.setSkip(B, "uk", "dlg", "bye", true);
  store.renameProofRound(B, "uk", 0, "Редактура");
  const qid = store.getComments(B, "uk")["ui\u0000quit"][0].id;
  store.commentLine(B, "uk", "ui", "quit", { resolve: qid });
  team.syncTeam(A);
  const a = view(A);
  assert.deepEqual([a["dlg.hi"].proof, a["dlg.bye"].skip, store.buildView(A, "uk").stageNames], [[true], true, ["Редактура"]]);
  assert.ok(store.getComments(A, "uk")["ui\u0000quit"][0].resolved);
  store.commentLine(A, "uk", "ui", "quit", { remove: qid });
  team.syncTeam(B);
  assert.equal(store.getComments(B, "uk")["ui\u0000quit"], undefined);
  const hist = () => lineHistory(store.paths(B).dir, "uk", "ui", "start").length, h0 = hist(), changed0 = view(B)["ui.start"].changed;
  const r = team.resyncTeam(B);                                        // every log read again from the start
  assert.equal(store.getComments(B, "uk")["ui\u0000quit"], undefined, "a removed comment stays removed");
  assert.equal(view(B)["ui.start"].target, "Старт", "and a re-read changes nothing");
  assert.deepEqual([hist(), view(B)["ui.start"].changed, r.lines.length], [h0, changed0, 0], "no version twice, no flag, no line changed");
});

test("assignments and the stages' owners; progress per member", () => {
  const bo = team.teamState(B).me.id, ann = team.teamState(A).me.id;
  team.assignLines(A, [{ file: "dlg", key: "hi" }, { file: "dlg", key: "bye" }, { file: "ui", key: "back" }], bo);
  team.setStageOwner(A, 0, bo);
  team.syncTeam(B);
  const v = team.teamView(B);
  assert.deepEqual(v.assign, { "dlg\u0000hi": bo, "dlg\u0000bye": bo, "ui\u0000back": bo });
  assert.deepEqual(v.stageOwners, { 0: bo });
  const me = v.members.find((m) => m.id === bo), other = v.members.find((m) => m.id === ann);
  assert.deepEqual([me.assigned, me.assignedDone], [3, 3], "hi, bye and back all have a translation");
  assert.ok(me.translated >= 2 && other.translated >= 3);
  assert.ok(me.ticked >= 1);
  team.assignLines(B, [{ file: "ui", key: "back" }], null);           // taken back by Bo
  team.syncTeam(A);
  assert.equal(team.teamView(A).assign["ui\u0000back"], undefined);
});

test("offline: a change waits and goes with the next sync; a half-written line of another log waits for its end", () => {
  const s = team.teamState(B), real = s.folder;
  s.folder = path.join(folder, "gone", "away");
  store.setEntry(B, "uk", "ui", "quit", "Вихід");
  assert.equal(team.teamState(B).pending.length, 1);
  assert.equal(team.teamView(B).error, "folder");
  s.folder = real;
  team.syncTeam(B);
  assert.equal(team.teamState(B).pending.length, 0);
  team.syncTeam(A);
  assert.equal(view(A)["ui.quit"].target, "Вихід");
  // a line still being written (no line end) is left for the next sync
  const log = path.join(folder, "log", `${s.me.id}.jsonl`);
  const op = JSON.stringify({ t: Date.now() + 5000, by: s.me.id, op: "v", f: "ui", k: "back", v: "Назад!" });
  fs.appendFileSync(log, op.slice(0, 20));
  team.syncTeam(A);
  assert.equal(view(A)["ui.back"].target, "Назад");
  fs.appendFileSync(log, op.slice(20) + "\n");
  team.syncTeam(A);
  assert.equal(view(A)["ui.back"].target, "Назад!");
});

test("the routes: the view, a sync, leaving", async () => {
  const { handleRequest } = await import("../src/server/routes.mjs");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body) => { const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    const v = await (await fetch(`${base}/api/team?appid=${A}`)).json();
    assert.deepEqual([v.linked, v.members.length, v.locale], [true, 2, "uk"]);
    store.setEntry(B, "uk", "dlg", "hi", "Вітаю");
    const s = await post("/api/team/sync", { appid: A, name: "Ann K." });
    assert.deepEqual(s.body.lines.map((l) => [l.key, l.target]), [["hi", "Вітаю"]]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "members", `${team.teamState(A).me.id}.json`), "utf8")).name, "Ann K.", "a new name goes into the member file");
    assert.equal((await post("/api/team/join", { appid: C, folder, name: "Cy" })).body.error, "other-game");
    assert.deepEqual((await post("/api/team/leave", { appid: B })).body, { linked: false });
    assert.equal((await (await fetch(`${base}/api/team?appid=${B}`)).json()).linked, false);
    assert.equal(view(B)["dlg.hi"].target, "Вітаю", "leaving keeps the project as it is");
    store.setEntry(B, "uk", "dlg", "hi", "Агов");                     // not in the team any more: not logged
    team.syncTeam(A);
    assert.equal(view(A)["dlg.hi"].target, "Вітаю");
  } finally { server.close(); }
});

// ── the tests below start their own teams (fresh projects, a fresh folder each) ──
const more = [], moreFolders = [];
after(() => {
  for (const app of more) { fs.rmSync(store.paths(app).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", app), { recursive: true, force: true }); }
  for (const f of moreFolders) fs.rmSync(f, { recursive: true, force: true });
});
function fresh(n, src = source) {
  const apps = Array.from({ length: n }, (_, i) => `_test_b9${"pqrst"[i]}${more.length}_${process.pid}`);
  for (const app of apps) { store.setSource(app, "Team test", src); more.push(app); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-team-"));
  moreFolders.push(dir);
  return [dir, ...apps];
}
const ticks = (app, f, k, n) => [...Array(n).keys()].map((i) => !!view(app)[`${f}.${k}`].proof[i]);
const logFile = (dir, app) => path.join(dir, "log", `${team.teamState(app).me.id}.jsonl`);

test("joining with other stages: the longest list stands, the creator's names first — no one's ticks are cut", () => {
  const [dir, P, Q, R] = fresh(3);
  // the creator: two named stages, a line ticked in both; the joiner: one stage of their own, another line ticked
  store.setEntry(P, "uk", "ui", "start", "Почати");
  store.addProofRound(P, "uk", "Редагування"); store.addProofRound(P, "uk", "Вичитка");
  store.setProof(P, "uk", "ui", "start", 0, true); store.setProof(P, "uk", "ui", "start", 1, true);
  store.setEntry(Q, "uk", "ui", "quit", "Вийти");
  store.addProofRound(Q, "uk", "Ред.");
  store.setProof(Q, "uk", "ui", "quit", 0, true);
  // the joiner's id is the larger one: a tie of the starting lists used to go to it, and both PCs lost the second stage
  team.createTeam(P, dir, { name: "Ann", locale: "uk", id: "00000001" });
  team.joinTeam(Q, dir, { name: "Bo", checkGame: false, id: "ffffffff" });
  team.syncTeam(P);
  for (const app of [P, Q]) {
    assert.deepEqual(store.buildView(app, "uk").stageNames, ["Редагування", "Вичитка"], app);
    assert.deepEqual([ticks(app, "ui", "start", 2), ticks(app, "ui", "quit", 2)], [[true, true], [true, false]], app);
  }
  // a later joiner with more stages (unnamed): the team gets the third stage, the names stay, the third stage's tick too
  store.setEntry(R, "uk", "ui", "back", "Назад");
  for (let i = 0; i < 3; i++) store.addProofRound(R, "uk");
  store.setProof(R, "uk", "ui", "back", 2, true);
  team.joinTeam(R, dir, { name: "Cy", checkGame: false, id: "80000000" });
  team.syncTeam(P); team.syncTeam(Q);
  for (const app of [P, Q, R]) {
    assert.deepEqual(store.buildView(app, "uk").stageNames, ["Редагування", "Вичитка", ""], app);
    assert.deepEqual([ticks(app, "ui", "start", 3), ticks(app, "ui", "back", 3)], [[true, true, false], [false, false, true]], app);
  }
  // a change of the stages made since stands over anyone's starting list
  store.removeProofRound(Q, "uk");
  team.syncTeam(P); team.syncTeam(R);
  for (const app of [P, Q, R]) assert.equal(store.buildView(app, "uk").proofRounds, 2, app);
});

test("a line my extraction lacks: the team's work on it waits and arrives with the re-extraction; «Read everything again» brings back what was lost", () => {
  const old = { source: "en", files: [{ file: "ui", entries: [{ key: "start", source: "Start" }] }] };
  const [dir, P, Q] = fresh(2);
  store.setSource(Q, "Team test", old);                                // the joiner's extraction is older: no "quit", no "back"
  team.createTeam(P, dir, { name: "Ann", locale: "uk" });
  team.joinTeam(Q, dir, { name: "Bo", checkGame: false });
  store.setEntry(P, "uk", "ui", "quit", "Вийти");
  store.setEntry(P, "uk", "ui", "back", "Назад");
  store.commentLine(P, "uk", "ui", "quit", { add: { text: "Кнопка в меню паузи", author: "Ann" } });
  team.syncTeam(Q);
  assert.deepEqual(store.getLocale(Q, "uk").entries.ui || {}, {}, "not in Q's extraction: nothing to show it on");
  assert.equal(team.teamState(Q).waiting.length, 3, "the two values and the comment wait");
  // what the old code did: the line's change counted as applied (its time in the clock), nothing waiting
  const s = team.teamState(Q), lost = s.waiting.find((w) => w.op.k === "back");
  s.clock[`v\u0000ui\u0000back`] = [lost.op.t, lost.op.by];
  s.waiting = s.waiting.filter((w) => w !== lost);
  store.setSource(Q, "Team test", source);                             // Q extracts the text again: the lines are there
  const r = team.syncTeam(Q);
  assert.equal(view(Q)["ui.quit"].target, "Вийти", "the waiting value arrives with the next sync");
  assert.equal(store.getComments(Q, "uk")["ui\u0000quit"]?.[0].text, "Кнопка в меню паузи");
  assert.ok(r.lines.some((l) => l.key === "quit"));
  assert.equal(view(Q)["ui.back"].target, "", "the one the old code lost isn't waiting…");
  team.resyncTeam(Q);
  assert.equal(view(Q)["ui.back"].target, "Назад", "…and «Read everything again» brings it back");
  assert.equal(team.teamState(Q).waiting.length, 0);
});

test("a tick whose log comes before its stage's log waits for the stage; a tick of a stage removed since doesn't come back", () => {
  const [dir, P, Q, R] = fresh(3);
  store.setEntry(P, "uk", "ui", "start", "Почати");
  store.addProofRound(P, "uk");
  team.createTeam(P, dir, { name: "Ann", locale: "uk" });
  team.joinTeam(Q, dir, { name: "Bo", checkGame: false });
  team.joinTeam(R, dir, { name: "Cy", checkGame: false });
  store.addProofRound(P, "uk", "Вичитка");                             // a second stage…
  team.syncTeam(Q);
  store.setProof(Q, "uk", "ui", "start", 1, true);                     // …ticked by Q
  const hidden = `${logFile(dir, P)}.away`;                            // R's cloud brings Q's log before P's
  fs.renameSync(logFile(dir, P), hidden);
  team.syncTeam(R);
  assert.deepEqual([store.buildView(R, "uk").proofRounds, ticks(R, "ui", "start", 2)], [1, [false, false]]);
  fs.renameSync(hidden, logFile(dir, P));
  team.syncTeam(R);
  assert.deepEqual([store.buildView(R, "uk").stageNames, ticks(R, "ui", "start", 2)], [["", "Вичитка"], [false, true]], "the stage came, and the tick with it");
  // the stage removed after the tick (P), and R reads P's removal before Q's tick: the tick was for a stage that is gone
  store.setProof(Q, "uk", "ui", "start", 1, false);
  store.setProof(Q, "uk", "ui", "start", 1, true);
  team.syncTeam(P);
  store.removeProofRound(P, "uk");
  fs.renameSync(logFile(dir, Q), `${logFile(dir, Q)}.away`);
  team.syncTeam(R);
  fs.renameSync(`${logFile(dir, Q)}.away`, logFile(dir, Q));
  team.syncTeam(R);
  assert.equal(team.teamState(R).waiting.length, 0, "not kept waiting");
  store.addProofRound(P, "uk", "Вичитка");                             // the stage again, a new one
  for (const app of [Q, R]) { team.syncTeam(app); assert.deepEqual(ticks(app, "ui", "start", 2), [false, false], app); }
});

test("a team linked before the starting stages were merged: its stages and their ticks come back on the next sync", () => {
  const [dir, P, Q] = fresh(2);
  store.setEntry(P, "uk", "ui", "start", "Почати");
  store.addProofRound(P, "uk"); store.addProofRound(P, "uk");
  store.setProof(P, "uk", "ui", "start", 1, true);
  store.addProofRound(Q, "uk");
  team.createTeam(P, dir, { name: "Ann", locale: "uk", id: "00000001" });
  team.joinTeam(Q, dir, { name: "Bo", checkGame: false, id: "ffffffff" });
  team.syncTeam(P);
  // the state the old code left — both PCs on Q's one stage, P's second-stage tick cut, the starting lists not kept —
  // copied under a name this process hasn't read (as LocaForge reads it after the update)
  const [P2, Q2] = [P, Q].map((app) => {
    const to = `${app}_old`;
    fs.cpSync(store.paths(app).dir, store.paths(to).dir, { recursive: true });
    more.push(to);
    const file = path.join(store.paths(to).dir, "team.json"), st = JSON.parse(fs.readFileSync(file, "utf8"));
    delete st.first;
    st.clock.g = [1, "ffffffff"];
    fs.writeFileSync(file, JSON.stringify(st));
    const locFile = path.join(store.paths(to).dir, "locales", "uk.json"), loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
    loc.meta.proofRounds = 1; loc.meta.stageNames = [""];
    for (const f in loc.proof || {}) for (const k in loc.proof[f]) loc.proof[f][k] = loc.proof[f][k].slice(0, 1);
    fs.writeFileSync(locFile, JSON.stringify(loc));
    team.leaveTeam(app);
    return to;
  });
  team.syncTeam(P2); team.syncTeam(Q2);
  for (const app of [P2, Q2]) assert.deepEqual([store.buildView(app, "uk").proofRounds, ticks(app, "ui", "start", 2)], [2, [false, true]], app);
  assert.equal(team.teamState(P2).legacy, undefined, "read once");
  for (const app of [P2, Q2]) team.leaveTeam(app);
});

// ---- inventory 11 (DEF-142, DEF-148) ----
function trio(tag, n = 2) {
  const apps = Array.from({ length: n }, (_, i) => `_test_i11${tag}${i}_${process.pid}`), dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-team-i11-"));
  for (const a of apps) store.setSource(a, "Team test", source);
  const cleanup = () => { for (const a of apps) { fs.rmSync(store.paths(a).dir, { recursive: true, force: true }); fs.rmSync(path.join(ROOT, "projects", "_backups", a), { recursive: true, force: true }); } fs.rmSync(dir, { recursive: true, force: true }); };
  team.createTeam(apps[0], dir, { name: "P0" });
  for (let i = 1; i < n; i++) team.joinTeam(apps[i], dir, { name: `P${i}`, checkGame: false });
  return { apps, dir, cleanup };
}

test("DEF-142: a failed locale write leaves the read offsets and the clock where they were, so the next sync applies the teammate's changes", () => {
  const { apps: [P, Q], cleanup } = trio("a");
  const real = fs.renameSync;
  try {
    store.setEntry(P, "uk", "ui", "start", "Почати");
    store.setEntry(P, "uk", "ui", "quit", "Вийти");
    let n = 0;
    fs.renameSync = (a, b) => { if (String(b).includes("uk.json") && n++ === 0) { const e = new Error("EBUSY"); e.code = "EBUSY"; throw e; } return real(a, b); };
    assert.throws(() => team.syncTeam(Q), /EBUSY/);
    fs.renameSync = real;
    team.syncTeam(Q);
    assert.equal(view(Q)["ui.start"].target, "Почати");
    assert.equal(view(Q)["ui.quit"].target, "Вийти");
  } finally { fs.renameSync = real; cleanup(); }
});

test("DEF-148: a comment's resolve that arrives before its comment waits, and the comment ends up resolved", () => {
  const { apps: [P, Q, R], dir, cleanup } = trio("b", 3);
  try {
    store.setEntry(P, "uk", "ui", "start", "Почати");
    store.commentLine(P, "uk", "ui", "start", { add: { text: "check?", kind: "question", author: "P" } });
    team.syncTeam(Q);
    const cid = Object.values(store.getComments(Q, "uk"))[0][0].id;
    store.commentLine(Q, "uk", "ui", "start", { resolve: cid, value: true });
    const pLog = path.join(dir, "log", team.teamState(P).me.id + ".jsonl"), hid = pLog + ".hid";
    fs.renameSync(pLog, hid);                                   // R's drive shows Q's log before P's
    team.syncTeam(R);
    fs.renameSync(hid, pLog);
    team.syncTeam(R);
    const resolved = (app) => Object.values(store.getComments(app, "uk")).flat().map((c) => !!c.resolved);
    assert.deepEqual(resolved(R), [true]);
  } finally { cleanup(); }
});
