// The exchange formats (roadmap B4): id → { ext, mime, write(rows, meta) → Buffer, read(Buffer) → rows }, and the format
// of an uploaded file by its name (else its first bytes).
import { writeCsv, readCsv } from "./csv.mjs";
import { writeXlsx, readXlsx } from "./xlsx.mjs";
import { writeXliff, readXliff } from "./xliff.mjs";
import { writePo, readPo } from "./po.mjs";

export const FORMATS = {
  csv: { ext: "csv", mime: "text/csv; charset=utf-8", write: writeCsv, read: readCsv },
  xlsx: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", write: writeXlsx, read: readXlsx },
  xliff: { ext: "xlf", mime: "application/xliff+xml; charset=utf-8", write: writeXliff, read: readXliff },
  po: { ext: "po", mime: "text/x-gettext-translation; charset=utf-8", write: writePo, read: readPo },
};

/** The format of a file: by its extension, else by its content. */
export function formatOf(name, buf) {
  const ext = String(name || "").toLowerCase().split(".").pop();
  if (ext === "csv" || ext === "tsv" || ext === "txt") return "csv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "xlf" || ext === "xliff" || ext === "xml") return "xliff";
  if (ext === "po" || ext === "pot") return "po";
  const head = Buffer.from(buf).subarray(0, 512).toString("utf8");
  if (head.startsWith("PK")) return "xlsx";
  if (/<xliff\b/.test(head)) return "xliff";
  if (/^\s*(#|msgid|msgctxt)/m.test(head)) return "po";
  return "csv";
}
