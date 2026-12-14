// CLI-only prose formatter. The recommendation itself is now a structured DATA object (src/detect/reco.mjs,
// produced by each engine detector's recommend()); this turns those flags into the {summary, modes, caveats}
// text the terminal report renders (src/report.mjs). The GUI renders the same structured object directly, so
// there is one decision source and no duplication.
import { UK_SPECIFIC_GLYPHS } from "./locale-names.mjs";
import { LOCALE_SYSTEMS, IL2CPP_ADAPTERS } from "../install/locale.mjs";

const GLYPHS = UK_SPECIFIC_GLYPHS.join(" ");

// ── the separate locale (roadmap U3, src/install/locale.mjs): LocaForge's plugin gives the game's own language menu
// «Українська». Where it applies, by the support matrix of the code itself: Mono → every system the plugin has an
// adapter for (LOCALE_SYSTEMS: Unity Localization, I2, Dialogue System, Team Cherry's); IL2CPP → IL2CPP_ADAPTERS (Unity
// Localization). A system whose `overlay` is false (Team Cherry's: XUnity doesn't see its text) has the separate locale as
// its ONLY route — the install takes it unasked (`required`, DEF-255) —, so the report lists it alone, without the overlay.
// The analysis only names the system; whether THIS game can have it (the project, its lines, a compiler, another mod's
// BepInEx 6) is the install's own check — `locaforge slots` / the work page's Game tab ──
const SYSTEM_OF = [["ul", /Unity Localization/i, "Unity Localization"], ["i2", /I2 Localization/i, "I2 Localization"],
  ["ds", /Dialogue System/i, "Dialogue System"], ["tc", /Team Cherry/i, "Team Cherry Localization"]];
/** → { id, name, il2cpp, alone, fonts, look } when the game's system and backend can have the separate locale, else
 *  null. `alone` = the system wants no overlay (the separate locale is its only route); `fonts` = the plugin brings the
 *  letters the game's fonts lack; `look` = it sizes the Ukrainian texts (the look in the game). */
function separateLocaleFits(reco) {
  const sys = SYSTEM_OF.find(([, re]) => re.test(reco.system || ""));
  if (!sys) return null;
  const [id, , name] = sys, il2cpp = reco.loaderKind === "il2cpp";
  const fits = il2cpp ? IL2CPP_ADAPTERS.includes(id) : reco.loaderKind === "mono" && id in LOCALE_SYSTEMS;
  const s = LOCALE_SYSTEMS[id] || {};
  return fits ? { id, name, il2cpp, alone: s.overlay === false, fonts: !!s.fonts?.length, look: !!s.look } : null;
}
function separateLocaleMode({ name, il2cpp, alone, fonts, look }) {
  return {
    title: alone ? "Separate locale «Українська» (LocaForge installs it — the only route for this system)"
      : "Separate locale «Українська» (LocaForge installs it with the overlay — optional)",
    tool: `LocaForge.Locale, our BepInEx plugin for ${name} — ${il2cpp ? "prebuilt, shipped with LocaForge" : "compiled on this PC against the game's own DLLs"}`,
    loader: il2cpp ? "BepInEx 6 (Unity.IL2CPP, win-x64)" : "BepInEx 5 (Mono)",
    pros: ["the game's own language menu gets «Українська» — English stays English", "the game's own tables, by key",
      ...(fonts ? [`the letters the game's fonts lack (${GLYPHS}) added by the plugin — no game font changed`] : []),
      ...(look ? ["the look in the game: the Ukrainian texts' size, and a text too wide for the screen made smaller"] : []),
      "left Alt+L switches back and forth", alone ? "removed with one button" : "removed with the overlay, with one button"],
    cons: ["needs the text extracted from the game's tables, from English",
      il2cpp ? "the first start after installing takes a minute or two (BepInEx prepares the game)" : "Windows only (the .NET Framework compiler); not into another mod's BepInEx 6",
      ...(alone ? ["no XUnity beside it: a text the game doesn't take from its tables stays as the game shows it"] : []),
      "checked in a few games — another may behave differently"],
    fonts: fonts ? `The plugin adds what the game's fonts lack of ${GLYPHS} (OFL fonts beside it; the game's own letters where it has them).`
      : `The game's own fonts draw its tables — check them for ${GLYPHS}; the overlay installed alongside brings XUnity's Cyrillic fallback.`,
    note: alone ? "Taken without asking — `locaforge install` / the work page's Game tab; `locaforge slots` says whether this game can have it."
      : "Off by default: tick it on the work page's Game tab, or `locaforge install --separate-locale`; `locaforge slots` says whether this game can have it.",
  };
}

