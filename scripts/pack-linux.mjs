// Build a shareable Linux/macOS package: `node scripts/pack-linux.mjs`
//
// Runs on ANY platform (Windows included — this is how you package for a friend). It builds the frontend,
// stages only the files the app needs at runtime, and emits `dist/LocaForge-linux.tar.gz`.
// The recipient needs Node >= 18; Python 3 is optional (Unity games only) and the launcher sets it up
// into a local .venv on first run.
//
// Node runtimes are NOT bundled: a Linux build would have to match the user's libc/arch, and every distro
// ships Node in its package manager. The launcher prints the exact install command for their distro.
// It ships what the Windows build ships of tools/ (`NOT_SHIPPED` = scripts/build.ps1's strip list: never what the app
// downloaded, nor what it found on this PC) and THIRD-PARTY-NOTICES.txt (scripts/notices.mjs) — inventory 6b #8.
// Never what stays private (publish-source.mjs's isPrivate: the agents' docs, every CLAUDE.md, the internal docs/).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import { npmPackages, render } from "./notices.mjs";
import { isPrivate } from "./publish-source.mjs";

const OUT_DIR = path.join(ROOT, "dist");
// Stage into its own folder: `dist/LocaForge` is the WINDOWS portable build's output (scripts/build.ps1),
// and sharing it would let the two packagers clobber each other.
const STAGE = path.join(OUT_DIR, "LocaForge-linux");
const TARBALL = path.join(OUT_DIR, "LocaForge-linux.tar.gz");

// What the app needs to RUN (no dev config, no tests, no Windows-only helpers, no build scripts).
export const INCLUDE_DIRS = ["src", "tools", "configs", "skill", "gui/dist", "gui/i18n", "docs"];   // skill = the agent skill (roadmap G)
export const INCLUDE_FILES = ["serve.mjs", "package.json", "LocaForge.sh", "README.md", "LICENSE"];
// written into the package (not copied): what it carries that others made, with their licences — GPL-3.0 asks for it
export const NOTICES = "THIRD-PARTY-NOTICES.txt";
// Windows-only binaries/scripts are dropped — EXCEPT tools/oodle.exe: Oodle only ships as a Windows DLL,
// so the helper is a Windows exe on every platform and we run it through Wine on Linux/macOS (a Linux
// gamer running Windows games already has Wine). ~10 KB, and without it Oodle-compressed UE games fail.
const KEEP_ANYWAY = /(^|[\\/])oodle\.exe$/i;
const SKIP_FILE = /\.(exe|dll|pdb|bat|vbs|ps1)$/i;
const SKIP_DIR = /(^|[\\/])(uetool|bundledumper|node_modules|__pycache__|\.venv)([\\/]|$)/i;
// What scripts/build.ps1 strips from tools/ too — the same list (test/build-notices.test.mjs reads build.ps1 and checks):
// what the app downloads on demand (Python for Unity games, Cpp2IL + the games' dummy DLLs, the video tools and Whisper
// models — 1.5 GB here), what it found on THIS machine (oodle-dll.json: the path of an Oodle DLL inside one of the
// author's games), parked experiments, and the IL2CPP plugin's build output and core cache (obj/ holds local paths).
export const NOT_SHIPPED = ["tools/python", "tools/python.new", "tools/cpp2il", "tools/media", "tools/oodle-dll.json", "tools/repak",
  "tools/uetool", "tools/localeplugin/il2cpp/bin", "tools/localeplugin/il2cpp/obj", "tools/localeplugin/il2cpp/.bepinex6"];

/** Does the package ship this file or folder? `rel` = its path from the repo root ("/" or "\"). */
export function shipped(rel) {
  const r = String(rel).replace(/\\/g, "/").replace(/\/+$/, ""), low = r.toLowerCase();
  if (SKIP_DIR.test(r) || isPrivate(r)) return false;
  if (NOT_SHIPPED.some((p) => low === p.toLowerCase() || low.startsWith(p.toLowerCase() + "/"))) return false;
  return !(SKIP_FILE.test(r) && !KEEP_ANYWAY.test(r));
}

const log = (m) => console.log(m);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, "/");

// ---- minimal ustar writer -------------------------------------------------------------------
// We build the tar ourselves instead of shelling out to `tar`, because Windows' bsdtar cannot set a
// file mode (`--mode` is unsupported) and NTFS has no exec bit — so a Windows-built package shipped a
// NON-EXECUTABLE LocaForge.sh and the friend got "Permission denied". Writing the header lets us stamp
// 0755 on scripts regardless of the build OS. (Also drops the external `tar` dependency entirely.)
const oct = (n, len) => n.toString(8).padStart(len - 1, "0") + "\0";

