// "The look in the game" (Вигляд у грі, the author's plan of 2026-12-11 — logs/silksong/look-plan.md): the sizes of a
// translation's texts in the game, as settings instead of plugin code. A project keeps them per language
// (projects/<appid>/look-<locale>.json — src/translate/store.mjs getLook / setLook); the separate locale's plugin gets them
// as a small line file next to it (`look.tsv`, `lookText`) and reads it again while the game runs; it writes the texts that
// don't fit to `overflows.tsv` (`parseOverflows`). Pure — no fs: the store, the installer, the routes and the agent
// commands share it. decisions.md → "The look in the game".

export const LOOK_VERSION = 1;
/** The numbers' ranges: a global scale (the Install tab's slider), one text's scale (an override replaces the global
 *  one for that text) and the fit's smallest size — each a share of the text's own size —; the weight = a dilation of
 *  the Ukrainian glyphs (the SDF's `_FaceDilate`, added to the materials' own: 0 = the game's own weight; DEF-252). */
export const LOOK_LIMITS = Object.freeze({ scale: [0.5, 1.5], override: [0.3, 2], min: [0.3, 1], weight: [-0.5, 0.5] });
export const LOOK_MIN_DEFAULT = 0.55;                 // the fit's floor the plugin had before the settings (FitMath.Floor)
export const LOOK_MAX_OVERRIDES = 2000;
const MAX_PATH = 400;

/** The settings when nothing was set: every text at its own size and weight, the fit on down to 55%. */
export const lookDefault = () => ({ version: LOOK_VERSION, scale: 1, weight: 0, fit: { on: true, min: LOOK_MIN_DEFAULT }, overrides: [] });

const round2 = (n) => Math.round(n * 100) / 100;
/** A number in [lo, hi], rounded to a hundredth; anything else (not a number, NaN) → `dflt`. "80%" reads as 0.8. */
export function lookNumber(v, [lo, hi], dflt) {
  let n = v;
  if (typeof n === "string") { const s = n.trim(); n = /%$/.test(s) ? Number(s.slice(0, -1)) / 100 : s === "" ? NaN : Number(s); }
  if (typeof n !== "number" || !Number.isFinite(n)) return dflt;
  return round2(Math.min(hi, Math.max(lo, n)));
}

/** An object path as the plugin matches it: "/"-separated names, the text's own object last; a leading "/" = from the
 *  scene's root (else it matches the end of the text's path). Spaces inside names stay; empty names and control
 *  characters go. → "" when nothing is left. */
export function lookPath(p) {
  if (typeof p !== "string") return "";
  const anchored = /^\s*\//.test(p);
  const segs = p.replace(/[\u0000-\u001f]/g, "").split("/").map((s) => s.trim()).filter(Boolean);
  if (!segs.length) return "";
  const out = (anchored ? "/" : "") + segs.join("/");
  return out.length > MAX_PATH ? "" : out;
}

/** One override's identity: its line (group + key) or its place (path). */
export const overrideId = (o) => (o?.path ? `path:${o.path}` : `line:${o?.group}\u0000${o?.key}`);

/** One override → { group, key, scale, wrap? } | { path, scale, wrap? }, or null when it names nothing or has no scale. */
export function normalizeOverride(o) {
  if (!o || typeof o !== "object") return null;
  const scale = lookNumber(o.scale, LOOK_LIMITS.override, null);
  if (scale == null) return null;
  const wrap = o.wrap === true || o.wrap === false ? { wrap: o.wrap } : {};
  const p = lookPath(o.path);
  if (p) return { path: p, scale, ...wrap };
  const str = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : null);
  const group = str(o.group), key = str(o.key);
  if (!group || key == null || key === "" || group === "__proto__" || key === "__proto__") return null;
  return { group, key, scale, ...wrap };
}

/** Whatever was stored or sent → the settings, every number clamped, every override checked; one override per text
 *  (the last given wins), at most LOOK_MAX_OVERRIDES. */
