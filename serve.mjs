#!/usr/bin/env node
// LAUNCHER: starts the local HTTP server for the LocaForge app and opens the desktop window. Zero deps.
// The API itself (the /api/* route table) lives in src/server/routes.mjs — this file owns only process
// lifecycle: choosing/binding the port (src/server/port.mjs), the single-instance version check, opening the
// app window, and the heartbeat watchdog that exits when the window is gone. Endpoints: routes.mjs.
import http from "node:http";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ROOT, logLine, spawnDetached } from "./src/server/util.mjs";
import { handleRequest } from "./src/server/routes.mjs";
import { loadPlugins, setPluginLogger } from "./src/plugins/load.mjs";
import { portCandidates, probeTargets, pinnedPort, bindServer, readServerInfo, writeServerInfo } from "./src/server/port.mjs";
import { cleanupAfterUpdate } from "./src/server/update.mjs";
// Build version = newest mtime across this launcher + all of src/ (routes, detectors, store, …). A relaunch
// after ANY code change gets a newer version → the single-instance check replaces the old running server.
// (Must include src/ now that the route table lives in src/server/routes.mjs, not this file.)
const SELF = fileURLToPath(import.meta.url);
function codeVersion() {
  let max = 0;
  const stat = (p) => { try { const m = fs.statSync(p).mtimeMs; if (m > max) max = m; } catch { /* */ } };
  const walk = (d) => { let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of ents) { const full = path.join(d, e.name); if (e.isDirectory()) walk(full); else stat(full); } };
  stat(SELF); walk(path.join(ROOT, "src"));
  return String(Math.floor(max));
}
let LF_VERSION = "0";
try { LF_VERSION = codeVersion(); } catch { /* ignore */ }

// Resilience: a stray error must NOT take the server down (Node ≥15 crashes on unhandled rejection by default).
process.on("uncaughtException", (e) => logLine("uncaughtException: " + (e?.stack || e)));
process.on("unhandledRejection", (e) => logLine("unhandledRejection: " + (e?.stack || e)));

// Heartbeat watchdog: the page pings /api/heartbeat; if it stops for a LONG time (window really closed),
// we exit. The threshold must tolerate browser background-timer THROTTLING — when the app window is
// backgrounded/minimized (or DevTools steals focus), Chromium throttles setInterval to ~once per 60s,
// so a short threshold would wrongly kill a server whose window is merely in the background.
let lastBeat = Date.now();
let beating = false;
const startedAt = Date.now();
let lastTick = Date.now();
const IDLE_LIMIT = 150000;     // 2.5 min of true silence → assume the window is gone (survives 60s throttling)
const NOCLIENT_LIMIT = 120000; // never got a client → don't linger forever
setInterval(() => {
  const now = Date.now();
  const drift = now - lastTick - 3000; // how late this tick is vs its 3s schedule
  lastTick = now;
  // If our own timer was delayed a lot, the event loop was blocked (busy) — that is NOT the window
  // going away, so don't count it as silence.
  if (drift > 5000) { lastBeat = now; return; }
  const idle = now - lastBeat;
  if (beating && idle > IDLE_LIMIT) { logLine(`exit: no heartbeat for ${idle}ms`); process.exit(0); }
  if (!beating && now - startedAt > NOCLIENT_LIMIT) { logLine("exit: no client ever connected"); process.exit(0); }
}, 3000).unref();

// Launcher-owned bits the routes need: build version (/api/version), heartbeat (/api/heartbeat), and quit
// (/api/quit) — passed in so routes.mjs stays free of process lifecycle.
const ctx = {
  version: LF_VERSION,
  onBeat: () => { lastBeat = Date.now(); beating = true; },
  onQuit: () => { logLine("exit: /api/quit requested"); setTimeout(() => process.exit(0), 100); },
  // after an update (roadmap F3, /api/update/apply) the files on disk are the new version: a fresh server takes the port
  // (this one stops listening first) and this one leaves; the page reloads once /api/update reports the new version
  onRestart: () => {
    logLine("exit: restarting after an update");
    server.close();
    const node = path.join(ROOT, "runtime", "node", process.platform === "win32" ? "node.exe" : "node");
    const cp = spawn(fs.existsSync(node) ? node : process.execPath, [path.join(ROOT, "serve.mjs")],
      { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, LOCAFORGE_NO_OPEN: "1" } });
    cp.on("error", (e) => logLine("restart failed: " + e.message));
    cp.unref();
    setTimeout(() => process.exit(0), 300);
  },
};

const server = http.createServer((req, res) => handleRequest(req, res, ctx));