function ustarHeader({ name, size, mode, mtime, dir }) {
  const h = Buffer.alloc(512);
  let prefix = "";
  let nm = name;
  if (Buffer.byteLength(nm) > 100) {                       // split long paths into prefix + name
    const cut = nm.lastIndexOf("/", nm.length - 100);
    if (cut < 0) throw new Error("path too long for ustar: " + nm);
    prefix = nm.slice(0, cut); nm = nm.slice(cut + 1);
    if (Buffer.byteLength(prefix) > 155 || Buffer.byteLength(nm) > 100) throw new Error("path too long: " + name);
  }
  h.write(nm, 0, 100);
  h.write(oct(mode, 8), 100, 8);
  h.write(oct(0, 8), 108, 8);                              // uid
  h.write(oct(0, 8), 116, 8);                              // gid
  h.write(oct(size, 12), 124, 12);
  h.write(oct(Math.floor(mtime / 1000), 12), 136, 12);
  h.write("        ", 148, 8);                             // checksum placeholder = spaces
  h.write(dir ? "5" : "0", 156, 1);
  h.write("ustar\0", 257, 6);
  h.write("00", 263, 2);
  h.write("root", 265, 32);
  h.write("root", 297, 32);
  if (prefix) h.write(prefix, 345, 155);
  let sum = 0; for (const b of h) sum += b;
  h.write(oct(sum, 7) + " ", 148, 8);
  return h;
}

/** Write files (relative paths) into a .tar.gz, forcing 0755 on shell scripts and 0644 elsewhere. */
function writeTarGz(outFile, rootDir, topName) {
  const parts = [];
  const walk = (abs, relPath) => {
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const a = path.join(abs, e.name);
      const r = relPath ? `${relPath}/${e.name}` : e.name;
      const st = fs.statSync(a);
      if (e.isDirectory()) {
        parts.push(ustarHeader({ name: `${topName}/${r}/`, size: 0, mode: 0o755, mtime: st.mtimeMs, dir: true }));
        walk(a, r);
      } else {
        const data = fs.readFileSync(a);
        const mode = /\.sh$/i.test(e.name) ? 0o755 : 0o644;
        parts.push(ustarHeader({ name: `${topName}/${r}`, size: data.length, mode, mtime: st.mtimeMs }));
        parts.push(data);
        const pad = (512 - (data.length % 512)) % 512;
        if (pad) parts.push(Buffer.alloc(pad));
      }
    }
  };
  parts.push(ustarHeader({ name: `${topName}/`, size: 0, mode: 0o755, mtime: Date.now(), dir: true }));
  walk(rootDir, "");
  parts.push(Buffer.alloc(1024));                          // two zero blocks = end of archive
  fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat(parts), { level: 9 }));
}

function copyTree(src, dst) {
  if (!shipped(rel(src))) return 0;
  let n = 0;
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src)) n += copyTree(path.join(src, e), path.join(dst, e));
    return n;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return 1;
}

/** THIRD-PARTY-NOTICES.txt for this package: the interface's npm packages (gui/dist/bundled-packages.json, written by its
 *  build) and the code ported into src/ — no Node (not bundled here) and no Rust crates (no native window). null = the
 *  interface's list is missing: the package isn't made without its notices. */
export function noticesText(guiDist = path.join(ROOT, "gui", "dist"), nodeModules = path.join(ROOT, "gui", "node_modules")) {
  const npm = npmPackages(guiDist, nodeModules);
  return npm ? { text: render({ node: null, npm, crates: null }), without: npm.filter((p) => !p.texts.length).map((p) => p.name) } : null;
}

/** Every staged path the package must not carry (a backstop, as release.mjs checks the Windows zip). */
export function leakedFiles(stage) {
  const out = [];
  (function scan(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const a = path.join(d, e.name), r = path.relative(stage, a).split(path.sep).join("/");
      if (!shipped(r)) out.push(r); else if (e.isDirectory()) scan(a);
    }
  })(stage);
  return out;
}

