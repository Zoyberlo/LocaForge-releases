// AI review (QA pass over EXISTING translations). Judges a source→translation pair and flags concrete
// problems (wrong meaning/word-sense, left untranslated, broken gender, altered placeholders, wrong glossary
// term). Depth scales with model strength (weak→deterministic only, strong→full contextual). The instant
// deterministic checks run regardless of model and are covered by unit tests.
import { HOST, lname } from "./ollama.mjs";
import { glossaryForText } from "./glossary.mjs";
import { readJson } from "./llm.mjs";
import { termPattern, termLong, termRoots, termIn, PLACEHOLDER as QA_PLACEHOLDER } from "../qa/checks.mjs";
import { isKeyName } from "../qa/keynames.mjs";

const REVIEW_TIMEOUT = Number(process.env.LOCAFORGE_REVIEW_TIMEOUT) || 180000;   // a big model on CPU can be slow per line

const normSpace = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

/** Model strength from its name's param count → how deep a review it can be trusted with.
 *  weak (<8B): worse than Google at judging → deterministic checks only, no LLM review.
 *  medium (8–20B): safe checks (untranslated / gender / placeholder / clearly-wrong meaning).
 *  strong (≥20B): full CONTEXTUAL review — word sense (homonyms), context fit, naturalness, glossary terms. */
