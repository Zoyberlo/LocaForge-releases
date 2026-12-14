// The CLI analysis report's recommendation (src/detect/recommend.mjs, DEF-15): Unity lists the overlay, and the separate
// «Українська» locale wherever the plugin has an adapter for the game's system on its backend — the support matrix of
// src/install/locale.mjs itself (Mono: Unity Localization, I2, Dialogue System, Team Cherry's; IL2CPP: IL2CPP_ADAPTERS);
// a system with no overlay (Team Cherry's) gets the separate locale alone, as its only route.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatRecommendation } from "../src/detect/recommend.mjs";
import { recoUnity } from "../src/detect/reco.mjs";
import { IL2CPP_ADAPTERS } from "../src/install/locale.mjs";

const unity = (backend, system) => formatRecommendation(recoUnity({ unity: { scriptingBackend: backend, version: "2022.3.1f1" }, localization: { system, locales: ["en"] } }));
const titles = (r) => r.modes.map((m) => m.title);
const SEP = /^Separate locale «Українська»/;

test("Unity Mono: the separate locale is listed for Unity Localization and I2, beside the overlay", () => {
  for (const system of ["Unity Localization (official package)", "I2 Localization (asset)"]) {
    const r = unity("Mono", system);
    assert.equal(r.modes.length, 2, system);
    assert.match(titles(r)[0], /^Runtime overlay/);
    assert.match(titles(r)[1], SEP);
    const m = r.modes[1];
    assert.equal(m.loader, "BepInEx 5 (Mono)");
    assert.match(m.tool, /compiled on this PC/);
    assert.match(m.tool, new RegExp(system.split(" (")[0]));
    assert.ok(m.pros.length && m.cons.length && m.fonts && m.note);
    assert.match(r.modes[0].cons[0], /the separate locale below adds one/, "the overlay no longer says the menu entry can't be had");
    assert.ok(!r.caveats.some((c) => /Dialogue System/.test(c)));
  }
});

test("Unity Mono with a system the analysis can't name: the overlay alone, and Dialogue System pointed to the install's own check", () => {
  const r = unity("Mono", "Unknown/Custom");
  assert.deepEqual(titles(r), ["Runtime overlay (LocaForge installs it)"]);
  assert.equal(r.modes[0].cons[0], "replaces the base language — no separate menu entry");
  assert.ok(r.caveats.some((c) => /Dialogue System/.test(c) && /locaforge slots/.test(c)));
});

test("Unity IL2CPP: the separate locale only for the systems the prebuilt plugin has an adapter for", () => {
  assert.deepEqual([...IL2CPP_ADAPTERS], ["ul"], "this test follows the matrix: update it with a new IL2CPP adapter");
  const ul = unity("IL2CPP", "Unity Localization (official package)");
  assert.match(titles(ul)[1], SEP);
  assert.equal(ul.modes[1].loader, "BepInEx 6 (Unity.IL2CPP, win-x64)");
  assert.match(ul.modes[1].tool, /prebuilt/);
  assert.equal(unity("IL2CPP", "I2 Localization (asset)").modes.length, 1, "no I2 adapter on IL2CPP yet");
  assert.ok(!unity("IL2CPP", "Unknown/Custom").caveats.some((c) => /Dialogue System/.test(c)));
  assert.equal(unity("", "Unity Localization (official package)").modes.length, 1, "an unknown backend: nothing promised");
});

test("Unity Mono with Team Cherry's localization: the separate locale alone — its only route, no overlay", () => {
  const r = unity("Mono", "Team Cherry Localization");
  assert.equal(r.modes.length, 1, "XUnity doesn't see this system's text: the overlay isn't offered");
  const m = r.modes[0];
  assert.match(m.title, SEP);
  assert.match(m.title, /the only route/);
  assert.equal(m.loader, "BepInEx 5 (Mono)");
  assert.match(m.tool, /Team Cherry Localization/);
  assert.ok(m.pros.some((p) => /letters the game's fonts lack/.test(p)), "the plugin brings the missing letters");
  assert.ok(m.pros.some((p) => /look in the game/.test(p)));
  assert.ok(m.cons.some((c) => /no XUnity/.test(c)));
  assert.match(m.note, /without asking/);
  assert.ok(!r.caveats.some((c) => /Check the font/.test(c)), "the plugin adds the letters: no font caveat");
  assert.ok(!r.caveats.some((c) => /Dialogue System/.test(c)));
  // the systems with the overlay keep it, and their wording
  const ul = unity("Mono", "Unity Localization (official package)");
  assert.match(ul.modes[1].title, /optional/);
  assert.ok(ul.caveats.some((c) => /Check the font/.test(c)));
});
