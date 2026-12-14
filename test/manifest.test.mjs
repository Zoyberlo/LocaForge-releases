import { test } from "node:test";
import assert from "node:assert/strict";
import { validateManifest, deriveCapabilities, validPluginId, insidePath } from "../src/plugins/manifest.mjs";

test("a valid manifest passes and normalizes", () => {
  const { ok, manifest } = validateManifest({ id: "my-plug", name: "X", version: "1.0.0", main: "index.mjs" }, "my-plug");
  assert.equal(ok, true);
  assert.equal(manifest.id, "my-plug");
  assert.equal(manifest.apiVersion, 1);
});

test("id must equal the folder name and be a valid id (no traversal)", () => {
  assert.equal(validateManifest({ id: "a", name: "n", version: "1" }, "b").ok, false);            // folder mismatch
  assert.equal(validateManifest({ id: "../evil", name: "n", version: "1" }, "../evil").ok, false); // not an id
  assert.equal(validateManifest({ name: "n", version: "1" }, "x").ok, false);                      // missing id
  assert.equal(validateManifest({ id: "x", version: "1" }, "x").ok, false);                        // missing name
});

test("a theme's and a language's name is a name, never a path (it names themes/<n>.css, i18n/<n>.json) — DEF-35", () => {
  const m = (contributes) => validateManifest({ id: "x", name: "n", version: "1", contributes }, "x");
  assert.equal(m({ themes: ["dark-forest"], messages: ["uk", "pt-BR"] }).ok, true);
  for (const bad of ["../../../mt-keys", "a/b", "a\\b", ".hidden", "", 7]) {
    assert.equal(m({ messages: [bad] }).ok, false, JSON.stringify(bad));
    assert.equal(m({ themes: [bad] }).ok, false, JSON.stringify(bad));
  }
});

test("capabilities are derived from contributes", () => {
  const caps = deriveCapabilities({ main: "index.mjs", contributes: { engineDetectors: [{}], pythonTools: ["x.py"], themes: ["t"] } });
  assert.ok(caps.includes("engine-detection"));
  assert.ok(caps.includes("python-exec"));
  assert.ok(caps.includes("ui"));
  assert.ok(caps.includes("server-js"));
  assert.deepEqual(deriveCapabilities({ contributes: { themes: ["t"] } }), ["ui"]);   // declarative-only
  assert.deepEqual(deriveCapabilities({ contributes: {} }), ["ui-only"]);             // contributes nothing
});

test("a manifest's capabilities add to the derived ones, never take from them", () => {
  const caps = (raw) => validateManifest({ id: "p", name: "P", version: "1", ...raw }, "p").manifest.capabilities;
  assert.deepEqual(caps({ capabilities: ["custom"] }), ["custom"]);                    // added; "ui-only" no longer true
  // the audit's case: code in `main`, a manifest claiming a description's "game-files" only — the consent said "no code"
  assert.deepEqual(caps({ main: "index.mjs", capabilities: ["game-files"] }), ["server-js", "filesystem", "game-files"]);
  assert.ok(caps({ contributes: { pythonTools: ["x.py"] }, capabilities: ["game-files"] }).includes("python-exec"));
  assert.deepEqual(caps({ contributes: { game: "game.json" }, capabilities: ["ui-only"] }), ["game-files"]);   // no code: still "no code"
  assert.deepEqual(caps({ main: "index.mjs", capabilities: ["server-js", "network"] }), ["server-js", "filesystem", "network"]);
});

test("the id: one strict rule — never state.json, '.', a device name", () => {
  for (const id of ["game-morbid", "3weds", "A_1", "x".repeat(64)]) assert.equal(validPluginId(id), true, id);
  for (const id of ["state.json", ".", "..", "con", "NUL", "com1", "lpt9", "node_modules", "a b", "-x", "_x", "a/b", "a\\b",
    "x:y", "a.b", "x".repeat(65), "", null, 5]) assert.equal(validPluginId(id), false, String(id));
  for (const id of ["state.json", ".", "con"]) assert.equal(validateManifest({ id, name: "n", version: "1" }, id).ok, false, id);
});

test("main and the Python tools stay inside the plugin's folder", () => {
  const ok = (raw) => validateManifest({ id: "p", name: "P", version: "1", ...raw }, "p").ok;
  for (const main of ["index.mjs", "./index.mjs", "lib/main.mjs"]) assert.equal(ok({ main }), true, main);
  for (const main of ["../other/index.mjs", "lib/../../x.mjs", "/abs.mjs", "C:/x.mjs", "index.mjs:hidden", "lib\\x.mjs", 5]) {
    assert.equal(ok({ main }), false, String(main));
  }
  assert.equal(ok({ contributes: { pythonTools: ["tool.py"] } }), true);
  assert.equal(ok({ contributes: { pythonTools: ["../../tools/x.py"] } }), false);
  assert.equal(insidePath("a/./b"), false);
});
