import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clear, detectEngine } from "../src/plugins/registry.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registerBuiltinDetectors, builtins } from "../src/plugins/builtin/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GAME = "a:/games/steam/steamapps/common/Windblown";   // a local Unity game (skips when absent, e.g. CI)

// Acceptance: the example override-unity-detect plugin wins over the built-in Unity detector and its
// evidence line appears; without it, it doesn't. Uses a real Unity install, so it skips when unavailable.
test("example override plugin patches Unity detection", { skip: !fs.existsSync(GAME) }, async () => {
  clear();
  registerBuiltinDetectors(createHost("builtin", { builtins, log() {} }));
  const before = detectEngine(GAME);
  assert.equal(before.engine.name, "Unity");
  assert.ok(!before.engine.evidence.includes("patched by override-unity-detect"));

  const mod = await import("file://" + path.join(ROOT, "examples", "override-unity-detect", "index.mjs").replace(/\\/g, "/"));
  mod.register(createHost("override-unity-detect", { builtins, log() {} }));

  const after = detectEngine(GAME);
  assert.equal(after.engine.name, "Unity");
  assert.equal(after.engine.confidence, "high");
  assert.ok(after.engine.evidence.includes("patched by override-unity-detect"), "override evidence present");
});
