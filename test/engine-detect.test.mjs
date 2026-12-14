// Which folder is Unreal (2026-10-10): an Engine folder alone is not — NetEase's Messiah has one (Where Winds Meet) —
// so UE4 / 5 need a project's Content/Paks, a *-Shipping.exe or Engine/Binaries/Win64, and Unreal Engine 3 is told
// apart by <Game>/CookedPC* or Engine/Config/BaseEngine.ini (Borderlands 2, Alice: Madness Returns), with its languages.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unrealClaim, quickUnreal, messiahClaim, quickMessiah } from "../src/detect/engine.mjs";
import { detectUnrealLocalization } from "../src/detect/unreal-localization.mjs";
import { recoUnreal, recoMessiah } from "../src/detect/reco.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-engine-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const game = (name, files) => {
  const root = path.join(tmp, name);
  for (const f of files) {
    const p = path.join(root, ...f.split("/"));
    if (f.endsWith("/")) fs.mkdirSync(p, { recursive: true });
    else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, "x"); }
  }
  return root;
};

test("an Engine folder alone is not Unreal; NetEase Messiah is named", () => {
  const wwm = game("wwm", ["Engine/Binaries/Win64r/wwm.exe", "Engine/Config/Graphics.bin", "Engine/Content/Fonts/", "Resources.mpk", "Resources1.mpk"]);
  assert.equal(unrealClaim(wwm), null);
  assert.equal(quickUnreal(wwm), null);
  assert.equal(messiahClaim(wwm).engine.name, "Messiah");
  assert.equal(quickMessiah(wwm), "Messiah");
  assert.deepEqual(recoMessiah(), { supported: false, engine: "Messiah", reason: "messiah" });
  assert.equal(unrealClaim(game("bare", ["Engine/Content/x.dat"])), null, "nothing else says Unreal");
});

test("Unreal 4 / 5: a project's Paks, a Shipping exe, or Engine/Binaries/Win64", () => {
  const paks = game("ue5", ["Proj/Content/Paks/Proj-Windows.pak", "Proj/Content/Paks/Proj-Windows.utoc", "Engine/Binaries/Win64/x.dll"]);
  const c = unrealClaim(paks);
  assert.equal(c.engine.name, "Unreal");
  assert.equal(c.unreal.packaging, "pak+iostore");
  assert.equal(quickUnreal(paks), "Unreal");
  assert.ok(unrealClaim(game("ship", ["Proj/Binaries/Win64/Proj-Win64-Shipping.exe", "Engine/"])), "the Shipping exe in Binaries");
  assert.ok(unrealClaim(game("win64", ["Engine/Binaries/Win64/x.dll"])), "Engine/Binaries/Win64 (a game not fully installed)");
  assert.equal(messiahClaim(paks), null);
});

test("Unreal Engine 3: told apart, its languages listed, not supported — and why", () => {
  const bl2 = game("bl2", ["Binaries/Win32/Borderlands2.exe", "Engine/Config/BaseEngine.ini", "WillowGame/CookedPCConsole/AkAudio.upk",
    "WillowGame/Localization/INT/WillowMenu.int", "WillowGame/Localization/DEU/WillowMenu.deu", "WillowGame/Localization/TWN/WillowMenu.twn",
    "WillowGame/Localization/FaceFXHintText.ini"]);
  const c = unrealClaim(bl2);
  assert.equal(c.engine.name, "Unreal");
  assert.equal(c.unreal.generation, 3);
  assert.equal(c.unreal.localizationDir, path.join(bl2, "WillowGame", "Localization"));
  assert.equal(quickUnreal(bl2), "Unreal");
  const loc = detectUnrealLocalization(c.unreal);
  assert.deepEqual(loc.locales, ["de", "en", "zh-Hant"]);
  assert.match(loc.system, /Unreal Engine 3/);
  const reco = recoUnreal({ ...c, localization: loc });
  assert.equal(reco.supported, false);
  assert.equal(reco.reason, "ue3");
  assert.equal(unrealClaim(game("ue3ini", ["Engine/Config/BaseEngine.ini"])).unreal.generation, 3, "the engine ini alone");
});
