// Detect a Godot game's localization by reading ONLY the .pck directory (the file-entry table), never the
// multi-GB payload. Godot compiles CSV/PO translations into `<name>.<locale>.translation` and keeps the
// source table (`.csv` / `.po` / `.pot`) alongside — so we scan the directory region as text (like
// unreal-localization.mjs) and read the locales off those filenames. No decoding of the binary
// `.translation` resource is needed just to LIST languages.
//
// Pack directory location by format version (magic 'GDPC', little-endian):
//   v1 (Godot 3):        header then directory at the start → scan from offset 0.
//   v2 (Godot 4.0–4.3):  header has files_base@24; directory is [0 .. files_base) (data follows).
//   v3 (Godot 4.4+):     header has dir_offset@32; directory is [dir_offset .. EOF) (data first, dir last).
// Paths are stored `res://…` in v1/v2 and often bare (no res://) in v3 — the extension scan handles both.
import fs from "node:fs";

const GDPC = 0x43504447;                 // 'G''D''P''C'
const MAX_DIR = 96 * 1024 * 1024;        // cap the directory-region read (Unreal caps its index at 128 MB)
const LOCALE_RE = /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,4})?$/;   // en, uk, pt_BR, zh_CN, zh_Hans, fil…

function readAt(fd, off, len) {
  if (len <= 0) return Buffer.alloc(0);
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, off);
  return n < len ? b.subarray(0, n) : b;
}

/** Read a standalone .pck's directory region + format/version, or null if it isn't a readable pck. */
function readPckDir(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 32) return null;
    const h = readAt(fd, 0, 64);
    if (h.length < 32 || h.readUInt32LE(0) !== GDPC) return null;   // not a (standalone) pck
    const version = h.readUInt32LE(4);
    const godotVersion = `${h.readUInt32LE(8)}.${h.readUInt32LE(12)}.${h.readUInt32LE(16)}`;
    let start = 0, end;
    // v2+: pack flags at 20, bit 0 = the directory is encrypted (the game's key is in its exe) — inventory 18 #7
    const dirEncrypted = version >= 2 && (h.readUInt32LE(20) & 1) === 1;
    if (version >= 2) {
      const filesBase = Number(h.readBigInt64LE(24));
      const dirOffset = Number(h.readBigInt64LE(32));               // 0 on v2 (reserved), set on v3 (dir at EOF)
      if (dirOffset > 0 && dirOffset < size) { start = dirOffset; end = size; }
      else { end = filesBase > 0 && filesBase < size ? filesBase : Math.min(size, MAX_DIR); }
    } else {
      end = Math.min(size, MAX_DIR);                                // v1: directory near the start
    }
    const region = readAt(fd, start, Math.min(end - start, MAX_DIR));
    return { region, version, godotVersion, dirEncrypted };
  } catch { return null; } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

/** Pull the locale out of a `<name>.<locale>.translation` path (or "" if it has no locale segment). */
function localeOfTranslation(p) {
  const base = p.split(/[\\/]/).pop().replace(/\.translation$/i, "");
  const seg = base.split(".").pop();                                // segment right before `.translation`
  return LOCALE_RE.test(seg) && base.includes(".") ? seg : "";      // require name.locale (not bare locale.translation)
}

const isUk = (c) => /^uk(?:[-_]|$)/i.test(c);

/**
 * Detect Godot localization from the analyzer's `godot` block ({ pck, exe, embedded, godotVersion }).
 * Returns the same flat shape as the Unity/Unreal detectors: { system, storage, locales, ukrainianPresent, … }.
 */
export function detectGodotLocalization(godot) {
  const empty = (system, evidence = []) => ({ system, storage: "Godot .pck", locales: [], ukrainianPresent: false, sourceFiles: [], stringTables: [], evidence });
  if (!godot) return empty("Godot (no project)");
  if (godot.embedded && !godot.pck) return empty("Godot (.pck embedded in the exe — not yet read)", ["embedded pck"]);
  if (!godot.pck || !fs.existsSync(godot.pck)) return empty("Godot (no .pck found)");

  const d = readPckDir(godot.pck);
  if (!d) return empty("Godot (unreadable .pck)");
  // an encrypted directory reads as noise: nothing in it is a file name, so say so instead of "no translation files"
  if (d.dirEncrypted) {
    return { ...empty("Godot (encrypted .pck directory)", [`Godot ${godot.godotVersion || d.godotVersion} (pck format v${d.version})`,
      "the .pck's file list is encrypted — LocaForge can't read or patch it without the game's key"]),
    dirEncrypted: true, godotVersion: godot.godotVersion || d.godotVersion, packFormat: d.version };
  }
  const txt = d.region.toString("latin1");

  const locales = new Set();
  const sourceFiles = new Set();
  // Compiled translations → locales.
  const tr = /[\w:./ +-]*?\.translation\b/gi;
  let m;
  while ((m = tr.exec(txt)) !== null) { const c = localeOfTranslation(m[0]); if (c) locales.add(c.replace("_", "-")); }
  // Source translation tables (the CSV/PO Godot compiled from) — evidence a translation pipeline exists.
  const src = /[\w:./ +-]*?\.(?:csv|po|pot)\b/gi;
  while ((m = src.exec(txt)) !== null) { if (/(locale|translat|lang|i18n|l10n|strings|text)/i.test(m[0])) sourceFiles.add(m[0]); }

  const list = [...locales].sort();
  const sources = [...sourceFiles].sort().slice(0, 12);
  const evidence = [];
  if (godot.godotVersion || d.godotVersion) evidence.push(`Godot ${godot.godotVersion || d.godotVersion} (pck format v${d.version})`);
  if (sources.length) evidence.push("source tables: " + sources.map((s) => s.split(/[\\/]/).pop()).join(", "));
  // Godot 3 (pack format 1): listed, but its translations are not read or written yet — reco.mjs says "not supported"
  const major = Number(String(godot.godotVersion || d.godotVersion || "").split(".")[0]);
  const godot3 = d.version < 2 || (major > 0 && major < 4);
  if (godot3) evidence.push("Godot 3: its compiled translations are not supported yet");

  const has = list.length > 0;
  return {
    system: has ? "Godot translations (.translation)" : (sources.length ? "Godot (source CSV/PO only)" : "Godot (no translation files found)"),
    storage: "Godot .pck (compiled .translation)",
    locales: list,
    ukrainianPresent: list.some(isUk),
    sourceFiles: sources,
    godotVersion: godot.godotVersion || d.godotVersion,
    packFormat: d.version,
    ...(godot3 ? { godot3: true } : {}),
    stringTables: [],
    evidence,
  };
}
