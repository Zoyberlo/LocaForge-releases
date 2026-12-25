// Extract the game's `.locres` (and find any other file) in its UE paks: the classic flat index (pak v≤9, UE ≤ 4.25 —
// pak.mjs, uncompressed / Zlib) and the v10+ PathHashIndex + full directory index (UE 4.26+ / 5, partial reads here).
// Either may be AES-256-ECB encrypted: read with the recovered key only when the pak flags it. Oodle-compressed blocks
// go to tools/oodle.exe (which loads an oo2core DLL the user already has — Oodle is proprietary and never
// redistributed by us). Every path is engine-relative (the pak's mount point joined — pak.mjs enginePath), and only the
// game's own paks are read (project.mjs gamePakRoots). Returns editor-ready { source, files:[{file, entries}] }.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFooter, readPakFlatLite, readRecordFile, enginePath, aesKey } from "./pak.mjs";
import { gamePakRoots } from "./project.mjs";
import { parseLocres, toEntries } from "./locres.mjs";
import { findCsc } from "./csc.mjs";
import { readUtoc } from "./iostore.mjs";
import { ROOT } from "../root.mjs";
import { isRussian } from "../translate/russian.mjs";

const OODLE_CS = path.join(ROOT, "tools", "oodle.cs");
const OODLE_EXE = path.join(ROOT, "tools", "oodle.exe");
const DLL_CACHE = path.join(ROOT, "tools", "oodle-dll.json");
const align = (n, a) => Math.ceil(n / a) * a;

class R {
  constructor(b, p = 0) { this.b = b; this.p = p; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i64() { const v = Number(this.b.readBigInt64LE(this.p)); this.p += 8; return v; }
  u64() { const v = Number(this.b.readBigUInt64LE(this.p)); this.p += 8; return v; }
  u8() { return this.b[this.p++]; }
  bytes(n) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str() { const len = this.i32(); if (len === 0) return ""; if (len > 0) { const s = this.b.toString("utf8", this.p, this.p + len - 1); this.p += len; return s; } const u = -len; const s = this.b.toString("utf16le", this.p, this.p + (u - 1) * 2); this.p += u * 2; return s; }
  // pak v12 (UE 5.6+, "Utf8PakDirectory"): the full directory index stores FILE names at their exact length, with no
  // trailing NUL (directory names keep theirs) — str() would cut the last character: ".locres" → ".locre"
  strExact() { const len = this.i32(); if (len === 0) return ""; if (len > 0) { const s = this.b.toString("utf8", this.p, this.p + len); this.p += len; return s; } const u = -len; const s = this.b.toString("utf16le", this.p, this.p + u * 2); this.p += u * 2; return s; }
}

const IS_WIN = process.platform === "win32";

/** Wine, for running the Oodle helper on Linux/macOS. Oodle ships only as a Windows DLL, so the helper is a
 *  Windows exe there too — but a Linux gamer running Windows games already has Wine (Steam installs Proton).
 *  Returns the wine binary or null. `LOCAFORGE_WINE` overrides (e.g. a Proton wine). */
let wineCache;
function findWine() {
  if (wineCache !== undefined) return wineCache;
  // Prefer a 64-bit-capable wine: our helper is x86-64 (it must be — it loads the 64-bit oo2core DLL, and
  // a 32-bit process cannot). A distro "wine" may be 32-bit-only, so also look for Steam's Proton, which a
  // Linux gamer running Windows games always has and which is always 64-bit.
  const cands = [process.env.LOCAFORGE_WINE, "wine64", "wine"].filter(Boolean);
  for (const dir of protonDirs()) {
    for (const sub of ["dist/bin/wine64", "files/bin/wine64", "dist/bin/wine", "files/bin/wine"]) {
      const p = path.join(dir, sub);
      if (fs.existsSync(p)) cands.push(p);
    }
  }
  for (const w of cands) {
    try { execFileSync(w, ["--version"], { stdio: "ignore" }); wineCache = w; return w; } catch { /* next */ }
  }
  wineCache = null; return null;
}

/** Steam's installed Proton builds (newest first) — each bundles a 64-bit wine. */
function protonDirs() {
  const out = [];
  const home = os.homedir();
  for (const base of [`${home}/.steam/steam/steamapps/common`, `${home}/.local/share/Steam/steamapps/common`,
    `${home}/.var/app/com.valvesoftware.Steam/.local/share/Steam/steamapps/common`]) {
    try {
      for (const e of fs.readdirSync(base)) if (/^Proton/i.test(e)) out.push(path.join(base, e));
    } catch { /* not installed */ }
  }
  return out.sort().reverse();
}

/** Wine maps the host root at drive Z:, so /tmp/x → Z:\tmp\x . */
const toWinePath = (p) => "Z:" + path.resolve(p).replace(/\//g, "\\");

/** Run the Oodle helper (natively on Windows, through Wine elsewhere). Throws with a clear reason. */
function runOodle(args) {
  if (IS_WIN) return execFileSync(OODLE_EXE, args, { stdio: ["ignore", "ignore", "pipe"] });
  const wine = findWine();
  if (!wine) {
    throw new Error("This game's data is Oodle-compressed. On Linux that needs Wine — install it " +
      "(e.g. `sudo apt install wine`), or extract the text on Windows. See docs/LINUX.md.");
  }
  // Convert every path-like argument; flags (--batch) pass through untouched.
  const wargs = args.map((a) => (a.startsWith("-") ? a : toWinePath(a)));
  try {
    // Capture BOTH streams: Wine reports launch failures ("Bad EXE format") on stdout, not stderr.
    return execFileSync(wine, [OODLE_EXE, ...wargs], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, WINEDEBUG: "-all" },   // keep Wine's chatter out of the diagnosis
    });
  } catch (e) {
    // Turn Wine's cryptic failures into something the user can act on, instead of a silent 0 strings.
    const msg = [e.stdout, e.stderr, e.message].map((s) => String(s || "")).join("\n").trim();
    if (/Bad EXE format/i.test(msg)) {
      throw new Error("Wine cannot run the 64-bit Oodle helper — your Wine is 32-bit-only or its prefix is " +
        "win32. Use a 64-bit Wine (or Steam's Proton), e.g. WINEARCH=win64. See docs/LINUX.md.");
    }
    if (/mscoree|mono|\.NET/i.test(msg)) {
      throw new Error("Wine is missing .NET support (wine-mono) needed by the Oodle helper. Install wine-mono, " +
        "or use Steam's Proton. See docs/LINUX.md.");
    }
    throw new Error("Oodle decompression via Wine failed: " + (msg.split("\n").find((l) => l.trim()) || "unknown error"));
  }
}

