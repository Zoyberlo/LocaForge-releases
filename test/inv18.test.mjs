// Inventory 18 (2026-12-05): engine and localization detection — each test failed before its fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { libraryPathsOf, parseAcfText } from "../src/detect/steam.mjs";
import { unityClaim, godotClaim, quickUnity, quickUnreal, quickGodot, findUnityDataDir, detectEngine } from "../src/detect/engine.mjs";
import { detectGodotLocalization } from "../src/detect/godot-localization.mjs";
import { detectLocalization } from "../src/detect/unity-localization.mjs";
import { recoGodot } from "../src/detect/reco.mjs";

const T = fs.mkdtempSync(path.join(os.tmpdir(), "lf-inv18-"));
let n = 0;
/** A game folder from { "rel/path": content | null (a folder) }. */
function game(files) {
  const root = path.join(T, `g${n++}`);
  for (const [rel, data] of Object.entries(files)) {
    const p = path.join(root, ...rel.split("/"));
    if (data === null) { fs.mkdirSync(p, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
  return root;
}
const GDPC = 0x43504447;
const embeddedExe = () => { const t = Buffer.alloc(12); t.writeBigInt64LE(0n, 0); t.writeUInt32LE(GDPC, 8); return Buffer.concat([Buffer.from("MZ"), t]); };

// ── Steam's files (#1, #8, #12) ──
test("inventory 18 #1: a library under a Cyrillic path is read whole (the VDF is UTF-8)", () => {
  const vdf = Buffer.from('"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"D:\\\\Бібліотека Games"\n\t\t"apps"\n\t\t{\n\t\t\t"228980"\t\t"123456"\n\t\t}\n\t}\n}\n', "utf8");
  assert.deepEqual(libraryPathsOf(vdf.toString("utf8")), ["D:\\Бібліотека Games"]);
});

test("inventory 18 #12: the old libraryfolders.vdf (numbered keys) still names its libraries", () => {
  const vdf = '"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t\t"1600000000"\n\t"ContentStatsID"\t\t"-123"\n\t"1"\t\t"D:\\\\SteamLibrary"\n}\n';
  assert.deepEqual(libraryPathsOf(vdf), ["D:\\SteamLibrary"]);
});

test("inventory 18 #1 / #8: an appmanifest's non-ASCII installdir and an escaped quote in the name", () => {
  // review 8: a hand-edited single-backslash path stays as written; Steam's own doubled backslash is undone
  assert.deepEqual(libraryPathsOf(String.raw`"libraryfolders" { "0" { "path" "D:\Steam\new" } "1" { "path" "E:\\Lib" } }`),
    [String.raw`D:\Steam\new`, String.raw`E:\Lib`]);
  const acf = Buffer.from('"AppState"\n{\n\t"appid"\t\t"1002"\n\t"name"\t\t"The \\"Best\\" Gäme™"\n\t"installdir"\t\t"Ünïcode Gäme"\n\t"buildid"\t\t"77"\n}\n', "utf8");
  const a = parseAcfText(acf.toString("utf8"));
  assert.deepEqual(a, { appid: "1002", name: 'The "Best" Gäme™', installDir: "Ünïcode Gäme", buildid: "77" });
});

// ── a Unity app beside an Unreal game ──
test("DEF-280: a Unity art book one level down doesn't make an Unreal game Unity (Echoes of Aincrad)", () => {
  const bonus = { "Bonus Contents App/Bonus Contents App_Data/globalgamemanagers": "6000.0.59f2", "Bonus Contents App/Bonus Contents App_Data/Managed/a.dll": "", "Bonus Contents App/UnityPlayer.dll": "" };
  const ue = game({ "EoA.exe": "MZ", "EoA/Content/Paks/pakchunk0-WindowsClient.pak": "", "EoA/Binaries/Win64/EoA-Win64-Shipping.exe": "MZ", ...bonus });
  assert.equal(unityClaim(ue), null);
  assert.equal(quickUnity(ue), null);
  assert.equal(quickUnreal(ue), "Unreal");
  assert.equal(detectEngine(ue).engine.name, "Unreal");
  assert.equal(quickUnity(game(bonus)), "Unity", "without an Unreal project beside it, a nested build is still the game");
});

// ── the quick tags agree with the claims (#2) ──
test("inventory 18 #2: the list's quick tag finds what the analysis finds", () => {
  const nested = game({ "Launcher.exe": "MZ", "Build/G_Data/globalgamemanagers": "2021.3.1f1", "Build/G_Data/Managed/a.dll": "" });
  assert.equal(unityClaim(nested)?.engine.name, "Unity");
  assert.equal(quickUnity(nested), "Unity");
  const emb = game({ "Game.exe": embeddedExe() });
  assert.equal(godotClaim(emb)?.engine.name, "Godot");
  assert.equal(quickGodot(emb), "Godot");
  const fileNamed = game({ "foo_Data": "not a folder", "foo.exe": "MZ" });
  assert.equal(unityClaim(fileNamed), null);
  assert.equal(quickUnity(fileNamed), null);
});

test("inventory 18 #2, seen in the author's library: an extra beside the game is not the game", () => {
  // ELDEN RING NIGHTREIGN: a Unity artbook app in ArtbookOST/; Darkest Dungeon: a Godot mod manager exe at the root
  const artbook = game({ "Game/nightreign.exe": "MZ", "ArtbookOST/Digital Artbook & Mini Soundtrack_Data/globalgamemanagers": "2022.3.1f1" });
  assert.equal(unityClaim(artbook), null);
  assert.equal(quickUnity(artbook), null);
  const modManager = game({ "DD1 Mod Manager.exe": embeddedExe(), "_windows/Darkest.exe": "MZ" });
  assert.equal(godotClaim(modManager), null);
  assert.equal(quickGodot(modManager), null);
});

// ── a .pck that isn't Godot's (#3) ──
test("inventory 18 #3: a Wwise / empty .pck is not a Godot game", () => {
  const wwise = game({ "Game.exe": "MZ", "Audio.pck": "RIFFnotgodot" });
  assert.equal(godotClaim(wwise), null);
  assert.equal(quickGodot(wwise), null);
  assert.equal(godotClaim(game({ "a.pck": "" })), null);
});

// ── a *_Data folder that isn't Unity's (#4), a trailing separator (#5), GameAssembly.dll of another folder (#6) ──
test("inventory 18 #4: an Unreal game's Saved_Data folder doesn't make it Unity", () => {
  const ue = game({ "G/Content/Paks/a.pak": "x", "G-Win64-Shipping.exe": "MZ", "Saved_Data": null });
  assert.equal(unityClaim(ue), null);
  assert.equal(quickUnity(ue), null);
});

test("inventory 18 #5: a data folder given with a trailing separator", () => {
  const root = game({ "X_Data/globalgamemanagers": "2021.3.1f1", "X_Data/Managed/a.dll": "" });
  const dataDir = path.join(root, "X_Data");
  assert.ok(findUnityDataDir(dataDir + path.sep));
  assert.equal(unityClaim(dataDir + path.sep)?.engine.name, "Unity");
});

test("inventory 18 #6: Mono or IL2CPP is read next to the data folder found", () => {
  const root = game({ "GameAssembly.dll": "x", "Sub/G_Data/globalgamemanagers": "2021.3.1f1", "Sub/G_Data/Managed/a.dll": "" });
  assert.equal(unityClaim(root).unity.scriptingBackend, "Mono");
});

// ── a Godot .pck with an encrypted directory (#7) ──
test("inventory 18 #7: an encrypted .pck directory is said, and not supported", () => {
  const h = Buffer.alloc(160, 0x5a);
  h.writeUInt32LE(GDPC, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(4, 8); h.writeUInt32LE(2, 12); h.writeUInt32LE(0, 16);
  h.writeUInt32LE(1, 20);                                              // PACK_DIR_ENCRYPTED
  h.writeBigInt64LE(160n, 24); h.writeBigInt64LE(0n, 32);
  const root = game({ "Game.exe": "MZ", "Game.pck": h });
  const claim = godotClaim(root);
  const loc = detectGodotLocalization(claim.godot);
  assert.equal(loc.dirEncrypted, true);
  assert.match(loc.system, /encrypted/i);
  const reco = recoGodot({ localization: loc, godot: claim.godot });
  assert.equal(reco.supported, false);
  assert.equal(reco.reason, "godot-encrypted");
});

// ── language words in art file names (#10) ──
test("inventory 18 #10: a language word inside an art file's name is no locale", () => {
  const root = game({
    "G_Data/globalgamemanagers": "2021.3.1f1", "G_Data/Managed/a.dll": "",
    "German_Shepherd.png": "x", "Greek_column.png": "x", "Polish_it.png": "x",
    "G_Data/Resources/Text/Is_no_one.txt": "x",
    "G_Data/StreamingAssets/English.json": "{}", "G_Data/StreamingAssets/ui_french.json": "{}",
    "G_Data/StreamingAssets/Ukrainian_Font.ttf": "x",
    // review 8: other data files and folders keep naming their language
    "G_Data/StreamingAssets/Text_German.dat": "x", "G_Data/StreamingAssets/Dialogue_Spanish/a.txt": "x",
  });
  const loc = detectLocalization({ dataDir: path.join(root, "G_Data"), scriptingBackend: "Mono" });
  assert.deepEqual(loc.locales, ["de", "en", "es", "fr"]);
});
