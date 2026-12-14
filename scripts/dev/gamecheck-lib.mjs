// The pure parts of scripts/dev/gamecheck.mjs (a dev-only harness for checks in a real game — never shipped), kept
// apart so test/gamecheck.test.mjs can hold them: Unity's app.info, the SHA-1 list of a folder and its diff, Valve's
// KeyValues text (libraryfolders.vdf, appmanifest_*.acf), IL2CPP's metadata version, a .NET DLL's types and members
// (its CLI metadata tables, read-only), the run's log filter and its screenshot events, what of a `--runtime` folder fits.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/** `<Game>_Data/app.info`: line 1 the company, line 2 the product → { company, product } or null. */
export function parseAppInfo(text) {
  const [company, product] = String(text || "").split(/\r?\n/).map((s) => s.trim());
  return company && product ? { company, product } : null;
}

/** Where a Unity game keeps its PlayerPrefs and its LocalLow folder (Windows). */
export function unityUserData({ company, product }, home) {
  return { reg: `HKCU\\Software\\${company}\\${product}`, appdata: path.join(home, "AppData", "LocalLow", company, product) };
}

/** A folder's SHA-1 list: "D <rel>" per folder, "F <rel>\t<size>\t<sha1>" per file, sorted (the step-0 format) →
 *  { lines, files, dirs, bytes }. A missing folder → no lines. `skip(rel)` leaves a path (and what is under it) out. */
export function sha1List(dir, { skip = () => false } = {}) {
  const lines = []; let files = 0, dirs = 0, bytes = 0;
  const buf = Buffer.allocUnsafe(1 << 22);
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name), r = path.relative(dir, p).split(path.sep).join("/");
      if (skip(r)) continue;
      if (e.isDirectory()) { lines.push(`D ${r}`); dirs++; walk(p); continue; }
      if (!e.isFile()) { lines.push(`O ${r}`); continue; }
      const h = crypto.createHash("sha1"), fd = fs.openSync(p, "r");
      let n, size = 0;
      try { while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) { h.update(buf.subarray(0, n)); size += n; } } finally { fs.closeSync(fd); }
      lines.push(`F ${r}\t${size}\t${h.digest("hex")}`); files++; bytes += size;
    }
  };
  walk(dir);
  lines.sort();
  return { lines, files, dirs, bytes };
}

/** Two SHA-1 lists → { same, gone (in the base only), added (now only) } — a changed file is in both. */
export function diffLists(base, now) {
  const a = new Set(base), b = new Set(now);
  const gone = base.filter((l) => !b.has(l)), added = now.filter((l) => !a.has(l));
  return { same: !gone.length && !added.length, gone, added };
}

/** SHA-1 list lines → { "<top folder or file>": count } — a long diff in one line. */
export function topCounts(lines) {
  const out = {};
  for (const l of lines) { const top = l.slice(2).split("\t")[0].split("/")[0]; out[top] = (out[top] || 0) + 1; }
  return out;
}

/** Valve's KeyValues text → a plain object (keys as written; a repeated key keeps the last). */
export function parseVdf(text) {
  const root = {}, stack = [root];
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  let key = null, m;
  const un = (s) => s.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
  while ((m = re.exec(String(text || "")))) {
    const top = stack[stack.length - 1];
    if (m[2] === "{") { const o = {}; if (key !== null) top[key] = o; stack.push(o); key = null; continue; }
    if (m[2] === "}") { if (stack.length > 1) stack.pop(); key = null; continue; }
    const s = un(m[1]);
    if (key === null) key = s; else { top[key] = s; key = null; }
  }
  return root;
}

/** IL2CPP's `global-metadata.dat` header → its version (e.g. 31, 39), or null when it isn't one. */
export function metadataVersion(head) {
  if (!head || head.length < 8 || head.readUInt32LE(0) !== 0xFAB11BAF) return null;
  return head.readUInt32LE(4);
}

/** A run's log line worth printing: `filter` (a RegExp), a BepInEx error / fatal line, or BepInEx 6 downloading its
 *  Unity base libraries (a download is part of the launch's OK: always seen). */
export function wanted(line, filter) {
  return filter.test(line) || /^\[(Fatal|Error)\s*:/.test(line) || /Downloading unity base libraries/.test(line);
}

/** BepInEx's chainloader is up (its first chainloader or plugin line; BepInEx 5 and 6): from then on a frozen window
 *  is a hang. Before it, an IL2CPP game's first start runs Cpp2IL and the interop generation, and the window may not
 *  respond for a while (Morbid Metal: 9 s, 2026-12-03). */
export function loaderUp(line) {
  return /\]\s*Chainloader (initialized|ready|started|startup complete)|\]\s*Loading \[/.test(line);
}

