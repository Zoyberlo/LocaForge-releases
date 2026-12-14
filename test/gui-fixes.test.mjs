// Inventory 6a (the GUI and its routes, 2026-12-04) — what Node can test of its fixes:
//  #1 /api/project stores no sample on `needKey`; a sample stored before the key was saved is extracted again
//  #2 words in any script (text.js isTranslatable, checks.mjs hasWords — the agent's batches and the QA `untranslated`)
//  #4 lib/notify.js: one modal at a time, the others wait (a confirm is never dropped unanswered)
//  #8 lib/removal.js: what "Restore the original" says per engine, "nothing to remove", a missing backup
//  #9 lib/api.js postJson: a refusal's other fields (`game`) reach the page
//  #10 /api/set-aes-key answers a reason code the window words
//  #11 a manifest's unknown capability is kept (the consent names it); a capability that isn't a name is refused
// GamePage's jobs (#3), the Inspector's Back (#6), Home's card (#7) and the toast styles (#12) live in Svelte components:
// checked by the build, not here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { handleRequest } from "../src/server/routes.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import * as store from "../src/translate/store.mjs";
import { hasWords, checkLine } from "../src/qa/checks.mjs";
import { validateManifest } from "../src/plugins/manifest.mjs";
import { isTranslatable, realWord } from "../gui/src/lib/text.js";
import { removalMessage } from "../gui/src/lib/removal.js";
import { listenLoopback } from "../src/server/port.mjs";

globalThis.window ??= {};                                  // lib/api.js reads window.__TAURI__ when it is imported
const { get } = await import("svelte/store");   // the root's Svelte: a checkout without gui/node_modules (CI runs the tests first) has no other (DEF-246)
const notify = await import("../gui/src/lib/notify.js");
const api = await import("../gui/src/lib/api.js");

const APPID = `_test_gui_fixes_${process.pid}`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lf-gui-fixes-"));
let server, base;
before(async () => {
  await loadPlugins();
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {}, steamBuildId: () => null }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(store.paths(APPID).dir), "_backups", APPID), { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
const post = async (p, b) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(b) });
  return { status: r.status, body: await r.json() };
};
const getj = async (p) => (await (await fetch(base + p, { headers: { Origin: base } })).json());

// ── #1 ──
test("#1 an encrypted game with no key yet: /api/project answers needKey and stores NO sample", async () => {
  const analysis = { root, engine: { name: "Unreal" }, localization: { encrypted: true, system: "Unreal .locres (encrypted)" }, unreal: { paksDir: root } };
  const r = await post("/api/project", { appid: APPID, name: "UE test", analysis, target: "uk" });
  assert.equal(r.status, 200);
  assert.equal(r.body.needKey, true);
  assert.equal(r.body.project, undefined, "no project: nothing was stored");
  assert.equal(store.getGame(APPID), null, "no sample stored — the next call (with the key) must extract");
  const p = await getj(`/api/progress?appid=${APPID}&target=uk`);
  assert.equal(p.sample, false);
  assert.equal(p.total, 0);
});

