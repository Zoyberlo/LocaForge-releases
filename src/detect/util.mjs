// Low-level helpers for reading game files.
import fs from "node:fs";
import path from "node:path";

export function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

export function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

export function listDir(p) {
  try { return fs.readdirSync(p); } catch { return []; }
}

/** Read the first `bytes` bytes of a file as a latin1 string (to scan tokens in binaries). */
export function readHead(p, bytes = 8192) {
  try {
    const fd = fs.openSync(p, "r");
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    fs.closeSync(fd);
    return buf.subarray(0, n).toString("latin1");
  } catch { return ""; }
}

/** Read a whole file as a latin1 string (fine for catalogs up to tens of MB). */
export function readAllLatin1(p) {
  try { return fs.readFileSync(p).toString("latin1"); } catch { return ""; }
}

export function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

/** Collect all unique matches of a global regex; returns capture group `group` (or the full match). */
export function matchAll(str, re, group = 1) {
  const out = new Set();
  let m;
  while ((m = re.exec(str)) !== null) {
    out.add(group != null && m[group] != null ? m[group] : m[0]);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return [...out];
}

export { path };
