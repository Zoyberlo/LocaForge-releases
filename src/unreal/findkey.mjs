// Recover an Unreal game's AES key at runtime: launch the game, scan its process memory for the RAW
// 32-byte key by validation (decrypt the pak's encrypted index with each candidate → check the mount
// point), then close it. UE keeps only the raw key in RAM (expanded transiently on the stack), so this
// validation method is what works. tools/aesscan.exe does the in-process scan (built with the .NET
// Framework csc — no downloads). The same key also unlocks the game's IoStore (.utoc) containers.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readFooter } from "./pak.mjs";
import { findGameProject } from "./project.mjs";
import { verifyKeyFull, findKeyInExe } from "./keyvalidate.mjs";
import { findCsc } from "./csc.mjs";
import { ROOT } from "../root.mjs";

const CS = path.join(ROOT, "tools", "aesscan.cs");
const EXE = path.join(ROOT, "tools", "aesscan.exe");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Build tools/aesscan.exe from the .cs if missing/stale. */
export function ensureAesScan() {
  try { if (fs.existsSync(EXE) && fs.statSync(EXE).mtimeMs >= fs.statSync(CS).mtimeMs) return EXE; } catch { /* */ }
  const csc = findCsc();
  if (!csc) throw new Error("no .NET Framework csc found to build the AES scanner");
  execFileSync(csc, ["/nologo", "/platform:x64", "/optimize+", "/out:" + EXE, CS], { stdio: "ignore" });
  if (!fs.existsSync(EXE)) throw new Error("aesscan build failed");
  return EXE;
}

/** Scan one PID for the AES key via validation against `cipherHex` (16-byte index block, hex). */
export function scanPid(pid, cipherHex) {
  try {
    const out = execFileSync(EXE, [String(pid), "--index", cipherHex, "--align", "8", "--suspend"], { encoding: "utf8", timeout: 1200000, maxBuffer: 4 << 20 });
    return [...new Set(out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^0x[0-9A-Fa-f]{64}$/.test(s)))];
  } catch { return []; }
}

function walkFiles(root, re, maxDepth, out) {
  const stack = [[root, 0]];
  while (stack.length) {
    const [d, depth] = stack.pop();
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < maxDepth) stack.push([full, depth + 1]); }
      else if (re.test(e.name)) out.push(full);
    }
  }
}

/** Find an encrypted pak and pull its index ciphertext. Returns { pak, cipherHex, encIndex } or null. */
export function findEncryptedIndex(gameDir) {
  const paks = [];
  walkFiles(gameDir, /\.pak$/i, 8, paks);
  paks.sort((a, b) => { try { return fs.statSync(b).size - fs.statSync(a).size; } catch { return 0; } });
  for (const p of paks) {
    let fd;
    try {
      fd = fs.openSync(p, "r");
      const size = fs.fstatSync(fd).size;
      if (size < 64) continue;
      const tail = Buffer.alloc(Math.min(256, size));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      const f = readFooter(tail);
      if (!f.encryptedIndex || f.indexSize < 16 || f.indexSize % 16 !== 0 || f.indexOffset + f.indexSize > size) continue;
      const encIndex = Buffer.alloc(Math.min(f.indexSize, 1 << 20));
      fs.readSync(fd, encIndex, 0, encIndex.length, f.indexOffset);
      return { pak: p, cipherHex: encIndex.subarray(0, 48).toString("hex"), encIndex };
    } catch { continue; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* */ } }
  }
  return null;
}

/**
 * Fast STATIC key recovery — scan the shipping exe for the key (no game launch, ~2-3s). Works for the
 * many UE games that embed the key in the exe (as `mov imm32` instructions). Returns "0x…" hex or null.
 */
export function findKeyStatic({ gameDir, exePath, encIndex } = {}) {
  if (!encIndex) { const enc = findEncryptedIndex(gameDir); if (!enc) return null; encIndex = enc.encIndex; }
  const exe = exePath || findShippingExe(gameDir);
  if (!exe || !fs.existsSync(exe)) return null;
  try { return findKeyInExe(fs.readFileSync(exe), encIndex); } catch { return null; }
}

// a UE program that ships beside the game, never the game itself
const NOT_GAME_EXE = /^(?:CrashReportClient|BugReportClient|crashpad_handler|UnrealCEFSubProcess|EpicWebHelper|UE4PrereqSetup.*|UEPrereqSetup.*)\.exe$/i;
/** Find the game's shipping exe under <gameDir> (the game project's, not the Engine's). A game that renames it (P3R.exe,
 *  Hi-Fi-RUSH.exe, SonicRacingCrossWorldsSteam.exe) → the largest other exe in a project's `Binaries/Win64` (DEF-55). */
