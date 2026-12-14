// The separate locale (roadmap U3): a Unity Mono game on Unity Localization, I2 Localization or Pixel Crushers' Dialogue
// System gets its own "Українська" in the game's own language menu while English stays English. Our own small BepInEx 5
// plugin does it (tools/localeplugin/LocaForgeLocale.cs), compiled HERE, on the user's PC, with the .NET Framework csc
// against the game's own Managed DLLs and the BepInEx the install brings — nothing of the game enters LocaForge or a
// package; the DLL is only our code. Next to it: our data file (the translated lines by the game's own keys), the player's choice and the
// plugin's settings — all staged, so the install record (record.mjs) takes them out again. Game files are only added to.
// An IL2CPP game (no Managed DLLs) gets the PREBUILT BepInEx 6 twin instead (tools/localeplugin/il2cpp, built with
// LocaForge — scripts/localeplugin.mjs): no compiler here, the same data, memory and settings files. Only for the systems
// it has an adapter for (`IL2CPP_ADAPTERS`: Unity Localization since roadmap U3 IL2CPP step 2); others are refused (`il2cpp`).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { ROOT } from "../root.mjs";
import { findCsc } from "../unreal/csc.mjs";
import { addForms } from "../qa/plural.mjs";
import { lookText, parseLookText } from "./look.mjs";
import { fallbackFamily } from "../fonts/forms.mjs";

export const LOCALE_DIR = "BepInEx/plugins/LocaForge.Locale";
export const LOCALE_DLL = `${LOCALE_DIR}/LocaForge.Locale.dll`;
export const LOCALE_DATA = `${LOCALE_DIR}/locale.tsv`;
export const LOCALE_STATE = `${LOCALE_DIR}/state.txt`;
export const LOCALE_CONFIG = "BepInEx/config/locaforge.locale.cfg";        // BepInEx's file for the plugin's settings
/** The look in the game (./look.mjs): the sizes LocaForge sets, read again by the plugin while the game runs (LookRuntime),
 *  and the texts that don't fit, which the plugin writes as the game runs (OverflowLog — runtime output: removed with
 *  the install, unity.mjs RUNTIME_OUTPUT). Only for the systems whose texts the plugin sizes (`look: true`). */
export const LOCALE_LOOK = `${LOCALE_DIR}/look.tsv`;
export const LOCALE_OVERFLOWS = `${LOCALE_DIR}/overflows.tsv`;
/** The game fonts' Ukrainian letter forms (DEF-269, IL2CPP plugin only): `formsText`, read by the plugin's GlyphForms. */
export const LOCALE_FORMS = `${LOCALE_DIR}/forms.tsv`;
export const LOCALE_SOURCE = path.join(ROOT, "tools", "localeplugin", "LocaForgeLocale.cs");
/** The letters a system's fonts lack (Team Cherry's: tools/bake_sdf.py baked them from OFL fonts — sources.json pins
 *  those) and their licences: copied next to the plugin, `fonts/` in its folder, for the systems that list `fonts`. */
export const LOCALE_FONTS_SOURCE = path.join(ROOT, "tools", "localeplugin", "fonts");
export const LOCALE_FONTS = `${LOCALE_DIR}/fonts`;
/** The IL2CPP plugin (BepInEx 6): its source, the DLL LocaForge's build made (scripts/localeplugin.mjs — gitignored,
 *  shipped by scripts/build.ps1) and where it goes in a game — next to the same data / memory / settings files. */
export const LOCALE_IL2CPP_SOURCE = path.join(ROOT, "tools", "localeplugin", "il2cpp", "LocaForgeLocale.IL2CPP.cs");
export const LOCALE_IL2CPP_BUILT = path.join(ROOT, "tools", "localeplugin", "il2cpp", "bin", "LocaForge.Locale.IL2CPP.dll");
export const LOCALE_IL2CPP_DLL = `${LOCALE_DIR}/LocaForge.Locale.IL2CPP.dll`;
/** The systems the IL2CPP plugin has an adapter for: Unity Localization (step 2 — built 2026-12-03, seen working in
 *  Morbid Metal the same day). An IL2CPP game on another system (I2, Dialogue System) is refused (`il2cpp`): the
 *  Install tab words it "for IL2CPP games only Unity Localization so far". */
export const IL2CPP_ADAPTERS = Object.freeze(["ul"]);
export const UKRAINIAN = "Українська";
const FORMAT = "LocaForge.Locale", VERSION = "1";

/** The localization systems the plugin has an adapter for and the compile-time define. Unity Localization is its own
 *  packages' DLLs (`dlls`, all needed); I2 and Dialogue System live wherever the game compiled them (Assembly-CSharp,
 *  -firstpass, I2.dll, DialogueSystem.dll + PixelCrushers.dll) — found by the types a DLL defines (`types`, all needed:
 *  `localeSystems`). I2 2.8+ keeps a source's data in `LanguageSourceData` (`LF_I2`); older I2 (GRIS) in the
 *  MonoBehaviour `LanguageSource` (`LF_I2_OLD`). Team Cherry's own localization (Hollow Knight: Silksong) is its
 *  TeamCherry.Localization.dll + the decryption in TeamCherry.SharedUtils.dll + the game's old TextMesh Pro (TMProOld, in
 *  Assembly-CSharp: the Ukrainian letters its fonts lack are font assets the plugin makes — compiled against it, so the
 *  compiler checks every member) (`LF_TC`); `modules` = Unity modules it needs besides CoreModule (its fonts' Font; the
 *  fit's UGUI Text, Canvas — TcFit: a Ukrainian text too wide for the screen gets a smaller font), and
 *  `fonts` = the files of tools/localeplugin/fonts/ it reads (LOCALE_FONTS). `overlay: false` = the install brings no
 *  XUnity.AutoTranslator beside the plugin (`localeOverlay`): Team Cherry's — the game's text is all in its sheets, which
 *  the plugin serves; XUnity's TMP hooks don't see the game's TMProOld text, and its config (OverrideFont=Arial for UGUI
 *  text, with or without lines) would change the game's look (the author's decision 1, logs/silksong/install-plan.md).
 *  `blank: true` = a line left blank on purpose (the store's `blank` mark — `target: "", blank: true`) goes into the data
 *  file as an empty text, which the plugin serves as "" (Team Cherry's: `TcSheets.Merge`; Silksong's lone "The" of a title
 *  card, the author's decision 5). The other systems skip it (English shows): whether UL / I2 / DS take "" as a value is
 *  untested — deferred-work.md → "Blank lines in the installers". `look: true` = the plugin sizes this system's texts by
 *  the look settings (LOCALE_LOOK: a scale, the fit, overrides) and lists the ones that don't fit (LOCALE_OVERFLOWS) —
 *  Team Cherry's, through TcFit (the look in the game, 2026-12-11; the other systems' TextMeshPro: deferred-work.md). */