/** Find a Chromium-based browser (Edge/Chrome/Chromium) to open in standalone app-window mode. */
function findChromium() {
  const P = process.env;
  let cands;
  if (process.platform === "win32") {
    cands = [
      `${P["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${P.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${P.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
      `${P["ProgramFiles(x86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
      `${P.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    ];
  } else if (process.platform === "darwin") {
    cands = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  } else {
    cands = [
      "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/microsoft-edge",
      "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium",
    ];
  }
  return cands.find((p) => p && fs.existsSync(p)) || null;
}

/** Open the UI as a standalone app window (Chromium --app), falling back to a normal browser tab. */
function openAppWindow(urlStr) {
  if (process.env.LOCAFORGE_NO_OPEN) return;
  const exe = findChromium();
  if (exe) {
    // Dedicated profile dir → Edge/Chrome starts its OWN instance and always opens a standalone
    // app window (never a tab in the user's running browser).
    const dataDir = path.join(ROOT, ".browser-data");
    return spawnDetached(exe, [
      `--app=${urlStr}`,
      `--user-data-dir=${dataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1120,760",
      // keep polling/heartbeat running when the window is in the background
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ]);
  }
  // fallback: default browser tab
  if (process.platform === "win32") return spawnDetached("cmd", ["/c", "start", "", urlStr]);
  if (process.platform === "darwin") return spawnDetached("open", [urlStr]);
  return spawnDetached("xdg-open", [urlStr]);
}

/** Best-effort: free our usual port from a wedged older instance OF OURS (a serve.mjs that no longer answers),
 *  instead of moving to another port (= a new origin for the browser). Only a process
 *  whose command line runs serve.mjs is killed: the remembered port can be any port, and a foreign app (or a
 *  browser's outbound socket on an ephemeral port) must never be killed — we just move to the next port. */
function killOwnServerOn(port) {
  return new Promise((resolve) => {
    let cmd, args;
    if (process.platform === "win32") {
      const ps = `$c = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue; ` +
        "if ($c) { $c.OwningProcess | Sort-Object -Unique | ForEach-Object { " +
        "$p = Get-CimInstance Win32_Process -Filter \"ProcessId=$_\" -ErrorAction SilentlyContinue; " +
        "if ($p -and $p.CommandLine -match 'serve\\.mjs') { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } } }";
      cmd = "powershell"; args = ["-NoProfile", "-Command", ps];
    } else {
      cmd = "sh"; args = ["-c", `for pid in $(lsof -ti tcp:${port} -sTCP:LISTEN 2>/dev/null); do ps -o args= -p "$pid" 2>/dev/null | grep -q 'serve\\.mjs' && kill -9 "$pid"; done; true`];
    }
    const cp = spawn(cmd, args, { windowsHide: true });
    cp.on("error", () => resolve());
    cp.on("close", () => resolve());
  });
}

/** Tell a parent process which port we serve on. The native shell (gui/src-tauri) reads this exact line
 *  from our stdout — the port is not fixed — so keep the format stable. Skipped on a terminal (noise). */
function announcePort(port, then) {
  if (process.stdout.isTTY) return then?.();
  // Write-then-callback: on an early exit the line must be flushed first or the shell never sees it.
  process.stdout.write(`LF_PORT=${port}\n`, () => then?.());
}

/** The build version of a LocaForge server on `port`, or null when nothing (of ours) answers there. */
async function probeVersion(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const { version } = await r.json();
    return typeof version === "string" ? version : null;
  } catch { return null; }
}

// Single instance with version awareness: reuse a running server only if it has the SAME code version; if
// it's older (code changed), tell it to quit and start fresh. The port isn't fixed, so look where an instance
// can be: the port recorded by the last run (logs/server.json) and the usual candidates — or, with an explicit
// LOCAFORGE_PORT, only that port (a pinned test server must not quit or attach to the user's app elsewhere).
async function start() {
  setPluginLogger(logLine);
  cleanupAfterUpdate();                                         // the exes the last update renamed (roadmap F3)
  const lastPort = readServerInfo()?.port;
  const pinned = pinnedPort(process.env.LOCAFORGE_PORT);
  const candidates = portCandidates({ envPort: process.env.LOCAFORGE_PORT, lastPort });
  for (const port of probeTargets({ envPort: process.env.LOCAFORGE_PORT, lastPort })) {
    const version = await probeVersion(port);
    if (!version) continue;
    if (version === LF_VERSION) {
      console.log("Already running (same version) — opening a window.");
      openAppWindow(`http://127.0.0.1:${port}/`);
      return announcePort(port, () => process.exit(0));
    }
    console.log("Replacing an older running instance...");
    try { await fetch(`http://127.0.0.1:${port}/api/quit`, { method: "POST" }); } catch { /* ignore */ }
    await new Promise((res) => setTimeout(res, 1200));          // let the port free up
  }
  // Load built-in services + any enabled user plugins into the registry before we serve requests.
  try { const r = await loadPlugins(); logLine(`plugins: ${r.loaded.length} loaded [${r.loaded.join(", ")}]`); }
  catch (e) { logLine("loadPlugins failed: " + (e?.stack || e)); }

  let port;
  try {
    const r = await bindServer(server, candidates, {
      reclaim: async (p) => {
        console.log(`Port ${p} busy — reclaiming it from a stuck LocaForge, if that's what holds it.`);
        await killOwnServerOn(p);
        await new Promise((res) => setTimeout(res, 600));
      },
    });
    port = r.port;
    ctx.port = port; ctx.portSkipped = r.skipped;                // Settings → About explains the port
    for (const s of r.skipped) logLine(`port ${s.port} unavailable (${s.code})`);
    if (r.skipped.length) console.log(`Port ${r.skipped.map((s) => s.port).join(", ")} unavailable — using ${port}.`);
    // a pinned port the OS refused: the agent command (LOCAFORGE_PORT) won't find this server — it needs its URL
    if (pinned && port !== pinned) console.log(`The agent command finds this server with LOCAFORGE_CLI_URL=http://127.0.0.1:${port}`);
  } catch (e) {
    console.error("Server error:", e.message);
    logLine("exit: cannot bind any port: " + e.message);
    process.exit(1);
  }
  // A pinned port is not remembered: the user's next normal launch must not find a test server there.
  if (!pinned) writeServerInfo({ port, pid: process.pid, version: LF_VERSION });
  const urlStr = `http://127.0.0.1:${port}/`;
  console.log(`LocaForge is running at ${urlStr}`);
  console.log("Close this window to stop.");
  logLine(`listening on ${port} (version ${LF_VERSION})`);
  announcePort(port);
  openAppWindow(urlStr);
}
start();