export function normalizeLook(raw) {
  const d = lookDefault();
  if (!raw || typeof raw !== "object") return d;
  const fit = raw.fit && typeof raw.fit === "object" ? raw.fit : {};
  const byId = new Map();
  for (const o of Array.isArray(raw.overrides) ? raw.overrides : []) {
    const n = normalizeOverride(o);
    if (!n) continue;
    const id = overrideId(n);
    byId.delete(id);                                   // the last one given, in its own place
    byId.set(id, n);
  }
  return {
    version: LOOK_VERSION,
    scale: lookNumber(raw.scale, LOOK_LIMITS.scale, d.scale),
    weight: lookNumber(raw.weight, LOOK_LIMITS.weight, d.weight) || 0,      // never -0
    fit: { on: typeof fit.on === "boolean" ? fit.on : d.fit.on, min: lookNumber(fit.min, LOOK_LIMITS.min, d.fit.min) },
    overrides: [...byId.values()].slice(-LOOK_MAX_OVERRIDES),
  };
}

/** Nothing set: the game's own sizes (and the fit as before the settings). */
export const isDefaultLook = (look) => {
  const n = normalizeLook(look), d = lookDefault();
  return n.scale === d.scale && n.weight === d.weight && n.fit.on === d.fit.on && n.fit.min === d.fit.min && !n.overrides.length;
};

/** A change to the settings → the new settings (normalized). `scale`, `weight`, `fit` (bool), `min`; `add` = overrides (each
 *  replaces the one for the same text); `remove` = overrides or their identities ({group, key} | {path} | "<group>|<key>"
 *  | "<path>"); `overrides` = the whole list replaced. */
export function changeLook(look, { scale, weight, fit, min, add, remove, overrides } = {}) {
  const cur = normalizeLook(look);
  const next = { ...cur, fit: { ...cur.fit }, overrides: Array.isArray(overrides) ? normalizeLook({ overrides }).overrides : [...cur.overrides] };
  if (scale != null) next.scale = lookNumber(scale, LOOK_LIMITS.scale, cur.scale);
  if (weight != null) next.weight = lookNumber(weight, LOOK_LIMITS.weight, cur.weight);
  if (typeof fit === "boolean") next.fit.on = fit;
  if (min != null) next.fit.min = lookNumber(min, LOOK_LIMITS.min, cur.fit.min);
  const gone = new Set();
  for (const r of [].concat(remove ?? [])) {
    const o = typeof r === "string" ? parseOverrideRef(r) : r;
    if (o?.path) gone.add(overrideId({ path: lookPath(o.path) }));
    else if (o?.group != null && o?.key != null) gone.add(overrideId({ group: String(o.group), key: String(o.key) }));
  }
  next.overrides = next.overrides.filter((o) => !gone.has(overrideId(o)));
  // a text that has an override keeps its place in the list (the Install tab's rows don't jump under the pointer); a new
  // one goes last
  for (const a of [].concat(add ?? [])) {
    const o = normalizeOverride(typeof a === "string" ? parseOverrideArg(a) : a);
    if (!o) continue;
    const at = next.overrides.findIndex((x) => overrideId(x) === overrideId(o));
    if (at >= 0) next.overrides[at] = o; else next.overrides.push(o);
  }
  return normalizeLook(next);
}

/** "<group>|<key>" → {group, key}; anything else → {path}. (A group or key with "|" in it: give an object.) */
export function parseOverrideRef(s) {
  const t = String(s ?? "").trim();
  const i = t.indexOf("|");
  if (i > 0) return { group: t.slice(0, i), key: t.slice(i + 1) };
  return t ? { path: t } : null;
}

/** The command line's override: "<group>|<key>=0.8" or "<path>=80%", optionally ",wrap" / ",nowrap" → an override, or
 *  null. The value is after the LAST "=": a key may hold one. */
