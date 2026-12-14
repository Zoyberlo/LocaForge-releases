// A tooltip for screen readers follows the tip (DEF-259, 2026-12-12): gui/src/lib/tiplabel.js on stand-in elements.
import { test } from "node:test";
import assert from "node:assert/strict";
import { labelTip, labelTips, TIP_MARK } from "../gui/src/lib/tiplabel.js";

const el = (attrs = {}, text = "", kids = []) => {
  const a = new Map(Object.entries(attrs));
  const node = {
    textContent: text, kids,
    getAttribute: (k) => (a.has(k) ? a.get(k) : null), hasAttribute: (k) => a.has(k),
    setAttribute: (k, v) => a.set(k, String(v)), removeAttribute: (k) => a.delete(k),
    matches: (sel) => sel === "[data-tip]" && a.has("data-tip"),
    querySelectorAll: () => kids.flatMap((k) => [k, ...k.querySelectorAll()]).filter((k) => k.hasAttribute("data-tip") || k.hasAttribute(TIP_MARK)),
  };
  return node;
};

test("an icon gets the tip as its name, and follows it when the tip changes", () => {
  const b = el({ "data-tip": "Needs an AI" }, "⋯");
  labelTip(b);
  assert.equal(b.getAttribute("aria-label"), "Needs an AI");
  b.setAttribute("data-tip", "Ask the AI");                 // Ollama answered: the tip changed
  labelTip(b);
  assert.equal(b.getAttribute("aria-label"), "Ask the AI");   // before: the first tip stayed for good
  b.removeAttribute("data-tip");
  labelTip(b);
  assert.equal(b.hasAttribute("aria-label"), false);
  assert.equal(b.hasAttribute(TIP_MARK), false);
});

test("a worded button keeps its words as its name; the tip is its description", () => {
  const b = el({ "data-tip": "Needs an AI: a local model…" }, "Ask for variants");
  labelTip(b);
  assert.equal(b.hasAttribute("aria-label"), false);          // before: the label hid «Ask for variants»
  assert.equal(b.getAttribute("aria-description"), "Needs an AI: a local model…");
  b.setAttribute("data-tip", "The AI helper gives up to 3 variants");
  labelTip(b);
  assert.equal(b.getAttribute("aria-description"), "The AI helper gives up to 3 variants");
  const n = el({ "data-tip": "Proofread at stage 3" }, "✓3");    // a digit is a word too
  labelTip(n);
  assert.equal(n.getAttribute("aria-description"), "Proofread at stage 3");
});

test("a label the markup gives itself is never touched; a subtree is walked", () => {
  const own = el({ "data-tip": "tip", "aria-label": "Own name" }, "");
  const icon = el({ "data-tip": "Close" }, "✕");
  const box = el({}, "", [own, el({}, "", [icon])]);
  labelTips(box);
  assert.equal(own.getAttribute("aria-label"), "Own name");
  assert.equal(own.hasAttribute(TIP_MARK), false);
  assert.equal(icon.getAttribute("aria-label"), "Close");
});
