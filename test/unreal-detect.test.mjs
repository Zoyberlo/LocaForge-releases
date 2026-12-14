// Inventory 5a (2026-12-04), the Unreal game as a whole: the game's own Paks folder among other UE programs (DEF-54), the
// game's exe when it isn't `*-Win64-Shipping.exe` (DEF-55), a removal while the game holds our pak (DEF-56), an
// encrypted game's cultures from its project (DEF-57), and our own pak never read as the game's (DEF-58).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePak } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { installUnreal, removeUnrealPak, unrealPakPath } from "../src/unreal/pakinstall.mjs";
import { unrealClaim } from "../src/detect/engine.mjs";
import { detectUnrealLocalization } from "../src/detect/unreal-localization.mjs";
import { findShippingExe } from "../src/unreal/findkey.mjs";
import { callCommand } from "../src/agent/cli.mjs";
import { loadPlugins } from "../src/plugins/load.mjs";
import { getInstaller } from "../src/plugins/registry.mjs";
import * as store from "../src/translate/store.mjs";

const LOCRES = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
  { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 0x1111, value: "Play" }] }] });
const put = (file, data = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "lf-uedetect-"));

test("the game's Paks folder, not a bug reporter's that sorts first (DEF-54)", () => {
  const dir = tmp();
  try {
    put(path.join(dir, "BugReportClient", "Content", "Paks", "BugReportClient.pak"), writePak([{ path: "BugReportClient/Content/Localization/Engine/en/Engine.locres", data: LOCRES }]));
    put(path.join(dir, "BugReportClient", "Binaries", "Win64", "BugReportClient.exe"), "MZ");
    put(path.join(dir, "RGame", "Content", "Paks", "pakchunk0-Windows.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: LOCRES }]));
    put(path.join(dir, "RGame", "Binaries", "Win64", "RGame-Win64-Shipping.exe"), "MZ");
    put(path.join(dir, "RGame.exe"), "MZ");
    const u = unrealClaim(dir).unreal;
    assert.equal(u.project, "RGame");
    assert.equal(u.paksDir, path.join(dir, "RGame", "Content", "Paks"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the game's exe when it isn't named *-Win64-Shipping.exe — never a crash reporter's (DEF-55)", () => {
  const dir = tmp();
  try {
    put(path.join(dir, "Engine", "Binaries", "Win64", "CrashReportClient.exe"), "MZ".padEnd(5000, "x"));
    put(path.join(dir, "P3R", "Binaries", "Win64", "P3R.exe"), "MZ".padEnd(900, "x"));
    put(path.join(dir, "P3R", "Binaries", "Win64", "crashpad_handler.exe"), "MZ".padEnd(9000, "x"));
    put(path.join(dir, "P3R", "Content", "Paks", "P3R.pak"), "");
    assert.equal(findShippingExe(dir), path.join(dir, "P3R", "Binaries", "Win64", "P3R.exe"));
    put(path.join(dir, "P3R", "Binaries", "Win64", "P3R-Win64-Shipping.exe"), "MZ");
    assert.equal(findShippingExe(dir), path.join(dir, "P3R", "Binaries", "Win64", "P3R-Win64-Shipping.exe"), "the shipping exe first, as before");
    const none = tmp();
    try { assert.equal(findShippingExe(none), null); } finally { fs.rmSync(none, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the key search takes the game's own exe, not a companion program's Shipping exe beside it (5a's unconfirmed)", () => {
  const dir = tmp();
  try {
    for (const c of ["AComp", "ZComp"]) put(path.join(dir, c, "Binaries", "Win64", `${c}-Win64-Shipping.exe`), "MZ");
    put(path.join(dir, "RGame", "Binaries", "Win64", "RGame-Win64-Shipping.exe"), "MZ");
    put(path.join(dir, "RGame", "Content", "Paks", "pakchunk0-Windows.pak"), "");
    assert.equal(findShippingExe(dir), path.join(dir, "RGame", "Binaries", "Win64", "RGame-Win64-Shipping.exe"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("our own pak is not the game's: an install into uk doesn't make the game 'already Ukrainian' (DEF-58)", () => {
  const dir = tmp();
  try {
    put(path.join(dir, "RGame", "Content", "Paks", "pakchunk0-Windows.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: LOCRES }]));
    const paksDir = path.join(dir, "RGame", "Content", "Paks");
    const before = detectUnrealLocalization({ paksDir });
    installUnreal(dir, "", { "NS::Play": "Грати" });
    assert.ok(fs.existsSync(unrealPakPath(dir, "RGame")));
    const after = detectUnrealLocalization({ paksDir });
    assert.deepEqual([after.locales, after.ukrainianPresent], [before.locales, false]);
    assert.deepEqual(before.locales, ["en"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an encrypted game's slots: its project's cultures too, never Russian (DEF-57)", async () => {
  // the agent's `slots`, read as the Install tab reads them (gui/src/lib/gameActions.js unrealSlotLocales)
  const api = { get: async (p) => (p === "/api/games" ? [] : p.startsWith("/api/progress") ? { locales: ["de", "en", "ru", "ja"] }
    : { engine: { name: "Unreal" }, unreal: { paksDir: "x" }, localization: { locales: ["en", "fr"] } }), post: async () => ({ eligible: false }) };
  const r = await callCommand(api, { _: ["slots", os.tmpdir()], appid: "_test_ue_slots" });
  assert.deepEqual([r.default, r.slots], ["uk", ["uk", "en", "fr", "de", "ja"]]);
});

// a running game holds its paks open without delete sharing (DEF-56, as DEF-39 for Unity)
test("a removal while the game holds our pak: not removed, said so; once closed, removed", { skip: process.platform !== "win32" && "file locks are Windows'" }, async () => {
  const dir = tmp();
  try {
    put(path.join(dir, "RGame", "Content", "Paks", "pakchunk0-Windows.pak"), writePak([{ path: "RGame/Content/Localization/Game/en/Game.locres", data: LOCRES }]));
    installUnreal(dir, "", { "NS::Play": "Грати" });
    const ours = unrealPakPath(dir, "RGame");
    const { spawn } = await import("node:child_process");
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", `$a=[IO.File]::Open('${ours.replace(/'/g, "''")}','Open','Read','Read'); Write-Output LOCKED; [Console]::In.ReadLine() | Out-Null; $a.Close()`]);
    await new Promise((res, rej) => { child.stdout.on("data", (d) => String(d).includes("LOCKED") && res()); child.on("exit", () => rej(new Error("no lock"))); });
    try {
      const r = removeUnrealPak(dir, "RGame");
      assert.deepEqual(r, { removed: false, failed: [path.basename(ours)] });
      assert.ok(fs.existsSync(ours));
    } finally { child.stdin.end("\n"); await new Promise((res) => child.on("exit", res)); }
    assert.deepEqual(removeUnrealPak(dir, "RGame"), { removed: true, failed: [] });
    assert.ok(!fs.existsSync(ours));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// DEF-56's leftover (the review of the uncommitted fixes, 2026-12-05): one file of the set held, the others went — the game
// could load the `_P.pak` without its IoStore pair (or the pair without the pak) until a retry
test("a removal while the game holds one file of our set: none of the set removed; once closed, all", { skip: process.platform !== "win32" && "file locks are Windows'" }, async () => {
  const { spawn } = await import("node:child_process");
  const dir = tmp(), paksDir = path.join(dir, "RGame", "Content", "Paks");
  const pak = unrealPakPath(null, null, paksDir), set = [pak, pak.replace(/\.pak$/, ".utoc"), pak.replace(/\.pak$/, ".ucas")];
  try {
    for (const held of [set[1], set[0]]) {
      for (const f of set) put(f, "x");
      const child = spawn("powershell.exe", ["-NoProfile", "-Command", `$a=[IO.File]::Open('${held.replace(/'/g, "''")}','Open','Read','Read'); Write-Output LOCKED; [Console]::In.ReadLine() | Out-Null; $a.Close()`]);
      await new Promise((res, rej) => { child.stdout.on("data", (d) => String(d).includes("LOCKED") && res()); child.on("exit", () => rej(new Error("no lock"))); });
      try {
        assert.deepEqual(removeUnrealPak(null, null, paksDir), { removed: false, failed: [path.basename(held)] });
        assert.deepEqual(set.filter((f) => !fs.existsSync(f)), [], `${path.basename(held)} held: the whole set stays`);
      } finally { child.stdin.end("\n"); await new Promise((res) => child.on("exit", res)); }
      assert.deepEqual(removeUnrealPak(null, null, paksDir), { removed: true, failed: [] });
      assert.deepEqual(set.filter((f) => fs.existsSync(f)), [], "closed: the whole set goes");
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// DEF-61's cache: font rows scanned before the mount point was joined may name a font where the engine never looks
test("an Unreal font scan cached before DEF-61 (no version) reads as no scan yet (as does one before the Fonts view); a current one is used", async () => {
  await loadPlugins();
  const appid = `_test_ue_fonts_${process.pid}`, ue = getInstaller("Unreal");
  try {
    store.setSource(appid, "UE fonts", { source: "en", files: [{ file: "Game", entries: [{ key: "NS::A", source: "Play" }] }] });
    const cache = path.join(store.paths(appid).dir, "fonts.json"), rows = [{ path: "RGame/Content/UI/Fonts/Bebas.ufont" }];
    fs.writeFileSync(cache, JSON.stringify({ at: 1, buildid: null, rows: [{ path: "UI/Fonts/Bebas.ufont" }], defaults: [] }));
    assert.equal(ue.cachedFonts({ appid }), null);
    fs.writeFileSync(cache, JSON.stringify({ v: 2, at: 2, buildid: null, rows, defaults: [] }));
    assert.equal(ue.cachedFonts({ appid }), null, "v2 rows carry no kept font for the Fonts view (2026-12-12): scanned again");
    fs.writeFileSync(cache, JSON.stringify({ v: 3, at: 3, buildid: null, rows, defaults: [] }));
    assert.deepEqual(ue.cachedFonts({ appid }).rows, rows);
  } finally { fs.rmSync(store.paths(appid).dir, { recursive: true, force: true }); }
});
