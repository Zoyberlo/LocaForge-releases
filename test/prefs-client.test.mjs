// gui/src/lib/prefs.js is plain browser JS (fetch + localStorage) — drive it in Node with small fakes.
import { test } from "node:test";
import assert from "node:assert/strict";

function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}
let n = 0;
const freshModule = () => import(`../gui/src/lib/prefs.js?case=${++n}`);   // module state is per import
const flush = () => new Promise((r) => setTimeout(r, 10));

test("server prefs win over this origin's localStorage, and are mirrored into it", async () => {
  globalThis.localStorage = fakeStorage({ lang: "en", "lf.theme": "light", unrelated: "x" });
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ prefs: { lang: "uk", "lf.favorites": "[\"1\"]" } }) });
  const p = await freshModule();
  await p.initPrefs();
  assert.equal(p.getPref("lang"), "uk");
  assert.equal(p.getPref("lf.theme", "dark"), "dark", "a pref only this origin had is NOT resurrected");
  assert.equal(localStorage.getItem("lang"), "uk");
  assert.equal(localStorage.getItem("lf.favorites"), "[\"1\"]");
});

test("first run with nothing to import (fresh): this origin's values are adopted and uploaded", async () => {
  globalThis.localStorage = fakeStorage({ lang: "uk", "lf.engineFilter": "Unity", other: "skip" });
  const posts = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (opts.method === "POST") { posts.push(JSON.parse(opts.body).set); return { ok: true, json: async () => ({}) }; }
    return { ok: true, json: async () => ({ prefs: {}, fresh: true }) };
  };
  const p = await freshModule();
  await p.initPrefs();
  assert.equal(p.getPref("lang"), "uk");
  assert.deepEqual(posts, [{ lang: "uk", "lf.engineFilter": "Unity" }]);
});

test("a server that never answers can't keep the window blank: falls back to localStorage after the timeout", async () => {
  globalThis.localStorage = fakeStorage({ lang: "uk" });
  globalThis.fetch = (url, { signal } = {}) => new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  const p = await freshModule();
  const t0 = Date.now();
  await p.initPrefs(60);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(p.getPref("lang"), "uk");
});

test("setPref: sends only real changes, in order; writes before init stay local", async () => {
  globalThis.localStorage = fakeStorage({});
  const posts = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (opts.method === "POST") { posts.push(JSON.parse(opts.body).set); return { ok: true, json: async () => ({}) }; }
    return { ok: true, json: async () => ({ prefs: { lang: "en" } }) };
  };
  const p = await freshModule();
  p.setPref("lang", "de");                         // module-init style write, before initPrefs → local only
  await p.initPrefs();
  assert.equal(p.getPref("lang"), "en", "the server copy wins over pre-init writes");
  p.setPref("lang", "en");                         // unchanged → not sent
  p.setPref("lf.favorites", "[\"7\"]");
  p.setPref("lf.favorites", "[]");
  p.setPref("lf.theme", null);                     // removing an absent key → not sent
  await flush();
  assert.deepEqual(posts, [{ "lf.favorites": "[\"7\"]" }, { "lf.favorites": "[]" }]);
});