export function formatRecommendation(reco) {
  if (reco?.reason === "godot3") {
    return { supported: false, summary: `Godot ${reco.version || "3"} (.pck format 1) — Godot 3's compiled translations (PHashTranslation) `
      + "are not read or written yet: LocaForge supports Godot 4 games. Nothing can be installed into this one.", modes: [], caveats: [] };
  }
  if (reco?.reason === "godot-encrypted") {
    return { supported: false, summary: `Godot ${reco.version || ""} — the .pck's file list is encrypted (its key is built into the game's exe): `
      + "LocaForge can't read or patch an encrypted pack. Nothing can be installed into this one.", modes: [], caveats: [] };
  }
  if (!reco || reco.supported === false) {
    return { supported: false, summary: `Engine '${reco?.engine || "unknown"}' is not supported yet.`, modes: [], caveats: [] };
  }

  if (reco.unreal) {
    return {
      supported: true,
      summary: `Unreal — text in .locres (${reco.packaging}${reco.encrypted ? ", AES-encrypted" : ""}). ` +
        `Edit .locres → repack as an override _P.pak.`,
      modes: [],
      caveats: [
        reco.alreadyHas ? "Ukrainian already ships with this game." : null,
        reco.encrypted ? "Archives are AES-encrypted — recover the key first (exe scan / memory scan)." : null,
        reco.iostore ? "IoStore packaging (.utoc/.ucas) — repacking is harder than classic .pak." : null,
        `Check the UI font has Cyrillic glyphs (${GLYPHS}); if not, include a font in the patch.`,
      ].filter(Boolean),
    };
  }

  if (reco.described) {
    return {
      supported: true,
      summary: `${reco.name} (${reco.label}) — described by the plugin "${reco.plugin}": the text is read from the game's files, ` +
        "the translation is written over one of the game's languages (removable byte for byte).",
      modes: [],
      caveats: [
        reco.alreadyHas ? "Ukrainian already ships with this game." : null,
        `Check the game's font for ${GLYPHS} in the language you install over.`,
      ].filter(Boolean),
    };
  }

  if (reco.godot) {
    return {
      supported: true,
      summary: `Godot ${reco.version || ""} — text in compiled .translation files (built from CSV/PO). ` +
        (reco.hasTranslations ? "Add a Ukrainian translation via an override .pck." : "No separable translation files found (text may be baked into scenes/scripts)."),
      modes: [],
      caveats: [
        reco.alreadyHas ? "Ukrainian already ships with this game." : null,
        reco.hasTranslations ? null : "No .csv/.po/.translation in the .pck — offline extraction isn't possible; strings are in scenes/scripts.",
        `Godot's default fonts often lack Cyrillic — bundle a .ttf with ${GLYPHS}.`,
      ].filter(Boolean),
    };
  }

  // Unity
  const loader = reco.loaderKind === "il2cpp" ? "BepInEx 6 (Unity.IL2CPP, win-x64)"
    : reco.loaderKind === "mono" ? "BepInEx 5 (Mono)"
      : "BepInEx (backend unknown — verify manually)";
  const sep = separateLocaleFits(reco);
  // Only what LocaForge's Install does (audit bug #4 listed a "separate locale" with no code behind it; since roadmap U3
  // it has code — src/install/locale.mjs — and is listed where it applies, DEF-15)
  const modes = sep?.alone ? [separateLocaleMode(sep)] : [
    {
      title: "Runtime overlay (LocaForge installs it)",
      tool: "BepInEx + XUnity.AutoTranslator with your translation",
      loader,
      pros: ["adds files only — the game's own files stay untouched", "removed with one button", "a Cyrillic TMP font is added"],
      cons: [sep ? "replaces the base language — no separate menu entry (the separate locale below adds one)" : "replaces the base language — no separate menu entry",
        "matches on-screen text, not keys"],
      fonts: "LocaForge installs a TMP font bundle with Cyrillic as a fallback.",
      note: reco.addressables ? "Text is in Addressables — bundles are never patched; the overlay works at runtime." : null,
    },
    ...(sep ? [separateLocaleMode(sep)] : []),
  ];
  const caveats = [];
  if (reco.alreadyHas) caveats.push("Ukrainian already exists in the game — translation may be unnecessary.");
  // the analysis names Unity Localization and I2, never Dialogue System: the eligibility reads the game's DLLs for it
  if (reco.loaderKind === "mono" && !sep) caveats.push("A game on Dialogue System for Unity can have a separate «Українська» locale too — `locaforge slots` (or the work page's Game tab) checks the game's own DLLs.");
  if (!sep?.fonts) caveats.push(`Check the font for glyphs: ${GLYPHS} (absent from the Russian alphabet).`);
  if (reco.addressables) caveats.push("Bundle replacement is reverted by Steam file verification — runtime approach only.");

  return {
    supported: true,
    summary: `Unity ${reco.version || ""} (${reco.backend}); system: ${reco.system}. Recommended loader: ${loader}.`,
    modes, caveats,
  };
}
