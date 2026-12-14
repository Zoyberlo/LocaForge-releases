// Just enough XML for the exchange formats (the parts of an .xlsx, XLIFF): escaping that keeps every character, and
// readers for the few flat elements we look at. Not a general parser — the files are ours or a table / CAT tool's export.

// XML 1.0 can't carry most control characters: they travel as Excel's _xHHHH_ (a text that already looks like one is
// protected as _x005F_xHHHH_). And every XML parser turns a raw CR into LF — Echoes' "\r\n" lines came back from
// openpyxl / ElementTree changed —, so a CR is written as the reference &#13;, which parsers keep (Excel's own _x000D_
// is not decoded by openpyxl).
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const hex = (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`;
const guard = (s) => String(s ?? "").replace(/_(x[0-9A-Fa-f]{4}_)/g, "_x005F_$1");
export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** An attribute value: tabs and line breaks as character references (a parser would make them spaces). */
export const escAttr = (s) => esc(s).replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
/** Element text (an .xlsx cell, XLIFF): CR as &#13;, control characters as _xHHHH_. */
export const escXmlText = (s) => esc(guard(s).replace(CTRL, hex)).replace(/\r/g, "&#13;");
export const unescText = (s) => String(s).replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** Entities → characters (the five named ones and numeric references). */
/** A file's text when it starts with a UTF-16 byte order mark, else null (the caller decodes it its own way). */
export function utf16(buf) {
  const b = Buffer.from(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  return null;
}

export function unesc(s) {
  return String(s).replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (m, e) => e === "lt" ? "<" : e === "gt" ? ">"
    : e === "amp" ? "&" : e === "quot" ? "\"" : e === "apos" ? "'" : String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
}

/** An attribute of an element's attribute string, unescaped; null when absent. */
export function attr(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs || "");
  return m ? unesc(m[1] ?? m[2]) : null;
}

/** Every `<name …>…</name>` (or `<name …/>`) in `xml`: [{ attrs, inner }] — for elements that don't nest. */
export function elements(xml, name) {
  const out = [], re = new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${name}>)`, "g");
  for (const m of xml.matchAll(re)) out.push({ attrs: m[1] || "", inner: m[2] ?? "" });
  return out;
}

/** The text of an element's content: CDATA kept, inline markup (XLIFF <g>, <ph>, <x/>) dropped, entities resolved. */
export function text(inner) {
  // an empty inline tag a CAT tool wrote for a placeholder (`<x id="1" equiv-text="{0}"/>`) stands for its equiv-text,
  // kept escaped for the `unesc` below: dropped, the {0} was lost from the source and the translation (inventory 22)
  inner = String(inner).replace(/<(?:x|bx|ex)\b([^>]*?)\/?>/g, (m, a) => {
    const v = /(?:^|\s)equiv-text\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(a);
    return v ? (v[1] ?? v[2]) : "";
  });
  const parts = [];
  let at = 0;
  for (const m of String(inner).matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    parts.push(unesc(inner.slice(at, m.index).replace(/<[^>]+>/g, "")), m[1]);
    at = m.index + m[0].length;
  }
  parts.push(unesc(String(inner).slice(at).replace(/<[^>]+>/g, "")));
  return parts.join("");
}