/** "Not responding" long enough to kill the game? `readyAt` null (the chainloader not up yet): `hangStart` from the
 *  freeze; else `hang`, counted from the later of the freeze and the chainloader line. → the limit hit (ms), or 0. */
export function hangHit({ stuckSince, readyAt, now, hang, hangStart }) {
  if (stuckSince == null) return 0;
  if (readyAt == null) return now - stuckSince >= hangStart ? hangStart : 0;
  return now - Math.max(stuckSince, readyAt) >= hang ? hang : 0;
}

/** BepInEx 6's unity-libs zip for a Unity version ("6000.0.83f1" → "6000.0.83.zip": its URL's {VERSION} is
 *  major.minor.patch); null without a version. */
export function unityLibsZip(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version || "");
  return m ? `${m[1]}.${m[2]}.${m[3]}.zip` : null;
}

/** `install --runtime <dir>`: what the folder lacks for this game → a reason, or null when it fits. `has(rel)` = the
 *  runtime has that path. A BepInEx core of the game's kind always; XUnity only when the install uses it (`overlay` —
 *  the separate locale of Team Cherry's goes without: src/install/locale.mjs `localeOverlay`). */
export function runtimeMissing({ has, il2cpp = false, overlay = true }) {
  if (!has(il2cpp ? "BepInEx/core/BepInEx.Unity.IL2CPP.dll" : "BepInEx/core/BepInEx.dll")) return `no ${il2cpp ? "BepInEx 6 IL2CPP" : "BepInEx 5"} core for this ${il2cpp ? "IL2CPP" : "Mono"} game`;
  if (overlay && !has("BepInEx/plugins/XUnity.AutoTranslator")) return "no XUnity.AutoTranslator";
  return null;
}

/** The top entries of a runtime folder that are the runtime: BepInEx's folder, Doorstop's three files, BepInEx 6's
 *  dotnet/. Anything else there (a SOURCE.txt, a Thunderstore pack's README.md / icon.png / manifest.json) never goes
 *  into the game — install_runtime.py leaves a pack's out too. */
export const RUNTIME_TOP = ["BepInEx", "winhttp.dll", "doorstop_config.ini", ".doorstop_version", "dotnet"];

/** Does `rel` ("/"-separated, relative to the runtime folder; "" = the folder itself) go into the staging tree? Only
 *  `RUNTIME_TOP`; without the overlay, not XUnity's part either (`overlayPath(rel)` — src/install/unity.mjs
 *  `isOverlayPath`, given a folder with a trailing "/"). */
export function runtimeEntry(rel, { dir = false, overlay = true, overlayPath = () => false } = {}) {
  if (!rel) return true;
  if (!RUNTIME_TOP.some((t) => t.toLowerCase() === rel.split("/")[0].toLowerCase())) return false;
  return overlay || !overlayPath(dir ? `${rel}/` : rel);
}

/** `--shot-on "<regex>@<seconds>"` specs → rules; `fire(line, now)` arms each rule once on its first matching line and
 *  returns the shots that become due at `now` (ms) — a rule's shot is due `seconds` after its line. */
export function shotRules(specs) {
  const rules = specs.map((s, i) => {
    const at = s.lastIndexOf("@"), re = at > 0 ? s.slice(0, at) : s, sec = at > 0 ? Number(s.slice(at + 1)) || 0 : 0;
    return { name: `on${i + 1}`, re: new RegExp(re), sec, armedAt: null, done: false };
  });
  return {
    rules,
    see(line, now) { for (const r of rules) if (r.armedAt === null && r.re.test(line)) r.armedAt = now; },
    due(now) {
      const out = [];
      for (const r of rules) if (!r.done && r.armedAt !== null && now - r.armedAt >= r.sec * 1000) { r.done = true; out.push(`${r.name}-${r.sec}s`); }
      return out;
    },
  };
}

/** A .NET DLL's types and members from its CLI metadata (TypeDef, Field, MethodDef tables) — a Managed DLL or one of
 *  BepInEx's interop DLLs; nothing is loaded. → [{ type, fields: [name], methods: [name] }] where the type's full name
 *  matches `re` (all its members), or else only its members whose names match; [] when it isn't a .NET DLL. */
