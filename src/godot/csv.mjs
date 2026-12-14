// Parse a Godot localization CSV (the `keys,<locale>,<locale>,…` table Godot compiles into `.translation`).
// Row 0 is the header: cell 0 is the key-column label (often "keys" or empty), the rest are locale codes.
// Standard CSV quoting: `"` quotes a field; `""` is a literal quote; quoted fields may contain the delimiter
// and newlines. Godot supports comma/semicolon/tab delimiters — the table's `.import` says which, else we guess from
// the header row. Message cells are then `c_unescape()`d as Godot's importer does (`\n` → a new line — DEF-161).
// Returns { delimiter, locales:[code…], columns:[the row index of each locale's cell…], rows:[[key, …cells], …] }
// (data rows only).

function splitRows(text, delim) {
  // Godot reads a CSV line by line with FileAccess::get_line(), which skips every "\r" — inside a quoted cell too: a cell
  // saved with CRLF (Excel) is "a\nb" in the game. Kept, the editor showed the CR and the install's by-text match missed
  // (inventory 24). A lone CR is no line end for Godot either.
  text = String(text).replace(/\r/g, "");
  const rows = []; let field = ""; let row = []; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }   // escaped quote
        else inQ = false;
      } else field += c;
    } else if (c === '"') {
      inQ = true;
    } else if (c === delim) {
      row.push(field); field = "";
    } else if (c === "\n") {
      row.push(field); field = ""; rows.push(row); row = [];
    } else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Godot's `String::c_unescape()` (core/ustring.cpp): a chain of whole-string replace() calls with "\\" → "\" LAST, not a
// left-to-right scan — so "\\n" ends as a backslash and a new line, as the game shows it. Godot 3's chain has "\?" → "?"
// too; Godot 4's has not (DEF-161).
const BS = "\\";
const UNESCAPES = [["a", "\x07"], ["b", "\b"], ["f", "\f"], ["n", "\n"], ["r", "\r"], ["t", "\t"], ["v", "\v"], ["'", "'"], ['"', '"']];
export function godotUnescape(s, { godot3 = false } = {}) {
  let out = String(s);
  for (const [c, v] of UNESCAPES) out = out.split(BS + c).join(v);
  if (godot3) out = out.split(BS + "?").join("?");
  return out.split(BS + BS).join(BS);
}

/** The options of a table's `.import` file (`ui.csv.import`, shipped beside it in the pack): its `[params]` →
 *  { delimiter, unescapeKeys, unescapeTranslations } — only what it states. */
export function csvImportOptions(text) {
  const out = {};
  let inParams = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inParams = line === "[params]"; continue; }
    const m = inParams && /^([a-z_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] === "delimiter") out.delimiter = { 1: ";", 2: "\t" }[m[2].trim()] || ",";
    else if (m[1] === "unescape_keys") out.unescapeKeys = m[2].trim() === "true";
    else if (m[1] === "unescape_translations") out.unescapeTranslations = m[2].trim() === "true";
  }
  return out;
}

/** `opts` = the table's import options (`csvImportOptions`) + `godot3`. Godot's importer: the key raw unless
 *  `unescapeKeys`, every message cell `c_unescape()`d unless `unescapeTranslations` is false (Godot 3 has no such
 *  options: keys raw, messages unescaped); the import's delimiter, else the one the header suggests. */
export function parseGodotCsv(text, { delimiter, unescapeKeys = false, unescapeTranslations = true, godot3 = false } = {}) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);           // strip UTF-8 BOM
  const header = (text.split(/\r?\n/, 1)[0] || "");
  // The import's delimiter; else pick the one that yields the most header columns (comma default).
  const delim = [",", ";", "\t"].includes(delimiter) ? delimiter : [",", ";", "\t"].map((d) => [d, header.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = splitRows(text, delim).filter((r) => r.length > 1 || (r.length === 1 && r[0].trim() !== ""));
  if (!rows.length) return { delimiter: delim, locales: [], rows: [] };
  // A column with an empty header or one starting with "_" is not a language — Godot's importer skips it and keeps the
  // other columns where they are, so a locale's cells are at `columns[i]`, not at i + 1 (DEF-25). Nor are Godot 4's
  // `?context` / `?plural` columns (the whole header, any case).
  const locales = [], columns = [];
  rows[0].forEach((s, c) => {
    const l = s.trim();
    if (c > 0 && l && !l.startsWith("_") && !/^\?(?:context|plural)$/i.test(l)) { locales.push(l); columns.push(c); }
  });
  // a `?pluralrule` row sets the languages' plural rules, it is not a line
  const data = rows.slice(1).filter((r) => r[0] && r[0].trim() !== "" && r[0].toLowerCase() !== "?pluralrule");
  const un = (v) => godotUnescape(v, { godot3 });
  if (unescapeKeys && !godot3) data.forEach((r) => { r[0] = un(r[0]); });
  if (unescapeTranslations || godot3) for (const r of data) for (const c of columns) if (r[c] != null) r[c] = un(r[c]);
  return { delimiter: delim, locales, columns, rows: data };
}