export function parseOverrideArg(s) {
  const t = String(s ?? "").trim(), eq = t.lastIndexOf("=");
  if (eq <= 0) return null;
  const [num, flag, ...more] = t.slice(eq + 1).split(",").map((x) => x.trim().toLowerCase());
  if (more.length || (flag !== undefined && flag !== "wrap" && flag !== "nowrap")) return null;   // ",wrapp" was dropped quietly (inventory 39)
  const ref = parseOverrideRef(t.slice(0, eq));
  if (!ref) return null;
  return normalizeOverride({ ...ref, scale: num, ...(flag === "wrap" ? { wrap: true } : flag === "nowrap" ? { wrap: false } : {}) });
}

// ── the file the plugin reads ──
// The data file's field rules (locale.mjs escapeField): backslash, tab, LF and CR escaped — the plugin's LocaleData.Unescape.
const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
const unesc = (s) => String(s).replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));
const LOOK_FORMAT = "LocaForge.Look", OVER_FORMAT = "LocaForge.Overflows";
const num = (n) => String(round2(n));
const wrapField = (w) => (w === true ? "1" : w === false ? "0" : "");

/** The settings as the plugin reads them (`look.tsv` — LookSettings.Parse: no JSON library in the game; UTF-8, LF):
 *  "LocaForge.Look<TAB>1", `scale`, `fit` (1 / 0), `min`, `weight` (only when not 0: a plugin from before 2026-12-12
 *  ignores a line it doesn't know, so the version stays 1), then a line per override — "L<TAB>group<TAB>key<TAB>scale<TAB>
 *  wrap" or "P<TAB>path<TAB>scale<TAB>wrap" (wrap "" = the text's own, 1 on, 0 off) — and "count<TAB>N" last: a file cut
 *  short is refused by the plugin, which keeps the settings it had. */
export function lookText(look) {
  const n = normalizeLook(look);
  const out = [`${LOOK_FORMAT}\t${LOOK_VERSION}`, `scale\t${num(n.scale)}`, `fit\t${n.fit.on ? 1 : 0}`, `min\t${num(n.fit.min)}`];
  if (n.weight) out.push(`weight\t${num(n.weight)}`);
  for (const o of n.overrides) {
    out.push(o.path ? ["P", esc(o.path), num(o.scale), wrapField(o.wrap)].join("\t") : ["L", esc(o.group), esc(o.key), num(o.scale), wrapField(o.wrap)].join("\t"));
  }
  out.push(`count\t${n.overrides.length}`);
  return out.join("\n") + "\n";
}

/** `look.tsv` read back by the plugin's rules → the settings, or { error }. */
export function parseLookText(text) {
  const rows = String(text ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length);
  const head = rows.length ? rows[0].split("\t") : [];
  if (head[0] !== LOOK_FORMAT || head[1] !== String(LOOK_VERSION)) return { error: "not a LocaForge look file (version 1)" };
  const raw = { scale: 1, weight: 0, fit: { on: true, min: LOOK_MIN_DEFAULT }, overrides: [] };
  let declared = -1, rules = 0;
  for (let i = 1; i < rows.length; i++) {
    const f = rows[i].split("\t");
    const wrap = (w) => (w === "1" ? { wrap: true } : w === "0" ? { wrap: false } : {});
    if (f[0] === "L") { if (f.length !== 5) return { error: `line ${i + 1}: an override by line has 5 fields` }; rules++; raw.overrides.push({ group: unesc(f[1]), key: unesc(f[2]), scale: Number(f[3]), ...wrap(f[4]) }); continue; }
    if (f[0] === "P") { if (f.length !== 4) return { error: `line ${i + 1}: an override by path has 4 fields` }; rules++; raw.overrides.push({ path: unesc(f[1]), scale: Number(f[2]), ...wrap(f[3]) }); continue; }
    const v = unesc(f[1] ?? "");
    if (f[0] === "scale") raw.scale = Number(v);
    else if (f[0] === "fit") raw.fit.on = v === "1";
    else if (f[0] === "min") raw.fit.min = Number(v);
    else if (f[0] === "weight") raw.weight = Number(v);
    else if (f[0] === "count") declared = /^\d+$/.test(v) ? Number(v) : -1;
  }
  if (declared !== rules) return { error: `incomplete: ${rules} overrides, ${declared} expected` };
  return normalizeLook(raw);
}

