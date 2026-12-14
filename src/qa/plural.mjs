// Plural and gender forms in a game's text (roadmap B6). Two syntaxes the author's games use:
//   · Unreal (ICU-like): `{NumMinutes}|plural(one=minute, other=minutes)`, `{Gender}|gender(he, she, it)` — Dispatch;
//   · Unity Smart Strings: `{0:plural:item|items}` (also `{0:p:…}`, `{0:plural(uk):…}`) and the IMPLICIT plural
//     `{0:item|items}` — no formatter named, a top-level `|`: SmartFormat's plural formatter takes it for a number
//     (measured 2026-12-04 in Unity Localization's own SmartFormat — decisions.md → "Plural and gender forms").
//     Forms by the language's plural rule, by position.
// Pure (no Node API): the checks (checks.mjs, kind "plural" — and the placeholder / tag counts, which look at a
// construct's forms one by one) and the editor's helper share it.

// The plural categories a language needs (CLDR). Ukrainian: one (1, 21, 31…), few (2–4, 22–24…), many (0, 5–20,
// 25–30…), other (fractions: 1.5). A language not listed: one + other.
const CATEGORIES = {
  uk: ["one", "few", "many", "other"], ru: ["one", "few", "many", "other"], be: ["one", "few", "many", "other"],
  pl: ["one", "few", "many", "other"], cs: ["one", "few", "many", "other"], sk: ["one", "few", "many", "other"],
  lt: ["one", "few", "many", "other"], ja: ["other"], ko: ["other"], zh: ["other"], fr: ["one", "many", "other"],
};
export function categoriesFor(lang) {
  return CATEGORIES[String(lang || "").toLowerCase().split(/[-_]/)[0]] || ["one", "other"];
}
// Smart Strings take the forms by position: as many as the language's categories that whole numbers reach (Ukrainian:
// one, few, many — three).
export const smartFormsFor = (lang) => categoriesFor(lang).filter((c) => c !== "other").length || 1;

// The formatter names of Unity Localization's SmartFormat (its Unity.Localization.dll — Haste's copy, read 2026-12-04:
// Choose, Conditional, Default, IsMatch, List, PluralLocalization, SubString, Template, Time, XElement). A format part
// that starts with one of them, `name:` or `name(options):`, belongs to that formatter; any other name is not a
// formatter's — SmartFormat then reads the whole part as the format, so `{0:Note:a|b}` is still an implicit plural.
// Compared ignoring case: a doubtful name is rather a formatter than a plural (a form is never added to it).
export const SMART_FORMATTERS = new Set(["choose", "c", "conditional", "cond", "default", "d", "ismatch", "list", "l",
  "plural", "p", "substr", "template", "t", "timespan", "time", "xelement", "xml", "x"]);
// A conditional's branch (`=0?none`, `>1?many`, `>=2&<5?few`): such a format is a condition, not a plural's forms.
// `choose(…)` / `cond`: their options are text to translate. With `branches` (the markup checks — `cutForms`; the fixes never
// touch a group, `=0?нема` would get a space) `formsIn` gives them as kind "branch", so `{0:choose(1|2):one|two}` → `{0:choose(1|2):один|два}` is no
// placeholders ERROR (a construct with no spaces was one placeholder, to be kept word for word — inventory 21); the
// plural checks never see them (no forms are wanted of them).
const BRANCHED = new Set(["choose", "cond", "conditional", "c"]);
const COND_BRANCH = /^\s*(?:[&/]?\s*[<>=!]=?\s*-?[\d.]+\s*)+\?/;
// A Smart String placeholder's selector (`0`, `Asset.Resources`, `Items[0]`) and the formatter name after it.
const SELECTOR = /^([^{}:|()\s"]+):/;
const NAMED = /^([A-Za-z_][\w-]*)(\([^)]*\))?:/;

// From an opening bracket's position, the index of its match (nested brackets and "quoted" text skipped), or -1.
function closing(s, at, open, close) {
  let depth = 0, quote = false;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "\"") { quote = !quote; continue; }
    if (quote) continue;
    if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  return -1;
}
// The top-level parts of s[from, to) as [start, end] offsets: commas (ICU — round brackets nest too) or bars (Smart
// Strings — only {} nest, as in SmartFormat: a form's "(" is text, `{0:{} :(|{} :)}`), not those inside quotes.
function ranges(s, from, to, sep) {
  const out = [], round = sep === ",";
  let depth = 0, quote = false, at = from;
  for (let i = from; i < to; i++) {
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "\"") quote = !quote;
    else if (!quote && (c === "{" || (round && c === "("))) depth++;
    else if (!quote && (c === "}" || (round && c === ")"))) depth--;
    else if (!quote && depth === 0 && c === sep) { out.push([at, i]); at = i + 1; }
  }
  out.push([at, to]);
  return out;
}
// [start, end] without the spaces at its ends
function trimmed(s, [a, b]) {
  while (a < b && /\s/.test(s[a])) a++;
  while (b > a && /\s/.test(s[b - 1])) b--;
  return [a, b];
}

/** The plural / gender constructs in a text, nested ones too (a plural inside a `cond` branch or inside another's form):
 *  [{ kind: "plural" | "gender", syntax: "icu" | "smart", arg, forms, parts, start, end, implicit? }], by `start`.
 *  ICU plural forms = { category: text }; ICU gender and Smart forms = [text]. `parts` = each form's [start, end] in
 *  the text, in the order written. `implicit` = a Smart String plural with no formatter named (`{0:a|b}`). */
