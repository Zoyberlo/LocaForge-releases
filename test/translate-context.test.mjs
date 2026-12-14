// The line's context from the game reaches a local model (roadmap B1) through the real route table: POST /api/translate
// (the editor's Ctrl+M and suggestion) and POST /api/translate-batch (auto-translate) put who speaks to whom — with the
// genders from the game's glossary —, the scene, the developer's note and the limit into the prompt. A fake Ollama server
// records the prompts, so nothing leaves the machine and no model is needed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { listenLoopback } from "../src/server/port.mjs";

const APPID = "_test_trctx_6262";
const prompts = [];
let replies = [];                                                         // queued replies, then the default one
const fake = http.createServer((req, res) => {
  let b = "";
  req.on("data", (d) => (b += d));
  req.on("end", () => {
    if (req.url !== "/api/generate") { res.writeHead(404); res.end("{}"); return; }
    prompts.push(JSON.parse(b).prompt);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ response: replies.length ? replies.shift() : "Не відчиняй кришку!" }));
  });
});
let server, base, store;

before(async () => {
  await listenLoopback(fake);
  process.env.OLLAMA_HOST = `http://127.0.0.1:${fake.address().port}`;   // read once, when the modules load — so load them now
  const { handleRequest } = await import("../src/server/routes.mjs");
  const { loadPlugins } = await import("../src/plugins/load.mjs");
  store = await import("../src/translate/store.mjs");
  await loadPlugins();                                                    // the built-in providers
  store.setGlossary(APPID, [{ term: "Dr. Lee", gender: "f", type: "character" }, { term: "Player", gender: "?", type: "character" }]);
  server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  fake.close();
  if (store) fs.rmSync(store.paths(APPID).dir, { recursive: true, force: true });
});

const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const ollama = { from: "en", to: "uk", provider: "ollama", model: "fake", appid: APPID };

test("Ctrl+M: the prompt says who speaks to whom (the speaker's gender from the glossary), the scene, the note, the limit", async () => {
  prompts.length = 0;
  const r = await post("/api/translate", { ...ollama, text: "Keep the lid closed!",
    context: { speaker: "Dr. Lee", listener: "Player", scene: "NPC/Valve", note: "Shouted across the lab", max: 30 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.text, "Не відчиняй кришку!");
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Spoken by: Dr\. Lee \(female — words about the speaker are feminine\)\n/);
  assert.match(prompts[0], /Addressed to: Player \(gender not given — words about them stay masculine\)\n/, "an unknown gender is not guessed");
  assert.match(prompts[0], /Scene: NPC\/Valve\n/);
  assert.match(prompts[0], /Note from the developer: Shouted across the lab\n/);
  assert.match(prompts[0], /It must fit in 30 characters\./);
  assert.ok(prompts[0].endsWith("\n\nText to translate:\nKeep the lid closed!"), "the line comes last, after a label");
});

test("auto-translate: each line gets its own context, a line without one gets none", async () => {
  prompts.length = 0;
  const r = await post("/api/translate-batch", { ...ollama, texts: ["Keep the lid closed!", "Back"], contexts: [{ speaker: "Dr. Lee" }, null] });
  assert.equal(r.status, 200);
  assert.equal(r.body.translations.length, 2);
  const withCtx = prompts.find((p) => p.endsWith("Keep the lid closed!"));
  const without = prompts.find((p) => p.endsWith("Back"));
  assert.match(withCtx, /Spoken by: Dr\. Lee \(female/);
  assert.doesNotMatch(without, /Context \(for you only/);
});

test("a reply that echoes the instructions is retried once, then fails instead of becoming the translation", async () => {
  // what aya-expanse:8b answered for "Back" in 9 of 10 runs before the label (decisions.md)
  const echo = "Правила: природна локалізація гри; ЗАЛИШИТЬ розмітку ({0}, %s, \\n) та теги (<b>…</b>, <color=…>, <sprite=…>) НЕЗМІННИМИ";
  replies = [echo, "Назад"];
  assert.equal((await post("/api/translate", { ...ollama, text: "Back" })).body.text, "Назад");
  replies = [echo, echo];
  const r = await post("/api/translate", { ...ollama, text: "Back" });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /instructions/);
  replies = [echo, echo];
  assert.deepEqual((await post("/api/translate-batch", { ...ollama, texts: ["Back"] })).body.translations, [null], "a failed line, not the echo");
  replies = ["Встав <color=…> тут"];                                      // a line that itself has the pattern is left alone
  assert.equal((await post("/api/translate", { ...ollama, text: "Use <color=…> here" })).body.text, "Встав <color=…> тут");
});

test("the GET form of /api/translate still works, without context", async () => {
  prompts.length = 0;
  const r = await fetch(`${base}/api/translate?text=Back&from=en&to=uk&provider=ollama&model=fake`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).text, "Не відчиняй кришку!");
  assert.doesNotMatch(prompts[0], /Context \(for you only/);
});
