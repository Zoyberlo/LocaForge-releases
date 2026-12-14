// Node only (the editor never imports it): the dictionary hints' table read from disk once, and the options the checks
// take for a game — ./ruhints.mjs, docs/PLAN-RUSSIANISMS-2026-12.md.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { parseHints } from "./ruhints.mjs";
import { isUkrainian } from "./checks.mjs";

/** The table's file (gzip) — the route `/api/qa/ru-hints` sends it as it is. */
export const HINTS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "data", "ru-hints-uk.tsv.gz");
let table;
/** The parsed table, read once; null when the file is missing or broken (the hints then say nothing). */
export function hintTable() {
  if (table === undefined) {
    try { table = parseHints(zlib.gunzipSync(fs.readFileSync(HINTS_FILE)).toString("utf8")); } catch { table = null; }
  }
  return table;
}

/** The checks' `ruHints` for a game: `qa` = its qa-<locale>.json (`hints` = the level is on), `list` = the person's
 *  `{add, never}` (every game). Null for a target that isn't Ukrainian, or when neither the level nor the list asks —
 *  the table isn't read then. */
export function hintOpts(locale, qa, list) {
  const add = new Set(list?.add || []), never = new Set(list?.never || []);
  if (!isUkrainian(locale) || (!qa?.hints && !add.size)) return null;
  const t = hintTable();
  return t ? { table: t, on: !!qa?.hints, add, never } : null;
}