export function formsIn(text, { branches = false } = {}) {
  const s = String(text ?? ""), out = [];
  const icu = /\{([^{}|]+)\}\|\s*(plural|gender)\s*\(/g;
  for (let m = icu.exec(s); m; m = icu.exec(s)) {
    const open = m.index + m[0].length - 1, end = closing(s, open, "(", ")");
    if (end < 0) continue;
    const raw = ranges(s, open + 1, end, ",").map((r) => trimmed(s, r)).filter(([a, b]) => b > a);
    let forms, parts = [];
    if (m[2] === "plural") {
      forms = {};
      for (const [a, b] of raw) {
        const eq = s.indexOf("=", a);
        if (eq <= a || eq >= b) continue;
        const cat = s.slice(a, eq).trim(), at = trimmed(s, [eq + 1, b]);
        if (!(cat in forms)) parts.push(at);
        forms[cat] = s.slice(at[0], at[1]);
      }
    } else { parts = raw; forms = raw.map(([a, b]) => s.slice(a, b)); }
    out.push({ kind: m[2], syntax: "icu", arg: m[1].trim(), forms, parts, start: m.index, end: end + 1 });
    icu.lastIndex = open + 1;                                       // a construct inside its forms is found too
  }
  for (let i = s.indexOf("{"); i >= 0; i = s.indexOf("{", i + 1)) {
    const sel = SELECTOR.exec(s.slice(i + 1, i + 200));
    if (!sel) continue;
    const end = closing(s, i, "{", "}");
    if (end < 0) continue;
    let body = i + 1 + sel[0].length, implicit = true, kind = "plural";
    const named = NAMED.exec(s.slice(body, end));
    if (named) {
      const name = named[1].toLowerCase();
      if (name === "plural" || name === "p") { body += named[0].length; implicit = false; }
      else if (branches && BRANCHED.has(name)) { body += named[0].length; implicit = false; kind = "branch"; }
      else if (SMART_FORMATTERS.has(name)) continue;                // cond, choose, list…: another formatter's
    }
    const parts = ranges(s, body, end, "|"), forms = parts.map(([a, b]) => s.slice(a, b));
    if (implicit && (forms.length < 2 || forms.some((f) => COND_BRANCH.test(f)))) continue;
    out.push({ kind, syntax: "smart", arg: sel[1], forms, parts, start: i, end: end + 1, ...(implicit ? { implicit: true } : {}) });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** What a translation lacks against its source: [{ kind, syntax, arg, lost: true } | { …, missing: [category] | count }]. */
export function formIssues(source, target, lang) {
  const want = formsIn(source), have = formsIn(target), out = [];
  // each of the translation's constructs answers one of the source's: a source with the same argument's plural twice
  // needs two — one matched both, and a lost second one went unseen (inventory 16)
  const used = new Set();
  for (const w of want) {
    const h = have.find((x) => !used.has(x) && x.kind === w.kind && x.syntax === w.syntax && x.arg === w.arg);
    if (h) used.add(h);
    if (!h) { out.push({ kind: w.kind, syntax: w.syntax, arg: w.arg, lost: true }); continue; }
    if (w.kind !== "plural") continue;
    if (w.syntax === "icu") {
      const missing = categoriesFor(lang).filter((c) => !(c in h.forms));
      if (missing.length) out.push({ kind: "plural", syntax: "icu", arg: w.arg, missing });
    } else if (h.forms.length < smartFormsFor(lang)) out.push({ kind: "plural", syntax: "smart", arg: w.arg, count: h.forms.length, want: smartFormsFor(lang) });
  }
  return out;
}

// Does a plural construct lack forms the language needs?
const lacks = (f, lang) => (f.syntax === "icu" ? categoriesFor(lang).some((c) => !(c in f.forms)) : f.forms.length < smartFormsFor(lang));
// A construct written again with the language's forms, a missing one = "other" (ICU) or the last form (Smart).
function filled(t, f, lang) {
  if (f.syntax === "icu") {
    const cats = categoriesFor(lang), fill = f.forms.other ?? Object.values(f.forms).pop() ?? "";
    const all = { ...f.forms };
    for (const c of cats) if (!(c in all)) all[c] = fill;
    const order = [...cats, ...Object.keys(all).filter((c) => !cats.includes(c))];
    return `{${f.arg}}|plural(${order.filter((c) => c in all).map((c) => `${c}=${all[c]}`).join(", ")})`;
  }
  const forms = [...f.forms];
  while (forms.length < smartFormsFor(lang)) forms.push(forms[forms.length - 1]);
  return `${t.slice(f.start, f.parts[0][0])}${forms.join("|")}}`;        // the head as written: "{0:plural:", "{0:"
}

/** The translation with every plural construct given the categories the language needs — a missing one gets the text
 *  of "other" (or the last form): the translator then puts each form right. Nested constructs too: the text is read
 *  again after each construct is filled (a copied form may hold one). Nothing to add → null. */
export function addForms(target, lang) {
  let t = String(target ?? ""), changed = false;
  for (let n = 0; n < 200; n++) {
    const f = formsIn(t).find((x) => x.kind === "plural" && lacks(x, lang));
    if (!f) break;
    t = t.slice(0, f.start) + filled(t, f, lang) + t.slice(f.end);
    changed = true;
  }
  return changed ? t : null;
}
