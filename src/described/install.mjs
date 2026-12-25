// Installing a plugin game's translation (roadmap D1 / D2). The slot's files are built from the game's own (the adapter's
// `build`: a description's slotFiles, or a code plugin's write) and go in through the install record
// (src/install/record.mjs: a backup of every replaced file, each written file read back). Then the slot is read back AS
// TEXT, the way the game will read it, and one wrong line takes the install out again. Removal is the record's: the
// game's files come back byte for byte. Every function takes an adapter (adapter.mjs) or a description.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asAdapter } from "./adapter.mjs";
import { applyTree, removeRecorded, readRecord, inUseError } from "../install/record.mjs";

/** Read `slot` back and compare it with `expect` (Map id → text). → { equal, wrong: [{ id, want, got }] } */
export function readBack(game, root, slot, expect) {
  const got = new Map(asAdapter(game).lines(root, slot).map((l) => [`${l.group}\u0000${l.key}`, l.text]));
  let equal = 0;
  const wrong = [];
  for (const [id, want] of expect) {
    if (got.get(id) === want) equal++;
    else wrong.push({ id, want, got: got.get(id) ?? null });
  }
  return { equal, wrong };
}

/** Write `tr` (Map "group\0key" → text) into `slot` of the game at `root` as `by`, without the read-back. Our previous
 *  install (a record by `by`) comes out first, so the slot is built from the game's own files; anyone else's install
 *  is refused. `fonts` = which of the game's fonts get the Ukrainian letters they lack (paths; not given = every one that
 *  can, [] = none). → { built, record, fonts: how many got letters } */
export function applySlot(game, root, slot, tr, { by, meta = {}, fonts } = {}) {
  const g = asAdapter(game);
  const rec = readRecord(root);
  if (rec && rec.by !== by) throw new Error(`another translation is installed in this game (${rec.by}) — remove it first`);
  // the fonts first: they are read from an archive no install changes, and a failure then leaves the old install in place
  const added = g.fonts && fonts?.length !== 0 ? g.fonts(root, { pick: fonts }) : { rows: [], files: [] }, drawn = added.rows.filter((r) => r.added?.length).length;
  if (rec) { const r = removeRecorded(root); if (r?.failed?.length) throw new Error(inUseError(r).error); }   // DEF-39
  const built = g.build(root, slot, tr);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "locaforge-described-"));
  try {
    for (const f of [...built.files, ...added.files]) {
      const p = path.join(stage, ...f.rel.split("/"));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, f.data);
    }
    const record = applyTree(root, stage, { by, meta: { ...meta, slot, lines: built.count, ...(drawn ? { fonts: drawn } : {}) }, checkCreated: true });   // DEF-40
    return { built, record, fonts: drawn };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

/** Install and read back: a line that doesn't read back takes the install out again (and throws).
 *  → { slot, count, files, lines, fonts? } */
export function installSlot(game, root, slot, tr, opts = {}) {
  const { built, fonts } = applySlot(game, root, slot, tr, opts);
  const back = readBack(game, root, slot, built.expect);
  if (back.wrong.length) {
    removeRecorded(root);
    throw new Error(`the installed text does not read back (${back.wrong.length} of ${built.expect.size} lines) — the game was put back as it was`);
  }
  return { slot, count: built.count, files: built.files.length, lines: built.expect.size, ...(fonts ? { fonts } : {}) };
}

/** Take `by`'s install out of the game at `root`. → { uninstalled, removed, restored, kept } | { uninstalled: false,
 *  missing } | { error } (someone else's install) */
export function removeSlot(root, by) {
  const rec = readRecord(root);
  if (!rec) return { uninstalled: false, missing: true };
  if (rec.by !== by) return { error: `the translation in this game was installed by ${rec.by}, not by this plugin` };
  const r = removeRecorded(root);
  return r?.failed?.length ? inUseError(r) : { uninstalled: true, ...r };   // a running game holds them (DEF-39)
}

/** `by`'s install in the game at `root`: its record's meta ({ slot, lines, check? } + at), or null. */
export function installedBy(root, by) {
  const rec = root ? readRecord(root) : null;
  return rec && rec.by === by ? { ...rec.meta, at: rec.at } : null;
}
