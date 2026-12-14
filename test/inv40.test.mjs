// Inventory 40 (2026-12-12): the editor's helper modules (gui/src/lib). Each case failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTranslatable } from "../gui/src/lib/text.js";
import { hasWords } from "../src/qa/checks.mjs";
import { confirmDialog, closeModal, modal } from "../gui/src/lib/notify.js";
import { sanitizeThemeCss } from "../gui/src/lib/theme.js";
import { diffWords } from "../gui/src/lib/tmdiff.js";
import { fill } from "../gui/src/lib/fill.js";
import { spellTokens, slipVariants } from "../gui/src/lib/spelltext.js";
import { get } from "svelte/store";

globalThis.window ??= {};                                  // lib/api.js reads window.__TAURI__ when it is imported
const { pollJob } = await import("../gui/src/lib/api.js");

test("inventory 40: the editor's 'technical' and the checks' 'no words' are one rule", () => {
  for (const s of ["[Not enough gold]", "[Press E to open]", "a < b and c > d", "{Hello World}", "[: Hello]", "$name$", "$Hello$",
    "<b>{0}</b>", "[pause .5/][sl]", "%s / %d", "Start <b>game</b>", "[E] Open", "{Asset.Value0} %"])
    assert.equal(isTranslatable(s), hasWords(s), s);
  assert.equal(isTranslatable("[Not enough gold]"), true);
  assert.equal(isTranslatable("$name$"), false);
});

test("inventory 40: an answer is for its own dialog — a held Enter never answers the next one", async () => {
  const a = confirmDialog("A"), b = confirmDialog("B");
  const shownA = get(modal);
  closeModal(true, shownA);
  closeModal(true, shownA);                       // the key's repeat, aimed at A: B stays open
  assert.equal(await a, true);
  assert.equal(get(modal)?.msg, "B");
  closeModal(false, get(modal));
  assert.equal(await b, false);
});

test("inventory 40: a theme keeps its last declaration and a value with ; inside parentheses", () => {
  assert.equal(sanitizeThemeCss(":root{--a:red;--b:blue}"), ":root{--a: red;--b: blue;}");
  assert.equal(sanitizeThemeCss("--bg: url(data:image/png;base64,AAAA); --x: calc(var(--y) + 2px)"),
    ":root{--bg: url(data:image/png;base64,AAAA);--x: calc(var(--y) + 2px);}");
  assert.equal(sanitizeThemeCss("--a: red} body{background:blue"), ":root{--a: red;}");   // nothing leaves :root
  assert.equal(sanitizeThemeCss("body { color: red }"), "");
});

test("inventory 40: polling says the server's refusal at once", { timeout: 30000 }, async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "no such game" }), { status: 404 });
    await assert.rejects(pollJob("/api/x", null, { intervalMs: 1 }), (e) => e.status === 404 && e.message === "no such game");
    globalThis.fetch = async () => new Response("<html>Bad gateway</html>", { status: 502 });
    await assert.rejects(pollJob("/api/x", null, { intervalMs: 1 }), (e) => e.status === 502 && e.message === "HTTP 502");
  } finally { globalThis.fetch = real; }
});

test("inventory 40: small ones — CJK diff, fill, spelling's Ъ and ʼ", () => {
  const d = diffWords("我喜欢苹果", "我喜欢香蕉");
  assert.equal(d.filter((x) => !x.d).map((x) => x.t).join(""), "我喜欢");
  assert.equal(fill("{a} {b}", { a: "{b}", b: "X" }), "{b} X");
  assert.equal(fill("{n} left, {m}", { n: undefined }), " left, {m}");
  assert.ok(slipVariants("ОБЪЄКТ").includes("ОБ'ЄКТ"));
  assert.deepEqual(spellTokens("ʼслово").map((t) => t.w), ["слово"]);
  assert.deepEqual(spellTokens("мʼясо").map((t) => t.w), ["мʼясо"]);
});
