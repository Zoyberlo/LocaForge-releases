// A game's own marks (`policy.markup`, from its description): the checks read them as tags in that game's lines only, the
// translation engines get them as a placeholder they keep, the editor shows them (src/qa/checks.mjs, src/translate/mask.mjs).
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { checkLine, checkProject, defaultPolicy, fixLine, gameTags, isMarkPattern, policyFor } from "../src/qa/checks.mjs";
import { guardMarks, markupParts, markupRe, markupSpans, marksTally, MARKUP } from "../src/translate/mask.mjs";
import { validateDescription } from "../src/described/describe.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import { ROOT } from "../src/root.mjs";

const own = { ...defaultPolicy("uk"), markup: ["[*]"] }, plain = defaultPolicy("uk");
const kinds = (s, t, policy) => checkLine(s, t, { lang: "uk", policy }).map((i) => i.kind);

test("patterns: signs at both ends, * for anything but spaces and brackets; what isn't one is left out", () => {
  for (const p of ["[*]", "[!*]", "[*:*]", "<<*>>", "{{*}}", "$*$", "[CTP]"]) assert.equal(isMarkPattern(p), true, p);
  for (const p of ["*", "a*b", "[* *]", "[**]", "[*:*:*:*]", "[", "", 3, null, "x]", "[*x", `[${"a".repeat(60)}]`]) assert.equal(isMarkPattern(p), false, String(p));
  assert.equal(gameTags([]), null);
  assert.equal(gameTags(["word"]), null);
  assert.deepEqual("a [0] b [img:x_1] [a b] [] [cs:#FF8080FF]".match(gameTags(["[*]"]).own), ["[0]", "[img:x_1]", "[cs:#FF8080FF]"]);
  assert.deepEqual("1.5 [a.b]".match(gameTags(["[a.b]"]).own), ["[a.b]"]);     // a dot is a dot
  const d = { format: "locaforge-game", version: 1, name: "G", match: { files: ["a"] }, source: "en", languages: { en: "en", de: "de" }, text: [{ files: "{lang}.txt", format: "keyvalue" }] };
  assert.equal(validateDescription({ ...d, markup: ["[*]"] }).ok, true);
  for (const m of [[], "[*]", ["word"], Array(21).fill("[*]")]) assert.match(validateDescription({ ...d, markup: m }).errors.join(), /markup: the game's own marks/);
});

test("the checks: a game's mark lost or changed is a tags error in that game, and its digits are no numbers", () => {
  assert.deepEqual(kinds("Ammo: [0] of [img:clip]", "Набої: [0] з [img:clip]", own), []);
  assert.deepEqual(checkLine("Ammo: [0]", "Набої: [1]", { lang: "uk", policy: own }), [{ kind: "tags", sev: "error", missing: ["[0]"], extra: ["[1]"] }]);
  assert.deepEqual(kinds("Ammo: [0]", "Набої: [ 0 ]", own).includes("tags"), true);
  assert.deepEqual(kinds("Ammo: [0]", "Набої: [1]", plain), ["numbers"]);       // another game: brackets with a digit are text
  assert.deepEqual(kinds("Ammo: [0]", "Набої: [1]", own), ["tags"]);            // the rules of one line don't leak into the next
  assert.deepEqual(kinds("[img:a_b]", "[img:a_b]", own), []);                   // a mark alone is nothing to translate
  assert.equal(fixLine("apostrophe", "It's [a'b]", "Об'єкт [й'о]", own), "Об’єкт [й'о]");   // the Fix leaves a mark as the game wrote it
  assert.equal(fixLine("apostrophe", "It's [a'b]", "Об'єкт [й'о]", plain), "Об’єкт [й’о]");
  const r = checkProject([{ file: "f", entries: [{ key: "a", source: "Go [0]", target: "Іди" }, { key: "b", source: "Go [0]", target: "Іди [0]" }] }], { lang: "uk", policy: own });
  assert.deepEqual([r.counts.tags, r.errorLines], [1, 1]);
  assert.throws(() => checkLine("a", { toString() { throw new Error("x"); } }, { policy: own }));   // a throw inside …
  assert.deepEqual(kinds("Ammo: [0]", "Набої: [1]", plain), ["numbers"]);       // … puts the usual rules back
});

test("the engines get {g0}, the line its marks back; the editor's chips and buttons know them", () => {
  const g = guardMarks(["Hit [0]% — [entity:name]!", "No marks", ""], ["[*]"]);
  assert.deepEqual(g.texts, ["Hit {g0}% — {g1}!", "No marks", ""]);
  assert.deepEqual(g.back(["{ G1 }, влучання {g0}% {g7}", "Без", null]), ["[entity:name], влучання [0]% {g7}", "Без", null]);
  const same = ["Hit [0]"], none = guardMarks(same, null);
  assert.equal(none.texts, same);
  assert.deepEqual(none.back(["x"]), ["x"]);
  assert.equal(markupRe(null), MARKUP);
  assert.deepEqual(markupSpans("a [0] {x}\\n", ["[*]"]).map((x) => [x.m, x.mk]), [["[0]", "tag"], ["{x}", "ph"], ["\\n", "esc"]]);
  assert.deepEqual(markupParts("a [0]").length, 1);
  assert.deepEqual(marksTally("[0] [0]", "[0]", ["[*]"]), [{ m: "[0]", mk: "tag", n: 2, have: 1 }]);
});

const APPID = "_test_marks_7181";
let server, base, seen = [];
before(async () => {
  const { loadPlugins } = await import("../src/plugins/load.mjs"), { registry } = await import("../src/plugins/registry.mjs");
  const { handleRequest } = await import("../src/server/routes.mjs"), store = await import("../src/translate/store.mjs");
  await loadPlugins();
  registry.providers.set("test-mt", { pluginId: "t", name: "test-mt", translate: async (t) => { seen.push(t); return `УКР ${t}`; },
    translateMany: async (l) => { seen.push(...l); if (l.includes("stop")) throw Object.assign(new Error("quota"), { partial: [`УКР ${l[0]}`] }); return l.map((t) => `УКР ${t}`); } });
  store.setSource(APPID, "Marks", { source: "en", locales: ["en"], system: "t", markup: ["[*]"], files: [{ file: "f", entries: [{ key: "a", source: "Go [0]" }] }] });
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  const store = await import("../src/translate/store.mjs");
  for (const d of [store.paths(APPID).dir, path.join(ROOT, "projects", "_backups", APPID)]) fs.rmSync(d, { recursive: true, force: true });
});
const post = async (p, b) => (await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })).json();

