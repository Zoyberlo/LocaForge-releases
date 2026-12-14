// The recommendation as a structured DATA object (flags/enums only, no prose) — the single source consumed
// by BOTH the GUI (gui/src/GamePage.svelte: `supported` decides the "not supported" verdict) and the CLI
// (src/report.mjs formats it via recommend.mjs). This ends the old duplication where recommend.mjs and the GUI game page each re-derived the
// recommendation and had drifted (the CLI lacked an Unreal branch). Each built-in engine detector wires the
// matching function below as its `recommend`.

const isUk = (c) => /^uk(?:[-_]|$)/i.test(c);
const someUk = (locales) => (locales || []).some(isUk);

/** Unity → the runtime overlay LocaForge installs (BepInEx + XUnity.AutoTranslator). */
export function recoUnity(facts) {
  const loc = facts?.localization || {};
  const backend = facts?.unity?.scriptingBackend || "";
  return {
    supported: true, engine: "Unity", backend,
    loaderKind: backend === "IL2CPP" ? "il2cpp" : backend === "Mono" ? "mono" : "unknown",
    addressables: /Addressables/i.test(loc.storage || ""),
    alreadyHas: someUk(loc.locales),
    version: facts?.unity?.version || "", system: loc.system || "Unknown",
  };
}

/** Unreal → .locres editing + override .pak; flags the encrypted/IoStore/already-has cases. No Paks at all (Unreal 3:
 *  .upk packages — Alice: Madness Returns, Borderlands 2) → not supported: there is no .locres to read or pak to add;
 *  `reason` = why, for the verdict ("ue3"). */
export function recoUnreal(facts) {
  const loc = facts?.localization || {};
  const ue3 = facts?.unreal?.generation === 3;
  return {
    supported: !!facts?.unreal?.paksDir, unreal: true, engine: "Unreal", ...(ue3 ? { generation: 3, reason: "ue3" } : {}),
    packaging: facts?.unreal?.packaging || "pak",
    iostore: /iostore/i.test(facts?.unreal?.packaging || ""),
    encrypted: !!loc.encrypted,
    alreadyHas: someUk(loc.locales),
  };
}

/** Godot → override .pck; distinguishes "has separable translations" from "text baked into scenes". A Godot 3 game (pack
 *  format 1, a 3.x header) → not supported, `reason: "godot3"`: its compiled translations (PHashTranslation, Godot 3's
 *  Translation) are neither read nor written yet, and no Godot 3 game was at hand to check a writer against (6b #7). */
export function recoGodot(facts) {
  const loc = facts?.localization || {};
  const version = loc.godotVersion || facts?.godot?.godotVersion || "";
  const format = loc.packFormat ?? facts?.godot?.packFormat ?? null;
  const major = Number(String(version).split(".")[0]);
  const godot3 = (format != null && format < 2) || (major > 0 && major < 4);
  return {
    // an encrypted .pck directory: the extraction and the install refuse it (src/godot: dirEncrypted) — inventory 18 #7
    supported: !godot3 && !loc.dirEncrypted, godot: true, engine: "Godot",
    ...(godot3 ? { generation: 3, reason: "godot3" } : loc.dirEncrypted ? { reason: "godot-encrypted", encryptedDir: true } : {}),
    version,
    hasTranslations: (loc.locales || []).length > 0,
    alreadyHas: someUk(loc.locales),
  };
}

/** NetEase Messiah (Where Winds Meet) → named, not supported: its text is in .mpk packs LocaForge doesn't read. */
export function recoMessiah() {
  return { supported: false, engine: "Messiah", reason: "messiah" };
}