export function findShippingExe(gameDir) {
  const out = [];
  walkFiles(gameDir, /-Win64-Shipping\.exe$/i, 6, out);
  // the game's own project first (a companion UE program beside it may ship a Shipping exe too), Engine's last
  const proj = findGameProject(gameDir)?.projectDir;
  const notGame = (p) => (proj && p.toLowerCase().startsWith((proj + path.sep).toLowerCase()) ? 0 : 1);
  const engineLast = (a, b) => notGame(a) - notGame(b) || (/[/\\]Engine[/\\]/i.test(a) ? 1 : 0) - (/[/\\]Engine[/\\]/i.test(b) ? 1 : 0);
  out.sort(engineLast);
  if (out.length) return out[0];
  const any = [];
  walkFiles(gameDir, /\.exe$/i, 6, any);                    // walkFiles tests the name: the folder is checked below
  const size = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
  const games = any.filter((p) => /[/\\]Binaries[/\\]Win64$/i.test(path.dirname(p)) && !NOT_GAME_EXE.test(path.basename(p)) && !/[/\\]Engine[/\\]Binaries[/\\]/i.test(p));
  return games.sort((a, b) => notGame(a) - notGame(b) || size(b) - size(a))[0] || null;
}

function ps(cmd) { try { return execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8", timeout: 30000 }); } catch { return ""; } }
// Escape a value for embedding in a PowerShell single-quoted string (a `'` in a game exe name would
// otherwise break out of the literal → command injection).
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
function pidsByName(nameNoExt) {
  const out = ps(`Get-Process -Name ${psQuote(nameNoExt)} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`);
  return out.split(/\r?\n/).map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0);
}

/**
 * Launch → wait for the game to mount its paks → scan memory for the AES key (validated) → close it.
 * The key only appears in RAM once the engine mounts the encrypted paks, so we wait for the process and
 * a warm-up before scanning, then retry until found. Returns { keys, exe, sawProcess }.
 */
export async function findKeyForGame({ appid, gameDir, exePath, cipherHex, encIndex },
  { timeoutMs = 900000, warmupMs = 45000, procWaitMs = 120000, onProgress } = {}) {
  const log = (m) => { try { onProgress && onProgress(m); } catch { /* */ } };

  if (!cipherHex) {
    const enc = findEncryptedIndex(gameDir);
    if (!enc) throw new Error("no encrypted pak index found (nothing to validate against)");
    cipherHex = enc.cipherHex; encIndex = enc.encIndex;
  }
  const shipping = exePath || findShippingExe(gameDir);
  const nameNoExt = shipping ? path.basename(shipping).replace(/\.exe$/i, "") : null;
  if (!nameNoExt) throw new Error("could not find the game exe to launch/scan");

  // Fast path: try the exe statically first — most UE games embed the key there (no launch needed).
  log("scanning exe for the key…");
  const staticKey = findKeyStatic({ exePath: shipping, encIndex });
  if (staticKey) { log("found in exe — no launch needed"); return { keys: [staticKey], exe: shipping, sawProcess: false, method: "exe" }; }

  ensureAesScan();
  // the person's own game, already running: scanned as it is (its paks are mounted), and never closed — the force-close
  // at the end took it down with any unsaved progress (inventory 23)
  const before = new Set(pidsByName(nameNoExt));
  if (before.size) log("the game is already running — scanning it; it stays open…");
  else {
    log("not in exe — launching game to scan memory…");
    // Steam appids are numeric — validate before interpolating into the cmd `start` URL (cmd metacharacters
    // in a bad appid would inject); otherwise launch the resolved exe directly (safe arg array).
    if (appid && /^\d+$/.test(String(appid))) spawn("cmd", ["/c", "start", "", `steam://rungameid/${appid}`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    else spawn(shipping, [], { detached: true, stdio: "ignore" }).unref();
  }

  // wait for the game process to appear
  let sawProcess = before.size > 0;
  const waitStart = Date.now();
  while (!sawProcess && Date.now() - waitStart < procWaitMs) {
    await sleep(3000);
    if (pidsByName(nameNoExt).length) { sawProcess = true; break; }
  }
  if (!sawProcess) { log("game did not start"); return { keys: [], exe: shipping, sawProcess: false }; }

  // let the engine boot and mount paks before the (expensive) scan
  if (!before.size) {
    log(`game started — warming up ${Math.round(warmupMs / 1000)}s for paks to mount…`);
    await sleep(warmupMs);
  }

  const started = Date.now(); let keys = [];
  while (Date.now() - started < timeoutMs) {
    const pids = pidsByName(nameNoExt);
    if (!pids.length) { log("game closed before key was found"); break; }
    log(`scanning memory (pid ${pids[0]})…`);
    for (const pid of pids) {
      const cand = scanPid(pid, cipherHex);
      const good = encIndex ? cand.filter((k) => verifyKeyFull(k, encIndex)) : cand;
      if (good.length) { keys = good; break; }
    }
    if (keys.length) break;
    await sleep(2000);
  }

  const ours = pidsByName(nameNoExt).filter((pid) => !before.has(pid));   // only what this scan started
  if (ours.length) { log("closing game…"); ps(`Stop-Process -Id ${ours.join(",")} -Force -ErrorAction SilentlyContinue`); }
  return { keys, exe: shipping, sawProcess };
}