function ensureOodleExe() {
  try { if (fs.existsSync(OODLE_EXE) && (IS_WIN ? fs.statSync(OODLE_EXE).mtimeMs >= fs.statSync(OODLE_CS).mtimeMs : true)) return OODLE_EXE; } catch { /* */ }
  // Only Windows can build it (csc). Elsewhere the prebuilt helper ships in the package.
  if (!IS_WIN) throw new Error("tools/oodle.exe is missing from this build — Oodle-compressed games can't be read.");
  const csc = findCsc(); if (!csc) throw new Error("no .NET csc to build the Oodle helper");
  execFileSync(csc, ["/nologo", "/platform:x64", "/out:" + OODLE_EXE, OODLE_CS], { stdio: "ignore" });
  return OODLE_EXE;
}

/** Locate an oo2core DLL the user already has (game dir, then sibling Steam games). Prefer newest version. */
export function findOodleDll(gameDir) {
  try { const c = JSON.parse(fs.readFileSync(DLL_CACHE, "utf8")); if (c.dll && fs.existsSync(c.dll)) return c.dll; } catch { /* */ }
  const hits = [];
  const walk = (dir, depth) => {
    if (depth < 0 || hits.length > 40) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isFile() && /^oo2core_(\d+)_win64\.dll$/i.test(e.name)) hits.push(full);
      else if (e.isDirectory() && !/^(__|\.)/.test(e.name)) walk(full, depth - 1);
    }
  };
  if (gameDir) walk(gameDir, 6);
  if (!hits.length) {                                  // scan sibling games under steamapps/common
    const common = gameDir ? path.dirname(gameDir) : null;
    if (common) { let games; try { games = fs.readdirSync(common, { withFileTypes: true }); } catch { games = []; }
      for (const g of games) { if (hits.length) break; if (g.isDirectory()) walk(path.join(common, g.name), 4); } }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => (parseInt(b.match(/_(\d+)_/)[1], 10)) - (parseInt(a.match(/_(\d+)_/)[1], 10)));   // newest first
  try { fs.mkdirSync(path.dirname(DLL_CACHE), { recursive: true }); fs.writeFileSync(DLL_CACHE, JSON.stringify({ dll: hits[0] })); } catch { /* */ }
  return hits[0];
}

const decrypt = (buf, key) => { const d = crypto.createDecipheriv("aes-256-ecb", key, null); d.setAutoPadding(false); return Buffer.concat([d.update(buf), d.final()]); };

/** Where an entry's data starts, from its encoded index entry (v10+): u32 flags — bit 31 = the offset fits 32 bits;
 *  the low 6 bits = the compression block size in 2 KB units, 0x3f = "not representable", and then the real block size
 *  follows as a u32 BEFORE the offset. Read at a fixed +4 that gave garbage for such entries (Stray's big Noto fonts);
 *  .locres never use an odd block size, so extraction never showed it. */
export function encodedEntryOffset(encoded, encOff) {
  const flags = encoded.readUInt32LE(encOff);
  const at = encOff + 4 + ((flags & 0x3f) === 0x3f ? 4 : 0);
  return (flags >>> 31) & 1 ? encoded.readUInt32LE(at) : Number(encoded.readBigUInt64LE(at));
}

/** A pak's full directory index → [{ path, encOff }]. Directory names are FStrings ending in a NUL; so are FILE names up
 *  to pak v11, while v12 (UE 5.6+) stores them at their exact length — read with str(), ".locres" became ".locre" and
 *  VOIN / Far Far West showed no text at all. */
export function readFullDirectory(buf, version) {
  const rd = new R(buf, 0); const numDirs = rd.i32(); const files = [];
  const fileName = version >= 12 ? () => rd.strExact() : () => rd.str();
  for (let i = 0; i < numDirs; i++) { const dir = rd.str(); const nf = rd.i32(); for (let j = 0; j < nf; j++) { const file = fileName(); const encOff = rd.i32(); files.push({ path: dir + file, encOff }); } }
  return files;
}

