// The agent's `slots` asks the separate locale's two questions as the Install tab does (DEF-13): the install's, and —
// only when that one is no — the package's (`forPackage`: a player package brings its own BepInEx 5, so this PC's
// other-mod BepInEx 6 doesn't count). A stand-in API: the answers are the route's, the game folder a temp one.
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { callCommand } from "../src/agent/cli.mjs";

function fakeApi(answer) {
  const asked = [];
  return {
    asked,
    get: async (p) => (p === "/api/games" ? [] : { engine: { name: "Unity" }, unity: { dataDir: "x" } }),
    post: async (p, body) => { asked.push(body.forPackage ? "package" : "install"); return answer(!!body.forPackage); },
  };
}
const slots = (api) => callCommand(api, { _: ["slots", os.tmpdir()], appid: "_test_slots" });

test("slots: the install refused for another mod's BepInEx 6, the package still can", async () => {
  const api = fakeApi((pkg) => (pkg ? { supported: true, eligible: true, lines: 12, tables: 2 } : { supported: true, eligible: false, reason: "bepinex6" }));
  const r = await slots(api);
  assert.deepEqual(r.separateLocale, { eligible: false, reason: "bepinex6", package: { eligible: true } });
  assert.deepEqual(api.asked, ["install", "package"]);
});

test("slots: an install that can means a package that can — asked once; neither can → the package's reason", async () => {
  const yes = fakeApi(() => ({ supported: true, eligible: true, lines: 12, tables: 2 }));
  assert.deepEqual((await slots(yes)).separateLocale, { eligible: true, lines: 12, tables: 2, package: { eligible: true } });
  assert.deepEqual(yes.asked, ["install"]);
  const no = fakeApi((pkg) => ({ supported: true, eligible: false, reason: pkg ? "no-project" : "bepinex6" }));
  assert.deepEqual((await slots(no)).separateLocale.package, { eligible: false, reason: "no-project" });
  const none = fakeApi(() => ({ supported: false }));                // not an installer that knows: nothing said
  assert.equal((await slots(none)).separateLocale, undefined);
});