test("#1 a sample stored before the key (the old route) is stale once a key is saved: the next call extracts", async () => {
  const analysis = { root, engine: { name: "Unreal" }, localization: { encrypted: true, system: "Unreal .locres (encrypted)" }, unreal: { paksDir: root } };
  store.setSample(APPID, "UE test", { reason: "test" });     // what /api/project stored on needKey until 2026-12-04
  assert.equal(store.getGame(APPID)?.sample, true);
  // still no key: the stored sample is shown with needKey — no extraction, no loop
  let r = await post("/api/project", { appid: APPID, name: "UE test", analysis, target: "uk" });
  assert.equal(r.body.project?.sample, true);
  await new Promise((res) => setTimeout(res, 5));            // the key's `updated` after the sample's
  store.setAesKey(APPID, { key: "0x" + "AB".repeat(32), keys: [], method: "manual" });
  r = await post("/api/project", { appid: APPID, name: "UE test", analysis, target: "uk" });
  assert.equal(r.body.extracting, true, "with the key the game is extracted, not answered with the old sample: " + JSON.stringify(r.body).slice(0, 200));
  // the extraction of an empty folder finds nothing: a NEWER sample is stored, so the next open doesn't extract again
  for (let i = 0; i < 100; i++) {
    const s = await getj(`/api/extract-progress?appid=${APPID}`);
    if (s.finished) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(store.getGame(APPID)?.sample, true, "nothing found in the empty folder: a new sample");
  r = await post("/api/project", { appid: APPID, name: "UE test", analysis, target: "uk" });
  assert.ok(r.body.project?.sample && !r.body.extracting, "a sample newer than the key is not extracted again (no loop)");
});

// ── #10 ──
test("#10 /api/set-aes-key answers a reason code (the window words it), the English error stays for logs", async () => {
  const r = await post("/api/set-aes-key", { appid: APPID, key: "0x1234", gameDir: root });
  assert.equal(r.status, 200);
  assert.equal(r.body.key, null);
  assert.equal(r.body.reason, "badFormat");
  assert.match(r.body.error, /64 hex/);
});

// ── #2 ──
const OTHER_SCRIPTS = ["ゲームを始める", "开始游戏", "게임 시작", "Έναρξη παιχνιδιού", "ابدأ اللعبة", "เริ่มเกม", "התחל משחק", "{0}を獲得", "是", "否", "네",
  "മലയാളം", "खेल शुरू करें", "สวัสดี", "في",   // vowel signs between the letters (marks) don't part them
  "ゲーム", "セーブ", "ロード"];   // nor does the prolonged-sound mark ー (a modifier letter, Lm) — DEF-130
const STILL_TEXT = ["Spiel starten", "Start the game", "Teardrop Cave", "GAME OVER", "%s gold", "<b>Hello</b> world", "Level 2 cleared", "Defaced", "її", "ŻĄ"];
// technical in BOTH rules, before and after
const TECHNICAL = ["{Rep_DungeonName_HTE_Anc} - B2F", "B2F", "HP", "NTR", "XIV", "{PlayerName}", "123", "", "   ", "%s", "%1$s", "{0:N0}", "lIΔ", "ΔT", "は",
  "90243e385d660f1459b520e91ca7f005", "3f2504e0-4f89-11d3-9a0c-0305e82c3301", "<color=#fff></color>", "[b][/b]",
  "⸂⸂⸜(രᴗര๑)⸝⸃⸃", "ʕ•ᴥ•ʔ", "(ʘ‿ʘ)"];   // emoticons: caseless letters, never two side by side (Until Then's PhoneChat, DEF-127)
// technical for the checks / the agent (identifiers), as before — isTranslatable keeps them, as before
const IDENTIFIERS = ["UI_Button_01", "Npc_gev_STN_00_80000", "B3F"];

test("#2 a line in any script has words: Japanese, Chinese, Korean, Greek, Arabic, Thai, Hebrew; one Han / Hangul word", () => {
  for (const s of OTHER_SCRIPTS) {
    assert.equal(isTranslatable(s), true, `isTranslatable ${s}`);
    assert.equal(hasWords(s), true, `hasWords ${s}`);
  }
  for (const s of STILL_TEXT) { assert.equal(isTranslatable(s), true, s); assert.equal(hasWords(s), true, s); }
});

test("#2 what was technical stays technical (placeholders, codes, hex ids, format strings, identifiers)", () => {
  for (const s of TECHNICAL) {
    assert.equal(isTranslatable(s), false, `isTranslatable ${JSON.stringify(s)}`);
    assert.equal(hasWords(s), false, `hasWords ${JSON.stringify(s)}`);
  }
  for (const s of IDENTIFIERS) assert.equal(hasWords(s), false, s);
  assert.equal(isTranslatable("UI_Button_01"), true, "isTranslatable never dropped identifiers (the checks do) — unchanged");
  assert.equal(realWord("B"), false);
  assert.equal(realWord("HP"), false);
  assert.equal(realWord("は"), false, "one kana is not a word");
  assert.equal(realWord("はい"), true);
});

test("#2 the checks: a Japanese line copied as its translation is `untranslated`; the agent's batches list it", async () => {
  assert.deepEqual(checkLine("ゲームを始める", "ゲームを始める", { lang: "uk" }).map((i) => i.kind), ["untranslated"]);
  assert.deepEqual(checkLine("{0}", "{0}", { lang: "uk" }), []);
  const { packLines } = await import("../src/agent/lines.mjs");
  const id = `${APPID}_ja`;
  try {
    store.setSource(id, "JA test", { files: [{ file: "ui", entries: [{ key: "start", source: "ゲームを始める" }, { key: "fmt", source: "{0}" }] }], system: "test" });
    const b = packLines(id, "uk", {});
    const texts = (b.lines || b.items || []).map((l) => l.text ?? l.source);
    assert.ok(texts.includes("ゲームを始める"), "the Japanese line is in the batch: " + JSON.stringify(texts));
    assert.ok(!texts.includes("{0}"), "a placeholder alone is not");
  } finally {
    fs.rmSync(store.paths(id).dir, { recursive: true, force: true });
    fs.rmSync(path.join(path.dirname(store.paths(id).dir), "_backups", id), { recursive: true, force: true });
  }
});

// ── #4 ──
test("#4 a second modal waits: the open confirm keeps its answer, the error shows after it, nothing is lost", async () => {
  let answered = "pending";
  notify.confirmDialog("Remove the runtime mod?").then((v) => { answered = v; });
  assert.equal(get(notify.modal).kind, "confirm");
  notify.notifyError("No text was found this time.");
  notify.notifyError("No text was found this time.");      // the same error twice: queued once
  assert.equal(get(notify.modal).kind, "confirm", "the error waits; the confirm stays");
  notify.closeModal(true);
  await Promise.resolve();
  assert.equal(answered, true, "the confirm's promise settles with the user's answer");
  assert.equal(get(notify.modal).kind, "error");
  assert.equal(get(notify.modal).msg, "No text was found this time.");
  let picked = "pending";
  notify.chooseDialog({ msg: "Which copy?", options: [{ value: "a", label: "A" }] }).then((v) => { picked = v; });
  assert.equal(get(notify.modal).kind, "error", "an open error is not replaced by a choice");
  notify.closeModal(true);
  assert.equal(get(notify.modal).kind, "choose");
  notify.closeModal(null);
  await Promise.resolve();
  assert.equal(picked, null);
  assert.equal(get(notify.modal), null, "the queue is empty: nothing more shows");
});

// ── #8 ──
test("#8 Restore the original: the engine's words, nothing to remove, a missing backup is an error, changed files a warning", () => {
  assert.deepEqual(removalMessage({ uninstalled: true }, "unreal"), { type: "success", key: "ed.restoredUE", vars: {} });
  assert.equal(removalMessage({ uninstalled: true }, "godot").key, "ed.restoredGodot");
  assert.equal(removalMessage({ uninstalled: true }, "described").key, "ed.restoredSlot");
  assert.equal(removalMessage({ uninstalled: true, removed: 3 }, "unity").key, "ed.restored");
  assert.deepEqual(removalMessage({ uninstalled: false }, "unreal"), { type: "info", key: "ed.restoredNothing", vars: {} });
  assert.deepEqual(removalMessage({ uninstalled: false, missing: true }, "godot"), { type: "error", key: "ed.restoreMissing", vars: {} });
  assert.deepEqual(removalMessage({ uninstalled: true, changed: true }, "godot", "game.pck"), { type: "warning", key: "ed.restoredChanged", vars: { files: "game.pck" } });
  const en = JSON.parse(fs.readFileSync(new URL("../gui/i18n/en.json", import.meta.url), "utf8"));
  const uk = JSON.parse(fs.readFileSync(new URL("../gui/i18n/uk.json", import.meta.url), "utf8"));
  for (const k of ["ed.restoredUE", "ed.restoredGodot", "ed.restoredNothing", "ed.restoreMissing", "ed.restoredSlot", "ed.restored", "ed.restoredChanged",
    "aes.notfound", "aes.noStart", "aes.badFormat", "aes.badkey", "plugcap.unknown", "gp.jobFor", "gp.job.diagnose",
    "gp.v.nofolder.badge", "gp.v.nofolder.title", "gp.v.nofolder.text", "gp.v.nofolder.open"]) {
    assert.ok(en[k] && uk[k], `${k} in both locales`);
  }
});

// ── #9 ──
test("#9 postJson: the refusal's other fields reach the page (the team's other game)", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "other-game", game: "Chained Echoes", code: "x" }) });
  try {
    await assert.rejects(api.postJson("/api/team/join", {}), (e) => e.message === "other-game" && e.status === 400 && e.code === "x"
      && e.game === "Chained Echoes" && e.data?.game === "Chained Echoes");
  } finally { globalThis.fetch = saved; }
});