const LOC_RE = /\/Content\/Localization\/([^/]+)\/([^/]+)\/\1\.locres$/i;
// A target named Debug is a developer menu (ENDER LILIES: "Fly Mode", "Unlock ALL Spirits"), left out like Engine and
// plugin targets (decisions.md → "`.locres` versions 1 and 4"; it read only once v2 refcounts were, DEF-05).
const isGameLoc = (p) => LOC_RE.test(p) && !/(^|\/)Engine\//i.test(p) && !/\/Plugins\//i.test(p) && !/\/Localization\/Debug\//i.test(p);
// Content/Localization/<Target>/<Target>.locmeta — names the target's NATIVE culture: the language the game was written in.
const LOCMETA_RE = /\/Content\/Localization\/([^/]+)\/\1\.locmeta$/i;
const isGameMeta = (p) => LOCMETA_RE.test(p) && !/(^|\/)Engine\//i.test(p) && !/\/Plugins\//i.test(p);
// A pak in a mod folder is someone's mod, not the game: its cultures are no candidate for "the original".
const MOD_DIR = /[\\/](~mods|mods|logicmods)[\\/]/i;

const LOCMETA_MAGIC = "4fee4ca1684855836c4c46bd70da507c";   // FGuid(0xA14CEE4F, 0x83554868, 0xBD464C6C, 0x7C50DA70)
/** A `.locmeta` (FTextLocalizationMetaDataResource: magic, uint8 version, FString NativeCulture, FString NativeLocRes,
 *  version ≥ 1: TArray<FString> CompiledCultures) → { nativeCulture, compiledCultures } | null. */
export function parseLocmeta(buf) {
  if (!buf || buf.length < 21 || buf.subarray(0, 16).toString("hex") !== LOCMETA_MAGIC) return null;
  let o = 17;
  const str = () => {                                  // FString: int32 length incl. NUL; negative = UTF-16
    const n = buf.readInt32LE(o); o += 4;
    if (n === 0) return "";
    if (n > 0) { const v = buf.toString("utf8", o, o + n - 1); o += n; return v; }
    const v = buf.toString("utf16le", o, o + (-n - 1) * 2); o += -n * 2; return v;
  };
  try {
    const nativeCulture = str();
    str();                                             // NativeLocRes
    const compiledCultures = [];
    if (buf[16] >= 1 && o + 4 <= buf.length) { const n = buf.readInt32LE(o); o += 4; for (let i = 0; i < n && i < 1000; i++) compiledCultures.push(str()); }
    return nativeCulture ? { nativeCulture, compiledCultures } : null;
  } catch { return null; }
}

/** A `.locmeta`'s layout, to rewrite it: { version, nativeCulture, compiledCultures, countAt, listEnd } — countAt = the
 *  offset of the compiled list's int32 count, listEnd = the end of its last FString (v2's bIsUGC and anything newer
 *  follow, kept as they are). null when it isn't one, or is v0 (no list: the engine scans the culture folders). */
export function readLocmeta(buf) {
  if (!buf || buf.length < 21 || buf.subarray(0, 16).toString("hex") !== LOCMETA_MAGIC || buf[16] < 1) return null;
  let o = 17;
  const str = () => {
    const n = buf.readInt32LE(o); o += 4;
    if (n === 0) return "";
    if (n > 0) { if (n > 4096) throw new Error("bad FString"); const v = buf.toString("utf8", o, o + n - 1); o += n; return v; }
    if (-n > 4096) throw new Error("bad FString");
    const v = buf.toString("utf16le", o, o + (-n - 1) * 2); o += -n * 2; return v;
  };
  try {
    const nativeCulture = str(); str();
    const countAt = o, n = buf.readInt32LE(o); o += 4;
    if (n < 0 || n > 1000) return null;
    const compiledCultures = [];
    for (let i = 0; i < n; i++) compiledCultures.push(str());
    if (o > buf.length) return null;
    return { version: buf[16], nativeCulture, compiledCultures, countAt, listEnd: o };
  } catch { return null; }
}

/** The `.locmeta` with `culture` added to its compiled cultures — the list the engine offers as the game's languages
 *  (and checks a requested culture against) when the file has one — or null when nothing is to change: the culture is
 *  listed already (any case), the file is v0 / unreadable, or its list is empty (then the engine scans the folders, and
 *  our pak's `<culture>/` folder is found). Every other byte is kept: the native culture, the native `.locres`, the
 *  cultures as the game wrote them, and what follows the list (v2's bIsUGC). */
export function locmetaWithCulture(buf, culture) {
  const m = readLocmeta(buf);
  if (!m || !culture || !m.compiledCultures.length || m.compiledCultures.some((c) => c.toLowerCase() === String(culture).toLowerCase())) return null;
  if (!/^[\x20-\x7e]+$/.test(culture)) return null;                // a culture code is ASCII (an ANSI FString below)
  const count = Buffer.alloc(4); count.writeInt32LE(m.compiledCultures.length + 1);
  const name = Buffer.from(culture + "\0", "latin1"), len = Buffer.alloc(4); len.writeInt32LE(name.length);
  return Buffer.concat([buf.subarray(0, m.countAt), count, buf.subarray(m.countAt + 4, m.listEnd), len, name, buf.subarray(m.listEnd)]);
}

/** The source culture of an extraction: the user's choice → English in any form (en, en-US) — Ukrainian teams translate
 *  from English even when the game was written in Chinese (Thymesia) or Korean (Stellar Blade), as `pickSource` does
 *  for Unity → the game's native culture (`.locmeta`) → a culture the game's own paks carry. The last step is a GUESS
 *  (`guessed: true`): the game page says so and lets the user pick another — audit bug #3: Sifu's only readable
 *  `.locres` came from a fan mod, so its Ukrainian text became "the original". Never Russian, at any step — not even the
 *  user's pick or the native culture (LocaForge never translates from Russian — russian.mjs). */