export const LOCALE_SYSTEMS = {
  ul: { label: "Unity Localization", define: "LF_UL", dlls: ["Unity.Localization.dll", "Unity.ResourceManager.dll", "Unity.Addressables.dll"] },
  i2: { label: "I2 Localization", define: "LF_I2", oldDefine: "LF_I2_OLD", types: ["I2.Loc.LocalizationManager"] },
  ds: { label: "Dialogue System", define: "LF_DS", types: ["PixelCrushers.DialogueSystem.DialogueManager", "PixelCrushers.TextTable"] },
  tc: { label: "Team Cherry Localization", define: "LF_TC", types: ["TeamCherry.Localization.Language", "TeamCherry.SharedUtils.Encryption", "TMProOld.TMP_FontAsset"],
    modules: ["UnityEngine.TextRenderingModule.dll", "UnityEngine.UI.dll", "UnityEngine.UIModule.dll"], fonts: ["title.lffont", "body.lffont", "OFL-Forum.txt", "OFL-EBGaramond.txt"], overlay: false, blank: true, look: true },
};

/** Does a separate locale of these systems want XUnity's overlay beside the plugin? The plugin serves only its systems'
 *  tables; XUnity swaps the rest of the game's text (the UI-text / Fungus lines) and is switched on only while Ukrainian
 *  is selected. False only when EVERY system says `overlay: false` (Team Cherry's): then the install is BepInEx and the
 *  plugin alone — no XUnity, no XUnity config, no translation file, no TMP font bundle (src/install/unity.mjs). */
export const localeOverlay = (systems) => !systems?.length || systems.some((s) => LOCALE_SYSTEMS[s]?.overlay !== false);
/** The same for a separate locale about to be staged (`{view, groups}`, as unity.mjs gets it): by the systems its
 *  translated lines are in — the ones the plugin is compiled with. */
export const localeNeedsOverlay = ({ view, groups } = {}) => localeOverlay(systemsOf(localeLines(view, groups)));
/** Does the plugin size these systems' texts by the look settings (`LOCALE_SYSTEMS[s].look`)? */
export const localeLook = (systems) => !!systems?.some((s) => LOCALE_SYSTEMS[s]?.look === true);

// ── which DLL defines what ──
/** The types a .NET assembly defines ("Namespace.Name"; a nested or global type by its name alone) — its metadata's
 *  TypeDef table, read straight from the PE file — or null (not a .NET DLL, or one this reader can't follow). Only the
 *  three tables up to TypeDef are walked: Module and TypeRef precede it. */
export function dotnetTypeNames(file) {
  let b; try { b = fs.readFileSync(file); } catch { return null; }
  try {
    if (b.length < 0x200 || b.toString("latin1", 0, 2) !== "MZ") return null;
    const pe = b.readUInt32LE(0x3c);
    if (b.toString("latin1", pe, pe + 4) !== "PE\0\0") return null;
    const coff = pe + 4, nSec = b.readUInt16LE(coff + 2), optSize = b.readUInt16LE(coff + 16), opt = coff + 20;
    const magic = b.readUInt16LE(opt), dirs = opt + (magic === 0x20b ? 112 : 96);
    const secs = [];
    for (let i = 0, s = opt + optSize; i < nSec; i++, s += 40) secs.push({ va: b.readUInt32LE(s + 12), size: Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16)), raw: b.readUInt32LE(s + 20) });
    const off = (rva) => { const s = secs.find((x) => rva >= x.va && rva < x.va + x.size); return s ? rva - s.va + s.raw : -1; };
    // a 0-ended name's end — a file cut short (an update or another mod's copy interrupted) has none: `b[e]` past the
    // end is undefined, never 0, and the walk never ended (inventory 38: the server hung on a half-written DLL)
    const zEnd = (s) => { let e = s; while (e < b.length && b[e] !== 0) e++; if (e >= b.length) throw new RangeError("cut short"); return e; };
    const cli = off(b.readUInt32LE(dirs + 14 * 8));
    if (cli < 0) return null;
    const root = off(b.readUInt32LE(cli + 8));
    if (root < 0 || b.toString("latin1", root, root + 4) !== "BSJB") return null;
    let p = root + 16 + b.readUInt32LE(root + 12);
    const nStreams = b.readUInt16LE(p + 2); p += 4;
    const streams = {};
    for (let i = 0; i < nStreams; i++) {
      const o = b.readUInt32LE(p), size = b.readUInt32LE(p + 4), e = zEnd(p + 8);
      streams[b.toString("latin1", p + 8, e)] = { o: root + o, size };
      p = (e + 4) & ~3;
    }
    const t = streams["#~"] || streams["#-"], str = streams["#Strings"];
    if (!t || !str) return null;
    const heap = b[t.o + 6], valid = b.readBigUInt64LE(t.o + 8);
    const rows = []; let q = t.o + 24;
    for (let i = 0; i < 64; i++) if ((valid >> BigInt(i)) & 1n) { rows[i] = b.readUInt32LE(q); q += 4; } else rows[i] = 0;
    if (heap & 0x40) q += 4;                                           // "extra data" (#- streams)
    const sIdx = heap & 1 ? 4 : 2, gIdx = heap & 2 ? 4 : 2;
    const coded = (tables, bits) => (Math.max(...tables.map((x) => rows[x])) < 1 << (16 - bits) ? 2 : 4);
    const idx = (table) => (rows[table] < 65536 ? 2 : 4);
    const rd = (at, n) => (n === 2 ? b.readUInt16LE(at) : b.readUInt32LE(at));
    const name = (i) => { const s = str.o + i; return b.toString("utf8", s, zEnd(s)); };
    q += rows[0] * (2 + sIdx + 3 * gIdx);                                // Module
    q += rows[1] * (coded([0x00, 0x1a, 0x23, 0x01], 2) + 2 * sIdx);      // TypeRef: ResolutionScope, Name, Namespace
    const ext = coded([0x02, 0x01, 0x1b], 2), row = 4 + 2 * sIdx + ext + idx(0x04) + idx(0x06);
    const out = new Set();
    for (let i = 0; i < rows[2]; i++, q += row) {                         // TypeDef: Flags, Name, Namespace, Extends…
      const ns = name(rd(q + 4 + sIdx, sIdx)), n = name(rd(q + 4, sIdx));
      if (n !== "<Module>") out.add(ns ? `${ns}.${n}` : n);                // a nested type has no namespace of its own
    }
    return out;
  } catch { return null; }
}