export function dotnetMembers(b, re) {
  try {
    if (b.length < 0x200 || b.toString("latin1", 0, 2) !== "MZ") return [];
    const pe = b.readUInt32LE(0x3c), coff = pe + 4, nSec = b.readUInt16LE(coff + 2), optSize = b.readUInt16LE(coff + 16), opt = coff + 20;
    const dirs = opt + (b.readUInt16LE(opt) === 0x20b ? 112 : 96);
    const secs = [];
    for (let i = 0, s = opt + optSize; i < nSec; i++, s += 40) secs.push({ va: b.readUInt32LE(s + 12), size: Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16)), raw: b.readUInt32LE(s + 20) });
    const off = (rva) => { const s = secs.find((x) => rva >= x.va && rva < x.va + x.size); return s ? rva - s.va + s.raw : -1; };
    const cliRva = b.readUInt32LE(dirs + 14 * 8);
    if (!cliRva) return [];
    const cli = off(cliRva), root = off(b.readUInt32LE(cli + 8));
    let p = root + 16 + b.readUInt32LE(root + 12);
    const nStreams = b.readUInt16LE(p + 2); p += 4;
    const streams = {};
    for (let i = 0; i < nStreams; i++) {
      const o = b.readUInt32LE(p), size = b.readUInt32LE(p + 4); let e = p + 8;
      while (b[e] !== 0) e++;
      streams[b.toString("latin1", p + 8, e)] = { o: root + o, size };
      p = (e + 4) & ~3;
    }
    const t = streams["#~"] || streams["#-"], str = streams["#Strings"];
    const heap = b[t.o + 6], valid = b.readBigUInt64LE(t.o + 8);
    const rows = []; let q = t.o + 24;
    for (let i = 0; i < 64; i++) if ((valid >> BigInt(i)) & 1n) { rows[i] = b.readUInt32LE(q); q += 4; } else rows[i] = 0;
    if (heap & 0x40) q += 4;
    const sIdx = heap & 1 ? 4 : 2, gIdx = heap & 2 ? 4 : 2, bIdx = heap & 4 ? 4 : 2;
    const coded = (tables, bits) => (Math.max(...tables.map((x) => rows[x])) < 1 << (16 - bits) ? 2 : 4);
    const idx = (table) => (rows[table] < 65536 ? 2 : 4);
    const rd = (at, n) => (n === 2 ? b.readUInt16LE(at) : b.readUInt32LE(at));
    const name = (i) => { const s = str.o + i; let e = s; while (b[e] !== 0) e++; return b.toString("utf8", s, e); };
    q += rows[0] * (2 + sIdx + 3 * gIdx);                                       // Module
    q += rows[1] * (coded([0x00, 0x1a, 0x23, 0x01], 2) + 2 * sIdx);              // TypeRef
    const ext = coded([0x02, 0x01, 0x1b], 2), tdRow = 4 + 2 * sIdx + ext + idx(0x04) + idx(0x06);
    const types = [];
    for (let i = 0; i < rows[2]; i++, q += tdRow) {
      const ns = name(rd(q + 4 + sIdx, sIdx)), n = name(rd(q + 4, sIdx));
      types.push({ full: ns ? `${ns}.${n}` : n, f: rd(q + 4 + 2 * sIdx + ext, idx(0x04)), m: rd(q + 4 + 2 * sIdx + ext + idx(0x04), idx(0x06)) });
    }
    q += rows[3] * idx(0x04);                                                     // FieldPtr
    const fieldAt = q, fRow = 2 + sIdx + bIdx; q += rows[4] * fRow;
    q += rows[5] * idx(0x06);                                                     // MethodPtr
    const methAt = q, mRow = 4 + 2 + 2 + sIdx + bIdx + idx(0x08);
    const out = [];
    types.forEach((ty, i) => {
      const next = types[i + 1], whole = re.test(ty.full);
      const fields = [], methods = [];
      for (let f = ty.f; f < (next ? next.f : rows[4] + 1); f++) fields.push(name(rd(fieldAt + (f - 1) * fRow + 2, sIdx)));
      for (let m = ty.m; m < (next ? next.m : rows[6] + 1); m++) methods.push(name(rd(methAt + (m - 1) * mRow + 8, sIdx)));
      const pick = (xs) => (whole ? xs : xs.filter((x) => re.test(x)));
      const fs2 = pick(fields), ms = pick(methods);
      if (whole || fs2.length || ms.length) out.push({ type: ty.full, fields: fs2, methods: ms });
    });
    return out;
  } catch { return []; }
}