// The same .locres in two paks read (a `-patch` pak not named `_P`): one record per path — both went into our pak, two
// records at one path (inventory 23). The game's own numbered patch pak wins, the highest number first (`patchNumber`);
// then a pak named like a patch, else the later one; which of those the engine mounts first was not measured.
function onePerPath(hits) {
  const pick = new Map(), patch = (h) => /patch/i.test(path.basename(h.pakPath)), num = (h) => patchNumber(h.pakPath);
  for (const h of hits) {
    const o = pick.get(h.full);
    if (!o || num(h) > num(o) || (num(h) === num(o) && (patch(h) || !patch(o)))) pick.set(h.full, h);
  }
  return [...pick.values()];
}

export function chooseSource(cultures, { sourceCulture, nativeCulture, modOnly = new Set() } = {}) {
  const has = (c) => !!c && cultures.includes(c) && !isRussian(c);
  if (has(sourceCulture)) return { source: sourceCulture, guessed: false };
  const en = cultures.find((c) => /^en$/i.test(c)) || cultures.find((c) => /^en[-_]us$/i.test(c))
    || cultures.find((c) => /^en([-_]|$)/i.test(c));
  if (en) return { source: en, guessed: false };
  if (has(nativeCulture)) return { source: nativeCulture, guessed: false };
  const others = cultures.filter((c) => !isRussian(c)), own = others.filter((c) => !modOnly.has(c));
  return { source: own[0] || others[0] || "en", guessed: cultures.length > 0 };
}
/** Cultures that only mod paks carry. */
const modOnlyCultures = (hits) => new Set(hits.map((h) => h.culture).filter((c) => hits.every((h) => h.culture !== c || h.mod)));
/** The chosen culture's `.locres` all come from mod paks (`resolveSourceLocres` then looks at the other pak format). */
const fromModOnly = (hits, culture) => hits.some((h) => h.culture === culture) && hits.every((h) => h.culture !== culture || h.mod);

/**
 * Extract game `.locres` from classic flat-index paks (pak v≤9, UE ≤ 4.25; no Oodle DLL needed — handles uncompressed
 * + Zlib entries; an AES-encrypted index / entry with the key, `keyHex`). Scans every pak's index cheaply (footer +
 * index only), then reads just the source culture's entries — partially, never a whole pak (one over 2 GiB can't be
 * read whole at all: a UE4 game with one big `pakchunk0`). Returns `{ source, cultures, project,
 * files:[{path,target,parsed}] }` (the shape `extractV11SourceLocres` returns too, so install can reuse it); `files:[]`
 * when nothing is readable, with a `reason` when that is known (an encrypted index without / with a wrong key, an
 * unreadable entry).
 */
export function extractFlatSourceLocres(gameDir, { sourceCulture, keyHex } = {}) {
  const paks = gamePaks(gameDir);
  const key = aesKey(keyHex);
  const hits = [], metas = [];                           // hits: { pakPath, record, target, culture, full, mod }
  let locked = 0, badKey = 0;
  for (const pakPath of paks) {
    const lite = readPakFlatLite(pakPath, key);
    if (lite.encrypted) { locked++; if (lite.badKey) badKey++; continue; }
    if (!lite.records?.length) continue;
    const mod = MOD_DIR.test(pakPath);
    for (const rec of lite.records) {
      const full = enginePath(lite.mountPoint, rec.path);
      const m = full.match(LOC_RE);
      if (m && isGameLoc(full)) hits.push({ pakPath, record: rec, target: m[1], culture: m[2], full, mod });
      else if (!mod && isGameMeta(full)) metas.push({ pakPath, record: rec });
    }
  }
  if (!hits.length) {
    const reason = !locked ? null : badKey ? "the AES key does not decrypt this game's pak index"
      : "this game's pak index is AES-encrypted: it needs the game's key";
    return { source: "en", cultures: [], project: "", files: [], reason };
  }
  const cultures = [...new Set(hits.map((h) => h.culture))];
  let nativeCulture = null;
  for (const mt of metas) { try { nativeCulture = parseLocmeta(readRecordFile(mt.pakPath, mt.record, key))?.nativeCulture || null; } catch { /* */ } if (nativeCulture) break; }
  const { source: src, guessed } = chooseSource(cultures, { sourceCulture, nativeCulture, modOnly: modOnlyCultures(hits) });
  const project = (hits[0].full.split("/Content/")[0] || "").replace(/^\/+/, "");
  const files = [];
  let reason = null;
  for (const h of onePerPath(hits.filter((x) => x.culture === src))) {
    try {
      files.push({ path: h.full.replace(/^\/+/, ""), target: h.target, parsed: parseLocres(readRecordFile(h.pakPath, h.record, key)) });
    } catch (e) { reason ||= e.message; }   // an Oodle-compressed / encrypted-without-key / broken entry: the first reason is kept
  }
  return { source: src, cultures, project, files, nativeCulture, sourceGuessed: guessed, fromMod: fromModOnly(hits, src), reason: files.length ? null : reason };
}

