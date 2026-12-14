// Manage a local Ollama install from inside the app: detect it, start the server, download & run the
// official installer, and pull / list / delete models (streaming download progress). Ollama is free and
// runs entirely offline; we only shell out to its own exe / HTTP API — nothing is bundled or redistributed.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOST } from "./ollama-host.mjs";
import { downloadFile } from "../download.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Locate ollama.exe: PATH → per-user install (LOCALAPPDATA) → Program Files. */
export function findOllamaExe() {
  const cands = [];
  try { const w = execFileSync("where", ["ollama"], { encoding: "utf8" }).split(/\r?\n/)[0].trim(); if (w) cands.push(w); } catch { /* not on PATH */ }
  const la = process.env.LOCALAPPDATA, pf = process.env.ProgramFiles, pf86 = process.env["ProgramFiles(x86)"];
  if (la) cands.push(path.join(la, "Programs", "Ollama", "ollama.exe"));
  if (pf) cands.push(path.join(pf, "Ollama", "ollama.exe"));
  if (pf86) cands.push(path.join(pf86, "Ollama", "ollama.exe"));
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch { /* */ } }
  return null;
}

const tryExec = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", timeout: 6000, windowsHide: true }).trim(); } catch { return ""; } };

let _gpu = null;
/** Detect the primary GPU + its VRAM (GB) and total system RAM (GB). Cached. Best-effort per vendor. */
export function detectGpu() {
  if (_gpu) return _gpu;
  const ramGB = Math.round(os.totalmem() / 1e9);
  // NVIDIA (most LLM setups) — reliable
  const smi = tryExec("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (smi) {
    const [name, mb] = smi.split(/\r?\n/)[0].split(",").map((s) => s.trim());
    _gpu = { gpu: name, vramGB: Math.round(parseInt(mb, 10) / 1024), ramGB, vendor: "nvidia" };
    return _gpu;
  }
  // Any vendor on Windows: accurate VRAM from the driver registry + name from WMI
  const ps = tryExec("powershell", ["-NoProfile", "-Command",
    "$k='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'; $max=0; " +
    "Get-ChildItem $k -EA SilentlyContinue | ForEach-Object { $v=(Get-ItemProperty $_.PSPath -Name 'HardwareInformation.qwMemorySize' -EA SilentlyContinue).'HardwareInformation.qwMemorySize'; if ($v -and $v -gt $max) { $max=$v } }; " +
    "$n=(Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1 -ExpandProperty Name); Write-Output ($n + '|' + $max)"]);
  if (ps && ps.includes("|")) {
    const [name, bytes] = ps.split("|");
    const vendor = /nvidia/i.test(name) ? "nvidia" : /amd|radeon/i.test(name) ? "amd" : /intel|arc/i.test(name) ? "intel" : "";
    _gpu = { gpu: (name || "").trim(), vramGB: bytes ? Math.round(parseInt(bytes, 10) / 1e9) : 0, ramGB, vendor };
    return _gpu;
  }
  _gpu = { gpu: "", vramGB: 0, ramGB, vendor: "" };
  return _gpu;
}

export async function isRunning() {
  try { const r = await fetch(`${HOST}/api/tags`, { signal: AbortSignal.timeout(2500) }); return r.ok; } catch { return false; }
}

/** { installed, running, exe, models:[{name,size}] } */
export async function ollamaStatus() {
  const running = await isRunning();
  const exe = findOllamaExe();
  let models = [];
  if (running) { try { models = ((await (await fetch(`${HOST}/api/tags`)).json()).models || []).map((m) => ({ name: m.name, size: m.size })); } catch { /* */ } }
  return { installed: !!exe || running, running, exe, models, gpu: detectGpu() };
}

/** Start `ollama serve` (if installed) and wait for the API to come up. */
export async function startServer() {
  if (await isRunning()) return true;
  const exe = findOllamaExe();
  if (!exe) throw new Error("Ollama is not installed");
  try { spawn(exe, ["serve"], { detached: true, stdio: "ignore", windowsHide: true }).unref(); } catch (e) { throw new Error("could not start Ollama: " + e.message); }
  for (let i = 0; i < 30; i++) { if (await isRunning()) return true; await sleep(1000); }
  return await isRunning();
}