const typeCache = new Map();                                            // path → {key, types}: a game's DLLs, once
const typesOf = (file) => {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const key = `${st.size}:${st.mtimeMs}`, hit = typeCache.get(file);
  if (hit?.key === key) return hit.types;
  const types = dotnetTypeNames(file);
  typeCache.set(file, { key, types });
  return types;
};
// the DLLs a game's I2 / Dialogue System can be in: not the runtime's, not Unity's own
const NOT_GAME_CODE = /^(mscorlib|netstandard|System|Mono\.|Microsoft\.|UnityEngine|Unity\.|Newtonsoft|DOTween|Sirenix|Rewired|FMOD|Steamworks|Facepunch|com\.rlabrecque)/i;

/** The localization systems this game's Managed folder has an adapter for → { ul|i2|ds|tc: { define, dlls: [absolute
 *  paths] } } (an empty object: none). */
export function localeSystems(managed) {
  const out = {};
  const ul = LOCALE_SYSTEMS.ul.dlls.map((n) => path.join(managed, n));
  if (ul.every((p) => fs.existsSync(p))) out.ul = { define: LOCALE_SYSTEMS.ul.define, dlls: ul };
  let names; try { names = fs.readdirSync(managed).filter((n) => /\.dll$/i.test(n) && !NOT_GAME_CODE.test(n)).sort(); } catch { return out; }
  const defs = names.map((n) => ({ file: path.join(managed, n), types: typesOf(path.join(managed, n)) })).filter((d) => d.types);
  const holder = (type) => defs.find((d) => d.types.has(type))?.file || null;
  for (const id of ["i2", "ds", "tc"]) {
    const sys = LOCALE_SYSTEMS[id], dlls = sys.types.map(holder);
    if (dlls.some((d) => !d)) continue;
    let define = sys.define;
    if (id === "i2") {                                                   // where the source's data is: I2 2.8+ or older
      const at = defs.find((d) => d.file === dlls[0]).types;
      if (!at.has("I2.Loc.LanguageSourceData")) { if (!at.has("I2.Loc.LanguageSource")) continue; define = sys.oldDefine; }
    }
    out[id] = { define, dlls: [...new Set(dlls)] };
  }
  return out;
}

// ── the data file ──
/** A field of the data file: backslash, tab, LF and CR escaped as \\ \t \n \r (the plugin's LocaleData.Unescape). */
export const escapeField = (s) => String(s).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
export const unescapeField = (s) => String(s).replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));

/** The data file the plugin reads (UTF-8, LF): "LocaForge.Locale<TAB>1", then source / target / native, a
 *  "T<TAB>system<TAB>group<TAB>key<TAB>text" line per translated line, and "count<TAB>N" last — a file cut short is
 *  refused by the plugin, not half-used. */
export function localeDataText({ source = "en", target = "uk", native = UKRAINIAN, lines = [] } = {}) {
  const out = [`${FORMAT}\t${VERSION}`, `source\t${escapeField(source)}`, `target\t${escapeField(target)}`, `native\t${escapeField(native)}`];
  for (const l of lines) out.push(["T", l.system, l.group, l.key, l.text].map(escapeField).join("\t"));
  out.push(`count\t${lines.length}`);
  return out.join("\n") + "\n";
}

/** Read a data file back the way the plugin reads it → { source, target, native, lines, count } or { error }. */
export function parseLocaleData(text) {
  const rows = String(text).split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length);
  const head = rows.length ? rows[0].split("\t") : [];
  if (head[0] !== FORMAT || head[1] !== VERSION) return { error: "not a LocaForge locale data file (version 1)" };
  const meta = { source: "en", target: "uk", native: "" }, lines = [];
  let declared = -1;
  for (let i = 1; i < rows.length; i++) {
    const f = rows[i].split("\t");
    if (f[0] === "T") {
      if (f.length !== 5) return { error: `line ${i + 1} is not a translation (5 fields)` };
      const [system, group, key, text] = f.slice(1).map(unescapeField);
      lines.push({ system, group, key, text });
      continue;
    }
    const v = unescapeField(f[1] ?? "");
    if (f[0] === "count") declared = /^\d+$/.test(v) ? Number(v) : -1;
    else if (f[0] in meta) meta[f[0]] = v;
  }
  if (declared !== lines.length) return { error: `incomplete: ${lines.length} lines, ${declared} expected` };
  if (!meta.target) return { error: "no target language" };
  return { ...meta, native: meta.native || UKRAINIAN, lines, count: lines.length };
}

/** The game fonts' Ukrainian letter forms (DEF-269 — `../fonts/forms.mjs` `gameFontForms`) as the file the IL2CPP plugin
 *  reads: "LocaForge.Forms<TAB>1", then a line per font face "F<TAB>family<TAB>style<TAB>language system<TAB>cp:from:to,…"
 *  (decimal: the character, its default glyph, the glyph Ukrainian gets), "B<TAB>family" (`fallback`: the family a
 *  font with no Ukrainian letters falls back to while Ukrainian is selected — DEF-271; a plugin from before skips it),
 *  then "count<TAB>N" (the F lines) — a file cut short is refused, the fonts left as they are. */
