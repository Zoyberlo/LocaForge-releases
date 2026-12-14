// Dev utility: measure AUTO-extraction coverage across all installed Unity games.
// Runs the extractor (no config = built-in auto strategies) per game with a timeout,
// records entry count + detected system + backend. Writes coverage_report.tsv incrementally.
// Usage: node tools/coverage_scan.mjs
import { analyze } from "../src/analyze.mjs";
import { listInstalledGames } from "../src/detect/steam.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "coverage_report.tsv");
const TMP = path.join(ROOT, "_cov_tmp.json");
const TIMEOUT_MS = 120000;

function runExtract(dataDir) {
  return new Promise((resolve) => {
    const cp = spawn("python", [path.join(ROOT, "tools", "extract_unity.py"), dataDir, "en", TMP]);
    let full = "", res = null;
    const t = setTimeout(() => { try { cp.kill(); } catch { /* */ } resolve({ status: "TIMEOUT" }); }, TIMEOUT_MS);
    cp.stdout.on("data", (d) => { full += d.toString(); });
    cp.on("error", () => { clearTimeout(t); resolve({ status: "ERR" }); });
    cp.on("close", () => {
      clearTimeout(t);
      const m = [...full.matchAll(/@@LF_RESULT@@([\s\S]*?)@@LF_END@@/g)];
      if (m.length) { try { res = JSON.parse(m[m.length - 1][1]); } catch { /* */ } }
      else { const line = full.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("RESULT ")).pop(); if (line) try { res = JSON.parse(line.slice(7)); } catch { /* */ } }
      resolve(res ? { status: "OK", ...res } : { status: "EMPTY", entries: 0 });
    });
  });
}

const gs = listInstalledGames({ onlyUnity: true });
fs.writeFileSync(OUT, `# coverage scan, ${gs.length} Unity games\nappid\tentries\tsystem\tbackend\tname\n`);
let ok = 0, fail = 0;
for (const g of gs) {
  let dataDir = "", backend = "?";
  try { const a = analyze(g.path, { target: "uk" }); dataDir = a.unity?.dataDir || ""; backend = a.unity?.scriptingBackend || "?"; } catch { /* */ }
  const r = dataDir ? await runExtract(dataDir) : { status: "NODATA", entries: 0 };
  const entries = r.entries ?? 0;
  if (entries > 0) ok++; else fail++;
  const cell = r.status === "OK" ? String(entries) : r.status;
  fs.appendFileSync(OUT, `${g.appid}\t${cell}\t${r.system || ""}\t${backend}\t${g.name}\n`);
  process.stderr.write(`[${ok + fail}/${gs.length}] ${g.name}: ${cell} (${r.system || "-"})\n`);
}
fs.appendFileSync(OUT, `# DONE: ${ok} extracted (>0), ${fail} empty/failed of ${gs.length}\n`);
try { fs.rmSync(TMP, { force: true }); } catch { /* */ }
process.stderr.write(`\nDONE: ${ok}/${gs.length} extracted\n`);
