// The MCP server's own checks of a call, before any core is reached: an argument of the wrong type is refused (DEF-170),
// and the key a running job is remembered under holds every argument of the call (DEF-172).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as mcp from "../src/agent/mcp.mjs";

async function call(name, args) {
  const out = [];
  const s = mcp.createServer({ send: (m) => out.push(m) });
  await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  await s.close();
  return out[0].result;
}

test("an argument of the wrong type is refused, never run as truthy (DEF-170)", async () => {
  for (const [tool, args, name] of [["install", { game: "x", pseudo: "false" }, "pseudo"], ["apply", { game: "x", items: [{ id: "a", text: "b" }], overwrite: "false" }, "overwrite"],
    ["extract", { game: "x", fresh: "false" }, "fresh"], ["lines", { game: "x", limit: "5" }, "limit"], ["lines", { game: "x", state: "bogus" }, "state"]]) {
    const r = await call(tool, args);
    const j = JSON.parse(r.content[0].text);
    assert.deepEqual([r.isError, j.kind], [true, "asked-wrongly"], tool + " " + name);
    assert.match(j.error, new RegExp(`"${name}"`));
  }
});

test("a running job's key holds all the call's arguments, in any order of keys (DEF-172)", () => {
  assert.equal(typeof mcp.jobKey, "function");
  const k = (a) => mcp.jobKey("install", a);
  assert.notEqual(k({ game: "x", slot: "de" }), k({ game: "x", slot: "fr" }));
  assert.notEqual(k({ game: "x" }), k({ game: "x", pseudo: true }));
  assert.equal(k({ game: "x", slot: "de", pseudo: true }), k({ pseudo: true, slot: "de", game: "x" }));
});