// ── pak version 10-12 path (UE 4.26+/UE5): PathHashIndex + FullDirectoryIndex, Oodle/Zlib. Handles the huge
// modern paks (Abyssus 4.6 GB, Thymesia 11.5 GB) via file-handle PARTIAL reads — never loads the payload.
// AES-decrypts the index/entries ONLY when the pak flags it encrypted (so unencrypted games need no key). v9 (UE 4.25,
// FrozenIndex) still has the flat index: extractFlatSourceLocres / pak.mjs read it. ──
const readAtFd = (fd, off, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, off); return n < len ? b.subarray(0, n) : b; };

/** Footer via a file handle → { version, indexOffset, indexSize, encryptedIndex, methods:[name…] (v8+), … } (readFooter). */
function readFooterFd(fd, size) {
  const tlen = Math.min(256, size);
  return readFooter(readAtFd(fd, size - tlen, tlen));   // offsets are absolute
}

/** Parse a v10-12 primary index + full directory index (partial reads). Returns { mount, encoded, files:[{path, encOff}] }. */
function parseV11IndexFd(fd, foot, keyBuf) {
  let idx = readAtFd(fd, foot.indexOffset, foot.indexSize);
  if (foot.encryptedIndex) { if (!keyBuf) throw new Error("index encrypted (need AES key)"); idx = decrypt(idx, keyBuf); }
  const r = new R(idx, 0);
  const mount = r.str();
  r.i32();                                               // entry count
  r.u64();                                               // PathHashSeed
  if (r.i32()) { r.i64(); r.i64(); r.bytes(20); }        // optional PathHashIndex (offset/size/hash)
  let fdOff, fdSize; if (r.i32()) { fdOff = r.i64(); fdSize = r.i64(); r.bytes(20); } else throw new Error("pak has no full directory index");
  const encoded = Buffer.from(r.bytes(r.i32()));
  let fdBuf = readAtFd(fd, fdOff, fdSize);
  if (foot.encryptedIndex) fdBuf = decrypt(fdBuf, keyBuf);
  return { mount, encoded, files: readFullDirectory(fdBuf, foot.version) };
}

/** The Oodle helper and DLL, made ready on the first Oodle entry and once per game read: → the DLL path (or null), or
 *  throws why it can't be (no oodle.exe in this build, no Wine — the reason the caller then shows). */
function oodleGetter(gameDir) {
  let ready = false, dll = null, err = null;
  return () => {
    if (!ready) { ready = true; try { ensureOodleExe(); dll = findOodleDll(gameDir); } catch (e) { err = e; } }
    if (err) throw err;
    return dll;
  };
}

/** Extract one file from a v11 pak (partial reads) → raw bytes. Uncompressed / Zlib / Gzip inline; Oodle via oodle.exe —
 *  `oodle` = a getter (`oodleGetter`), called only for an Oodle entry: an uncompressed or Zlib game is never told
 *  «oodle.exe is missing» or «needs Wine». */
function extractV11FileFd(fd, encoded, encOff, keyBuf, oodle, methods) {
  const entryOffset = encodedEntryOffset(encoded, encOff);
  // the in-data header: 48 fixed bytes, then — compressed only — a block count and 16 bytes per block, then the flags
  // byte and the block size. A big font has thousands of 64 KB blocks: its header outgrows any fixed-size read.
  let hbuf = readAtFd(fd, entryOffset, 64);
  if (hbuf.length >= 52 && hbuf.readInt32LE(24) !== 0) {
    const n = hbuf.readInt32LE(48), unc = Number(hbuf.readBigInt64LE(16));
    if (n < 0 || n > Math.ceil(unc / 1024) + 1) throw new Error(`bad entry header (${n} blocks for ${unc} bytes)`);
    const need = 52 + n * 16 + 5;
    if (need > hbuf.length) hbuf = readAtFd(fd, entryOffset, need);
  }
  const h = new R(hbuf, 0);
  h.i64(); h.i64(); const unc = h.i64();                 // Offset, Size, UncompressedSize
  const method = h.i32(); h.bytes(20);                   // CompressionMethodIndex, Hash
  const blocks = [];
  if (method !== 0) { const blockCount = h.i32(); for (let i = 0; i < blockCount; i++) blocks.push({ start: h.i64(), end: h.i64() }); }   // block array only for COMPRESSED entries
  const enc = h.u8() & 1; const blockSize = h.u32();
  // entries encrypted under a plain index: said so, not a TypeError about "key" (inventory 23)
  if (enc && !keyBuf) throw new Error("this game's text is AES-encrypted: it needs the game's key");
  const blockCount = blocks.length;
  const headerLen = h.p;
  const name = method === 0 ? "" : (methods[method - 1] || "");

  if (method === 0) {                                    // uncompressed
    let raw = readAtFd(fd, entryOffset + headerLen, enc ? align(unc, 16) : unc);
    if (enc) raw = decrypt(raw, keyBuf).subarray(0, unc);
    return raw;
  }
  if (/^(zlib|gzip)$/i.test(name)) {                     // Zlib / Gzip blocks
    const out = [], unpack = /zlib/i.test(name) ? zlib.inflateSync : zlib.gunzipSync;
    for (const b of blocks) { const clen = b.end - b.start; let comp = readAtFd(fd, entryOffset + b.start, enc ? align(clen, 16) : clen); if (enc) comp = decrypt(comp, keyBuf).subarray(0, clen); out.push(unpack(comp)); }
    return Buffer.concat(out);
  }
  // another named codec (LZ4, a UE5 option) is not Oodle: say so, rather than a misleading «Oodle … failed»
  if (name && !/oodle/i.test(name)) throw new Error(`this pak's entries are compressed with ${name}, which LocaForge doesn't read`);
  // Oodle (the common case) — decrypt each block, hand all blocks + a manifest to oodle.exe in one call
  const parts = []; let done = 0;
  for (let i = 0; i < blockCount; i++) {
    const clen = blocks[i].end - blocks[i].start;
    let comp = readAtFd(fd, entryOffset + blocks[i].start, enc ? align(clen, 16) : clen);
    if (enc) comp = decrypt(comp, keyBuf).subarray(0, clen);
    const rawLen = Math.min(blockSize, unc - done); done += rawLen;
    parts.push({ comp, size: rawLen });
  }
  return unoodle(oodle, parts);
}

