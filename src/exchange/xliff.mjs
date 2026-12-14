// XLIFF 1.2 for Crowdin, memoQ, Trados, OmegaT (roadmap B4). One <file> per group (`original` = the group), a
// <trans-unit> per line: id = the line's key (unique in its group), the context from the game as notes, the game's
// length limit as maxwidth (size-unit="char"), the line's state as the target's state; a line not for translation has
// translate="no". Read back: every trans-unit's target (inline markup a tool added is dropped, its text kept) and its
// state — needs-review-* = machine; translated / final / signed-off = checked: a Machine line whose text the file keeps
// becomes the translator's (rows.mjs previewImport; final / signed-off tick no proofreading stage).
import { utf16, escAttr as esc, escXmlText as escText, unescText, attr, elements, text } from "./xml.mjs";

const STATE_OUT = { machine: "needs-review-translation", translated: "translated", proofread: "final" };
const STATE_IN = { "needs-review-translation": "machine", "needs-review-adaptation": "machine", "needs-review-l10n": "machine",
  translated: "translated", final: "proofread", "signed-off": "proofread",
  "needs-adaptation": "machine", "needs-l10n": "machine" };
// "Not translated yet": a tool writes the source as the target of such a unit — imported, it became the translation
// (English in the Ukrainian, not even marked machine; inventory 22). A target that is the source = none; another text
// comes in as machine (to be read).
const UNTRANSLATED = new Set(["new", "needs-translation"]);

/** Rows → the XLIFF file. `meta` = { source, target, game }. */
export function writeXliff(rows, { source = "en", target = "uk", game = "" } = {}) {
  const groups = new Map();
  for (const r of rows) (groups.get(r.group) || groups.set(r.group, []).get(r.group)).push(r);
  const out = ["<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
    "<xliff version=\"1.2\" xmlns=\"urn:oasis:names:tc:xliff:document:1.2\">"];
  for (const [group, list] of groups) {
    out.push(`  <file original="${esc(group)}" source-language="${esc(source)}" target-language="${esc(target)}" datatype="plaintext" product-name="${esc(game)}">`);
    out.push("    <body>");
    for (const r of list) {
      const extra = (r.limit ? ` maxwidth="${esc(r.limit)}" size-unit="char"` : "") + (r.state === "skip" ? " translate=\"no\"" : "");
      out.push(`      <trans-unit id="${esc(r.key)}" resname="${esc(r.key)}"${extra}>`);
      out.push(`        <source xml:space="preserve">${escText(r.source)}</source>`);
      if (r.translation) out.push(`        <target xml:space="preserve" state="${STATE_OUT[r.state] || "translated"}">${escText(r.translation)}</target>`);
      if (r.context) out.push(`        <note from="game">${escText(r.context)}</note>`);
      if (r.problems) out.push(`        <note from="checks" priority="2">${escText(r.problems)}</note>`);
      out.push("      </trans-unit>");
    }
    out.push("    </body>", "  </file>");
  }
  out.push("</xliff>");
  return Buffer.from(out.join("\n") + "\n", "utf8");
}

/** The XLIFF file → rows ({ group, key, source, translation, state }). */
export function readXliff(buf) {
  // a raw CR / CRLF is a line end an XML parser reads as LF; a CR we wrote is &#13; and stays (DEF-146)
  const xml = (utf16(buf) ?? Buffer.from(buf).toString("utf8")).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/<xliff\b/.test(xml)) throw new Error("not an XLIFF file");
  if (/<xliff\b[^>]*version\s*=\s*["']2/.test(xml)) throw new Error("XLIFF 2 is not supported — export XLIFF 1.2");
  const rows = [];
  for (const f of elements(xml, "file")) {
    const group = attr(f.attrs, "original");
    for (const u of elements(f.inner, "trans-unit")) {
      // a tool's suggestions (<alt-trans>: a memory or machine match) are not the unit's translation (DEF-26)
      const inner = u.inner.replace(/<alt-trans\b(?:[^>]*\/>|[\s\S]*?<\/alt-trans>)/g, "");
      const t = elements(inner, "target")[0], st = t ? attr(t.attrs, "state") : null;
      const source = unescText(text(elements(inner, "source")[0]?.inner ?? ""));
      let translation = t ? unescText(text(t.inner)) : "", state = t ? STATE_IN[st] : undefined;
      if (UNTRANSLATED.has(st)) { state = "machine"; if (translation.trim() === source.trim()) translation = ""; }
      rows.push({ group, key: attr(u.attrs, "resname") ?? attr(u.attrs, "id"), source, translation, state });
    }
  }
  return rows;
}
