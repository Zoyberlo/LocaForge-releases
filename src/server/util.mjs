// Server infrastructure shared by serve.mjs — request/response helpers, the loopback security guard, static
// file serving, the background-job system, and the Python-tool runner. Kept out of serve.mjs so that file
// is just the API route table + startup. ROOT/GUI/LOG_FILE are derived from this module's own location.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT } from "../root.mjs";

export { ROOT };   // re-exported so server modules keep importing it from here
// Serve the built Svelte SPA (gui/dist) when present; fall back to gui/ (e.g. before a build).
export const GUI = fs.existsSync(path.join(ROOT, "gui", "dist", "index.html"))
  ? path.join(ROOT, "gui", "dist")
  : path.join(ROOT, "gui");

const LOG_FILE = path.join(ROOT, "logs", "server.log");
export function logLine(msg) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} pid:${process.pid} ${msg}\n`);
  } catch { /* never let logging crash the server */ }
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".wasm": "application/wasm",                      // the spelling worker's Hunspell: compiled while it streams
};

export function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

// Atomic file write (temp + rename) so a crash mid-write never leaves a truncated file. `data` is a string
// or Buffer; callers that write JSON pass JSON.stringify(...) themselves.
export function writeFileAtomic(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  // Windows refuses a rename onto a file another program has open for a moment (an antivirus scan, a Python tool
  // reading it): tried again a few times before the write fails (inventory 34)
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, p); return; }
    catch (e) {
      if (i < 4 && ["EPERM", "EBUSY", "EACCES"].includes(e?.code)) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1)); continue; }
      try { fs.rmSync(tmp, { force: true }); } catch { /* */ }
      throw e;
    }
  }
}

// Spawn a fire-and-forget detached process (open a folder, launch the app window). Swallows ENOENT so a
// missing browser/opener can't crash us. Shared by the launcher (serve.mjs) and the /api/open-folder route.
export function spawnDetached(cmd, args) {
  const cp = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  cp.on("error", () => {});
  cp.unref();
  return cp;
}

export function streamImage(res, p) {
  if (!p) { res.writeHead(404); return res.end(); }
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    // Detect type from magic bytes (cached files often have no extension).
    let type = "image/jpeg";
    if (data[0] === 0x89 && data[1] === 0x50) type = "image/png";
    else if (data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) type = "image/x-icon";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "max-age=86400" });
    res.end(data);
  });
}

/** A `Range: bytes=a-b` header against a file of `size` bytes → `{ start, end }` (inclusive); null = no usable header, send
 *  the whole file; false = not satisfiable (→ 416). One range only: a media element never asks for more. */
export function parseRange(h, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start, end;
  if (m[1] === "") {                                     // the last n bytes
    const n = Number(m[2]);
    if (!n) return false;
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return false;
  return { start, end };
}
/** A file sent in the parts a media element asks for (206 + Content-Range) — the Video page's player seeks in a video of
 *  any size without reading it whole. */
export function streamFile(req, res, file, type) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end(); }
  const r = parseRange(req.headers.range, st.size);
  if (r === false) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" };
  if (r) res.writeHead(206, { ...head, "Content-Range": `bytes ${r.start}-${r.end}/${st.size}`, "Content-Length": r.end - r.start + 1 });
  else res.writeHead(200, { ...head, "Content-Length": st.size });
  if (req.method === "HEAD") return res.end();
  const s = fs.createReadStream(file, r ? { start: r.start, end: r.end } : {});
  s.on("error", () => res.destroy());
  res.on("close", () => s.destroy());                    // the player moved on (a seek): stop reading
  s.pipe(res);
}

export function serveStatic(req, res, urlPath) {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.join(GUI, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!file.startsWith(GUI)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    // never cache the frontend, so code changes always take effect (the --app window cached stale JS)
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache, no-store, must-revalidate" });
    res.end(data);
  });
}

// Background jobs (extraction / install / glossary / review), keyed by "<area>:<appid>".
const jobs = new Map();
export function startJob(key, fn) {
  const cur = jobs.get(key);
  if (cur && !cur.finished) return cur;
  // Evict old FINISHED jobs so the map can't grow unbounded over a long session (many games opened).
  if (jobs.size > 100) { for (const [k, v] of jobs) { if (k !== key && v.finished) jobs.delete(k); } }
  const job = { done: 0, total: 1, finished: false, error: null, startedAt: Date.now(), result: null, cancelled: false, partial: null };
  jobs.set(key, job);
  // fn may read job.cancelled + write job.partial for live/stoppable jobs. It starts at once (as before), but whatever it
  // does — throw before its first await (a plugin's synchronous `install`), return a plain value, reject with null — the
  // job finishes: a job stuck at "running" kept the page polling for an hour (inventory 6b, unconfirmed #2)
  let run;
  try { run = Promise.resolve(fn((d, t) => { job.done = d; job.total = t || 1; }, job)); } catch (e) { run = Promise.reject(e); }
  // the reason's code goes with its text: a page words a known refusal (an Unreal install while the game holds its paks:
  // `in-use`) instead of showing the server's English (DEF-176)
  run.then((r) => { job.result = r; job.finished = true; }, (e) => { job.error = jobError(e); if (typeof e?.code === "string") job.code = e.code; job.finished = true; })
    .then(() => { for (const fn of jobEnders) { try { fn(key, job); } catch { /* a listener's failure is not the job's */ } } });
  return job;
}
const jobEnders = new Set();
/** `fn(key, job)` when any job ends — finished, failed or stopped (the game's history of changes: `routes.mjs` writes an
 *  extraction, an install, a package into `events.jsonl`, ../translate/changes.mjs). → a function that removes it. */
export function onJobEnd(fn) { jobEnders.add(fn); return () => jobEnders.delete(fn); }
/** A job's failure as text — never empty: `error` falsy reads as success to the page. */
function jobError(e) {
  const m = e?.message || (typeof e === "string" ? e : "") || (typeof e?.error === "string" ? e.error : "");
  return m || (e == null ? "the job failed (no reason given)" : `the job failed: ${String(e)}`);
}
/** The job under `key` is running (started, not finished). */
export function jobRunning(key) { const j = jobs.get(key); return !!j && !j.finished; }
/** Is any job whose key starts with `prefix` still running (`media-text:` = a recognition of any video)? */
export function jobsRunning(prefix) { for (const [k, j] of jobs) if (!j.finished && k.startsWith(prefix)) return true; return false; }
export function cancelJob(key) { const j = jobs.get(key); if (j && !j.finished) { j.cancelled = true; return true; } return false; }
export function jobStatus(key, fallback) {
  const j = jobs.get(key);
  if (!j) return fallback || { finished: false };
  return { done: j.done, total: j.total, percent: Math.round((j.done / j.total) * 100), finished: j.finished, error: j.error, ...(j.code ? { code: j.code } : {}), result: j.result, partial: j.partial, cancelled: j.cancelled, meta: j.meta };
}

// Extract the tool's RESULT payload from its full stdout. Primary form is sentinel-wrapped
// (@@LF_RESULT@@…@@LF_END@@) so a stray stdout write from UnityPy or a worker process can't corrupt it;
// falls back to the legacy "RESULT {…}" line. Keep the sentinels in sync with tools/unity_common.py.
const RESULT_RE = /@@LF_RESULT@@([\s\S]*?)@@LF_END@@/g;
export function parsePyResult(out) {
  const m = [...out.matchAll(RESULT_RE)];
  if (m.length) { try { return JSON.parse(m[m.length - 1][1]); } catch { /* corrupt sentinel payload */ } }
  const lines = out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("RESULT "));
  if (lines.length) { try { return JSON.parse(lines[lines.length - 1].slice(7)); } catch { /* */ } }
  return null;
}

// Python commands to try, in order. The one LocaForge installed on demand (src/server/python.mjs → tools/python/) — it
// surely has UnityPy; then LOCAFORGE_PYTHON (set by the launcher: an older package's runtime/python, or a system Python
// with UnityPy); then PATH. Order matters per platform: on Linux/macOS `python` is often absent (or Python 2), so python3
// first; on Windows `py` (the launcher) and `python` are the usual names.
export const LOCAL_PYTHON_DIR = path.join(ROOT, "tools", "python");
/** A tool that needed Python and found none fails with this; the GUI offers the one-click install when an error starts
 *  with "NEED_PYTHON" (a route says `{needPython: true}` instead where it can check first — python.mjs pythonReady). */
export const NEED_PYTHON = "NEED_PYTHON: Unity games need Python — LocaForge can install it (one click, about 60 MB)";
export function localPythonExe() {
  const exe = process.platform === "win32" ? path.join(LOCAL_PYTHON_DIR, "python.exe") : path.join(LOCAL_PYTHON_DIR, "bin", "python3");
  return fs.existsSync(exe) ? exe : null;
}
export function pythonCommands() {
  const byPlatform = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
  return [localPythonExe(), process.env.LOCAFORGE_PYTHON, ...byPlatform].filter(Boolean);
}
/** A run that says "not a Python the tools can use", so the next one is tried: Windows' Microsoft Store stub (no Python
 *  installed: "Python was not found", exit 9009) or a Python without UnityPy. */
export function notThisPython(code, stderr) {
  return code === 9009 || /Python was not found|No module named '?UnityPy\b/i.test(String(stderr || ""));
}

/** Run tools/<scriptName> (a .ps1) with Windows PowerShell → the JSON object its last stdout line holds; never throws:
 *  {error} when it can't run (not Windows, no answer, a timeout). Roadmap B7: text recognition, Alt+R in a game. */
export function runPsScript(scriptName, args = [], { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ error: "Windows only" });
    const cp = spawn("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "tools", scriptName), ...args], { windowsHide: true });
    let out = "", done = false;
    const end = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => { try { cp.kill(); } catch { /* gone */ } end({ error: "timed out" }); }, timeout);
    cp.stdout.setEncoding("utf8");                          // the OCR's words: a letter split across chunks stays whole (DEF-196)
    cp.stdout.on("data", (d) => { if (out.length < 32e6) out += d; });
    cp.on("error", (e) => end({ error: e.message }));
    cp.on("close", () => {
      const line = out.trim().split(/\r?\n/).pop() || "";
      try { end(JSON.parse(line)); } catch { end({ error: "no answer" }); }
    });
  });
}

// Run a Python tool, parsing "PROGRESS d t" progress lines live and the RESULT payload on exit. `env` = variables added
// to this run's environment (LOCAFORGE_DUMMY_DLLS: an IL2CPP game's Cpp2IL dummy DLLs — cpp2il.mjs).
export function runPyScript(scriptName, args, onProgress, { env } = {}) {
  return new Promise((resolve, reject) => {
    const script = path.join(ROOT, "tools", scriptName);
    const cmds = pythonCommands();
    const runEnv = env && Object.keys(env).length ? { ...process.env, ...env } : undefined;
    const attempt = (i) => {
      if (i >= cmds.length) return reject(new Error(NEED_PYTHON));
      const cp = spawn(cmds[i], [script, ...args], { windowsHide: true, env: runEnv });
      // a Python that isn't there: "error" (ENOENT) and then "close" (-4058) — the close rejected "script failed" while the
      // next one already ran the script (inventory 34); one of the two moves on
      let moved = false;
      let buf = "", full = "", err = "";
      cp.stdout.setEncoding("utf8"); cp.stderr.setEncoding("utf8");   // the RESULT is ASCII today; a log line may not be (DEF-196)
      cp.stdout.on("data", (d) => {
        const s = d.toString(); full += s; buf += s;   // `full` → RESULT extraction; `buf` → live PROGRESS lines
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (line.startsWith("PROGRESS ")) { const p = line.split(" "); onProgress?.(+p[1], +p[2]); }
        }
      });
      cp.stderr.on("data", (d) => (err += d));
      cp.on("error", () => { if (!moved) { moved = true; attempt(i + 1); } });
      cp.on("close", (code) => {
        if (moved) return;
        if (code !== 0 && notThisPython(code, err)) { moved = true; return attempt(i + 1); }
        if (code !== 0) return reject(new Error("script failed: " + err.slice(-400)));
        const result = parsePyResult(full);
        // exit 0 but no parsable RESULT → the tool's output was lost/corrupt; surface it instead of
        // silently resolving empty (which downstream reads as "no strings found").
        if (result === null) return reject(new Error("tool produced no valid RESULT" + (err ? ": " + err.slice(-200) : "")));
        resolve(result);
      });
    };
    attempt(0);
  });
}

export const MAX_BODY = 10 * 1024 * 1024;   // 10 MB — cap request bodies so a stuck/huge upload can't hang the server
export function readBody(req, limit = MAX_BODY) {      // a bigger `limit` only where a big body is the point (a project copy)
  return new Promise((resolve, reject) => {
    // Buffers collected and decoded ONCE: `b += chunk` decoded each chunk alone, so a Ukrainian letter cut by a chunk
    // boundary became U+FFFD in the saved text (inventory 12 #1, DEF-149).
    // Past the limit nothing more is kept, but the body is read to its end, and then it rejects `too-large` (413 in
    // routes.mjs): destroying the request reset the connection, and the window saw a bare network failure (DEF-202).
    const parts = []; let size = 0;
    req.on("data", (d) => { size += d.length; if (size > limit) { parts.length = 0; return; } parts.push(Buffer.isBuffer(d) ? d : Buffer.from(d)); });
    req.on("end", () => {
      if (size > limit) {
        const limitMb = Math.max(1, Math.round(limit / 1048576));
        return reject(Object.assign(new Error(`the request is over ${limitMb} MB`), { code: "too-large", limitMb }));
      }
      try { resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}")); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

// Only loopback host/origin — blocks a malicious website (DNS-rebinding or cross-site fetch) from driving
// this local server's endpoints (incl. destructive ones like /api/clear, /api/quit, /api/find-aes-key and
// side-effecting GETs like /api/pick-folder / /api/translate).
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export function guardOrigin(req, res) {
  const host = String(req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
  if (host && !LOOPBACK.has(host)) { res.writeHead(403); res.end("forbidden host"); return false; }
  // Sec-Fetch-Site is set by the browser and cannot be forged by page script — reject any cross-site
  // request outright (covers GETs too, and requests a malicious page sends without an Origin header).
  const site = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (site && site !== "same-origin" && site !== "same-site" && site !== "none") {
    res.writeHead(403); res.end("forbidden site"); return false;
  }
  const origin = req.headers.origin;
  if (origin && req.method !== "GET" && req.method !== "HEAD") {
    let ok = false; try { ok = LOOPBACK.has(new URL(origin).hostname.toLowerCase()); } catch { /* */ }
    if (!ok) { res.writeHead(403); res.end("forbidden origin"); return false; }
  }
  return true;
}