export function formsText(faces = [], { fallback = null } = {}) {
  const out = ["LocaForge.Forms\t1"];
  for (const f of faces) out.push(["F", f.family, f.style, f.lang || "", f.forms.map((x) => x.join(":")).join(",")].map(escapeField).join("\t"));
  if (fallback) out.push(["B", fallback].map(escapeField).join("\t"));
  out.push(`count\t${faces.length}`);
  return out.join("\n") + "\n";
}

/** Read a forms file back as the plugin reads it → { faces: [{family, style, lang, forms}], count, fallback } or { error }. */
export function parseFormsText(text) {
  const rows = String(text).split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length);
  if (rows[0] !== "LocaForge.Forms\t1") return { error: "not a LocaForge forms file (version 1)" };
  const faces = [];
  let declared = -1, fallback = null;
  for (let i = 1; i < rows.length; i++) {
    const f = rows[i].split("\t");
    if (f[0] === "count") { declared = /^\d+$/.test(f[1] || "") ? Number(f[1]) : -1; continue; }
    if (f[0] === "B") { if (f[1]) fallback = unescapeField(f[1]); continue; }
    if (f[0] !== "F") continue;                                     // another key: a newer LocaForge's
    if (f.length !== 5) return { error: `line ${i + 1} is not a font (5 fields)` };
    const [family, style, lang, list] = f.slice(1).map(unescapeField);
    const forms = list ? list.split(",").map((x) => x.split(":").map(Number)) : [];
    if (!family || forms.some((x) => x.length !== 3 || x.some((n) => !Number.isInteger(n) || n < 0))) return { error: `line ${i + 1}: a bad font or form` };
    faces.push({ family, style, lang, forms });
  }
  if (declared !== faces.length) return { error: `incomplete: ${faces.length} fonts, ${declared} expected` };
  return { faces, count: faces.length, fallback };
}

/** The plugin's memory, as installed: the first start is Ukrainian. */
export const localeStateText = (target = "uk") => `# LocaForge.Locale: the language last chosen in the game (${target} = Ukrainian on the next start)\nlast=${target}\nprevious=\n`;

/** The plugin's settings in BepInEx's own format (BepInEx rewrites it on the first start; staged so removal takes it).
 *  `il2cpp`: BepInEx 6 for IL2CPP has no KeyboardShortcut — the IL2CPP plugin keeps the hotkey as a String in the same
 *  text ("L + LeftAlt"). `xunity: false` = an install without XUnity (`localeOverlay`): DriveXUnity is off, so the plugin
 *  never looks for an XUnity — nor switches one the player has of their own. */
export const localeConfigText = ({ il2cpp = false, xunity = true } = {}) => [
  "## Settings file was created by plugin LocaForge Ukrainian locale v1.0.0", "## Plugin GUID: locaforge.locale", "",
  "[General]", "",
  "## Switches the game between Ukrainian and the language chosen before it (English when that was Russian). The left Alt: AltGr is Ctrl+Alt on Windows", `# Setting type: ${il2cpp ? "String" : "KeyboardShortcut"}`, "# Default value: L + LeftAlt", "Hotkey = L + LeftAlt", "",
  "## For this many seconds after the start and after each scene load, a language change that no key press or click came before is the game restoring its saved language: Ukrainian is put back when it was the last choice",
  "# Setting type: Single", "# Default value: 15", "RestoreWindowSeconds = 15", "",
  "## XUnity.AutoTranslator's text overlay is on only while Ukrainian is selected, so English stays English", "# Setting type: Boolean", "# Default value: true", `DriveXUnity = ${xunity}`, "",
].join("\n");

// ── which lines go in ──
// LocaForge's own Unity group names (tools/extract_unity.py) — never a game's string table
const OWN_GROUPS = new Set(["I2Localization", "UI text", "Fungus", "Other fields", "Other text (heuristic)", "Dialogue & sentences",
  "Phrases", "Words & UI", "Dialogue System: actors"]);

const DS_ACTORS = "Dialogue System: actors";
const DS_KEY = /^(\d+:\d+(:menu)?|actor:-?\d+|item:-?\d+:.+)$/;              // extract_unity.py's read_dialogue_db keys

/** The project's groups per localization system → { ul, i2, ds, tc: [group names] }. An extraction since 2026-12-01 tags
 *  them (`system` on the group: "ul" / "i2" / "ds"; Team Cherry's sheets "tc" — tagged from their first extraction,
 *  2026-12-11, so no untagged fallback); a project extracted before is read by its game's system and its
 *  keys — Unity Localization: every key a table entry id (an integer — I2 terms, Dialogue System's `conv:…`, Yarn's
 *  `line:…` and text keys never are); I2: the "I2Localization" group; Dialogue System: the actors group and every group
 *  keyed only like a database (`conv:entry`, `actor:id`, `item:id:Field`) — a Text Table's keys are its field names,
 *  so an older project's tables need a new extraction. A group the game has no table of costs nothing: the plugin fills
 *  only what the game has. */
export function localeGroups(view, gameSystem) {
  const files = view?.files || [], sys = String(gameSystem || "");
  const names = (list) => list.map((f) => f.file);
  const tagged = (id) => names(files.filter((f) => f.system === id));
  if (files.some((f) => f.system)) return { ul: tagged("ul"), i2: tagged("i2"), ds: tagged("ds"), tc: tagged("tc") };
  const keyed = (f, re) => f.entries?.length && f.entries.every((e) => re.test(String(e.key)));
  return {
    ul: /Unity Localization/i.test(sys) ? names(files.filter((f) => !OWN_GROUPS.has(f.file) && keyed(f, /^-?\d{1,19}$/))) : [],
    i2: /I2 Localization/i.test(sys) ? names(files.filter((f) => f.file === "I2Localization")) : [],
    ds: /Dialogue System/i.test(sys) ? names(files.filter((f) => f.file === DS_ACTORS || (!OWN_GROUPS.has(f.file) && keyed(f, DS_KEY)))) : [],
    tc: [],
  };
}

