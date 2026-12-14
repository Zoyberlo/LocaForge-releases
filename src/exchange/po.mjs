// PO (gettext) for Poedit, Weblate, Crowdin (roadmap B4). An entry per line: msgctxt = "group|key" (unique: the same
// source text in two lines stays two entries), the context from the game and the limit as extracted comments (#.), the
// group as a reference (#:), a machine translation marked fuzzy (= "needs review": clearing the mark in Poedit makes it
// the translator's — read back as "translated", which confirms the line even with its text unchanged: rows.mjs
// previewImport). Read back: msgctxt splits into group | key (\ and | of the group are escaped by a \, the key is the rest).
const q = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
// a string with line breaks: "" then one quoted piece per line (each keeps its \n), as gettext writes it
function field(name, s) {
  const str = String(s ?? "");
  if (!str.includes("\n") || str === "\n") return `${name} ${q(str)}`;
  const parts = str.split(/(?<=\n)/);
  return [`${name} ""`, ...parts.map(q)].join("\n");
}

/** Rows → the PO file. `meta` = { source, target, game }. */
export function writePo(rows, { target = "uk", game = "" } = {}) {
  const out = [`# ${game ? game + " — " : ""}LocaForge`, "msgid \"\"", "msgstr \"\"",
    "\"MIME-Version: 1.0\\n\"", "\"Content-Type: text/plain; charset=UTF-8\\n\"", "\"Content-Transfer-Encoding: 8bit\\n\"",
    `"Language: ${target}\\n"`, "\"X-Generator: LocaForge\\n\"", ""];
  for (const r of rows) {
    if (r.context) for (const line of String(r.context).split(/\r?\n/)) out.push(`#. ${line}`);
    if (r.limit) out.push(`#. max: ${r.limit}`);
    if (r.problems) out.push(`#. problems: ${r.problems}`);
    out.push(`#: ${String(r.group).replace(/\s+/g, "_")}`);
    if (r.state === "machine") out.push("#, fuzzy");
    out.push(field("msgctxt", `${String(r.group).replace(/[\\|]/g, "\\$&")}|${r.key}`), field("msgid", r.source), field("msgstr", r.translation || ""), "");
  }
  return Buffer.from(out.join("\n"), "utf8");
}

const unq = (s) => s.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);

// msgctxt = "group|key" with \ and | of the group escaped by a \ (a group may hold either; the key is the rest). An older
// file has no escapes: a \ not followed by \ or | stays as it is (DEF-144).
function splitCtx(ctx) {
  let group = "";
  for (let i = 0; i < ctx.length; i++) {
    const c = ctx[i];
    if (c === "\\" && (ctx[i + 1] === "\\" || ctx[i + 1] === "|")) { group += ctx[++i]; continue; }
    if (c === "|") return { group, key: ctx.slice(i + 1) };
    group += c;
  }
  return { group: undefined, key: ctx || undefined };
}

/** The PO file → rows ({ group, key, source, translation, state }). */
export function readPo(buf) {
  const src = Buffer.from(buf).toString("utf8").replace(/^\uFEFF/, "");
  const rows = [];
  let e = null, last = null;
  const flush = () => {
    if (e && e.msgid !== undefined && !(e.msgid === "" && e.msgctxt === undefined)) {
      const { group, key } = splitCtx(e.msgctxt ?? "");
      rows.push({ group, key,
        source: e.msgid, translation: e.msgstr ?? "", state: e.fuzzy ? "machine" : e.msgstr ? "translated" : undefined });
    }
    e = null; last = null;
  };
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (line.startsWith("#~")) continue;                                   // obsolete
    if (line.startsWith("#")) { if (e?.msgid !== undefined) flush(); e ||= {}; if (/^#,.*\bfuzzy\b/.test(line)) e.fuzzy = true; continue; }
    // [\s\S], not ".": a string may hold U+2028 / U+2029, which "." doesn't match (DEF-27)
    const m = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[(\d+)\])?)\s+("[\s\S]*")$/.exec(line);
    if (m) {
      const name = m[1].startsWith("msgstr") ? "msgstr" : m[1];
      if (name === "msgctxt" && e?.msgid !== undefined) flush();
      e ||= {};
      if (m[1] === "msgid_plural" || (m[2] && m[2] !== "0")) { last = null; continue; }   // plurals: the first form only
      e[name] = unq(m[3]); last = name;
      continue;
    }
    if (line.startsWith("\"") && last) e[last] += unq(line);             // a continued string
  }
  flush();
  return rows;
}
