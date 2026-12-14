// "Report a problem" (roadmap F2): ONE zip the user sends to the author — what they wrote, the facts Settings → About
// shows, and LocaForge's own logs. What must not leave the PC is kept out: the cloud engines' keys (mt-keys.json is never
// read here, and a key-shaped string in a log is masked) and the user's home folder (→ "~"), which names the user.
// Saved into logs/reports/ (gitignored with logs/); nothing is sent anywhere — the user sends the file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./util.mjs";
import { writeZip } from "../package/zip.mjs";

export const REPORTS_DIR = path.join(ROOT, "logs", "reports");
const LOGS = [["server.log", 2 * 1024 * 1024], ["launcher.log", 256 * 1024], ["server.json", 64 * 1024]];
const BOM = String.fromCharCode(0xfeff);                // report.txt opens right in Notepad

// Keys a log line might carry: Google / Gemini (AIza…), Anthropic (sk-ant-…), OpenAI (sk-…, sk-proj-…), DeepL (a UUID,
// ":fx" on the free plan — so every UUID goes), and whatever follows key= / Bearer / DeepL-Auth-Key / x-api-key.
const KEYS = [
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "•••"],
  [/\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{20,}/g, "•••"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::fx)?\b/gi, "•••"],
  [/\b(key|api_key|apikey|auth_key)=[^&\s"']+/gi, "$1=•••"],
  [/\b(Bearer|DeepL-Auth-Key)\s+[^\s"']+/g, "$1 •••"],
  [/\b(x-api-key|x-goog-api-key)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2•••"],
];
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` with the keys masked and the home folder written as "~" (both slash styles and JSON-escaped; any letter case
 *  for a Windows path). */
export function sanitize(text, home = os.homedir()) {
  let s = String(text ?? "");
  for (const [re, to] of KEYS) s = s.replace(re, to);
  if (home && home.length > 3) {
    const flags = /^[a-z]:[\\/]/i.test(home) ? "gi" : "g";
    const variants = new Set([home, home.replace(/\\/g, "/"), home.replace(/\\/g, "\\\\"), home.replace(/\//g, "\\")]);
    for (const v of [...variants].sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(escRe(v), flags), "~");
  }
  return s;
}

/** The last `max` bytes of a file as text (from a line start), or "" when it can't be read. */
function tail(file, max) {
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, "r");
    try {
      const start = Math.max(0, size - max), buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const s = buf.toString("utf8");
      return start ? s.slice(s.indexOf("\n") + 1) : s;
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

const stamp = (d) => d.toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "");

/**
 * Build the report. `text` = what the user wrote, `diag` = the page's diagnostics (the lines "Copy diagnostics" copies),
 * `about` = aboutInfo(), `extra` = more facts ({ python, plugins }). → { file, dir, size, entries }.
 */
export function buildReport({ text = "", diag = "", about = null, extra = {}, outDir = REPORTS_DIR, logsDir = path.join(ROOT, "logs"), now = new Date() } = {}) {
  const body = [
    "LocaForge — problem report",
    `Made: ${now.toISOString()}`,
    "",
    "WHAT HAPPENED (the user's words)",
    String(text || "").slice(0, 20000).trim() || "(nothing written)",
    "",
    "DIAGNOSTICS",
    String(diag || "").slice(0, 8000).trim() || "(none)",
    "",
    `OS: ${os.type()} ${os.release()} (${process.platform}/${process.arch}) · ${Math.round(os.totalmem() / 2 ** 30)} GB RAM · ${os.cpus()?.length || "?"} CPU threads`,
    `Node: ${process.version}`,
  ].join("\r\n");
  const entries = [
    { name: "report.txt", data: Buffer.from(BOM + sanitize(body) + "\r\n", "utf8") },
    { name: "about.json", data: Buffer.from(sanitize(JSON.stringify({ about, ...extra }, null, 2)), "utf8") },
  ];
  for (const [name, max] of LOGS) {
    const s = tail(path.join(logsDir, name), max);
    if (s) entries.push({ name: `logs/${name}`, data: Buffer.from(sanitize(s), "utf8") });
  }
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `LocaForge-report-${stamp(now)}.zip`);
  const size = writeZip(file, entries);
  return { file, dir: outDir, size, entries: entries.map((e) => e.name) };
}
