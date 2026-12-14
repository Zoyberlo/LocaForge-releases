// Screenshot → lines (roadmap B7): the lines Windows read off a game's screenshot, matched to the game's own lines. Pure —
// the server matches against the project, the tests against real recognitions. A game line is drawn without its markup
// (a tag isn't shown, a placeholder becomes a value) and a long line wraps into several recognized ones, so the pieces
// looked up are each recognized line and up to four following ones of the same paragraph joined; candidates are the game
// lines sharing the piece's rarer words, then the memory's own % (tm.mjs) decides.
import { MARKUP } from "../translate/mask.mjs";
import { percent, comparable } from "../translate/tm.mjs";

export const SHOT_MIN = 65;                   // the lowest % kept: recognition errors cost a few letters, a wrong line more
const JOIN = 5, CANDIDATES = 60;

/** A game line as the screen shows it: the markup out, spaces collapsed. */
export const screenText = (s) => String(s ?? "").replace(MARKUP, " ").replace(/\s+/g, " ").trim();
const letters = (s) => (String(s).match(/\p{L}/gu) || []).length;
// Japanese, Chinese, Korean (Thai…) write without spaces: a whole sentence is one "word", so a misread character or the
// spaces Windows' OCR puts between pieces made the index and the % miss it (inventory 17 #8). Such text is looked up by
// character PAIRS, compared without spaces, by its characters, and a 2-character label ("設定") is worth a look.
const CASELESS = /\p{Lo}/u;
const squeeze = (s) => String(s).replace(/(\p{Lo}) +(?=\p{Lo})/gu, "$1");
function wordsOf(s) {
  const out = new Set();
  for (const w of comparable(s).match(/[\p{L}\p{N}]+/gu) || []) {
    if (!CASELESS.test(w)) { if (w.length > 2) out.add(w); continue; }
    const c = [...w];
    for (let i = 0; i + 1 < c.length; i++) out.add(c[i] + c[i + 1]);
  }
  return [...out];
}
/** The % of a caseless-script text: 100 the same, 99 the same but for spaces, case or markup, else the characters
 *  kept (edit distance over code points), ≤ 98. */
function charPercent(a, b) {
  if (a === b) return 100;
  const x = [...comparable(a).replace(/\s+/g, "")], y = [...comparable(b).replace(/\s+/g, "")];
  if (!x.length || !y.length) return 0;
  if (x.join("") === y.join("")) return 99;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j), cur = new Array(y.length + 1);
  for (let i = 1; i <= x.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return Math.min(98, Math.round(100 * (1 - prev[y.length] / Math.max(x.length, y.length))));
}

/** Does `b` go on with `a`'s paragraph: just below it (at most a line's height apart), overlapping it sideways, about
 *  the same size. Lines without boxes count as one paragraph in their order. */
function sameBlock(a, b) {
  if (a?.x == null || b?.x == null) return true;
  const gap = b.y - (a.y + a.h), overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), hi = Math.max(a.h, b.h);
  return gap >= -a.h * 0.3 && gap <= hi * 1.2 && overlap > 0 && Math.abs(a.h - b.h) <= hi * 0.5;
}

/** The recognized lines → the texts worth looking up: [{ text, ocr: [line indexes] }] — each line with 3+ letters
 *  alone, and joined with up to four following lines of its paragraph. */
export function shotPieces(lines) {
  const out = [], ok = (l) => !!l && (letters(l.text) >= 3 || (letters(l.text) >= 2 && CASELESS.test(l.text)));
  for (let i = 0; i < lines.length; i++) {
    if (!ok(lines[i])) continue;
    let text = String(lines[i].text), idx = [i];
    out.push({ text, ocr: idx });
    for (let j = i + 1; j < lines.length && idx.length < JOIN; j++) {
      if (!ok(lines[j]) || !sameBlock(lines[idx[idx.length - 1]], lines[j])) break;
      text += " " + lines[j].text; idx = [...idx, j];
      out.push({ text, ocr: idx });
    }
  }
  return out;
}

/** The game's lines a screenshot shows. `lines` = the recognized lines [{ text, x?, y?, w?, h? }] in reading order;
 *  `units` = the game's lines [{ file, key, text, via }] (`via` = which text the recognition read: "source" or
 *  "target"). → [{ file, key, via, percent, ocr: [line indexes] }], best first: a game line once (its best), a
 *  recognized line in the best match only — and in every game line with that same text. */
export function matchShot(lines, units, { min = SHOT_MIN } = {}) {
  const game = [];
  for (const u of units) { const screen = squeeze(screenText(u.text)); if (letters(screen) >= 2) game.push({ ...u, screen, cmp: comparable(screen), cjk: CASELESS.test(screen) }); }
  const byWord = new Map(), byText = new Map();
  game.forEach((u, n) => {
    for (const w of wordsOf(u.screen)) { let l = byWord.get(w); if (!l) byWord.set(w, l = []); l.push(n); }
    let t = byText.get(u.cmp); if (!t) byText.set(u.cmp, t = []); t.push(n);
  });
  const found = [];
  for (const piece of shotPieces(lines)) {
    const p = { ...piece, text: squeeze(piece.text) }, cjk = CASELESS.test(p.text);
    const pc = comparable(p.text), score = new Map();
    for (const w of wordsOf(p.text)) {
      const l = byWord.get(w);
      if (!l || l.length > 3000) continue;                 // a word every line has says nothing
      const add = 1 / Math.log2(2 + l.length);
      for (const n of l) score.set(n, (score.get(n) || 0) + add);
    }
    const cands = new Set([...score].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES).map(([n]) => n));
    for (const n of byText.get(pc) || []) cands.add(n);     // a short text with no long word ("Go!", "OK")
    for (const n of cands) {
      const pct = cjk || game[n].cjk ? charPercent(p.text, game[n].screen) : percent(p.text, game[n].screen, pc, game[n].cmp);
      if (pct >= min) found.push({ n, pct, ocr: p.ocr, len: p.text.length });
    }
  }
  found.sort((a, b) => b.pct - a.pct || b.len - a.len);      // on a tie the longer piece: a whole wrapped line wins
  const usedOcr = new Set(), seen = new Set(), taken = new Set(), out = [];
  for (const f of found) {
    const u = game[f.n], id = `${u.file}\u0000${u.key}`, group = `${f.ocr.join(",")}\u0000${u.cmp}`;
    if (seen.has(id)) continue;
    if (f.ocr.some((i) => usedOcr.has(i)) && !taken.has(group)) continue;
    seen.add(id); taken.add(group);
    for (const i of f.ocr) usedOcr.add(i);
    out.push({ file: u.file, key: u.key, via: u.via, percent: f.pct, ocr: f.ocr });
  }
  return out;
}
