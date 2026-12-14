// DeepL as a translation engine (roadmap B8), with the user's own key: DeepL API Free gives 500 000 characters a month
// (a key ending in ":fx" goes to api-free.deepl.com), Pro keys go to api.deepl.com. Lines go 50 to a request with
// tag_handling "xml": the game's markup travels as <x id="0"/> tags DeepL keeps in place, the rest of the line
// XML-escaped.
// The line's context from the game (who says it to whom, with genders; the scene; the developer's note) goes as DeepL's
// `context` — a few plain sentences, never translated and never billed. DeepL takes ONE context per request, so the
// lines that share a context go together. The glossary's terms that have a translation become a DeepL glossary for the
// language pair (`glossary_id`), made once and found again by its name; when DeepL won't make one (the pair, the plan)
// the lines are translated without it.
import { createHash } from "node:crypto";
import { maskMarkup, unmaskMarkup } from "./mask.mjs";

export const isFreeKey = (key) => /:fx$/.test(String(key || "").trim());
const base = (key) => (isFreeKey(key) ? "https://api-free.deepl.com" : "https://api.deepl.com");
const BATCH_LINES = 50, BATCH_CHARS = 60000, TIMEOUT = Number(process.env.LOCAFORGE_DEEPL_TIMEOUT) || 60000;
const KEEP_GLOSSARIES = 5;               // LocaForge's glossaries kept per language pair (a few games at once)
const GENDER = { m: "male", f: "female", n: "not a person" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Our language codes → DeepL's: a target needs the variant DeepL has (EN-US, PT-BR, ZH-HANS); a source is the bare
 *  language. */
export function deeplCode(code, { target = false } = {}) {
  const c = String(code || "").trim();
  const low = c.toLowerCase();
  if (!target) return low.split(/[-_]/)[0].toUpperCase();
  const map = { en: "EN-US", pt: "PT-PT", "pt-br": "PT-BR", "pt-pt": "PT-PT", "zh-hans": "ZH-HANS", "zh-hant": "ZH-HANT", zh: "ZH-HANS", "en-gb": "EN-GB", "en-us": "EN-US", "es-419": "ES-419" };
  return map[low] || low.split(/[-_]/)[0].toUpperCase();
}

const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// the five named entities and any numeric one (DeepL may answer an apostrophe as &#39; or &#x27;); &amp; last, so
// "&amp;lt;" stays "&lt;"
const unescapeXml = (s) => s.replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (m, h, d) => { const c = h ? parseInt(h, 16) : +d; return c > 0 && c <= 0x10FFFF ? String.fromCodePoint(c) : m; })
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
/** A line as DeepL gets it: the markup as <x id="n"/>, the rest escaped. → { xml, marks } */
export function toXml(text) {
  const { text: masked, marks } = maskMarkup(text);           // {n} marks: every {…} of the line is markup, so these are ours
  return { xml: escapeXml(masked).replace(/\{(\d+)\}/g, "<x id=\"$1\"/>"), marks };
}
/** DeepL's answer back to a line. */
export function fromXml(xml, marks) {
  const t = unescapeXml(String(xml).replace(/<x id="(\d+)"\s*\/>|<x id="(\d+)"\s*><\/x>/g, (m, a, b) => `{${a ?? b}}`));
  return unmaskMarkup(t, marks).text;
}

/** The line's context from the game as DeepL's `context`: plain sentences about who says it to whom, the scene, the
 *  developer's note. "" = none (most interface lines). */
export function deeplContext(ctx) {
  if (!ctx) return "";
  const who = (name, g) => `${name}${GENDER[g] ? ` (${GENDER[g]})` : ""}`;
  const s = [];
  if (ctx.speaker) s.push(`${who(ctx.speaker, ctx.speakerGender)} says this${ctx.listener ? ` to ${who(ctx.listener, ctx.listenerGender)}` : ""}.`);
  else if (ctx.listener) s.push(`This is said to ${who(ctx.listener, ctx.listenerGender)}.`);
  if (ctx.scene) s.push(`Scene: ${String(ctx.scene).slice(0, 200)}.`);
  if (ctx.note) s.push(`Note: ${String(ctx.note).slice(0, 400)}`);
  return s.length ? `A line from a video game. ${s.join(" ")}` : "";
}

async function apiError(res) {
  let msg = "";
  try { msg = (await res.json())?.message || ""; } catch { /* not JSON */ }
  const e = new Error(
    res.status === 403 ? "DeepL: the API key is not valid"
      : res.status === 456 ? "DeepL: this month's character allowance is used up"
        : res.status === 429 ? "DeepL: too many requests — try again in a minute"
          : `DeepL: ${msg || "HTTP " + res.status}`);
  e.status = res.status;
  return e;
}