/** Oodle blocks [{comp, size (raw)}] → their raw bytes one after another, in ONE run of the helper. */
let unoodleN = 0;
function unoodle(oodle, parts) {
  const oodleDll = oodle();
  if (!oodleDll) throw new Error("no Oodle DLL (oo2core_*_win64.dll) to decompress this pak");
  const tmp = os.tmpdir(), id = `${process.pid}_${++unoodleN}`;
  const inF = path.join(tmp, `_lfv11_in_${id}.bin`), manF = path.join(tmp, `_lfv11_man_${id}.txt`), outF = path.join(tmp, `_lfv11_out_${id}.bin`);
  let cursor = 0;
  const man = parts.map((p) => { const l = `${cursor},${p.comp.length},${p.size}`; cursor += p.comp.length; return l; });
  fs.writeFileSync(inF, Buffer.concat(parts.map((p) => p.comp))); fs.writeFileSync(manF, man.join("\n"));
  try { runOodle(["--batch", oodleDll, inF, manF, outF]); return fs.readFileSync(outF); }
  finally { for (const p of [inF, manF, outF]) try { fs.unlinkSync(p); } catch { /* */ } }
}

/** v10-12 source-locres extraction (Abyssus/Stray/Thymesia + encrypted-index UE5). Same parsed shape as flat. */
export function extractV11SourceLocres(gameDir, keyHex, { sourceCulture } = {}) {
  const paks = gamePaks(gameDir);
  const keyBuf = aesKey(keyHex);   // a malformed key → null: "needs the key", not a pak skipped without a word
  const hits = [], metas = [];                           // hits: { pakPath, foot, encoded, record, target, culture, full, mod }
  let indexReason = null;                                // a v10+ index not read: said when nothing else is found (inventory 23)
  for (const pakPath of paks) {
    let fd; try { fd = fs.openSync(pakPath, "r"); } catch { continue; }
    try {
      const foot = readFooterFd(fd, fs.fstatSync(fd).size);
      if (foot.version < 10) continue;                   // the flat index (v≤9) is extractFlatSourceLocres's
      if (foot.encryptedIndex && !keyBuf) continue;      // encrypted → needs key (gated upstream)
      let parsed; try { parsed = parseV11IndexFd(fd, foot, keyBuf); } catch (e) { indexReason ||= `${path.basename(pakPath)}: ${e.message}`; continue; }
      const mod = MOD_DIR.test(pakPath);
      for (const rec of parsed.files) {
        const full = enginePath(parsed.mount, rec.path);
        const m = full.match(LOC_RE);
        if (m && isGameLoc(full)) hits.push({ pakPath, foot, encoded: parsed.encoded, record: rec, target: m[1], culture: m[2], full, mod });
        else if (!mod && isGameMeta(full)) metas.push({ pakPath, foot, encoded: parsed.encoded, record: rec });
      }
    } catch { /* skip unreadable pak */ } finally { fs.closeSync(fd); }
  }
  if (!hits.length) return { source: "en", cultures: [], project: "", files: [], reason: indexReason };
  const cultures = [...new Set(hits.map((h) => h.culture))];
  const project = (hits[0].full.split("/Content/")[0] || "").replace(/^\/+/, "");
  let reason = null;
  const oodle = oodleGetter(gameDir);
  let nativeCulture = null;
  for (const mt of metas) {
    const fd = fs.openSync(mt.pakPath, "r");
    try { nativeCulture = parseLocmeta(extractV11FileFd(fd, mt.encoded, mt.record.encOff, keyBuf, oodle, mt.foot.methods))?.nativeCulture || null; }
    catch { /* unreadable */ } finally { fs.closeSync(fd); }
    if (nativeCulture) break;
  }
  const { source: src, guessed } = chooseSource(cultures, { sourceCulture, nativeCulture, modOnly: modOnlyCultures(hits) });
  const files = [];
  for (const h of onePerPath(hits.filter((x) => x.culture === src))) {
    const fd = fs.openSync(h.pakPath, "r");
    try {
      const raw = extractV11FileFd(fd, h.encoded, h.record.encOff, keyBuf, oodle, h.foot.methods);
      files.push({ path: h.full.replace(/^\/+/, ""), target: h.target, parsed: parseLocres(raw) });
    } catch (e) { reason ||= e.message; }   // keep the FIRST reason so the caller can explain the empty result
    finally { fs.closeSync(fd); }
  }
  // `reason` matters most on Linux (Oodle needs Wine) — without it the user just sees "0 strings".
  return { source: src, cultures, project, files, nativeCulture, sourceGuessed: guessed, fromMod: fromModOnly(hits, src), reason: files.length ? null : reason };
}

