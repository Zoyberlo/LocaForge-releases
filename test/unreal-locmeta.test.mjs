// A new culture in an Unreal game's language list (roadmap R2): UE offers — and checks a requested culture against — the
// compiled cultures of `Localization/<Target>/<Target>.locmeta` when the file has the list (v1+). An install into a NEW
// culture puts a copy with that culture added into our _P.pak, read back; a slot, a v0 file or a mod's file is left alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseLocmeta, readLocmeta, locmetaWithCulture } from "../src/unreal/pakextract.mjs";
import { writePak, readPakFlatLite, readRecordFile } from "../src/unreal/pak.mjs";
import { serializeLocres } from "../src/unreal/locres.mjs";
import { installUnreal, uninstallUnreal, buildUnrealPatch } from "../src/unreal/pakinstall.mjs";

const MAGIC = Buffer.from("4fee4ca1684855836c4c46bd70da507c", "hex");
const fstr = (s, wide = false) => {
  if (wide) { const b = Buffer.from(s + "\0", "utf16le"); const n = Buffer.alloc(4); n.writeInt32LE(-(s.length + 1)); return Buffer.concat([n, b]); }
  const b = Buffer.from(s + "\0", "utf8"); const n = Buffer.alloc(4); n.writeInt32LE(b.length); return Buffer.concat([n, b]);
};
/** A .locmeta as UE writes it: v1 adds the compiled cultures, v2 a bIsUGC bool (4 bytes) after them. */
const locmeta = (version, native, compiled = [], { wide = false, ugc = 0 } = {}) => {
  const parts = [MAGIC, Buffer.from([version]), fstr(native, wide), fstr(`${native}/Game.locres`, wide)];
  if (version >= 1) { const n = Buffer.alloc(4); n.writeInt32LE(compiled.length); parts.push(n, ...compiled.map((c) => fstr(c, wide))); }
  if (version >= 2) { const b = Buffer.alloc(4); b.writeUInt32LE(ugc); parts.push(b); }
  return Buffer.concat(parts);
};
const LOCRES = serializeLocres({ version: 3, namespaces: [{ hash: Buffer.from([1, 2, 3, 4]), name: "NS", keys: [
  { hash: Buffer.from([5, 6, 7, 8]), name: "Play", srcHash: 0x1111, value: "Play" }] }] });

test("locmetaWithCulture appends the culture to the compiled list and keeps every other byte", () => {
  const v1 = locmeta(1, "en", ["de", "en", "fr"]);
  const out = locmetaWithCulture(v1, "uk");
  assert.deepEqual(parseLocmeta(out), { nativeCulture: "en", compiledCultures: ["de", "en", "fr", "uk"] });
  assert.equal(out.length, v1.length + 7, "a count stays 4 bytes; + the FString \"uk\"");
  assert.equal(locmetaWithCulture(out, "uk"), null, "listed now: nothing to change");

  const v2 = locmeta(2, "en-US", ["en-US", "uk-UA"], { ugc: 1 });             // UE 5 (VOIN, Far Far West)
  const out2 = locmetaWithCulture(v2, "uk");
  assert.deepEqual(parseLocmeta(out2).compiledCultures, ["en-US", "uk-UA", "uk"]);
  assert.deepEqual(out2.subarray(-4), v2.subarray(-4), "bIsUGC kept after the list");

  const wide = locmeta(1, "ko", ["ko", "en"], { wide: true });
  assert.deepEqual(parseLocmeta(locmetaWithCulture(wide, "uk")).compiledCultures, ["ko", "en", "uk"], "UTF-16 entries kept as they are");
  assert.equal(readLocmeta(wide).compiledCultures.length, 2);
});

