// "keyvalue" text files of a described game (roadmap D1): one file per language, a line per string — KEY=value
// (Sword of the Necromancer: Texts/gametexts_eng.txt). Comments and blank lines pass through; the line ending, a BOM and
// the spacing around the separator are kept. Writing changes values only: every other byte of the file stays.

/** Split a text into lines keeping each line's own ending. */
function lines(text) { return text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g).filter((l, i, a) => l !== "" || i < a.length - 1); }

/** The strings of a keyvalue file: [{ key, value, at }] (at = the line number; a repeated key keeps its first value).
 *  `opts`: { separator = "=", comment = ["#"] }. */
export function readKeyValue(text, { separator = "=", comment = ["#"] } = {}) {
  const out = [], seen = new Set(), comments = [].concat(comment || []);
  lines(String(text).replace(/^\uFEFF/, "")).forEach((raw, at) => {
    const line = raw.replace(/\r?\n$|\r$/, "");
    const t = line.trimStart();
    if (!t || comments.some((c) => c && t.startsWith(c))) return;
    const i = line.indexOf(separator);
    if (i <= 0) return;
    const key = line.slice(0, i).trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ key, value: line.slice(i + separator.length).replace(/^ /, (m) => (line[i - 1] === " " ? "" : m)), at });   // "KEY = value": the one space the writer adds, whatever follows (DEF-147)
  });
  return out;
}

/** `template` with the value of every key in `values` (a Map key → text) replaced; keys `values` has that the
 *  template lacks are appended. `newline` = what a line break inside a value becomes (default the two characters \n;
 *  Sword of the Necromancer: "#"). → { text, replaced, appended } */
export function writeKeyValue(template, values, { separator = "=", comment = ["#"], newline } = {}) {
  const bom = String(template).startsWith("\uFEFF") ? "\uFEFF" : "";
  const src = bom ? template.slice(1) : String(template);
  const all = lines(src), comments = [].concat(comment || []);
  const eol = /\r\n/.test(src) ? "\r\n" : "\n";
  const done = new Set();
  let replaced = 0;
  const out = all.map((raw) => {
    const end = /\r\n$|\r$|\n$/.exec(raw)?.[0] || "";
    const line = raw.slice(0, raw.length - end.length);
    const t = line.trimStart();
    if (!t || comments.some((c) => c && t.startsWith(c))) return raw;
    const i = line.indexOf(separator);
    if (i <= 0) return raw;
    const key = line.slice(0, i).trim();
    if (!values.has(key) || done.has(key)) return raw;
    done.add(key);
    // keep "key = " spacing: one space after the separator when the key side had one before it
    const lead = line.slice(0, i + separator.length) + (line[i - 1] === " " && line[i + separator.length] === " " ? " " : "");
    replaced++;
    return lead + oneLine(values.get(key), newline) + end;
  });
  let appended = 0;
  const last = out.length ? out[out.length - 1] : "";
  const tail = [];
  for (const [key, value] of values) if (!done.has(key)) { tail.push(`${key}${separator}${oneLine(value, newline)}`); appended++; }
  let text = out.join("");
  if (tail.length) text += (last && !/[\r\n]$/.test(last) ? eol : "") + tail.join(eol) + eol;
  return { text: bom + text, replaced, appended };
}

/** A value as one line of the file: a line break the translator typed becomes the game's own mark for one (`newline`,
 *  default the two characters \n) — what reading the file back gives. */
export const oneLine = (s, newline = "\\n") => String(s ?? "").replace(/\r\n|\r|\n/g, () => newline || "\\n");