/** The translated lines of those groups → [{system, group, key, text}] (translated only: the plugin keeps the game's
 *  English for the rest). A Unity Localization line's Smart String plural — `{X:plural:…}` or the implicit `{X:a|b}`,
 *  also one nested in a `cond` branch — gets the forms `target` needs (`addForms`: a
 *  missing one = a copy of the last): under the Ukrainian locale UL's own rule picks form 3 of 3 for 0, 5–20, 25–30…,
 *  and a line with fewer throws — the game showed the raw `{…:plural:…}` (Windblown, 2026-12-03). The translator's text
 *  is not changed; the QA `plural` check still asks for the real forms. A line left blank on purpose (`blank: true`,
 *  `target: ""`) goes in as an empty text only for a system that serves one (`LOCALE_SYSTEMS[s].blank` — Team Cherry's);
 *  elsewhere it is skipped like an untranslated line. */
export function localeLines(view, groups, target = "uk") {
  const lines = [];
  for (const [system, names] of Object.entries(groups || {})) {
    const want = new Set(names), blanks = LOCALE_SYSTEMS[system]?.blank === true;
    for (const f of view?.files || []) if (want.has(f.file)) for (const e of f.entries || []) {
      if (!e.target && !(blanks && e.blank === true)) continue;
      const text = e.target ? String(e.target) : "";                 // "" = blank on purpose
      lines.push({ system, group: f.file, key: String(e.key), text: (system === "ul" && addForms(text, target)) || text });
    }
  }
  return lines;
}

// ── compiling ──
/** The game's .NET profile from its mscorlib's metadata version: "v4.0.30319" → "4", "v2.0.50727" → "2" (Unity's old
 *  .NET 3.5 runtime — GRIS, Unity 2017); null when there is none. */
export function managedProfile(managed) {
  let buf; try { buf = fs.readFileSync(path.join(managed, "mscorlib.dll")); } catch { return null; }
  const at = buf.indexOf("BSJB");                                    // the CLI metadata root: its version string at +16
  if (at < 0 || at + 16 > buf.length) return null;
  const v = buf.toString("latin1", at + 16, Math.min(buf.length, at + 16 + Math.min(buf.readUInt32LE(at + 12), 32))).replace(/\0[\s\S]*$/, "");
  return /^v4\./.test(v) ? "4" : /^v2\./.test(v) ? "2" : null;
}

/** csc's arguments for the plugin → { args } or { missing: [dll names] }. `core` = the BepInEx core folder the install
 *  brings (BepInEx.dll is BaseUnityPlugin), `managed` = the game's Managed folder. The 4.x profile compiles against the
 *  Framework's own mscorlib (+ the game's netstandard.dll: the Unity packages are .NET Standard); the 2.0 profile against
 *  the game's own mscorlib / System / System.Core (`/noconfig /nostdlib+`). UnityEngine.dll (the facade) is required:
 *  BepInEx.dll references it. Each system adds its define and the DLLs `found` names for it (`localeSystems`; Unity
 *  Localization's own DLL names are reported missing). `extra` = more of the game's DLLs (csc asked for them: CS0012). */
export function localeCompileArgs({ out, src = LOCALE_SOURCE, core, managed, profile = "4", systems = [], found, extra = [] }) {
  const missing = [];
  const ref = (dir, name, required = true) => {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return [p];
    if (required) missing.push(name);
    return [];
  };
  const have = systems.length ? (found || localeSystems(managed)) : {};
  const sysRefs = systems.flatMap((s) => {
    if (have[s]) return have[s].dlls;
    if (s === "ul") return LOCALE_SYSTEMS.ul.dlls.flatMap((n) => ref(managed, n));
    missing.push(LOCALE_SYSTEMS[s]?.label || s);
    return [];
  }).concat(systems.flatMap((s) => (LOCALE_SYSTEMS[s]?.modules || []).flatMap((n) => ref(managed, n, false))));
  const refs = [...new Set([
    ...ref(core, "BepInEx.dll"), ...ref(core, "0Harmony.dll", false),
    ...(profile === "2" ? ["mscorlib.dll", "System.dll", "System.Core.dll"].flatMap((n) => ref(managed, n)) : []),
    ...ref(managed, "UnityEngine.CoreModule.dll", false), ...ref(managed, "UnityEngine.dll"),
    ...(profile === "2" ? [] : ref(managed, "netstandard.dll", false)),
    ...sysRefs, ...extra,
  ])];
  if (missing.length) return { missing };
  const defines = systems.map((s) => have[s]?.define || LOCALE_SYSTEMS[s]?.define).filter(Boolean);
  return { args: ["/nologo", "/target:library", "/optimize+", "/codepage:65001", ...(profile === "2" ? ["/noconfig", "/nostdlib+"] : []),
    ...(defines.length ? [`/define:${defines.join(";")}`] : []), `/out:${out}`, ...refs.map((r) => `/reference:${r}`), src] };
}

/** The game's assemblies csc says it needs (CS0012 "You must add a reference to assembly 'X, …'") that are in Managed. */
export function askedAssemblies(output, managed, have = []) {
  const out = [];
  for (const m of String(output || "").matchAll(/add a reference to assembly '([^,']+)/g)) {
    const p = path.join(managed, `${m[1]}.dll`);
    if (fs.existsSync(p) && !have.includes(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

// csc's arguments go through a response file (inventory 38): on its command line csc splits `/reference:` at "," and
// ";" whatever the quoting (Node escapes a quote as \", which csc keeps), so a game or LocaForge folder with one in its
// name ("D:\Games, old\…") failed with CS0006. In the file a path is quoted as csc reads it: `/reference:"…"`; UTF-8
// with a BOM, so a Cyrillic folder reads on any system codepage. `/noconfig` stays on the command line: in a response
// file csc ignores it (CS2023, only a warning) and a 2.0-profile compile would take the Framework's csc.rsp references.
const RSP_PATH = /^\/(reference|out):(.+)$/;
export const rspLine = (a) => (RSP_PATH.test(a) ? a.replace(RSP_PATH, '/$1:"$2"') : a.startsWith("/") ? a : `"${a}"`);
export const CMD_ONLY = new Set(["/noconfig"]);
function withRsp(args, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lf-csc-")), rsp = path.join(dir, "args.rsp");
  fs.writeFileSync(rsp, "\uFEFF" + args.filter((a) => !CMD_ONLY.has(a)).map(rspLine).join("\r\n") + "\r\n");
  return fn([...args.filter((a) => CMD_ONLY.has(a)), `@${rsp}`]).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

const run = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { out: `${stdout || ""}${stderr || ""}` })) : resolve(stdout)));
});

