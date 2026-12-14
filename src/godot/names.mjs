// The key names of a compiled Godot translation (OptimizedTranslation), recovered from the game's own files. The
// compiled file keeps only hashes of its keys, but the game's scripts, data and scenes still spell them out —
// `tr("MONTH_MAY")`, `text = "SETTINGS_CONTROLS"`, a JSON database's "SCENEDIR_LO11". Every word-like token of those
// files is hashed the way Godot looks a key up (./translation.mjs keyFinder); a token that lands on an element is that
// element's name. A chance hit would need a 32-bit hash to match inside the right bucket — and even then the install
// still writes the element the name hashes to, so only the label could be wrong.
//
// Measured on Until Then (2026-12-04, 692 keys): .gd 283 names in 0.1 s, .json +124 in 0.1 s, .tscn +190 in 2 s (504
// MB) → 596. .tres (85 530 files, 2.7 s) added 5 and .import (56 729 files) none, so neither is read; .scn found none
// there (its scenes are text) but is read: a game exported with binary scenes has only those. GDRE Tools, which also
// combines prefixes with other tokens, finds 639 (that added 12 here for 14 s more — not done). The scan as it is: 2 740
// files, 628 MB, 3.2–3.5 s; Until Then's whole extraction went from 0.65 s to 4.1 s.
import fs from "node:fs";

// The files that spell keys out: scripts (text, and Godot 3 / 4.3+ binary tokens: their string constants are plain
// UTF-8), data and text tables, scenes (text and binary — a binary resource keeps its strings as UTF-8 too).
export const NAME_SOURCES = new Set(["gd", "gdc", "json", "cfg", "csv", "txt", "tscn", "scn"]);
const TOKEN = /[A-Za-z_][A-Za-z0-9_.-]{1,127}/g;         // a key as code spells it
// A key with spaces or other letters, in quotes — looked for only in scripts and data: in Until Then's 620 MB of scenes
// it found nothing and cost 1.7 s of the scan's 5 (a game keyed by its English gets those keys from `texts`).
const QUOTED = /"([^"\n\r\\]{2,128})"/g;
const QUOTED_IN = new Set(["gd", "json", "cfg", "csv", "txt"]);
const extOf = (p) => { const m = /\.([A-Za-z0-9]+)$/.exec(p); return m ? m[1].toLowerCase() : ""; };

/**
 * Names for the elements `find` knows (keyFinder of the source-locale `.translation`): Map(element id → name), the
 * first name found for an element kept. `pck` = readPck's result for `file`. `texts` = the translation's own source
 * texts — a game keyed by its English has them as keys. → { names, files, bytes, ms }.
 */
export function recoverNames(file, pck, find, { texts = [] } = {}) {
  const r = recoverNamesFor(file, pck, [find], { texts });
  return { ...r, names: r.names[0] };
}

/** `recoverNames` for several tables at once (a game with ui.csv and dialog.csv ships a `.translation` of each): one scan
 *  of the game's files, `finds[i]` = table i's keyFinder → { names: [Map per table], files, bytes, ms }. */
export function recoverNamesFor(file, pck, finds, { texts = [] } = {}) {
  const t0 = Date.now(), all = finds.map(() => new Map());
  const tryName = (s) => {
    finds.forEach((find, i) => {
      const id = find ? find(s) : null, names = all[i];
      if (id && !names.has(id) && id !== s) names.set(id, s);   // an element id is no name
    });
  };
  for (const t of texts) tryName(t);
  let fd, files = 0, bytes = 0;
  try { fd = fs.openSync(file, "r"); } catch { return { names: all, files, bytes, ms: Date.now() - t0 }; }
  try {
    for (const e of pck?.entries || []) {
      const ext = extOf(e.path);
      if (e.encrypted || !e.size || !NAME_SOURCES.has(ext)) continue;
      const buf = Buffer.allocUnsafe(e.size);
      let n = 0;
      try { n = fs.readSync(fd, buf, 0, e.size, e.offset); } catch { continue; }
      files++; bytes += n;
      const latin = buf.toString("latin1", 0, n);
      for (const m of latin.matchAll(TOKEN)) tryName(m[0]);
      if (!QUOTED_IN.has(ext) || !latin.includes('"')) continue;
      for (const m of buf.toString("utf8", 0, n).matchAll(QUOTED)) if (/[^A-Za-z0-9_.-]/.test(m[1])) tryName(m[1]);
    }
  } finally { try { fs.closeSync(fd); } catch { /* */ } }
  return { names: all, files, bytes, ms: Date.now() - t0 };
}