/**
 * Every file in the game's paks whose path passes `test(full)` ("/Project/Content/…", engine-relative: the pak's mount
 * joined) — classic flat-index v≤9 and v10-12 paks, AES when a pak flags it and a key is given, Zlib inline, Oodle via
 * the helper — read lazily: [{ full, pakPath, mod, read() → Buffer }]. The fonts use it (unreal/fonts.mjs); `.locres`
 * keep their own paths (they also choose the culture). A path in several paks comes once per pak, the game's newest patch
 * pak first (`gamePaks`); another `_P` pak (a mod's, ours) is never read, as everywhere here.
 */
export function findPakFiles(gameDir, keyHex, test) {
  const paks = gamePaks(gameDir);
  const keyBuf = aesKey(keyHex);   // a malformed key → null: "needs the key", not a pak skipped without a word
  const flatKey = aesKey(keyHex);
  const oodle = oodleGetter(gameDir);
  const out = [];
  for (const pakPath of paks) {
    const mod = MOD_DIR.test(pakPath);
    let fd; try { fd = fs.openSync(pakPath, "r"); } catch { continue; }
    try {
      const foot = readFooterFd(fd, fs.fstatSync(fd).size);
      if (foot.version < 10) {                           // the flat index (v9 included: PathHashIndex came with v10)
        const lite = readPakFlatLite(pakPath, flatKey);
        for (const rec of lite.records || []) {
          const full = enginePath(lite.mountPoint, rec.path);
          if (test(full)) out.push({ full, pakPath, mod, read: () => readRecordFile(pakPath, rec, flatKey) });
        }
        continue;
      }
      if (foot.encryptedIndex && !keyBuf) continue;
      let parsed; try { parsed = parseV11IndexFd(fd, foot, keyBuf); } catch { continue; }
      for (const rec of parsed.files) {
        const full = enginePath(parsed.mount, rec.path);
        if (!test(full)) continue;
        out.push({ full, pakPath, mod, read: () => {
          const f = fs.openSync(pakPath, "r");
          try { return extractV11FileFd(f, parsed.encoded, rec.encOff, keyBuf, oodle, foot.methods); } finally { fs.closeSync(f); }
        } });
      }
    } catch { /* an unreadable pak */ } finally { fs.closeSync(fd); }
  }
  return out;
}

/**
 * The packages in the game's IoStore containers (`.utoc` / `.ucas`, UE 4.27+ — where a game made with them keeps its
 * assets; its `.pak` holds only loose files) whose path passes `test(full)`: { files: [{ full, container, mod, size,
 * toc, index }], locked: the containers whose file list can't be read — encrypted, no (right) key }. A package in several
 * containers comes once, the newest patch's, as `gamePaks` orders them. `readIoFiles` reads them.
 */
export function findIoFiles(gameDir, keyHex, test) {
  const key = aesKey(keyHex), seen = new Set(), out = { files: [], locked: 0 };
  for (const pakPath of gamePaks(gameDir)) {
    const container = pakPath.replace(/\.pak$/i, ".utoc");
    let buf, toc;
    try { buf = fs.readFileSync(container); } catch { continue; }                 // a pak alone
    try { toc = readUtoc(buf, key && ((b) => decrypt(b, key))); } catch { out.locked++; continue; }
    for (const f of toc?.files || []) {
      const k = f.path.toLowerCase();
      if (!test(f.path) || seen.has(k)) continue;
      seen.add(k);
      out.files.push({ full: f.path, container, mod: MOD_DIR.test(pakPath), size: toc.at(f.index).length, toc, index: f.index });
    }
  }
  return out;
}

/** The bytes of `findIoFiles` packages, the first `limit` of each: a Buffer, or an Error, per file. All the Oodle blocks
 *  go through one run of the helper — a scan looks into hundreds of packages. */
export function readIoFiles(gameDir, keyHex, files, limit = Infinity) {
  const key = aesKey(keyHex), oodle = oodleGetter(gameDir), fds = new Map(), oo = [];
  const open = (f, part) => {
    const p = f.container.replace(/\.utoc$/i, part ? `_s${part}.ucas` : ".ucas");
    if (!fds.has(p)) fds.set(p, fs.openSync(p, "r"));
    return fds.get(p);
  };
  const read = (f) => {
    const { offset, length } = f.toc.at(f.index), want = Math.min(length, limit), bs = f.toc.blockSize, first = Math.floor(offset / bs), out = [];
    if (!want) return { out, skip: 0, want };
    for (let i = first; i <= Math.floor((offset + want - 1) / bs); i++) {
      const b = f.toc.block(i), at = BigInt(b.offset), part = Number(at / f.toc.partitionSize), name = b.method ? f.toc.methods[b.method - 1] || "" : "";
      let comp = readAtFd(open(f, part), Number(at % f.toc.partitionSize), f.toc.encrypted ? align(b.csize, 16) : b.csize);
      if (f.toc.encrypted) { if (!key) throw new Error("the container is encrypted: it needs the game's key"); comp = decrypt(comp, key); }
      comp = comp.subarray(0, b.csize);
      if (!b.method) out.push({ raw: comp.subarray(0, b.usize) });
      else if (/^zlib$/i.test(name)) out.push({ raw: zlib.inflateSync(comp) });
      else if (/^gzip$/i.test(name)) out.push({ raw: zlib.gunzipSync(comp) });
      else if (/oodle/i.test(name)) out.push({ comp, size: b.usize });
      else throw new Error(`this container is compressed with ${name || "an unnamed codec"}, which LocaForge doesn't read`);
    }
    oo.push(...out.filter((x) => x.comp));
    return { out, skip: offset - first * bs, want };
  };
  try {
    const got = files.map((f) => { try { return read(f); } catch (e) { return e; } });
    let oodleErr = null;
    if (oo.length) { try { const raw = unoodle(oodle, oo); let p = 0; for (const x of oo) { x.raw = raw.subarray(p, p + x.size); p += x.size; } } catch (e) { oodleErr = e; } }
    return got.map((g) => (g instanceof Error ? g : oodleErr && g.out.some((x) => x.comp) ? oodleErr : Buffer.concat(g.out.map((x) => x.raw)).subarray(g.skip, g.skip + g.want)));
  } finally { for (const fd of fds.values()) fs.closeSync(fd); }
}

