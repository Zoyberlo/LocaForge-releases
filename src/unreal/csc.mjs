// Locate the .NET Framework C# compiler (csc.exe). Used to build the small AES-scan / Oodle helper EXEs
// from their bundled .cs source at first use (no downloads). Windows-only; returns a path or null.
import fs from "node:fs";
import path from "node:path";

export function findCsc() {
  const base = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64");
  const p = path.join(base, "v4.0.30319", "csc.exe");
  if (fs.existsSync(p)) return p;
  try { for (const d of fs.readdirSync(base).sort().reverse()) { const q = path.join(base, d, "csc.exe"); if (fs.existsSync(q)) return q; } } catch { /* */ }
  return null;
}
