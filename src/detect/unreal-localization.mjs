// Detect an Unreal game's localization: which cultures (languages) it ships, whether the archives are
// AES-encrypted, and how text is packaged. Unreal keeps text in `.locres` files under
// `<Project>/Content/Localization/<Namespace>/<culture>/<Namespace>.locres`, packed into `.pak` (classic)
// or IoStore (`.utoc`/`.ucas`). We read ONLY the index/TOC region (near the end of a .pak, or the small
// .utoc), so we never load the multi-GB payload. If the index is encrypted, paths aren't readable → we
// report `encrypted` and no languages (extraction would then need the game's AES key).
import fs from "node:fs";
import { isDir, listDir, path } from "./util.mjs";

const PAK_MAGIC = 0x5a6f12e1;
// Localization/<Namespace>/<culture>/<file>.locres  — culture is a BCP-47-ish code (en, ja, zh-Hans, pt-BR, uk…)
const CULTURE_RE = /Localization\/([A-Za-z0-9_]+)\/([a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?)\//g;

function readRegion(fd, offset, len) {
  if (len <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, offset);
  return n < len ? buf.subarray(0, n) : buf;
}

function scanText(txt, out) {
  let m;
  CULTURE_RE.lastIndex = 0;
  while ((m = CULTURE_RE.exec(txt)) !== null) { out.namespaces.add(m[1]); out.cultures.add(m[2]); }
}

// Classic .pak: footer (last ≤256 B) → magic, encrypted flag, index offset. The path strings live in the
// index area at the very end, so we read [indexOffset..EOF] (capped) and scan it.
function scanPak(file, out) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 64) return;
    const tail = readRegion(fd, size - Math.min(256, size), Math.min(256, size));
    let mp = -1;
    for (let i = tail.length - 4; i >= 0; i--) { if (tail.readUInt32LE(i) === PAK_MAGIC) { mp = i; break; } }
    if (mp < 0) return;
    const bEncrypted = mp >= 1 ? tail[mp - 1] : 0;
    if (bEncrypted) { out.encrypted = true; return; }
    if (mp + 24 > tail.length) return;
    const indexOffset = Number(tail.readBigInt64LE(mp + 8));
    if (!(indexOffset > 0 && indexOffset < size)) return;
    const region = readRegion(fd, indexOffset, Math.min(size - indexOffset, 128 * 1024 * 1024));
    scanText(region.toString("latin1"), out);
  } catch { /* ignore */ } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

// IoStore .utoc: the header's ContainerFlags (byte 80) has Encrypted (2) ⇒ encrypted (the directory index is then
// unreadable too). NOT the bytes at 0x38: that is the ContainerId, never zero — read as a key GUID it made EVERY
// IoStore game "encrypted" (VOIN, Lords of the Fallen…), and the default key's GUID is all zeros anyway (Hi-Fi RUSH).
// Else the directory index (paths) is inside the .utoc (a small file) → read + scan it.
function scanUtoc(file, out) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return; }
  try {
    const size = fs.fstatSync(fd).size;
    const head = readRegion(fd, 0, Math.min(size, 144));
    if (head.length < 144 || head.toString("latin1", 0, 16) !== "-==--==--==--==-") return;
    if (head[80] & 2) { out.encrypted = true; return; }
    const region = readRegion(fd, 0, Math.min(size, 64 * 1024 * 1024));
    scanText(region.toString("latin1"), out);
  } catch { /* ignore */ } finally { try { fs.closeSync(fd); } catch { /* */ } }
}

// Unreal Engine 3 names a language by a three-letter folder (and file extension): Localization/INT/*.int.
const UE3_LANG = { INT: "en", DEU: "de", FRA: "fr", FRC: "fr-CA", ESN: "es", ESM: "es-419", ITA: "it", JPN: "ja", KOR: "ko",
  CHN: "zh-Hans", TWN: "zh-Hant", POL: "pl", PTB: "pt-BR", BRA: "pt-BR", CZE: "cs", HUN: "hu", RUS: "ru", UKR: "uk", TUR: "tr" };

// LocaForge's own pak and its IoStore pair (`src/unreal/pakinstall.mjs` OUR_FILES; not imported: detection reads, the
// installer writes) — a game's own `_P` paks are read as before
const OURS = /^pakchunk99-WindowsClient_LocaForge_P\.(?:pak|utoc|ucas)$/i;

export function detectUnrealLocalization(unreal) {
  if (unreal?.generation === 3) {                     // UE3: .int files + .upk packages — languages only, nothing read yet
    const langs = listDir(unreal.localizationDir || "").filter((d) => UE3_LANG[d.toUpperCase()] && isDir(path.join(unreal.localizationDir, d)));
    const locales = [...new Set(langs.map((d) => UE3_LANG[d.toUpperCase()]))];
    return { system: "Unreal Engine 3 (.int / .upk)", storage: "Localization/<LANG>/*.int + .upk packages", locales,
      ukrainianPresent: locales.includes("uk"), evidence: langs.length ? [`Localization: ${langs.join(", ")}`] : [] };
  }
  if (!unreal || !unreal.paksDir || !isDir(unreal.paksDir)) {
    return { system: "Unreal (no Paks found)", storage: "Unknown", locales: [], ukrainianPresent: false, evidence: [] };
  }
  const out = { cultures: new Set(), namespaces: new Set(), encrypted: false };
  for (const f of listDir(unreal.paksDir)) {
    if (OURS.test(f)) continue;                       // our own pak: its culture is our translation, not the game's (DEF-58)
    const full = path.join(unreal.paksDir, f);
    if (/\.pak$/i.test(f)) scanPak(full, out);
    else if (/\.utoc$/i.test(f)) scanUtoc(full, out);
  }
  const locales = [...out.cultures].sort();
  const hasUk = locales.some((c) => /^uk([-_]|$)/i.test(c));   // uk, uk-UA, uk_UA …
  const evidence = [];
  if (out.namespaces.size) evidence.push("locres namespaces: " + [...out.namespaces].sort().join(", "));
  if (out.encrypted && !locales.length) evidence.push("archives are AES-encrypted (need the game's key to read)");
  return {
    system: "Unreal .locres" + (out.encrypted && !locales.length ? " (encrypted)" : ""),
    storage: unreal.packaging === "iostore" ? "IoStore (.utoc/.ucas)" : unreal.packaging === "pak+iostore" ? "Pak + IoStore" : "Pak (.pak)",
    locales,
    ukrainianPresent: hasUk,
    encrypted: out.encrypted,
    packaging: unreal.packaging,
    namespaces: [...out.namespaces].sort(),
    stringTables: [],
    evidence,
  };
}