test("locmetaWithCulture changes nothing for a listed culture, a v0 file, an empty list or something else", () => {
  assert.equal(locmetaWithCulture(locmeta(1, "en", ["en", "UK"]), "uk"), null, "case does not matter");
  assert.equal(locmetaWithCulture(locmeta(0, "en"), "uk"), null, "v0: the engine scans the culture folders");
  assert.equal(readLocmeta(locmeta(0, "en")), null);
  assert.equal(locmetaWithCulture(locmeta(1, "en", []), "uk"), null, "no list to add to");
  assert.equal(locmetaWithCulture(Buffer.from("not a locmeta file at all"), "uk"), null);
  assert.equal(locmetaWithCulture(Buffer.concat([MAGIC, Buffer.from([1, 0xff, 0xff])]), "uk"), null);   // truncated
  assert.equal(locmetaWithCulture(locmeta(1, "en", ["en"]), ""), null);
});

/** A game with a classic pak: the English .locres + the target's .locmeta, and maybe a mod pak with its own .locmeta. */
function game({ meta = locmeta(1, "en", ["en", "fr"]), modMeta = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-locmeta-"));
  const paks = path.join(dir, "RGame", "Content", "Paks");
  fs.mkdirSync(paks, { recursive: true });
  const files = [{ path: "RGame/Content/Localization/Game/en/Game.locres", data: LOCRES },
    { path: "RGame/Content/Localization/Game/fr/Game.locres", data: LOCRES }];
  if (meta) files.push({ path: "RGame/Content/Localization/Game/Game.locmeta", data: meta });
  fs.writeFileSync(path.join(paks, "pakchunk0-Windows.pak"), writePak(files));
  if (modMeta) {
    fs.mkdirSync(path.join(paks, "~mods"));
    fs.writeFileSync(path.join(paks, "~mods", "Mod.pak"), writePak([{ path: "RGame/Content/Localization/Game/Game.locmeta", data: modMeta }]));
  }
  return { dir, paks };
}
const ourPak = (paks) => path.join(paks, "pakchunk99-WindowsClient_LocaForge_P.pak");
const readOurs = (paks, file) => {
  const rec = readPakFlatLite(ourPak(paks)).records.find((r) => r.path === file);
  return rec ? readRecordFile(ourPak(paks), rec) : null;
};

test("an install into a new culture carries the .locmeta with it, read back; uninstall leaves the game as it was", () => {
  const { dir, paks } = game();
  try {
    const before = fs.readdirSync(paks).sort();
    const r = installUnreal(dir, "", { "NS::Play": "Грати" });
    assert.equal(r.targetCulture, "uk");
    assert.deepEqual(r.locmeta, ["RGame/Content/Localization/Game/Game.locmeta"]);
    assert.deepEqual(parseLocmeta(readOurs(paks, r.locmeta[0])), { nativeCulture: "en", compiledCultures: ["en", "fr", "uk"] });
    assert.ok(readOurs(paks, "RGame/Content/Localization/Game/uk/Game.locres"), "the translation itself");
    assert.equal(uninstallUnreal(dir, "RGame"), true);
    assert.deepEqual(fs.readdirSync(paks).sort(), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a slot, a v0 .locmeta, no .locmeta: the pak carries no .locmeta; a mod's .locmeta is never the base", () => {
  for (const [opts, culture] of [[{}, "fr"], [{ meta: locmeta(0, "en") }, "uk"], [{ meta: null }, "uk"]]) {
    const { dir } = game(opts);
    try {
      const p = buildUnrealPatch(dir, "", { "NS::Play": "Грати" }, { targetCulture: culture });
      assert.deepEqual(p.locmeta, [], JSON.stringify({ culture, meta: !!opts.meta }));
      assert.ok(!p.files.some((f) => f.endsWith(".locmeta")));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const { dir, paks } = game({ meta: null, modMeta: locmeta(1, "en", ["en", "de"]) });
  try {
    assert.deepEqual(buildUnrealPatch(dir, "", { "NS::Play": "Грати" }).locmeta, [], "the mod's list is not the game's");
    assert.ok(fs.existsSync(path.join(paks, "~mods", "Mod.pak")));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
