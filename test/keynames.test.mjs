// Key names stay as the game writes them (decisions.md → "Key names stay in English").
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { isKeyName, keepKeyNames } from "../src/qa/keynames.mjs";
import { checkLine } from "../src/qa/checks.mjs";
import { deterministicIssue } from "../src/translate/review.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { listenLoopback } from "../src/server/port.mjs";

test("a key's name, alone or in a combination", () => {
  for (const s of ["Shift", "Left Shift", "LCtrl", "Space", "[Space]", "<b>Esc</b>", "SPACEBAR", "Page Up", "Caps Lock", "Ctrl + S", "Shift+F5", "Numpad 4"])
    assert.equal(isKeyName(s), true, s);
});
test("a menu action, a sentence or a plain word is not one", () => {
  for (const s of ["", "Enter", "ENTER", "Delete", "Home", "Return", "Escape", "Control", "Spaces", "Space Station", "Hold Shift", "Left mouse button", "A", "A + B", "Tabs", "Altar", null])
    assert.equal(isKeyName(s), false, String(s));
});
test("left in English it is no `untranslated`, for the checks and for the review; another word still is", () => {
  const kinds = (s, t) => checkLine(s, t, { lang: "uk" }).map((i) => i.kind);
  assert.deepEqual(kinds("Left Shift", "Left Shift"), []);
  assert.deepEqual(kinds("Settings", "Settings"), ["untranslated"]);
  assert.equal(deterministicIssue("Left Shift", "Left Shift", "uk"), null);
  assert.equal(deterministicIssue("Settings", "Settings", "uk").code, "same");
});
test("a machine translation gives the key names back, and leaves the rest and a short answer alone", () => {
  assert.deepEqual(keepKeyNames(["Space", "Play", "Ctrl + S"], ["космос", "Грати", "Ctrl + С"]), ["Space", "Грати", "Ctrl + S"]);
  assert.deepEqual(keepKeyNames(["Space", "Play"], ["космос"]), ["Space"]);
  assert.equal(keepKeyNames(["Space"], undefined), undefined);
});
test("the routes: a key's name isn't sent to an engine alone, and comes back as it is in a batch", async () => {
  const asked = [];
  registry.providers.set("_stand-in", { pluginId: "test", name: "_stand-in",
    translate: async (s) => { asked.push(s); return "переклад"; }, translateMany: async (l) => l.map(() => "переклад") });
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {}, steamBuildId: () => null }));
  await listenLoopback(server);
  const post = async (p, body) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "en", to: "uk", provider: "_stand-in", ...body }) })).json();
  try {
    assert.deepEqual(await post("/api/translate", { text: "Left Shift" }), { text: "Left Shift" });
    assert.deepEqual(asked, []);
    assert.deepEqual(await post("/api/translate", { text: "Enter" }), { text: "переклад" });
    assert.deepEqual(await post("/api/translate-batch", { texts: ["Space", "Play"] }), { translations: ["Space", "переклад"] });
  } finally { registry.providers.delete("_stand-in"); server.close(); server.closeAllConnections?.(); }
});