/** Compile the plugin → { ok, dll, profile, defines, extra } or { error: no-csc | missing-dll | compile, missing?,
 *  detail? }. `csc` = the compiler's path, or a command as an array (tests run a stand-in through node). A compile that
 *  fails only for an assembly the game's own DLLs reference (CS0012) is retried with it — up to four times. */
export async function compileLocalePlugin({ out, core, managed, systems, csc = findCsc() }) {
  if (!csc) return { error: "no-csc" };
  const profile = managedProfile(managed) || "4";
  const found = localeSystems(managed), extra = [];
  fs.mkdirSync(path.dirname(out), { recursive: true });                 // csc can't make the folder (CS1567)
  const [exe, ...pre] = Array.isArray(csc) ? csc : [csc];
  for (let attempt = 0; ; attempt++) {
    const c = localeCompileArgs({ out, core, managed, profile, systems, found, extra });
    if (c.missing) return { error: "missing-dll", missing: c.missing };
    try { await withRsp(c.args, (line) => run(exe, [...pre, ...line])); }
    catch (e) {
      const text = String(e.out || e.message || e);
      const more = attempt < 4 ? askedAssemblies(text, managed, [...extra, ...c.args.map((a) => a.replace(/^\/reference:/, ""))]) : [];
      if (more.length) { extra.push(...more); continue; }
      return { error: "compile", detail: text.trim().split(/\r?\n/).slice(-12).join("\n") };
    }
    if (!fs.existsSync(out)) return { error: "compile", detail: "csc made no DLL" };
    const defines = (c.args.find((a) => a.startsWith("/define:")) || "/define:").slice(8).split(";").filter(Boolean);
    return { ok: true, dll: out, profile, defines, extra: extra.map((p) => path.basename(p)) };
  }
}

const compileMessage = (c) => `the separate locale's plugin could not be compiled (${c.error}${c.missing ? `: ${c.missing.join(", ")}` : ""})${c.detail ? `\n${c.detail}` : ""}`;

// ── eligibility, staging, read-back ──
const isEnglish = (code) => /^en([-_]|$)/i.test(String(code || ""));
// a code ("uk-UA") or, from an I2 / Text Table column, a name ("Ukrainian")
const sameLang = (a, b) => String(a || "").toLowerCase().replace(/_/g, "-").split("-")[0] === String(b || "").toLowerCase().split("-")[0]
  || (/^uk([-_]|$)/i.test(String(b || "")) && /^(ukrain|україн)/i.test(String(a || "").trim()));

/** Can this game get the separate locale? → { eligible, reason?, systems, groups?, lines, tables }. `reason`:
 *  no-game · il2cpp (an IL2CPP game whose system the IL2CPP plugin has no adapter for) · no-managed (no Mono code) · no-system (none the plugin has an adapter for: Unity
 *  Localization, I2, Dialogue System, Team Cherry's) · bepinex6 (another mod's BepInEx 6: our plugin is BepInEx 5) · no-project
 *  (nothing extracted yet) · has-target (the game ships the language itself: the project's languages, or Steam's list
 *  `steamLocales`) · re-extract (the project holds none of the system's tables — extracted before LocaForge read them,
 *  by the raw scan: Moonlighter) · not-english (the project's source isn't English — the plugin's tables are the game's
 *  English with ours in it; never Russian) · no-lines (nothing translated in its tables) · no-csc (no .NET Framework
 *  compiler: Windows only). `forPackage` = for a player package, which carries its own BepInEx 5: this PC's BepInEx 6
 *  doesn't matter (no `bepinex6`). An IL2CPP game (`GameAssembly.dll`) goes to `il2cppEligibility` — `il2cppAdapters`
 *  and `il2cppPlugin` are for the tests. An eligible answer's `overlay` (`localeOverlay`) = the install brings XUnity's
 *  overlay beside the plugin; false = BepInEx and the plugin only (Team Cherry's). `required: true` (any answer
 *  once the game's systems are known) = every one of them wants no XUnity: the separate locale is the game's only route —
 *  the install and the package take it unasked, refused with the reason when not eligible (DEF-255). */
export function separateLocaleEligibility({ dataDir, view, gameSystem, steamLocales = [], target = "uk", csc = findCsc(), forPackage = false,
  il2cppAdapters = IL2CPP_ADAPTERS, il2cppPlugin = LOCALE_IL2CPP_BUILT } = {}) {
  const no = (reason, extra = {}) => ({ eligible: false, reason, systems: [], lines: 0, tables: 0, ...extra });
  if (!dataDir) return no("no-game");
  const gameDir = path.dirname(dataDir), managed = path.join(dataDir, "Managed");
  if (fs.existsSync(path.join(gameDir, "GameAssembly.dll"))) return il2cppEligibility({ view, gameSystem, steamLocales, target, adapters: il2cppAdapters, plugin: il2cppPlugin, no });
  if (!fs.existsSync(path.join(managed, "UnityEngine.dll"))) return no("no-managed");
  const systems = Object.keys(localeSystems(managed));
  if (!systems.length) return no("no-system");
  // every system of the game wants no XUnity (Team Cherry's): the separate locale is its ONLY route — the install and
  // the package take it whether asked or not, and refuse with its reason when it can't be had (DEF-255)
  const req = localeOverlay(systems) ? {} : { required: true };
  const core = path.join(gameDir, "BepInEx", "core");
  if (!forPackage && fs.existsSync(path.join(core, "BepInEx.Core.dll")) && !fs.existsSync(path.join(core, "BepInEx.dll"))) return no("bepinex6", { systems, ...req });
  if (!view) return no("no-project", { systems, ...req });
  if ([...(view?.locales || []), ...(steamLocales || [])].some((l) => sameLang(l, target))) return no("has-target", { systems, ...req });
  // (a project without the system's tables first: a raw scan's source language is a guess — Moonlighter's said "zh")
  const all = localeGroups(view, gameSystem), groups = {};
  for (const s of systems) if (all[s]?.length) groups[s] = all[s];
  if (!Object.keys(groups).length) return no("re-extract", { systems, ...req });
  if (!isEnglish(view.source)) return no("not-english", { systems, ...req });
  const lines = localeLines(view, groups);
  if (!lines.length) return no("no-lines", { systems, ...req });
  if (!csc) return no("no-csc", { systems, lines: lines.length, ...req });
  return { eligible: true, systems: Object.keys(groups), groups, lines: lines.length, tables: new Set(lines.map((l) => `${l.system}\0${l.group}`)).size,
    overlay: localeOverlay(systemsOf(lines)), ...(localeLook(systemsOf(lines)) ? { look: true } : {}), ...req };
}