function main() {
  // 1. Frontend must be built — the package ships gui/dist so the friend needs no npm at all.
  const DIST_INDEX = path.join(ROOT, "gui/dist/index.html");
  log("1/4  Building the frontend…");
  let built = false;
  try {
    // `shell: true` so this works with npm.cmd on Windows and npm on Linux/macOS alike.
    execSync("npm --prefix gui run build", { cwd: ROOT, stdio: "inherit", shell: true });
    built = true;
  } catch {
    // npm installs rollup's native binary per-platform, so a node_modules populated on another OS (e.g.
    // packing from WSL against a Windows checkout) fails with "Cannot find module @rollup/rollup-*".
    // An existing gui/dist is perfectly good to ship, so fall back to it instead of refusing to package.
    if (fs.existsSync(DIST_INDEX)) {
      log("");
      log("     ! Build failed on this platform — packaging the EXISTING gui/dist instead.");
      log("       (Usually npm's per-OS rollup binary: run `npm --prefix gui install` on THIS platform,");
      log("        or just build on the machine you develop on — the output is identical.)");
    } else {
      console.error("Frontend build failed and no prebuilt gui/dist exists — cannot package.");
      console.error("Run `npm --prefix gui install && npm --prefix gui run build` on this platform first.");
      process.exit(1);
    }
  }
  if (!fs.existsSync(DIST_INDEX)) { console.error("gui/dist/index.html missing after build."); process.exit(1); }
  if (!built) {
    const age = Math.round((Date.now() - fs.statSync(DIST_INDEX).mtimeMs) / 60000);
    log(`       using gui/dist built ${age} min ago`);
  }

  // 2. Stage
  log("2/4  Staging files…");
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });
  let count = 0;
  for (const d of INCLUDE_DIRS) {
    const src = path.join(ROOT, d);
    if (!fs.existsSync(src)) { log(`     (skip missing ${d})`); continue; }
    count += copyTree(src, path.join(STAGE, d));
  }
  for (const f of INCLUDE_FILES) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(STAGE, f)); count++; }
  }
  // Shell scripts must have LF endings — a CRLF shebang fails on Linux with a cryptic
  // "bad interpreter: /bin/sh^M". Git on Windows can leave CRLF in the working copy, so normalize here.
  // (The exec bit is stamped by writeTarGz, since chmod is a no-op on Windows.)
  for (const f of fs.readdirSync(STAGE)) {
    if (!/\.sh$/i.test(f)) continue;
    const p = path.join(STAGE, f);
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n"));
  }

  // A tiny first-run note next to the launcher.
  fs.writeFileSync(path.join(STAGE, "START-HERE.txt"),
    [
      "LocaForge — Linux / macOS",
      "",
      "1. Open a terminal in this folder.",
      "2. Run:   ./LocaForge.sh",
      "   (if it refuses:  chmod +x LocaForge.sh )",
      "",
      "It needs Node.js 18+ . If it is missing, the launcher prints the exact",
      "install command for your distro.",
      "Python 3 is only needed for Unity games; the launcher sets it up locally",
      "on first run (no sudo, nothing installed system-wide).",
      "",
      "What works on Linux: see docs/LINUX.md",
      "",
    ].join("\n"));

  // What others made, with their licences (GPL-3.0 and the bundled packages' licences ask for them) — never a package
  // without them.
  const notices = noticesText();
  if (!notices) {
    console.error("gui/dist/bundled-packages.json is missing — build the interface on this platform (npm --prefix gui run build), then package.");
    process.exit(1);
  }
  fs.writeFileSync(path.join(STAGE, NOTICES), notices.text);
  count++;
  if (notices.without.length) log(`     ! no licence file found for: ${notices.without.join(", ")} (gui/node_modules missing?) — listed by their SPDX licence`);
  const leaked = leakedFiles(STAGE);
  if (leaked.length) { console.error("staged files that never ship: " + leaked.slice(0, 10).join(", ")); process.exit(1); }

  log(`     staged ${count} files`);

  // 3. Tar — written by us so the exec bit survives a Windows build (see writeTarGz).
  log("3/4  Creating the tarball…");
  fs.rmSync(TARBALL, { force: true });
  writeTarGz(TARBALL, STAGE, "LocaForge");

  // 4. Done
  const mb = (fs.statSync(TARBALL).size / 1e6).toFixed(1);
  log("4/4  Done.");
  log("");
  log(`  Package: ${rel(TARBALL)}  (${mb} MB)`);
  log(`  Folder : ${rel(STAGE)}`);
  log("");
  log("  Send the .tar.gz to your friend. They run:");
  log("      tar -xzf LocaForge-linux.tar.gz && cd LocaForge && ./LocaForge.sh");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
