// Team Cherry's own localization (Hollow Knight: Silksong — TeamCherry.Localization.dll): every line of the game lives in
// Resources TextAssets named "<LANG>_<sheet>" (resources.assets): the base64 of AES-256-ECB (PKCS#7) over an XML sheet
// `<entries><entry name="KEY">text</entry>…</entries>`, the text XML-escaped (`&lt;page&gt;`, `&#8217;`). The key is
// the one Hollow Knight's text has, fixed in the game's code. tools/extract_unity.py finds the sheets and hands the
// chosen language's over as they are (Python has no AES of its own — the ink handover, src/server/extract.mjs); this
// module decrypts and reads them. Measured 2026-12-11 on Silksong (Unity 6000.0.61f1, Mono): 37 sheets a language, the
// English 7 079 lines.
import { createCipheriv, createDecipheriv } from "node:crypto";

export const TC_KEY = Buffer.from("UKu52ePUBwetZ9wNX88o54dnfKRu0T1l", "utf8");

/** A sheet's TextAsset text (base64) → its XML, or null: not base64 of whole AES blocks, the key doesn't open it, or what
 *  it opens to is not a sheet (`<entries` near its start). */
export function decryptSheet(data) {
  try {
    const b = Buffer.from(String(data ?? "").replace(/\s+/g, ""), "base64");
    if (!b.length || b.length % 16) return null;
    const d = createDecipheriv("aes-256-ecb", TC_KEY, null);
    const xml = Buffer.concat([d.update(b), d.final()]).toString("utf8").replace(/^\uFEFF/, "");
    return /^\s*(?:<\?xml[^>]*>\s*)?<entries[\s>]/.test(xml) ? xml : null;
  } catch {
    return null;
  }
}

/** XML → the base64 the game reads (the reverse of decryptSheet). */
export function encryptSheet(xml) {
  const c = createCipheriv("aes-256-ecb", TC_KEY, null);
  return Buffer.concat([c.update(String(xml), "utf8"), c.final()]).toString("base64");
}

const NAMED = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };

/** XML's escapes → the text: the five named ones and numeric ones (`&#8217;` → ’, `&#x2019;`); an unknown or invalid
 *  one stays as written. */
export function unescapeXml(s) {
  return String(s).replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (m, e) => {
    if (e[0] !== "#") return Object.hasOwn(NAMED, e) ? NAMED[e] : m;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
  });
}

// The name's value can't hold its own quote, so a self-closing `<entry name="X"/>` never runs on into the next entry.
const ENTRY = /<entry\s+name\s*=\s*(?:"([^"]*)"|'([^']*)')\s*>([\s\S]*?)<\/entry\s*>/g;

/** A sheet's XML → [{ key, text }] in its order, both unescaped: the game's markup comes out as written in its tools
 *  (`<page>`, `<hpage>` — a page Hornet says —, `<br>`). An empty entry (`<entry name="X"/>`) is no line. */
export function parseSheet(xml) {
  const out = [];
  for (const m of String(xml ?? "").matchAll(ENTRY)) out.push({ key: unescapeXml(m[1] ?? m[2]), text: unescapeXml(m[3]) });
  return out;
}

/** A title card's piece the English leaves empty — `Titles` `<KEY>_SUPER` (the small line above) / `_SUB` (below): kept as
 *  an OPTIONAL line (empty source, `optional: true` — not for translation until filled), because the official translations
 *  fill such pieces to split a long name over two lines (DE «Verlorene» above «Lace», FR «Lace» over «Déchue»; IT 65,
 *  FR 59, ES 57, PT 52 of Silksong's 303). The plugin's `TcSheets.Merge` puts a line into an empty entry like any other. */
export const optionalPiece = (sheet, key, text) => sheet === "Titles" && /_(SUPER|SUB)$/.test(key) && !String(text ?? "").trim();

/** The extractor's `teamcherry` handover `{ lang, sheets: [{ sheet, data }] }` → the project's groups: one a sheet
 *  (`system: "tc"`), its entries by name in the sheet's own order (a hashed one — the view shows it in key order,
 *  `../translate/order.mjs`, DEF-266); a key twice in a sheet keeps its last text (`dup` counts them); a blank line is
 *  left out — but a title card's empty piece, kept as an optional line (`optionalPiece`; `optional` counts them).
 *  `bad` = sheets that didn't open. */
export function teamCherryFiles(tc) {
  const files = [];
  let bad = 0, dup = 0, optional = 0;
  for (const s of Array.isArray(tc?.sheets) ? tc.sheets : []) {
    const xml = decryptSheet(s?.data);
    if (xml == null || typeof s?.sheet !== "string" || !s.sheet) { bad++; continue; }
    const byKey = new Map();
    for (const { key, text } of parseSheet(xml)) {
      if (byKey.has(key)) dup++;
      byKey.set(key, text);
    }
    const entries = [];
    for (const [key, text] of byKey) {
      if (!key) continue;
      if (text.trim()) entries.push({ key, source: text, target: "" });
      else if (optionalPiece(s.sheet, key, text)) { entries.push({ key, source: "", target: "", optional: true }); optional++; }
    }
    if (entries.some((e) => !e.optional)) files.push({ file: s.sheet, system: "tc", entries });
  }
  return { files, bad, dup, optional };
}