// how a project names a system it was extracted from (store's game.system) — the IL2CPP game has no Managed DLLs to read
const SYSTEM_NAMED = { ul: /Unity Localization/i, i2: /I2 Localization/i, ds: /Dialogue System/i };

/** An IL2CPP game: the prebuilt BepInEx 6 plugin, no compiler. `il2cpp` while the plugin has no adapter for the game's
 *  system (`IL2CPP_ADAPTERS`: Unity Localization only) — the Install tab words it "for IL2CPP games only Unity
 *  Localization so far"; then no-project · has-target · re-extract · not-english · no-lines as for Mono, and no-il2cpp-plugin
 *  when this LocaForge was built without the plugin (no .NET SDK at its build). The systems come from the project (its
 *  tagged groups, or the system it was extracted as): the game's interop DLLs exist only after BepInEx's first start. */
function il2cppEligibility({ view, gameSystem, steamLocales, target, adapters, plugin, no }) {
  if (!adapters.length) return no("il2cpp");
  if (!view) return no("no-project");
  if ([...(view?.locales || []), ...(steamLocales || [])].some((l) => sameLang(l, target))) return no("has-target");
  const all = localeGroups(view, gameSystem), groups = {};
  const systems = adapters.filter((s) => all[s]?.length || SYSTEM_NAMED[s]?.test(String(gameSystem || "")));
  if (!systems.length) return no("il2cpp");                         // its system has no IL2CPP adapter yet
  for (const s of systems) if (all[s]?.length) groups[s] = all[s];
  if (!Object.keys(groups).length) return no("re-extract", { systems });
  if (!isEnglish(view.source)) return no("not-english", { systems });
  const lines = localeLines(view, groups);
  if (!lines.length) return no("no-lines", { systems });
  if (!il2cppPluginBuilt(plugin)) return no("no-il2cpp-plugin", { systems, lines: lines.length });
  return { eligible: true, il2cpp: true, systems: Object.keys(groups), groups, lines: lines.length, tables: new Set(lines.map((l) => `${l.system}\0${l.group}`)).size,
    overlay: localeOverlay(systemsOf(lines)) };
}

/** Is the prebuilt IL2CPP plugin there (a PE file)? */
export function il2cppPluginBuilt(file = LOCALE_IL2CPP_BUILT) {
  try {
    const fd = fs.openSync(file, "r");
    try { const b = Buffer.alloc(2); return fs.readSync(fd, b, 0, 2, 0) === 2 && b.toString("latin1") === "MZ"; } finally { fs.closeSync(fd); }
  } catch { return false; }
}