test("over HTTP: any engine's text comes back with the marks; the rules carry them, a saved policy doesn't store them", async () => {
  assert.equal((await post("/api/translate", { text: "Hit [0]%", provider: "test-mt", appid: APPID, from: "en", to: "uk" })).text, "УКР Hit [0]%");
  assert.deepEqual((await post("/api/translate-batch", { texts: ["[p]One", "Two"], provider: "test-mt", appid: APPID, from: "en", to: "uk" })).translations, ["УКР [p]One", "УКР Two"]);
  assert.deepEqual((await post("/api/translate-batch", { texts: ["One [0]", "stop"], provider: "test-mt", appid: APPID, from: "en", to: "uk" })).translations, ["УКР One [0]"]);
  assert.deepEqual(seen, ["Hit {g0}%", "{g0}One", "Two", "One {g0}", "stop"]);
  const qa = await (await fetch(`${base}/api/qa?appid=${APPID}&locale=uk`)).json();
  assert.deepEqual(qa.policy, own);
  assert.deepEqual((await post("/api/qa", { appid: APPID, locale: "uk", policy: { ...qa.policy, dash: "–" } })).policy, { ...own, dash: "–" });
  const store = await import("../src/translate/store.mjs");
  assert.equal(store.getQa(APPID, "uk").policy.markup, undefined);
  assert.deepEqual(policyFor(store.getQa(APPID, "uk"), "uk").markup, ["[*]"]);
  store.setEntry(APPID, "uk", "f", "a", "Іди");
  assert.equal((await (await fetch(`${base}/api/qa/summary?appid=${APPID}&locale=uk`)).json()).errorLines, 1);
});
