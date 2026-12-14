// The order lines are shown in (DEF-266, 2026-12-13): the game's own where it means something, KEY order for a group the
// game stores scrambled (a hash table: Unreal's .locres, Godot's .translation, Team Cherry's sheets). Applied in the
// view — source.json keeps the game's order.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as store from "../src/translate/store.mjs";
import { naturalCompare, keyOrder, scrambleOf, orderOf, shownEntries } from "../src/translate/order.mjs";
import { lineId } from "../src/agent/lines.mjs";
import { ROOT } from "../src/root.mjs";

const made = [];
after(() => {
  for (const A of made) for (const d of [store.paths(A).dir, path.join(ROOT, "projects", "_backups", A)]) fs.rmSync(d, { recursive: true, force: true });
});
const g = (keys, system) => ({ file: "G", ...(system ? { system } : {}), entries: keys.map((key) => ({ key, source: key.toLowerCase() })) });

test("key order: numbers as numbers, a name kept with its parts", () => {
  // Silksong's General sheet as the game holds it (2026-12-13)
  const raw = ["DEMO_END_MESSAGE", "GAME_TITLE", "PROLOGUE_EXCERPT_02", "ACT_3_SUPER", "SAVE_WARNING", "HORNET_NAME", "ACT_2_SUPER",
    "CONTROL_PROMPT", "ACT_2_NAME", "PROLOGUE_EXCERPT_AUTHOR", "ACT_1_SUPER", "PROLOGUE_EXCERPT_03", "PROLOGUE_EXCERPT_01", "ACT_1_NAME",
    "ACT_3_NAME", "PROLOGUE_EXCERPT_04", "PROLOGUE_EXCERPT_05"];
  assert.deepEqual([...raw].sort(keyOrder), ["ACT_1_SUPER", "ACT_1_NAME", "ACT_2_SUPER", "ACT_2_NAME", "ACT_3_SUPER", "ACT_3_NAME",
    "CONTROL_PROMPT", "DEMO_END_MESSAGE", "GAME_TITLE", "HORNET_NAME", "PROLOGUE_EXCERPT_01", "PROLOGUE_EXCERPT_02", "PROLOGUE_EXCERPT_03",
    "PROLOGUE_EXCERPT_04", "PROLOGUE_EXCERPT_05", "PROLOGUE_EXCERPT_AUTHOR", "SAVE_WARNING"]);
  // a title card top → name → bottom; a journal entry name → description → note; numbers by value
  assert.deepEqual(["ABYSS_SUB", "ABYSS_MASS_MAIN", "ABYSS_MAIN", "ABYSS_SUPER"].sort(keyOrder), ["ABYSS_SUPER", "ABYSS_MAIN", "ABYSS_SUB", "ABYSS_MASS_MAIN"]);
  assert.deepEqual(["NOTE_MOTH", "DESC_MOTH", "NAME_MOTH", "NAME_ANT"].sort(keyOrder), ["NAME_ANT", "NAME_MOTH", "DESC_MOTH", "NOTE_MOTH"]);
  assert.deepEqual(["TALK_10", "TALK_2", "TALK_02", "TALK_1"].sort(keyOrder), ["TALK_1", "TALK_2", "TALK_02", "TALK_10"]);
  assert.ok(naturalCompare("Q9", "Q10") < 0 && naturalCompare("a", "A") === 0);
});

test("scrambled or not: numbered series out of order, a hashed system always", () => {
  assert.deepEqual(scrambleOf(["T_2", "T_1", "Q1_DESC", "Q2_DESC", "X_5", "LONE_1", "plain"]), { series: 2, out: 1 });   // T_ goes down; a lone key is no series
  // the game's order kept: series in order, too few series, or few out of order (Echoes: 49 of 603)
  assert.equal(orderOf(g(["A_1", "A_2", "B_1", "B_2", "C_1", "C_2"])).by, "game");
  assert.equal(orderOf(g(["A_2", "A_1", "B_2", "B_1"])).by, "game", "two series are too few to judge");
  assert.equal(orderOf(g(["A_1", "A_2", "B_1", "B_2", "C_1", "C_2", "D_2", "D_1"])).by, "game", "1 of 4 is not > 30 %");
  // scrambled: the key order
  const s = g(["C_2", "A_2", "B_1", "A_1", "C_1", "B_2", "INTRO"]);
  assert.deepEqual(orderOf(s), { by: "key", why: "scrambled", series: 3, out: 2 });   // A and C go down, B doesn't
  assert.deepEqual(shownEntries(s).map((e) => e.key), ["A_1", "A_2", "B_1", "B_2", "C_1", "C_2", "INTRO"]);
  // Team Cherry's sheets: always (its tools write a hashed order — even a sheet with no numbered key)
  assert.deepEqual(orderOf(g(["Z", "A"], "tc")), { by: "key", why: "system", series: 0, out: 0 });
  const keep = g(["B", "A"]);
  assert.equal(shownEntries(keep), keep.entries, "the game's order: the same array");
});

test("the view shows a scrambled group in key order; the stored source and the line ids are untouched", () => {
  const A = `_test_order_${process.pid}`;
  made.push(A);
  store.setSource(A, "Order Test", { source: "en", files: [
    { file: "Dialogue", entries: ["L_3", "L_1", "L_10", "L_2", "M_2", "M_1", "N_2", "N_1"].map((key) => ({ key, source: `text ${key}` })) },
    { file: "Menu", entries: ["QUIT", "PLAY", "OPTIONS"].map((key) => ({ key, source: key })) },
    { file: "Sheet", system: "tc", entries: ["ACT_1_NAME", "ACT_1_SUPER"].map((key) => ({ key, source: key })) }] });
  store.setEntry(A, "uk", "Dialogue", "L_1", "один");
  const v = store.buildView(A, "uk");
  const [dia, menu, sheet] = v.files;
  assert.deepEqual(dia.entries.map((e) => e.key), ["L_1", "L_2", "L_3", "L_10", "M_1", "M_2", "N_1", "N_2"]);
  assert.deepEqual(dia.order, { by: "key", why: "scrambled", series: 3, out: 3 });
  assert.equal(dia.entries[0].target, "один", "the translation goes with its line");
  assert.deepEqual(menu.entries.map((e) => e.key), ["QUIT", "PLAY", "OPTIONS"], "no series: the game's order");
  assert.equal(menu.order, undefined);
  assert.deepEqual(sheet.entries.map((e) => e.key), ["ACT_1_SUPER", "ACT_1_NAME"]);
  assert.equal(sheet.order.why, "system");
  assert.deepEqual(store.getSource(A).files[0].entries.map((e) => e.key), ["L_3", "L_1", "L_10", "L_2", "M_2", "M_1", "N_2", "N_1"], "stored as the game has it");
  assert.equal(lineId("Dialogue", "L_1", "text L_1"), lineId("Dialogue", dia.entries[0].key, dia.entries[0].source));
});
