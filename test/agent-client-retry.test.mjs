// DEF-273: `locaforge package` ended with "fetch failed" though the zips were written — the progress poll went out on
// a socket the core was closing. The agent client reads a dropped GET again once; a POST is never sent twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { api } from "../src/agent/client.mjs";
import { listenLoopback } from "../src/server/port.mjs";

test("DEF-273: a GET whose connection drops is read again once; a dropped POST is not sent again", async () => {
  const hits = { get: 0, post: 0 };
  const server = http.createServer((req, res) => {
    const k = req.method === "GET" ? "get" : "post";
    if (++hits[k] === 1) return req.socket.destroy();          // the first of each: the connection drops, no answer
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: k }));
  });
  await listenLoopback(server);
  try {
    const a = api({ base: `http://127.0.0.1:${server.address().port}` });
    assert.deepEqual(await a.get("/x"), { ok: "get" });
    assert.equal(hits.get, 2);
    await assert.rejects(a.post("/y", {}), /fetch failed/);
    assert.equal(hits.post, 1, "never twice");
  } finally { server.close(); }
});