const abs = (base, rel) => path.join(base, ...rel.split("/"));
const write = (base, rel, data) => { const f = abs(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
/** The BepInEx 5 core the plugin is compiled against: the staged tree's (the BepInEx we install), else the game's own. */
const coreOf = (...dirs) => dirs.map((d) => path.join(d, "BepInEx", "core")).find((d) => fs.existsSync(path.join(d, "BepInEx.dll"))) || null;

/** The systems the lines are in (each one compiled in: its define, its DLLs) — only those. */
const systemsOf = (lines) => [...new Set(lines.map((l) => l.system))];

/** The font files those systems read (`LOCALE_SYSTEMS[s].fonts`: Team Cherry's letters + their OFL licences) copied into
 *  the staging tree's `LOCALE_FONTS` → their game-relative paths. Throws when one is missing from this LocaForge. */
function stageFonts(stage, systems) {
  const names = [...new Set(systems.flatMap((s) => LOCALE_SYSTEMS[s]?.fonts || []))];
  return names.map((n) => {
    let data;
    try { data = fs.readFileSync(path.join(LOCALE_FONTS_SOURCE, n)); } catch { throw new Error(`separate locale: ${path.join(LOCALE_FONTS_SOURCE, n)} is missing — this LocaForge is incomplete`); }
    write(stage, `${LOCALE_FONTS}/${n}`, data);
    return `${LOCALE_FONTS}/${n}`;
  });
}

/** Put the plugin into a staging tree (src/install/unity.mjs, after install_runtime.py): compile it against the staged
 *  BepInEx and the game's Managed DLLs, write the data file, the memory and the settings, copy the fonts its systems read
 *  (`stageFonts`), and for a system the plugin sizes (`localeLook`) the look settings (`look` = the project's — the
 *  store's getLook; none = the defaults) as LOCALE_LOOK → { systems, lines, tables, profile, fonts? (game-relative paths,
 *  when any), overlay: false? (its systems want no XUnity — `localeOverlay`; the settings then say DriveXUnity = false),
 *  look? (LOCALE_LOOK, when written) }. Throws when nothing can go in or the compile fails (nothing is in the game yet). */
export async function stageLocalePlugin(stage, { gameDir, dataDir, view, target = "uk", groups, csc, look } = {}) {
  const lines = localeLines(view, groups, target);
  if (!lines.length) throw new Error("separate locale: nothing translated in the game's tables");
  const core = coreOf(stage, gameDir);
  if (!core) throw new Error("separate locale: no BepInEx 5 in the install to build the plugin against");
  const systems = systemsOf(lines);
  const c = await compileLocalePlugin({ out: abs(stage, LOCALE_DLL), core, managed: path.join(dataDir, "Managed"), systems, ...(csc !== undefined ? { csc } : {}) });
  if (!c.ok) throw new Error(compileMessage(c));
  write(stage, LOCALE_DATA, localeDataText({ source: view?.source || "en", target, lines }));
  write(stage, LOCALE_STATE, localeStateText(target));
  const overlay = localeOverlay(systems);                              // no XUnity with it (Team Cherry's): DriveXUnity off
  write(stage, LOCALE_CONFIG, localeConfigText({ xunity: overlay }));
  const fonts = stageFonts(stage, systems);
  const sized = localeLook(systems);
  if (sized) write(stage, LOCALE_LOOK, lookText(look));
  return { systems, lines: lines.length, tables: new Set(lines.map((l) => `${l.system}\0${l.group}`)).size, profile: c.profile, ...(fonts.length ? { fonts } : {}),
    ...(overlay ? {} : { overlay: false }), ...(sized ? { look: LOCALE_LOOK } : {}) };
}

/** Before an earlier install is taken out: when the game has a BepInEx 5 already (ours or another mod's), the plugin is
 *  compiled against it once into a temp folder — a compile that can't work refuses before anything is removed. */
export async function precheckLocalePlugin(gameDir, { dataDir, view, groups, csc } = {}) {
  const core = coreOf(gameDir);
  if (!core) return { skipped: true };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "locaforge-locale-"));
  try {
    const c = await compileLocalePlugin({ out: path.join(tmp, "LocaForge.Locale.dll"), core, managed: path.join(dataDir, "Managed"),
      systems: systemsOf(localeLines(view, groups)), ...(csc !== undefined ? { csc } : {}) });
    if (!c.ok) throw new Error(compileMessage(c));
    return { ok: true };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** An IL2CPP game's plugin into a staging tree: the PREBUILT BepInEx 6 plugin (`dll`, LocaForge's build made it —
 *  nothing is compiled here) copied, the same data file, memory and settings written → { systems, lines, tables,
 *  il2cpp: true, dll } (`dll` = where it is in the game: `readBackLocale` takes it from here). Throws when nothing can
 *  go in, the plugin isn't built, or neither the staged tree nor the game has a BepInEx 6 for IL2CPP to load it. */
export function stageLocalePluginIl2cpp(stage, { gameDir, view, target = "uk", groups, dll = LOCALE_IL2CPP_BUILT, forms = [] } = {}) {
  const lines = localeLines(view, groups, target);
  if (!lines.length) throw new Error("separate locale: nothing translated in the game's tables");
  if (!il2cppPluginBuilt(dll)) throw new Error("separate locale: this LocaForge has no plugin for IL2CPP games (it was built without the .NET SDK — `node scripts/localeplugin.mjs` builds it)");
  const bepinex6 = [stage, gameDir].filter(Boolean).some((d) => fs.existsSync(path.join(d, "BepInEx", "core", "BepInEx.Unity.IL2CPP.dll")));
  if (!bepinex6) throw new Error("separate locale: no BepInEx 6 for IL2CPP in the install to load the plugin");
  const to = abs(stage, LOCALE_IL2CPP_DLL);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(dll, to);
  write(stage, LOCALE_DATA, localeDataText({ source: view?.source || "en", target, lines }));
  write(stage, LOCALE_STATE, localeStateText(target));
  write(stage, LOCALE_CONFIG, localeConfigText({ il2cpp: true }));
  // the game fonts' Ukrainian letter forms (DEF-269): only when a font has any — no file, the fonts as they are; with
  // them, the family a font with no Ukrainian letters falls back to (DEF-271)
  const fallback = fallbackFamily(forms);
  if (forms.length) write(stage, LOCALE_FORMS, formsText(forms, { fallback }));
  return { systems: systemsOf(lines), lines: lines.length, tables: new Set(lines.map((l) => `${l.system}\0${l.group}`)).size, il2cpp: true, dll: LOCALE_IL2CPP_DLL,
    ...(forms.length ? { forms: forms.length } : {}), ...(fallback ? { fallback } : {}) };
}

/** The installed plugin read back: the DLL is there (a PE file), the data file parses to the lines written, each font
 *  file staged (`fonts`, game-relative) is there — a .lffont one begins as one —, the look settings (`look`, when
 *  staged) parse by the plugin's rules. `dll` = the plugin's place in the game (the IL2CPP one's:
 *  `stageLocalePluginIl2cpp` returns it). */
export function readBackLocale(gameDir, { lines, dll: dllPath = LOCALE_DLL, fonts = [], look = null, forms = 0, fallback = null }) {
  let dll;
  try { dll = fs.readFileSync(abs(gameDir, dllPath)); } catch { return { ok: false, error: "the plugin's DLL is not in the game" }; }
  if (dll.length < 64 || dll.toString("latin1", 0, 2) !== "MZ") return { ok: false, error: "the plugin's DLL is not a DLL" };
  let parsed;
  try { parsed = parseLocaleData(fs.readFileSync(abs(gameDir, LOCALE_DATA), "utf8")); } catch { return { ok: false, error: "the data file is not in the game" }; }
  if (parsed.error) return { ok: false, error: `the data file does not read back: ${parsed.error}` };
  if (parsed.count !== lines) return { ok: false, error: `the data file reads back ${parsed.count} lines, ${lines} were written` };
  for (const rel of fonts) {
    let head;
    try { head = fs.readFileSync(abs(gameDir, rel)).toString("utf8", 0, 18); } catch { return { ok: false, error: `${rel} is not in the game` }; }
    if (/\.lffont$/.test(rel) && !/^LocaForge\.Font\t1\r?\n/.test(head)) return { ok: false, error: `${rel} is not a LocaForge font file` };
  }
  if (look) {
    let l;
    try { l = parseLookText(fs.readFileSync(abs(gameDir, look), "utf8")); } catch { return { ok: false, error: `${look} is not in the game` }; }
    if (l.error) return { ok: false, error: `the look settings do not read back: ${l.error}` };
  }
  if (forms) {
    let f;
    try { f = parseFormsText(fs.readFileSync(abs(gameDir, LOCALE_FORMS), "utf8")); } catch { return { ok: false, error: `${LOCALE_FORMS} is not in the game` }; }
    if (f.error) return { ok: false, error: `the letter forms do not read back: ${f.error}` };
    if (f.count !== forms) return { ok: false, error: `the letter forms read back ${f.count} fonts, ${forms} were written` };
    if ((f.fallback || null) !== (fallback || null)) return { ok: false, error: `the fallback family reads back ${f.fallback || "none"}, ${fallback || "none"} was written` };
  }
  return { ok: true, lines: parsed.count, dllBytes: dll.length, ...(fonts.length ? { fonts: fonts.length } : {}), ...(forms ? { forms } : {}), ...(fallback ? { fallback } : {}) };
}
