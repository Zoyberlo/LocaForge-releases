// Inventory 36 (2026-12-11): never Russian, Ollama's address and pulls. Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { isRussian } from "../src/translate/russian.mjs";
import { PY } from "./_python.mjs";

const RUSSIAN = ["Руски", "Ruski", "рус", "Rus.", "Orosz", "Ruština", "Ryska", "Rusă", "Rusça", "Rusko", "Russisk", "Venäjä", "俄语", "俄文",
  "ロシア語", "러시아어", "ru.RU", "ru:RU", "ruRu", "RuRu"];
const NOT = ["uk", "en", "Rust", "rule", "Ruby", "Russell", "русалка", "Rusyn", "Rumantsch", "Ukrainian"];

test("inventory 36: Russian by its name in other languages and scripts, and a code cut by . or :", () => {
  assert.deepEqual(RUSSIAN.filter((x) => !isRussian(x)), []);
  assert.deepEqual(NOT.filter((x) => isRussian(x)), []);
});

test("inventory 36: the Python tools' rule says the same", { skip: !PY }, () => {
  const r = spawnSync(PY, ["-I", "-c", `import sys, json; sys.path.insert(0, "tools"); from raw_lang import is_russian
print(json.dumps([is_russian(x) for x in json.loads(sys.argv[1])]))`, JSON.stringify([...RUSSIAN, ...NOT])], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  assert.deepEqual(JSON.parse(r.stdout), [...RUSSIAN.map(() => true), ...NOT.map(() => false)]);
});

test("inventory 36: OLLAMA_HOST as Ollama writes it; a pull that ends early is no success", async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.end('{"status":"pulling manifest"}\n{"status":"downloading","total":100,"completed":40}\n');
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const was = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `127.0.0.1:${server.address().port}`;       // no scheme, as Ollama's docs write it
  try {
    const { ollamaUrl } = await import(`../src/translate/ollama-host.mjs?inv36=${Date.now()}`);
    assert.equal(ollamaUrl("0.0.0.0:11434"), "http://127.0.0.1:11434");
    assert.equal(ollamaUrl(":11500"), "http://127.0.0.1:11500");
    assert.equal(ollamaUrl("https://ollama.example"), "https://ollama.example");
    const { pullModel } = await import("../src/translate/ollama-manage.mjs");
    await assert.rejects(pullModel("qwen3:8b"), /ended before it was complete/);
  } finally {
    if (was === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = was;
    server.closeAllConnections?.(); await new Promise((ok) => server.close(ok));
  }
});