// Inventory 6b, code-only #1: a job the server stopped knowing (it restarted) ended the poll, not an hour later
test("6b #1 pollJob: a job the server forgot while followed ends with job-lost; one never known yet is waited for", async () => {
  const saved = globalThis.fetch;
  const serve = (answers) => { let i = 0; globalThis.fetch = async () => ({ json: async () => answers[Math.min(i++, answers.length - 1)] }); };
  try {
    serve([{ total: 10, done: 2, finished: false }, { total: 10, done: 5, finished: false }, { finished: false }]);
    await assert.rejects(api.pollJob("/api/x-progress", null, { intervalMs: 1 }), (e) => e.code === "job-lost" && !!e.message);
    serve([{ finished: false }, { finished: false }, { total: 1, done: 0, finished: false }, { total: 1, done: 1, finished: true, result: 7 }]);
    assert.equal((await api.pollJob("/api/x-progress", null, { intervalMs: 1 })).result, 7);
  } finally { globalThis.fetch = saved; }
});

// DEF-125: the game page tells a lost job by itself (its first status may already have none) and aborts its poll — the
// poll then rejected with an AbortError, which every job's catch keeps quiet about: the job ended in silence
test("DEF-125 pollJob: aborted with a lost job's error as the reason → rejects with it; a plain abort stays an AbortError", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ finished: false }) });
  try {
    const ac = new AbortController();
    await assert.rejects(api.pollJob("/api/x-progress", (x) => { if (x.total == null) ac.abort(api.jobLostError()); }, { intervalMs: 1, signal: ac.signal }),
      (e) => e.code === "job-lost" && e.name !== "AbortError" && !!e.message);
    const ac2 = new AbortController();
    await assert.rejects(api.pollJob("/api/x-progress", () => ac2.abort(), { intervalMs: 1, signal: ac2.signal }), (e) => e.name === "AbortError");
  } finally { globalThis.fetch = saved; }
  // the game's jobs live in lib/gamejobs.js since 2026-12-12 (the game page and the work page share them)
  const gj = fs.readFileSync(new URL("../gui/src/lib/gamejobs.js", import.meta.url), "utf8");
  assert.match(gj, /if \(x && x\.total == null && !x\.finished\) return ac\.abort\(jobLostError\(\)\);/, "a game's job aborts with the reason");
});

// ── #11 ──
test("#11 a capability the app has no words for is kept for the consent; one that isn't a name is refused", () => {
  const base = { id: "capx", name: "X", version: "1" };
  const ok = validateManifest({ ...base, capabilities: ["registry-write"] }, "capx");
  assert.equal(ok.ok, true);
  assert.ok(ok.manifest.capabilities.includes("registry-write"), "kept: the author's disclosure");
  const bad = validateManifest({ ...base, capabilities: ["<b>all your files</b>"] }, "capx");
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /capabilities: .* is not a name/);
});

test("DEF-202 postJson: a 413 too-large is worded by the window, with the route's limit", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 413, json: async () => ({ error: "the request is over 10 MB", code: "too-large", limitMb: 10 }) });
  api.setTooLargeText((mb) => `over ${mb} MB (worded)`);
  try {
    await assert.rejects(api.postJson("/api/save", {}), (e) => e.message === "over 10 MB (worded)" && e.status === 413 && e.code === "too-large");
  } finally { globalThis.fetch = saved; }
});
