import { test } from "node:test";
import assert from "node:assert/strict";
import { clear, detectEngine, localizationFor, recommendFor, getProvider, getExtractor, getInstaller, quickEngine, matchEndpoint } from "../src/plugins/registry.mjs";
import { createHost } from "../src/plugins/host.mjs";

const host = (id = "test") => createHost(id, { builtins: {}, log: () => {} });
const fresh = (id) => { clear(); return host(id); };

test("engine detector: highest priority wins (override)", () => {
  const base = fresh("builtin");
  base.registerEngineDetector({ name: "Unity", priority: 0, detect: () => ({ engine: { name: "Unity", confidence: "medium", evidence: ["base"] }, unity: {} }) });
  host("plug").registerEngineDetector({ name: "Unity", priority: 100, detect: () => ({ engine: { name: "Unity", confidence: "high", evidence: ["override"] }, unity: { patched: true } }) });
  const claim = detectEngine("/x");
  assert.equal(claim.engine.confidence, "high");
  assert.deepEqual(claim.engine.evidence, ["override"]);
});

test("first non-Unknown claim wins; a null claim is skipped", () => {
  fresh("a").registerEngineDetector({ name: "A", detect: () => null });
  host("b").registerEngineDetector({ name: "B", detect: () => ({ engine: { name: "B", confidence: "high", evidence: [] } }) });
  assert.equal(detectEngine("/x").engine.name, "B");
  clear();
  assert.equal(detectEngine("/x").engine.name, "Unknown");   // nothing registered → Unknown
});

test("override-detect-only plugin falls through to the built-in's localization", () => {
  const base = fresh("builtin");
  base.registerEngineDetector({ name: "Unity", priority: 0, detect: () => ({ engine: { name: "Unity" }, unity: {} }), detectLocalization: () => ({ system: "builtin-loc" }) });
  host("plug").registerEngineDetector({ name: "Unity", priority: 100, detect: () => ({ engine: { name: "Unity" }, unity: {} }) }); // no detectLocalization
  const claim = detectEngine("/x");
  assert.equal(localizationFor(claim.engine.name, {}).system, "builtin-loc");
});

test("recommendFor uses the detector's recommend()", () => {
  fresh("builtin").registerEngineDetector({ name: "Unity", detect: () => ({ engine: { name: "Unity" } }), recommend: () => ({ supported: true, engine: "Unity", loaderKind: "il2cpp" }) });
  assert.equal(recommendFor({ engine: { name: "Unity" } }).loaderKind, "il2cpp");
  assert.equal(recommendFor({ engine: { name: "None" } }).supported, false);
});

test("quickEngine returns the first claiming detector's tag, else Unknown", () => {
  const h = fresh("builtin");
  h.registerEngineDetector({ name: "Unity", detect: () => null, quickDetect: (d) => d.includes("uni") ? "Unity" : null });
  host("p").registerEngineDetector({ name: "X", detect: () => null, quickDetect: () => null });
  assert.equal(quickEngine("/games/unity"), "Unity");
  assert.equal(quickEngine("/games/other"), "Unknown");
});

test("provider / extractor / installer lookup + fallback", () => {
  const h = fresh("builtin");
  h.registerTranslationProvider("deepl", { translate: () => "x", translateMany: () => ["x"] });
  h.registerExtractor("Ren'Py", () => ({ extracting: true }));
  h.registerInstaller("Ren'Py", { install: () => ({ installing: true }) });
  assert.equal(getProvider("deepl").name, "deepl");
  assert.equal(getProvider("nope"), null);
  assert.equal(getExtractor("Ren'Py").fn().extracting, true);
  assert.equal(getInstaller("Ren'Py").install().installing, true);
  assert.equal(getExtractor("Nope"), null);
});

test("endpoints are namespaced /api/x/<id>/ and matched exactly; cannot shadow a core route", () => {
  const h = fresh("myplug");
  h.registerEndpoint("POST", "ping", async (req, res, api) => api.sendJson(res, 200, { ok: true }));
  assert.ok(matchEndpoint("POST", "/api/x/myplug/ping"), "matches its namespaced path");
  assert.equal(matchEndpoint("GET", "/api/x/myplug/ping"), null, "method must match");
  assert.equal(matchEndpoint("POST", "/api/games"), null, "cannot register onto / shadow a core route");
});

test("a malformed registration is skipped, not thrown", () => {
  const h = fresh("bad");
  assert.doesNotThrow(() => h.registerEngineDetector({ name: "NoDetect" }));   // missing detect() → skipped
  assert.equal(detectEngine("/x").engine.name, "Unknown");
});