/** How an extraction's culture was chosen, best first — chooseSource's order: the user's pick, English, the native
 *  culture, a guess among the game's own paks, a guess that only a mod's paks carry. */
function pickRank(r, sourceCulture) {
  if (sourceCulture && r.source === sourceCulture) return 0;
  if (/^en([-_]|$)/i.test(r.source)) return 1;
  if (!r.sourceGuessed) return 2;
  return r.fromMod ? 4 : 3;
}

/** Resolve the source `.locres` set (parsed): flat v≤9 (Sifu; UE ≤ 4.25) → v10-12 partial-read + Oodle
 *  (Abyssus/Stray/Thymesia); either decrypts with the key only when the pak is flagged encrypted. Shared by extract +
 *  install. The two formats are read apart: when the flat pick comes only from MOD paks (`fromMod` — a fan mod in
 *  `~mods/` built by an older tool), the game's own v10+ paks are read too and win when their pick is at least as good
 *  (`pickRank`) — a mod's culture must not hide the game's English. Extract and install go the same way (install passes
 *  the culture chosen). */
export function resolveSourceLocres(gameDir, keyHex, opts = {}) {
  const flat = extractFlatSourceLocres(gameDir, { ...opts, keyHex });
  if (flat.files.length && !flat.fromMod) return flat;
  const v11 = extractV11SourceLocres(gameDir, keyHex, opts);
  if (v11.files.length && (!flat.files.length || (!v11.fromMod && pickRank(v11, opts.sourceCulture) <= pickRank(flat, opts.sourceCulture)))) return v11;
  if (flat.files.length) return flat;
  // Neither path produced files: prefer whichever at least detected cultures, but always carry v11's
  // `reason` (that's where Oodle/Wine failures are reported) so the caller can explain the empty result.
  return v11.cultures.length ? v11 : { ...flat, reason: v11.reason || flat.reason || null };
}

/** Editor-facing wrapper: flatten to { file, entries:[{key,source}] }. */
export function extractGameLocres(gameDir, keyHex, opts = {}) {
  const r = resolveSourceLocres(gameDir, keyHex, opts);
  return {
    source: r.source, cultures: r.cultures, nativeCulture: r.nativeCulture || null, sourceGuessed: !!r.sourceGuessed,
    files: r.files.map((f) => ({ file: `${f.target}.locres`, target: f.target, entries: toEntries(f.parsed) })),
    reason: r.reason || null,          // why the result is empty (e.g. Oodle needs Wine) — surfaced to the UI
  };
}

// small helpers
/** The number of a game's own patch pak: `<base>_<N>_P.pak` as UnrealPak names it, with `<base>.pak` beside it
 *  (Echoes of Aincrad's `pakchunk0-WindowsClient_0_P.pak`: its Game.locres is the current text, the base pak's is the
 *  text of the release) → N, else -1 (a base pak, a mod's `_P`, our own). */
export function patchNumber(pakPath) {
  const m = path.basename(pakPath).match(/^(.+)_(\d+)_P\.pak$/i);
  return m && fs.existsSync(path.join(path.dirname(pakPath), `${m[1]}.pak`)) ? Number(m[2]) : -1;
}
/** The game's paks: those under its own project folder and `Engine/` (project.mjs gamePakRoots) — not another UE
 *  program shipped beside it (P3R's Artbook / Soundtrack, Rogue Core's BugReportClient: their `Game.locres` and fonts
 *  were read as the game's, and went into its `_P.pak`). No project folder found → every pak under the game folder. */
export function gamePaks(gameDir) {
  const out = [];
  for (const dir of gamePakRoots(gameDir)) walkPaks(dir, out, dir === gameDir ? 6 : 5);
  // the game's patch paks first, the newest at the head: the readers that keep a path's FIRST record (the fonts, the
  // .locmeta copy, the native culture) then keep what the engine loads
  const num = new Map(out.map((p) => [p, patchNumber(p)]));
  return out.sort((a, b) => num.get(b) - num.get(a));
}
// Any `.pak` (classic `pakchunkN-*` OR a single `<Project>-<Platform>.pak`) and the game's own numbered patch paks
// (`patchNumber`); every other `_P` pak is skipped — a fan mod's, our own LocaForge override. Engine/CrashReporter paks
// are harmless — isGameLoc filters their contents out.
function walkPaks(dir, out, depth = 6) { if (depth < 0) return; let e; try { e = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } for (const x of e) { const full = path.join(dir, x.name); if (x.isFile() && /\.pak$/i.test(x.name) && (!/_P\.pak$/i.test(x.name) || patchNumber(full) >= 0)) out.push(full); else if (x.isDirectory()) walkPaks(full, out, depth - 1); } }
