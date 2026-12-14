// Inventory 31 (2026-12-11): the agent entry (the locaforge command, the MCP server). Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { parseArgs } from "../src/agent/cli.mjs";
import { findApp, api } from "../src/agent/client.mjs";
import { createServer } from "../src/agent/mcp.mjs";
import { badFilter } from "../src/agent/lines.mjs";

test("inventory 31: --name=value is read; a flag that isn't one is refused", () => {
  assert.deepEqual(parseArgs(["lines", "Hades", "--locale=de", "--block", "ui"]), { _: ["lines", "Hades"], locale: "de", block: "ui" });
  assert.equal(parseArgs(["extract", "G", "--fresh=false"]).fresh, false);
  assert.throws(() => parseArgs(["lines", "G", "--limt", "5"]), (e) => e.code === 2 && /--limt is not a flag/.test(e.message));
});

test("inventory 31: an unknown state or block is refused, not taken as 'empty' / every block", () => {
  assert.match(badFilter({ block: "dialog" }), /^block: one of /);
  assert.match(badFilter({ state: "todoo" }), /^state: one of /);
  assert.equal(badFilter({ state: "todo", block: "ui" }), null);
  assert.equal(badFilter({}), null);
});

test("inventory 31: a LocaForge that answers late is still the running app (not a second writer); a 200 that isn't JSON throws", async () => {
  const server = http.createServer((req, res) => {
    const json = (status, o) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/version") setTimeout(() => json(200, { version: "9.9.9" }), 1500);     // busy for 1.5 s
    else if (req.url === "/api/agent/lines") json(400, { error: "appid required" });
    else { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html>hi</html>"); }
  });
  await new Promise((ok) => server.listen(17741, "127.0.0.1", ok));
  try {
    const conn = await findApp({ LOCAFORGE_PORT: "17741" });
    assert.equal(conn?.mode, "app");
    await assert.rejects(api(conn).get("/api/games"), /not JSON/);
  } finally { server.closeAllConnections?.(); await new Promise((ok) => server.close(ok)); }
});

test("inventory 31: an empty JSON-RPC batch gets one error", async () => {
  const sent = [];
  const s = createServer({ send: (m) => sent.push(m), env: { LOCAFORGE_CLI_OWN: "1" } });
  await s.handle([]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].error?.code, -32600);
  await s.close();
});