/** This month's use: { count, limit } (characters). */
export async function deeplUsage(key) {
  const res = await fetch(`${base(key)}/v2/usage`, { headers: { Authorization: `DeepL-Auth-Key ${key}` }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw await apiError(res);
  const d = await res.json();
  return { count: Number(d.character_count) || 0, limit: Number(d.character_limit) || 0 };
}

/** A glossary request (v3 — DeepL's current glossary API). → the answer's JSON, or {} */
async function glossaryApi(key, method, p, body) {
  const res = await fetch(`${base(key)}${p}`, { method, signal: AbortSignal.timeout(30000),
    headers: { Authorization: `DeepL-Auth-Key ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!res.ok) throw await apiError(res);
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

const glossaryLang = (code) => String(code || "").toLowerCase().split(/[-_]/)[0];
const glossaryCell = (s) => { const v = String(s ?? "").replace(/[\t\r\n]+/g, " ").trim(); return Buffer.byteLength(v) <= 1024 ? v : ""; };
const glossaries = new Map();            // name → glossary_id | null (this session)
const refused = new Set();               // glossary ids /v2/translate refused (not ready, deleted elsewhere) → not used again

/** The glossary's terms that have a translation as a DeepL glossary for the pair → its id, or null (no such terms; DeepL
 *  won't make one). Named "LocaForge <src>-<tgt> <hash of the terms>": the same terms find the same glossary again, a
 *  changed glossary makes a new one, and the pair's older LocaForge glossaries beyond the newest 5 are deleted. */
export async function deeplGlossary(key, from, to, glossary) {
  const src = glossaryLang(from), tgt = glossaryLang(to), seen = new Set(), rows = [];
  for (const g of glossary || []) {
    const term = glossaryCell(g?.term), tr = glossaryCell(g?.translation);
    if (!term || !tr || seen.has(term.toLowerCase())) continue;           // DeepL refuses a term given twice
    seen.add(term.toLowerCase());
    rows.push(`${term}\t${tr}`);
  }
  if (!rows.length || src === tgt) return null;
  const name = `LocaForge ${src}-${tgt} ${createHash("sha1").update(rows.join("\n")).digest("hex").slice(0, 12)}`;
  if (glossaries.has(name)) { const id = glossaries.get(name); return id && !refused.has(id) ? id : null; }
  let id;
  try {
    const all = (await glossaryApi(key, "GET", "/v3/glossaries")).glossaries || [];
    id = all.find((x) => x.name === name)?.glossary_id || null;
    if (!id) {
      id = (await glossaryApi(key, "POST", "/v3/glossaries", { name, dictionaries: [{ source_lang: src, target_lang: tgt, entries: rows.join("\n"), entries_format: "tsv" }] })).glossary_id || null;
      const ours = all.filter((x) => String(x.name).startsWith(`LocaForge ${src}-${tgt} `))
        .sort((a, b) => String(b.creation_time).localeCompare(String(a.creation_time)));
      for (const old of ours.slice(KEEP_GLOSSARIES - 1)) await glossaryApi(key, "DELETE", `/v3/glossaries/${encodeURIComponent(old.glossary_id)}`).catch(() => {});
    }
  } catch { id = null; }                 // the pair, the plan, the network: translate without it
  glossaries.set(name, id);
  return id;
}

async function translateBatch(xmls, from, to, key, { context = "", glossaryId = null } = {}) {
  const body = JSON.stringify({ text: xmls, source_lang: deeplCode(from), target_lang: deeplCode(to, { target: true }), tag_handling: "xml", preserve_formatting: true,
    ...(context ? { context } : {}), ...(glossaryId ? { glossary_id: glossaryId } : {}) });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base(key)}/v2/translate`, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT),
      headers: { Authorization: `DeepL-Auth-Key ${key}`, "Content-Type": "application/json" } });
    if (res.ok) {
      const d = await res.json();
      const out = (d.translations || []).map((t) => t?.text);
      if (out.length !== xmls.length) throw new Error(`DeepL: ${out.length} of ${xmls.length} lines came back`);
      return out;
    }
    const e = await apiError(res);
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(1500 * 2 ** attempt); continue; }
    throw e;
  }
}

/** Many lines → their translations (an empty line comes back as itself). Throws when DeepL refuses (the key, the
 *  allowance): the caller shows why. `glossary` = the game's glossary (its terms with a translation are used);
 *  `contexts[i]` = line i's context from the game. */
export async function deeplTranslateMany(texts, from, to, { key, glossary = null, contexts = null } = {}) {
  if (!key) throw new Error("DeepL: no API key");
  const out = texts.map((t) => (String(t ?? "").trim() ? null : (t ?? "")));
  const items = texts.map((t, i) => ({ i, ...toXml(String(t ?? "")), context: deeplContext(contexts?.[i]) })).filter((x) => out[x.i] === null);
  if (!items.length) return out;
  let glossaryId = await deeplGlossary(key, from, to, glossary);
  const groups = new Map();              // one context a request: the lines that share it go together
  for (const it of items) { const g = groups.get(it.context); if (g) g.push(it); else groups.set(it.context, [it]); }
  // one context a request, so a chunk of dialogue lines is many requests: a refusal part-way (456 — the month used up)
  // carries what came before it (`e.partial`, as `llm.mjs translateInBatches` does) — the route answers those lines
  try { for (const [context, group] of groups) {
    for (let k = 0; k < group.length;) {
      const batch = [];
      let chars = 0;
      while (k < group.length && batch.length < BATCH_LINES && (chars + group[k].xml.length <= BATCH_CHARS || !batch.length)) { chars += group[k].xml.length; batch.push(group[k++]); }
      let got;
      try { got = await translateBatch(batch.map((x) => x.xml), from, to, key, { context, glossaryId }); }
      catch (e) {
        if (!glossaryId || ![400, 404].includes(e.status)) throw e;
        // the lines again without it; the glossary is dropped for the session only when the error names it (a 404, "glossary
        // not found") — any 400 dropped it for good (inventory 30)
        if (e.status === 404 || /glossar/i.test(String(e?.message || ""))) { refused.add(glossaryId); glossaryId = null; }
        got = await translateBatch(batch.map((x) => x.xml), from, to, key, { context });
      }
      batch.forEach((x, j) => { out[x.i] = typeof got[j] === "string" ? fromXml(got[j], x.marks) : null; });
    }
  } } catch (e) { if (e && typeof e === "object") e.partial = out; throw e; }
  return out;
}

export async function deeplTranslate(text, from, to, { context = null, ...opts } = {}) {
  if (!text || !String(text).trim()) return text || "";
  const [t] = await deeplTranslateMany([text], from, to, { ...opts, contexts: [context] });
  if (t == null) throw new Error("DeepL: the line didn't come back");
  return t;
}