/** The plugin's list of the texts that don't fit (`overflows.tsv`, OverflowLog.Text — rewritten as the game runs, a
 *  new list each start): "LocaForge.Overflows<TAB>1", "run<TAB><UTC time the game started>", a line per text —
 *  "O<TAB>path<TAB>group<TAB>key<TAB>text<TAB>size<TAB>base<TAB>fitted<TAB>need<TAB>floored" (size = its own, base = the
 *  look's size for it, fitted = the size the fit gives it — never below the floor —, need = the size it would fit at,
 *  floored 1 = still too wide at the floor; group / key = the line the plugin served into it, "" when not known) — and
 *  "count<TAB>N". → { at, entries: [{ path, group?, key?, text, size, base, fitted, need, floored }] } or { error } (a
 *  file being written: `incomplete`). */
export function parseOverflows(text) {
  const rows = String(text ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length);
  const head = rows.length ? rows[0].split("\t") : [];
  if (head[0] !== OVER_FORMAT || head[1] !== "1") return { error: "not a LocaForge overflows file (version 1)" };
  let at = null, declared = -1;
  const entries = [];
  for (let i = 1; i < rows.length; i++) {
    const f = rows[i].split("\t");
    if (f[0] === "O") {
      if (f.length !== 10) return { error: `line ${i + 1}: a text that doesn't fit has 10 fields` };
      const [p, group, key, t] = f.slice(1, 5).map(unesc);
      const [size, base, fitted, need] = f.slice(5, 9).map(Number);
      entries.push({ path: p, ...(group ? { group, key } : {}), text: t, size, base, fitted, need, floored: f[9] === "1" });
      continue;
    }
    const v = unesc(f[1] ?? "");
    if (f[0] === "run") at = v || null;
    else if (f[0] === "count") declared = /^\d+$/.test(v) ? Number(v) : -1;
  }
  if (declared !== entries.length) return { error: `incomplete: ${entries.length} texts, ${declared} expected`, incomplete: true, at, entries };
  return { at, entries };
}

/** The one-button shrink for a text that doesn't fit: an override at the size it fits at (`need`, the plugin measured
 *  it), else at the fitted size — as a share of its own size, rounded DOWN to a hundredth (it must fit), within the
 *  override's range. null when nothing says. */
export function shrinkScale(e) {
  const size = Number(e?.size), need = Number(e?.need), fitted = Number(e?.fitted);
  if (!(size > 0)) return null;
  const to = need > 0 && Number.isFinite(need) ? need : fitted > 0 ? fitted : null;
  if (to == null) return null;
  const s = Math.floor((to / size) * 100 + 1e-9) / 100;
  const [lo, hi] = LOOK_LIMITS.override;
  return Math.min(1, hi, Math.max(lo, s));
}

/** The override that applies to an overflow entry now (its path's, else its line's), as the plugin picks it: a path
 *  override first (the place is more particular than the line), the longest path that matches the entry's path's end. */
export function overrideFor(look, e) {
  const n = normalizeLook(look);
  const segs = String(e?.path || "").split("/").filter(Boolean);
  let best = null, bestLen = -1;
  for (const o of n.overrides) {
    if (!o.path) continue;
    const anchored = o.path.startsWith("/"), want = o.path.split("/").filter(Boolean);
    if (want.length > segs.length || (anchored && want.length !== segs.length)) continue;
    if (want.every((w, i) => w === segs[segs.length - want.length + i]) && want.length > bestLen) { best = o; bestLen = want.length; }
  }
  if (best) return best;
  if (e?.group != null && e?.key != null) return n.overrides.find((o) => !o.path && o.group === e.group && o.key === e.key) || null;
  return null;
}