/** Download & run the official Ollama installer (per-user, no admin). onProgress(percent, phase). */
export async function installOllama(onProgress) {
  if (findOllamaExe()) return { already: true };
  const dest = path.join(os.tmpdir(), "OllamaSetup.exe");
  onProgress && onProgress(0, "download");
  await downloadFile("https://ollama.com/download/OllamaSetup.exe", dest,
    { onProgress: (got, total) => onProgress && onProgress(total ? Math.round((got / total) * 100) : 0, "download") });
  onProgress && onProgress(100, "install");
  try { spawn(dest, ["/SILENT"], { detached: true, stdio: "ignore" }).unref(); } catch (e) { throw new Error("could not run installer: " + e.message); }
  for (let i = 0; i < 150; i++) { if (findOllamaExe()) break; await sleep(2000); }   // wait up to 5 min for install
  const exe = findOllamaExe();
  if (!exe) throw new Error("install did not finish (installer may still be running)");
  await startServer();
  return { exe };
}

/** Pull a model, streaming Ollama's download progress → onProgress(percent, status). */
export async function pullModel(name, onProgress) {
  if (!name) throw new Error("no model name");
  const r = await fetch(`${HOST}/api/pull`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, stream: true }) });
  if (!r.ok || !r.body) throw new Error("pull HTTP " + r.status);
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "", ok = false;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.error) throw new Error(o.error);
      if (o.status === "success") ok = true;
      const pct = o.total && o.completed != null ? Math.round((o.completed / o.total) * 100) : null;
      onProgress && onProgress(pct, o.status || "");
    }
  }
  // a stream that ended without Ollama's "success" is a model half downloaded: it was reported done (inventory 36)
  if (!ok) throw new Error("the model download ended before it was complete — try again");
  return true;
}

export async function deleteModel(name) {
  const r = await fetch(`${HOST}/api/delete`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
  if (!r.ok) throw new Error("delete HTTP " + r.status);
  return true;
}

// Curated multilingual models for game translation, grouped by tier. Translation-focused first.
// tier: "best" (recommended, ~5-7GB) | "light" (weak PCs) | "heavy" (top quality, strong GPU/RAM).
export const RECOMMENDED = [
  // ── best for translation (multilingual-first, balanced size) ──   vram = recommended GB for smooth GPU use
  { name: "aya-expanse:8b", size: "~5.1 GB", vram: 6, tier: "best", tr: true, note: "Cohere Aya — purpose-built for translation" },
  { name: "qwen2.5:7b", size: "~4.7 GB", vram: 6, tier: "best", tr: true, note: "strong multilingual, great default" },
  { name: "gemma2:9b", size: "~5.4 GB", vram: 7, tier: "best", tr: true, note: "Google, high quality" },
  { name: "mistral-nemo:12b", size: "~7 GB", vram: 9, tier: "best", tr: true, note: "multilingual, 128k context" },
  { name: "aya:8b", size: "~4.8 GB", vram: 6, tier: "best", tr: true, note: "Aya 23 — 23 languages" },
  // ── light (weaker machines / faster) ──
  { name: "qwen2.5:3b", size: "~1.9 GB", vram: 4, tier: "light", tr: true, note: "light & multilingual" },
  { name: "gemma2:2b", size: "~1.6 GB", vram: 3, tier: "light", note: "very light" },
  { name: "qwen2.5:1.5b", size: "~1 GB", vram: 2, tier: "light", note: "tiny, fast" },
  { name: "llama3.1:8b", size: "~4.7 GB", vram: 6, tier: "light", note: "popular general model" },
  // ── top quality (needs a strong GPU / lots of RAM) ──
  { name: "qwen2.5:14b", size: "~9 GB", vram: 11, tier: "heavy", tr: true, note: "better quality" },
  { name: "gemma2:27b", size: "~16 GB", vram: 19, tier: "heavy", note: "very high quality" },
  { name: "aya-expanse:32b", size: "~18 GB", vram: 22, tier: "heavy", tr: true, note: "top translation" },
  { name: "qwen2.5:32b", size: "~20 GB", vram: 22, tier: "heavy", tr: true, note: "top quality (heavy)" },
];
