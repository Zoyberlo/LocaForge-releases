// Minimal gettext .po/.pot parser for Godot translations. Each .po holds one locale: `msgid` = the source
// key/text, `msgstr` = the translation (for a source `en.po`, msgstr is the English text). We collect
// msgid/msgstr pairs, joining multi-line continuation strings and unescaping. The empty header entry
// (msgid "") is skipped. Contexts/plurals are flattened (msgctxt ignored; a plural is its first form, msgstr[0] — the
// msgid_plural and msgstr[1..] are not read).

function unescape(s) {
  return s.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c === '"' ? '"' : c === "\\" ? "\\" : c));
}
// Pull the quoted payload out of a `keyword "..."` or a bare `"..."` continuation line.
const quoted = (line) => { const m = line.match(/"((?:[^"\\]|\\.)*)"/); return m ? unescape(m[1]) : ""; };

export function parsePo(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r?\n/);
  const out = [];
  let cur = null; let field = null;                    // field = 'id' | 'str' | null
  const flush = () => { if (cur && (cur.msgid || cur.msgstr)) out.push(cur); cur = null; field = null; };
  for (let raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) { if (!line) { /* blank separates entries */ } continue; }
    if (line.startsWith("msgid_plural")) { field = "str_ignore"; continue; }
    if (line.startsWith("msgctxt")) { field = "ctxt"; continue; }
    if (line.startsWith("msgid")) { if (cur && cur.msgstr !== undefined) flush(); cur = cur || { msgid: "", msgstr: "" }; cur.msgid = quoted(line); field = "id"; continue; }
    if (/^msgstr\[[1-9]\d*\]/.test(line)) { field = "str_ignore"; continue; }    // a plural's other forms: the first is the line (DEF-28)
    if (line.startsWith("msgstr")) { if (!cur) cur = { msgid: "", msgstr: "" }; cur.msgstr = quoted(line); field = "str"; continue; }
    if (line.startsWith('"')) {                          // continuation of the current field
      if (!cur) continue;
      if (field === "id") cur.msgid += quoted(line);
      else if (field === "str") cur.msgstr += quoted(line);
    }
  }
  flush();
  return out.filter((e) => e.msgid !== "");             // drop the header entry
}