export function reviewTier(model) {
  // a mixture of experts ("mixtral:8x7b", "8x22b") counts its experts together, as it holds them all (DEF-211)
  const x = /(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*b/i.exec(model || "");
  const m = /(\d+(?:\.\d+)?)\s*b/i.exec(model || "");
  const b = x ? parseInt(x[1], 10) * parseFloat(x[2]) : m ? parseFloat(m[1]) : 0;
  return b >= 20 ? "strong" : b >= 8 ? "medium" : "weak";
}

/** Review one translated line. Returns {ok:true} or {ok:false, issue, fix}. Never throws (errors → ok).
 *  opts.tier controls depth; opts.glossary (strong tier) lets it enforce known term translations. */
export async function ollamaReview(source, target, from, to, model, opts = {}) {
  if (!source || !target || !model) return { ok: true };
  const tier = opts.tier || reviewTier(model);
  const L = lname(to), S = lname(from);
  let prompt;
  if (tier === "strong") {
    const rel = opts.glossary ? glossaryForText(opts.glossary, source) : [];
    const gloss = rel.length ? `Known game terms that MUST be used: ${rel.map((g) => `"${g.term}" → "${g.translation || g.term}"`).join(", ")}.\n` : "";
    prompt =
      `You are a senior ${L} video-game localization reviewer. Judge whether this translation is accurate AND fits the in-game context. Think about what the sentence actually means in a game.\n` +
      `SOURCE (${S}): ${source}\nTARGET (${L}): ${target}\n\n${gloss}` +
      `Flag it if ANY of these holds:\n` +
      `- WRONG WORD SENSE: a word rendered in the wrong meaning. Watch homonyms — pick the sense the sentence implies (e.g. "mine" as an explosive weapon vs a excavation; "foil" as a fencing sword vs kitchen foil).\n` +
      `- Does NOT fit the game context, or is misleading.\n` +
      `- ADDED OR LOST MEANING: the target says something the source doesn't (a fact, a feeling, a cause, an image, more or less force) or drops something it says — not a matter of wording.\n` +
      `- Unnatural / awkward ${L} a native speaker wouldn't write.\n` +
      `- Wrong grammatical gender, missing/changed placeholders or tags, or still-untranslated text.\n` +
      `- A "known term" above is translated differently.\n` +
      `Do NOT nitpick acceptable synonyms. Output ONLY JSON: {"ok":true} if good, else {"ok":false,"issue":"<short reason>","fix":"<corrected, context-appropriate ${L} translation>"}.`;
  } else {
    prompt =
      `Check a ${L} game translation for defects. Be STRICT but do NOT invent problems.\n` +
      `SOURCE (${S}): ${source}\nTARGET (${L}): ${target}\n\n` +
      `A defect is ONLY one of: TARGET still in ${S} or equals SOURCE (untranslated); wrong grammatical gender; a placeholder/tag ({0}, %s, \\n, <b>) missing or altered; or a clearly wrong meaning.\n` +
      `Wording/style preferences are NOT defects. If the TARGET is already fine, say ok.\n` +
      `Output ONLY JSON: {"ok":true} if fine, else {"ok":false,"issue":"<short reason>","fix":"<corrected ${L} translation>"}.`;
  }
  try {
    const r = await fetch(`${HOST}/api/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false, format: "json", options: { temperature: 0 } }),
      signal: AbortSignal.timeout(REVIEW_TIMEOUT),
    });
    if (!r.ok) return { ok: null, error: `HTTP ${r.status}` };      // not read: never "fine" (DEF-151)
    const o = JSON.parse(String((await r.json()).response || "{}"));
    if (o && o.ok === false && o.fix && normSpace(o.fix) !== normSpace(target)) {   // fix == current → not a real defect
      return { ok: false, issue: String(o.issue || "").slice(0, 140), fix: String(o.fix) };   // a fix whole: "Apply" saves it (inventory 30)
    }
    return { ok: true };
  } catch (e) { return { ok: null, error: String(e?.message || e) }; }
}

// a tag starts with a letter, or "/" and one: "5 < 6 and 7 > 3" is no tag (DEF-211)
// the checks' placeholders ("25%EXP" is no %E — inventory 30), plus angle tags and escapes
const PLACEHOLDER = new RegExp(`${QA_PLACEHOLDER.source}|<\\/?[A-Za-z][^<>]*>|\\\\[nrt]`, "g");
/** A key's name left as the game writes it (Shift = Shift): right as it is, nothing for a model to look at. */
const keptKey = (source, target) => normSpace(source) === normSpace(target) && isKeyName(source);
/** Fast, reliable checks that need no model: untranslated line + lost placeholders. Returns {issue, code, p?} or null —
 *  `issue` in English (the agent, the logs), `code` + `p` for the editor to word in the interface's language
 *  (`rev.code.<code>`; inventory 7 #14). */
export function deterministicIssue(source, target, to) {
  const s = String(source || ""), t = String(target || "");
  if (!t.trim() || keptKey(s, t)) return null;
  if (normSpace(s) === normSpace(t) && /[a-zA-Zа-яА-ЯЇїІіЄєҐґ]/.test(s)) return { issue: "untranslated (same as source)", code: "same" };
  const src = s.match(PLACEHOLDER) || [];
  if (src.length) {
    // counted, not a set: a second {0} or a paired <b> lost was not seen (inventory 30)
    const left = new Map();
    for (const tok of t.match(PLACEHOLDER) || []) left.set(tok, (left.get(tok) || 0) + 1);
    const missing = src.filter((tok) => { const n = left.get(tok) || 0; if (n) left.set(tok, n - 1); return !n; });
    if (missing.length) { const x = [...new Set(missing)].slice(0, 3).join(" "); return { issue: "placeholder/tag lost: " + x, code: "lost", p: { x } }; }
  }
  if (/^(uk|ru|be|bg|sr|mk)/.test(String(to || ""))) {                       // Cyrillic target still holding English
    const latin = (t.match(/[A-Za-z]{3,}/g) || []).filter((w) => !/^[A-Z0-9]+$/.test(w));  // ignore ALLCAPS codes
    if (latin.length >= 2 && !/[а-яА-ЯЇїІіЄєҐґ]/.test(t)) return { issue: "still in " + lname("en"), code: "latin" };
  }
  return null;
}

/** Deterministic GLOSSARY-TERM check: a term present in the source whose translation's root is NOT in the
 *  target → the term was translated differently (e.g. "mine" → "шахта" when the glossary says "міна"). */
export function glossaryTermIssue(source, target, glossary) {
  if (!glossary?.length) return null;
  const src = String(source || ""), tlow = String(target || "").toLowerCase();
  if (!tlow.trim()) return null;
  for (const g of glossary) {
    const term = String(g.term || "").trim(), tr = String(g.translation || "").trim();
    if (!termLong(term) || tr.length < 3) continue;
    // the term as a whole word in the source, by the checks' own rule: ASCII `\b` missed 勇者の剣, Éclair, Dr. (DEF-206)
    if (!termPattern(term).test(src)) continue;
    // the translation's 4+ letter words in any form, by the checks' own rule (`termRoots` / `termIn`, 2026-12-12)
    const found = termRoots(tr);
    if (found.near.length && !termIn(found, tlow)) return { issue: `term "${term}" → "${tr}"`, code: "term", p: { term, tr } };
  }
  return null;
}

/** Review {key, source, target} items SEQUENTIALLY (a big model serves one at a time anyway).
 *  Deterministic issues (untranslated / lost placeholder / wrong glossary term) are caught instantly and SKIP
 *  the slow model. Stops early when opts.shouldStop() turns true (graceful — finishes the current line) or the
 *  time budget (opts.budgetMs) is spent. Returns { reviewed, issues, stoppedAt, total, reason, tier }.
 *  opts.onProgress(done,total,{reviewed,issues}) is called after each line for live updates. */
export async function ollamaReviewMany(items, from, to, model, opts = {}) {
  const { onProgress, shouldStop, budgetMs = 0, glossary } = opts;
  const tier = reviewTier(model);
  const reviewed = [], issues = [];
  // Phase 1 — deterministic, INSTANT, over the WHOLE file (untranslated / lost placeholders). No time cost,
  // so these structural defects are always fully covered regardless of the budget.
  const queue = [];
  for (const it of items) {
    if (keptKey(it.source, it.target)) { reviewed.push(it.key); continue; }
    const det = deterministicIssue(it.source, it.target, to) || glossaryTermIssue(it.source, it.target, glossary);
    if (det) { issues.push({ key: it.key, ...det }); reviewed.push(it.key); }
    else if (tier === "weak") { reviewed.push(it.key); }   // weak model: structural checks ARE the whole review
    else queue.push(it);
  }
  onProgress && onProgress(reviewed.length, items.length, { reviewed, issues });
  if (tier === "weak") return { reviewed, issues, stoppedAt: reviewed.length, total: items.length, reason: "done", tier };  // no LLM — it's worse than Google
  // Phase 2 — the slow model on the rest, until the time budget is spent or the user stops.
  const t0 = Date.now(); let i = 0, failedRun = 0, error = "";
  for (; i < queue.length; i++) {
    if (shouldStop && shouldStop()) break;                         // graceful cancel — current line already done
    if (budgetMs && Date.now() - t0 >= budgetMs) break;            // out of time budget
    const it = queue[i];
    const v = await ollamaReview(it.source, it.target, from, to, model, { tier, glossary });
    // a line the model never read (Ollama down, the request failing) is not "reviewed" — its earlier flag stays; three in
    // a row end the run with the reason (as the cloud review does)
    if (v && v.ok === null) { error = v.error || "the model did not answer"; if (++failedRun >= 3) { i++; break; } continue; }
    failedRun = 0;
    if (v && v.ok === false && v.fix) issues.push({ key: it.key, issue: v.issue, fix: v.fix });
    reviewed.push(it.key);
    onProgress && onProgress(reviewed.length, items.length, { reviewed, issues });
  }
  const reason = failedRun >= 3 ? "error" : i >= queue.length ? "done" : ((shouldStop && shouldStop()) ? "cancelled" : "budget");
  return { reviewed, issues, stoppedAt: reviewed.length, total: items.length, reason, tier, ...(reason === "error" ? { error } : {}) };
}

// ---- a cloud model (Gemini, Claude, GPT with the user's key — roadmap B8) ----
const GENDER = { m: "male", f: "female", n: "neuter" };
const REVIEW_LINES = 25, REVIEW_CHARS = 10000;
/** The answer's JSON Schema: only the lines with a problem. */
export const REVIEW_SCHEMA = {
  type: "object",
  properties: { issues: { type: "array", items: { type: "object", properties: { id: { type: "integer" }, issue: { type: "string" }, fix: { type: "string" } }, required: ["id", "issue", "fix"], additionalProperties: false } } },
  required: ["issues"], additionalProperties: false,
};

/** The instructions: what the strong local review checks, for a batch of lines. */
export function cloudReviewInstructions(from, to) {
  const L = lname(to), S = lname(from);
  return `You are a senior ${L} video-game localization reviewer. The input is a JSON array of a game's lines: {"id", "source" (${S}), "target" (its ${L} translation)} and, where the game says so, "speaker" and "speakerGender" (who says it), "listener" and "listenerGender" (to whom), "note" (the developer's note).
Judge whether each translation is accurate AND fits the game. Flag a line only when one of these holds:
- A wrong word sense: a word rendered in the wrong meaning (homonyms — "mine" as an explosive vs an excavation; "foil" as a fencing sword vs kitchen foil).
- It doesn't fit the game's context, or it misleads the player.
- Added or lost meaning: the translation says something the source doesn't (a fact, a feeling, a cause, an image, more or less force) or drops something it says — not a matter of wording.
- Unnatural, awkward ${L} a native speaker wouldn't write.
- A wrong grammatical gender, a placeholder or tag ({0}, %s, <b>, \\n) lost or changed, or text left untranslated.
- A known game term (listed before the lines) translated differently.
Don't flag acceptable synonyms or matters of taste.
Answer with JSON {"issues": [{"id", "issue", "fix"}]} — only the flagged lines: "issue" a short reason in English, "fix" the corrected ${L} translation with every placeholder and tag of the source kept exactly. {"issues": []} when every line is fine.`;
}

/** A batch as the model gets it: the known terms the lines use, then the lines with their context. */
function cloudReviewInput(batch, glossary) {
  const rel = glossary ? glossaryForText(glossary, batch.map((x) => x.source).join("\n")).filter((g) => g.translation) : [];
  const gloss = rel.length ? `Known game terms that must be used: ${rel.slice(0, 40).map((g) => `"${g.term}" → "${g.translation}"`).join(", ")}.\n\n` : "";
  return gloss + JSON.stringify(batch.map((it, id) => {
    const o = { id, source: it.source, target: it.target }, c = it.ctx;
    if (c?.speaker) { o.speaker = c.speaker; if (GENDER[c.speakerGender]) o.speakerGender = GENDER[c.speakerGender]; }
    if (c?.listener) { o.listener = c.listener; if (GENDER[c.listenerGender]) o.listenerGender = GENDER[c.listenerGender]; }
    if (c?.note) o.note = String(c.note).slice(0, 400);
    return o;
  }));
}

/** AI review through a cloud model: the same instant checks first (untranslated / lost placeholder / glossary term),
 *  then the rest 25 lines (≤ 10 000 characters) to a request — `ask(system, user, schema) → the answer's JSON text`
 *  (ai.mjs) —, only the problem lines coming back. A batch the service declines (`smaller`) is split down to one line;
 *  a line declined alone counts as reviewed. Stops between batches when `shouldStop()` turns true or the time budget is
 *  spent; an error (the key, the credit) ends the review with what was done (`reason: "error"`, `error`). Items =
 *  {key, source, target, ctx?}. Returns { reviewed, issues, stoppedAt, total, reason, tier: "cloud", error? }. */
export async function cloudReviewMany(items, from, to, ask, opts = {}) {
  const { onProgress, shouldStop, budgetMs = 0, glossary } = opts;
  const reviewed = [], issues = [], queue = [];
  for (const it of items) {
    if (keptKey(it.source, it.target)) { reviewed.push(it.key); continue; }
    const det = deterministicIssue(it.source, it.target, to) || glossaryTermIssue(it.source, it.target, glossary);
    if (det) { issues.push({ key: it.key, ...det }); reviewed.push(it.key); }
    else queue.push(it);
  }
  onProgress && onProgress(reviewed.length, items.length, { reviewed, issues });
  const batches = [];
  for (const it of queue) {
    const size = String(it.source).length + String(it.target).length, last = batches[batches.length - 1];
    if (last && last.length < REVIEW_LINES && last.chars + size <= REVIEW_CHARS) { last.push(it); last.chars += size; }
    else { const b = [it]; b.chars = size; batches.push(b); }
  }
  const system = cloudReviewInstructions(from, to), t0 = Date.now();
  const run = async (batch) => {
    let found = new Map();
    try {
      const v = readJson(await ask(system, cloudReviewInput(batch, glossary), REVIEW_SCHEMA), "AI review");
      for (const x of Array.isArray(v) ? v : Array.isArray(v?.issues) ? v.issues : []) {
        // an id as readLines takes it: Number(null) / Number("") are 0 — an issue with no id landed on line 0 (inventory 30)
        const id = typeof x?.id === "number" ? x.id : typeof x?.id === "string" && /^\s*\d+\s*$/.test(x.id) ? Number(x.id) : NaN;
        if (Number.isInteger(id) && id >= 0) found.set(id, x);
      }
    } catch (e) {
      if (!e?.smaller) throw e;
      if (batch.length > 1) { const half = Math.ceil(batch.length / 2); await run(batch.slice(0, half)); await run(batch.slice(half)); return; }
      found = new Map();                                   // declined even alone → reviewed, nothing to say
    }
    batch.forEach((it, id) => {
      const v = found.get(id);
      if (v?.fix && normSpace(v.fix) !== normSpace(it.target)) issues.push({ key: it.key, issue: String(v.issue || "").slice(0, 140), fix: String(v.fix) });
      reviewed.push(it.key);
    });
  };
  let reason = "done", error = "";
  for (const batch of batches) {
    if (shouldStop && shouldStop()) { reason = "cancelled"; break; }
    if (budgetMs && Date.now() - t0 >= budgetMs) { reason = "budget"; break; }
    try { await run(batch); } catch (e) { reason = "error"; error = e.message; break; }
    onProgress && onProgress(reviewed.length, items.length, { reviewed, issues });
  }
  return { reviewed, issues, stoppedAt: reviewed.length, total: items.length, reason, tier: "cloud", ...(error ? { error } : {}) };
}
