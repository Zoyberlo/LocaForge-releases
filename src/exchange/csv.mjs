// CSV for Google Sheets and Excel (roadmap B4). Written as UTF-8 with a BOM and CRLF (Excel reads it right), every cell
// quoted. A cell that starts with = + - @ gets a leading apostrophe: Excel and Sheets would take «- Привіт!» or
// «=Вихід» for a formula; Sheets drops the mark when it exports, and our reader drops it too. A text that itself starts
// with apostrophes before such a character («'-5 до сили») gets the mark as well, and the reader drops exactly one — so
// every character comes back. Read back: the delimiter (comma, semicolon — European Excel —, tab) is found from the
// header, the columns by their names (ours, Crowdin's, a team's own: "Key", "Переклад"…).
import { COLUMNS, findColumns, fromCells } from "./rows.mjs";
import { utf16 } from "./xml.mjs";

const FORMULA = /^'*[=+\-@\t\r]/;            // a formula's first character, also behind the text's own apostrophes
const cell = (v) => { let s = String(v ?? ""); if (FORMULA.test(s)) s = "'" + s; return `"${s.replace(/"/g, "\"\"")}"`; };

/** Rows → the CSV file. */
export function writeCsv(rows) {
  const lines = [COLUMNS.map(cell).join(",")];
  for (const r of rows) lines.push(COLUMNS.map((c) => cell(r[c])).join(","));
  return Buffer.from("\uFEFF" + lines.join("\r\n") + "\r\n", "utf8");
}

/** RFC 4180 records of a text with a delimiter — quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function parseCsv(s, delim = ",") {
  const out = [];
  let row = [], field = "", q = false, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (q) {
      if (c === "\"") { if (s[i + 1] === "\"") { field += "\""; i += 2; continue; } q = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === "\"" && field === "") { q = true; i++; continue; }
    if (c === delim) { row.push(field); field = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      row.push(field); out.push(row); row = []; field = "";
      i += c === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); out.push(row); }
  return out.filter((r) => r.some((x) => x !== ""));
}

/** The delimiter of a header line: the most frequent of , ; and tab outside quotes. */
function delimiterOf(head) {
  const plain = head.replace(/"[^"]*"/g, "");
  return [",", ";", "\t"].map((d) => [d, plain.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
}

/** The CSV file → rows ({ group?, key?, source?, translation, state? }). */
export function readCsv(buf, { locale = "uk" } = {}) {
  // Excel's "Unicode Text" (.txt, tab-separated) is UTF-16; else UTF-8, else Excel's "CSV (Comma delimited)" in the
  // Windows code page of the translation's script — 1251 on a Ukrainian Windows (DEF-141), 1252 for a Latin-script
  // target (a German team's Größe read as GrцЯe; inventory 22)
  let s = utf16(buf);
  if (s == null) {
    try { s = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(buf)); }
    catch { s = new TextDecoder(/^(uk|be|bg|mk|kk|ky|tg|mn|tt)(?![a-z])/i.test(String(locale)) ? "windows-1251" : "windows-1252").decode(Buffer.from(buf)); }
  }
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const table = parseCsv(s, delimiterOf(s.slice(0, s.search(/\r?\n|$/))));
  if (!table.length) return [];
  const cols = findColumns(table[0]);
  return table.slice(1).map((cells) => fromCells(cells.map((v) => (/^'+[=+\-@\t\r]/.test(v) ? v.slice(1) : v)), cols));
}
