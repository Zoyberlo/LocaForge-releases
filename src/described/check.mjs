// The one-click check of a plugin game (roadmap D1 / D2 — a description or a code plugin, adapter.mjs): does the plugin find
// the game's text, write a translation into
// the game and take it out again without a trace? It runs on the REAL game folder with a pseudo-translation: each line
// framed by Ukrainian letters and a third longer (what a Ukrainian line costs in width), placeholders and tags intact.
// A look at the game then shows which text came from the plugin and where a font or a line's width gives way. The
// project (the translation in LocaForge) isn't touched.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { asAdapter } from "./adapter.mjs";
import { applySlot, readBack, removeSlot } from "./install.mjs";
import { readRecord, RECORD_DIR } from "../install/record.mjs";
import { fontCoverage } from "../fonts/sfnt.mjs";
import { pseudoText } from "../install/pseudo.mjs";

export { pseudoText };              // the pseudo-translation itself lives in install/pseudo.mjs (the check in the game, B7, shares it)

const sha1 = (file) => { try { return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex"); } catch { return null; } };

/** The fonts lying loose in the game folder (up to 3 levels deep) and the Ukrainian letters each lacks:
 *  [{ rel, family, style, cyrillic, missingUk }]. A font packed into the game's data isn't seen. */
export function looseFonts(root, { max = 40 } = {}) {
  const out = [];
  const walk = (dir, rel, depth) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (out.length >= max) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth > 1 && e.name !== RECORD_DIR) walk(path.join(dir, e.name), r, depth - 1); continue; }
      if (!/\.(ttf|otf|ttc)$/i.test(e.name)) continue;
      let c = null;
      try { c = fontCoverage(fs.readFileSync(path.join(dir, e.name))); } catch { /* unreadable */ }
      if (c) out.push({ rel: r, family: c.family, style: c.style, cyrillic: c.cyrillic, missingUk: c.missingUk });
    }
  };
  if (root) walk(root, "", 3);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

const STEPS = 8;                                                   // + `fonts` for a game whose fonts get letters

/**
 * Check `game` (an adapter or a description) on the game at `root`, in `slot` (default its first), as `by`: the game's files are there → the text is found → no
 * translation is installed → the files a translation can touch are hashed → a pseudo-translation is installed (with the letters
 * its bitmap fonts lack, when the description names them) → read back
 * line for line → removed → the files hash as before. `keep` leaves the pseudo-translation in (to look at in the game;
 * removed from the Install tab) when everything else passed. A failed step ends the run, the game put back first.
 * → { ok, slot, kept, steps: [{ id, ok, …details }], fonts }
 */
export function checkDescribed(game, root, { slot, by, keep = false, onP = () => {} } = {}) {
  const g = asAdapter(game);
  slot ??= g.slots[0];
  const all = STEPS + (g.fonts ? 1 : 0);
  const steps = [];
  const step = (id, ok, extra = {}) => { steps.push({ id, ok, ...extra }); onP(Math.min(steps.length, all), all); return ok; };
  const result = (kept = false) => ({ ok: steps.every((s) => s.ok), slot, kept, steps, fonts: looseFonts(root) });

  if (!step("match", !!root && g.matches(root), { files: g.matchFiles })) return result();
  let ex;
  try { ex = g.extract(root); } catch (e) { step("extract", false, { error: e.message }); return result(); }
  const lines = ex.files.reduce((n, f) => n + f.entries.length, 0);
  if (!step("extract", lines > 0, { lines, groups: ex.files.length })) return result();
  const rec = readRecord(root);
  if (!step("free", !rec, rec ? { by: rec.by } : {})) return result();

  let files;
  try { files = g.touchable(root, slot); } catch (e) { step("hash", false, { error: e.message }); return result(); }
  const before = new Map(files.map((f) => [f, sha1(path.join(root, ...f.split("/")))]));
  step("hash", true, { files: files.length });

  const tr = new Map();
  for (const f of ex.files) for (const e of f.entries) tr.set(`${f.file}\u0000${e.key}`, pseudoText(e.source));
  let applied;
  try { applied = applySlot(g, root, slot, tr, { by, meta: { check: true } }); }
  catch (e) { step("install", false, { error: e.message }); return result(); }   // applyTree undid itself
  const { built, record, fonts } = applied;
  step("install", true, { lines: built.count, files: built.files.length, created: record.created.length, replaced: record.replaced.length });
  if (g.fonts) step("fonts", true, { fonts });                    // 0 = the game's fonts have every letter already

  let back;
  try { back = readBack(g, root, slot, built.expect); } catch (e) { back = { equal: 0, wrong: [{ id: "—", want: "", got: e.message }] }; }
  const readOk = step("readBack", !back.wrong.length, { equal: back.equal, total: built.expect.size,
    wrong: back.wrong.slice(0, 3).map((w) => ({ ...w, id: w.id.replace("\u0000", " · ") })) });

  if (keep && readOk) { step("kept", true); return result(true); }
  const rm = removeSlot(root, by);
  step("remove", !!rm.uninstalled && !rm.kept?.length, { restored: rm.restored || 0, removed: rm.removed || 0, error: rm.error, kept: rm.kept });
  // the game's files as before, the files the install added gone, no record left
  const changed = files.filter((f) => sha1(path.join(root, ...f.split("/"))) !== before.get(f))
    .concat(record.created.filter((r) => fs.existsSync(path.join(root, ...r.split("/")))));
  const leftover = fs.existsSync(path.join(root, RECORD_DIR));
  step("same", !changed.length && !leftover, { files: files.length, changed: changed.slice(0, 5), leftover });
  return result();
}
