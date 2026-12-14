// XLSX for Excel and Google Sheets (roadmap B4), without a library: an .xlsx is a zip of a few XML parts. Written: one
// sheet "Translation" — a bold, frozen header with a filter, wrapped source / translation / context columns, every cell
// a string from the shared-strings table, as Excel writes it (a key like "007" or "1e5" stays text; a CR as &#13; —
// xml.mjs). Checked with openpyxl on Echoes' 6 466 lines: every cell equal, the header frozen, the filter set. Read: the
// first sheet of a workbook from Excel, Google Sheets or LibreOffice — shared or inline strings, rich-text runs,
// numbers, cells skipped in a row.
import { zipBuffer, readZip } from "../package/zip.mjs";
import { escXmlText, unescText, unesc, attr, elements, text } from "./xml.mjs";
import { COLUMNS, findColumns, fromCells } from "./rows.mjs";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const HEAD = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
const WIDTH = { group: 18, key: 22, source: 60, translation: 60, context: 34, limit: 7, state: 13, problems: 22 };
const WRAP = new Set(["source", "translation", "context", "problems"]);

const colName = (i) => { let s = ""; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const colIndex = (ref) => { let n = 0; for (const c of /^[A-Z]+/.exec(ref)?.[0] || "A") n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

/** Rows → the .xlsx file. */
export function writeXlsx(rows) {
  const strings = [], index = new Map();
  const sst = (v) => { const s = String(v ?? ""); let i = index.get(s); if (i === undefined) { i = strings.length; strings.push(s); index.set(s, i); } return i; };
  const cell = (r, c, v, s) => `<c r="${colName(c)}${r}" t="s" s="${s}"><v>${sst(v)}</v></c>`;
  const out = [`<row r="1">${COLUMNS.map((name, c) => cell(1, c, name, 1)).join("")}</row>`];
  rows.forEach((row, i) => {
    out.push(`<row r="${i + 2}">${COLUMNS.map((name, c) => cell(i + 2, c, row[name] ?? "", WRAP.has(name) ? 2 : 3)).join("")}</row>`);
  });
  const last = `${colName(COLUMNS.length - 1)}${rows.length + 1}`;
  const sheet = `${HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${COLUMNS.map((name, c) => `<col min="${c + 1}" max="${c + 1}" width="${WIDTH[name]}" customWidth="1"/>`).join("")}</cols>`
    + `<sheetData>${out.join("")}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  const styles = `${HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
    + "<fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>"
    + "<borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"
    + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
    + "<cellXfs count=\"4\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
    + "<xf numFmtId=\"49\" fontId=\"1\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyFont=\"1\" applyNumberFormat=\"1\"/>"
    + "<xf numFmtId=\"49\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyAlignment=\"1\" applyNumberFormat=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf>"
    + "<xf numFmtId=\"49\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyAlignment=\"1\" applyNumberFormat=\"1\"><alignment vertical=\"top\"/></xf></cellXfs>"
    + "<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>";
  const files = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>"
      + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
      + "<Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
      + "<Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/>"
      + "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/></Types>",
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="Translation" sheetId="1" r:id="rId1"/></sheets>`
      + `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Translation!$A$1:$${colName(COLUMNS.length - 1)}$${rows.length + 1}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `${HEAD}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`
      + `<Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": sheet,
    "xl/sharedStrings.xml": `${HEAD}<sst xmlns="${NS}" count="${(rows.length + 1) * COLUMNS.length}" uniqueCount="${strings.length}">`
      + strings.map((s) => `<si><t xml:space="preserve">${escXmlText(s)}</t></si>`).join("") + "</sst>",
    "xl/styles.xml": styles,
  };
  return zipBuffer(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data, "utf8") })));
}

// An .xlsx is a zip from someone else (a teammate, a tool): its central directory is checked before anything is
// inflated. A game's text is megabytes; 200 MB unpacked or 5 000 parts is far past any real sheet.
export const XLSX_MAX_BYTES = 200 * 1024 * 1024, XLSX_MAX_FILES = 5000;

/** The cells of the first sheet of an .xlsx: [[string]] (row by row; a cell skipped in a row is ""). */
export function readSheet(buf) {
  let entries;
  try { entries = readZip(Buffer.from(buf), { maxFiles: XLSX_MAX_FILES, maxBytes: XLSX_MAX_BYTES }); }
  catch (e) {
    if (e.code === "ZIP_LIMIT") throw new Error(e.what === "files" ? `not a sheet LocaForge reads: the .xlsx holds ${e.n} parts` : `the .xlsx unpacks to ${Math.round(e.n / 1048576)} MB — too big for a game's text`);
    throw e;
  }
  const parts = new Map(entries.map((e) => [e.name.replace(/^\//, ""), e.data.toString("utf8")]));
  const wb = parts.get("xl/workbook.xml");
  if (!wb) throw new Error("not an Excel workbook (.xlsx)");
  const first = elements(wb, "sheet")[0];
  const rid = first && (attr(first.attrs, "r:id") || attr(first.attrs, "id"));
  const rel = elements(parts.get("xl/_rels/workbook.xml.rels") || "", "Relationship").find((r) => attr(r.attrs, "Id") === rid);
  const target = rel ? attr(rel.attrs, "Target") : "worksheets/sheet1.xml";
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
  const xml = parts.get(path);
  if (!xml) throw new Error("the workbook's first sheet is missing");
  // shared strings: each <si> = its <t> runs joined (a phonetic <rPh> run is not part of the text)
  const shared = elements(parts.get("xl/sharedStrings.xml") || "", "si")
    .map((si) => elements(si.inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ""), "t").map((t) => unescText(text(t.inner))).join(""));
  const table = [];
  for (const row of elements(xml, "row")) {
    const cells = [];
    for (const c of elements(row.inner, "c")) {
      const ref = attr(c.attrs, "r"), type = attr(c.attrs, "t");
      const v = /<v>([\s\S]*?)<\/v>/.exec(c.inner)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = elements(c.inner, "t").map((t) => unescText(text(t.inner))).join("");
      else if (v != null) value = type === "str" ? unescText(unesc(v)) : unesc(v);
      cells[ref ? colIndex(ref) : cells.length] = value;
    }
    table.push(Array.from(cells, (x) => x ?? ""));
  }
  return table.filter((r) => r.some((x) => x !== ""));
}

/** The .xlsx file → rows ({ group?, key?, source?, translation, state? }). */
export function readXlsx(buf) {
  const table = readSheet(buf);
  if (!table.length) return [];
  const cols = findColumns(table[0]);
  return table.slice(1).map((cells) => fromCells(cells, cols));
}
