// The order lines are shown in (DEF-266, the author's rule of 2026-12-13: «порядок … досить важливий для контекстів»).
// A line's neighbours are its context — for the translator, the agents (the translate-game skill reads neighbours) and
// the line numbers. LocaForge keeps the game's own order where it means something (a dialogue file, Unity Localization's
// tables, a CSV), and shows a group in KEY order where the game's is evidently scrambled: a format that stores its lines
// as a hash table (Unreal's .locres, Godot's compiled .translation, Team Cherry's sheets). Measured 2026-12-13 over every
// project (numbered key series out of order): Silksong 415 of 481, CODE VEIN II 2 284 of 3 123, A Space for the Unbound
// 174 of 236, Dispatch 158 of 310; in order: Chained Echoes 3 of 1 349, Valheim 1 of 122, Echoes 49 of 603.
// Applied in the VIEW (`store.buildView`): source.json keeps the game's order, every game gets the rule without a
// re-extraction, and the editor, the agents' `lines`, the exports and the editor's numbers see one order.
// Pure — the editor imports it (`@core`): rebuild the GUI after a change.

const ROLES = ["SUPER", "MAIN", "SUB", "NAME", "TITLE", "DESC", "NOTE"];
const pieces = (s) => String(s).toUpperCase().match(/\d+|\D+/g) || [];

/** Natural order: digit runs compared as numbers (fewer leading zeros first on a tie), the rest by character, case aside.
 *  Our own comparison, not Intl's: the order must not move with the ICU of a Node build. */
export function naturalCompare(a, b) {
  const x = pieces(a), y = pieces(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p === q) continue;
    if (/^\d/.test(p) && /^\d/.test(q)) {
      const u = p.replace(/^0+(?=\d)/, ""), v = q.replace(/^0+(?=\d)/, "");
      if (u.length !== v.length) return u.length - v.length;
      if (u !== v) return u < v ? -1 : 1;
      return p.length - q.length;
    }
    return p < q ? -1 : 1;
  }
  return x.length - y.length;
}

/** A key → [the key without its first role word, the role's rank] (−1: none). A role word is a whole `_` part. */
function roleOf(key) {
  const parts = String(key).split("_"), i = parts.findIndex((w) => ROLES.includes(w.toUpperCase()));
  return i < 0 || parts.length < 2 ? [String(key), -1] : [parts.filter((_, j) => j !== i).join("_"), ROLES.indexOf(parts[i].toUpperCase())];
}

/** KEY order: numbers as numbers, and a name kept with its parts — a key's role word (a title card's `SUPER` / `MAIN` /
 *  `SUB`, an entry's `NAME` / `TITLE` / `DESC` / `NOTE`, wherever it stands) set aside, the rest compared, then the roles
 *  in that order: `LOST_LACE_SUPER` `LOST_LACE_MAIN` `LOST_LACE_SUB`; `NAME_ABYSS_MASS` `DESC_ABYSS_MASS`;
 *  `PROLOGUE_EXCERPT_01` … `_05` `PROLOGUE_EXCERPT_AUTHOR`. */
export function keyOrder(a, b) {
  const [ea, ra] = roleOf(a), [eb, rb] = roleOf(b);
  return naturalCompare(ea, eb) || ra - rb || naturalCompare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/** How scrambled a group's keys are, in the game's order → { series, out }: the numbered key series (keys alike but for
 *  their last number — `TALK_1`, `TALK_2`; `Q3_DESC`, `Q1_DESC`) of 2+ keys, and those whose numbers go down somewhere. */
export function scrambleOf(keys) {
  const by = new Map();
  for (const k of keys) {
    const m = /^(.*?)(\d+)(\D*)$/.exec(String(k));
    if (!m) continue;
    const id = `${m[1]}#${m[3]}`;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(Number(m[2]));
  }
  let series = 0, out = 0;
  for (const ns of by.values()) {
    if (ns.length < 2) continue;
    series++;
    if (ns.some((n, i) => i && n < ns[i - 1])) out++;
  }
  return { series, out };
}

/** Systems whose files are hash tables whatever the keys say: Team Cherry's sheets (its tools write a hashed order). */
export const HASHED_SYSTEMS = new Set(["tc"]);
export const SCRAMBLED_MIN_SERIES = 3;
export const SCRAMBLED_SHARE = 0.3;

/** A group `{file, system?, entries: [{key}]}` → how it is shown: `{ by: "game" }`, or `{ by: "key", why: "system" |
 *  "scrambled", series, out }` — a hashed system, or ≥ 3 numbered series of which more than 30 % go out of order. */
export function orderOf(group) {
  const keys = (group?.entries || []).map((e) => e.key);
  const { series, out } = scrambleOf(keys);
  if (HASHED_SYSTEMS.has(group?.system)) return { by: "key", why: "system", series, out };
  if (series >= SCRAMBLED_MIN_SERIES && out / series > SCRAMBLED_SHARE) return { by: "key", why: "scrambled", series, out };
  return { by: "game", series, out };
}

/** The group's entries as shown: the same array when the game's order stands, else a sorted copy. */
export function shownEntries(group, order = orderOf(group)) {
  const es = group?.entries || [];
  return order.by === "key" ? [...es].sort((x, y) => keyOrder(x.key, y.key)) : es;
}
