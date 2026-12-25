// The agent entry (roadmap G): what an outside AI agent is given and what it may give back. An agent asks for a BATCH
// of lines — the game's text with what the game says about each line (who speaks to whom, the scene, the developer's
// note, a length limit), the glossary's terms those lines use and the project's typography —, translates them itself
// and hands back { id, text }. Every line is checked before it is saved, and the rules below are the core's, not the
// agent's: a line of an agent is always "Machine", a line a person wrote or proofread is never changed, a line that lost
// the game's markup is not saved. No HTTP here — routes.mjs calls these three functions.
import crypto from "node:crypto";
import * as store from "../translate/store.mjs";
import { blockOf, effectiveRules, BLOCKS } from "../translate/blocks.mjs";
import { glossaryForText, genderOfName } from "../translate/glossary.mjs";
import { checkLine, checkProject, hasWords, isBracketText, letterRuns, minus, policyFor } from "../qa/checks.mjs";
import { hintOpts } from "../qa/hintdata.mjs";
import { markupRe } from "../translate/mask.mjs";

const SEP = String.fromCharCode(0);
const GENDER = { m: "male", f: "female", n: "neuter" };
const STATES = new Set(["empty", "machine", "stale", "todo", "all"]);
export const MAX_LINES = 200, MAX_CHARS = 60000;

/** A line's id for an agent: 12 hex of SHA-1 over its group, key AND source text. The text is part of it on purpose —
 *  when the game's text changes, the id an agent still holds no longer exists, so a translation of the old text can't be
 *  saved over the new one, and nothing has to be remembered between "give me lines" and "here they are". */
export const lineId = (file, key, source) =>
  crypto.createHash("sha1").update(file + SEP + key + SEP + String(source ?? ""), "utf8").digest("hex").slice(0, 12);

/** An agent's name as an origin: `agent:<name>` (history.mjs), lower case, [a-z0-9._-], at most 32. */
export function agentName(name) {
  const n = String(name || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 32);
  return n || "agent";
}

/** What a line is to an agent: empty · stale (translated, the game's text changed since) · machine (a machine or an
 *  agent made it, nobody edited it) · proofread (a stage is ticked) · human. A line left blank on purpose (`blank`, the
 *  target "") is translated: machine / human / … as a text would be, never "empty". */
const translated = (e) => !!e.target || !!e.blank;
export function stateOf(e) {
  if (!translated(e)) return "empty";
  if (e.stale) return "stale";
  if ((e.proof || []).some(Boolean)) return "proofread";
  return e.mt ? "machine" : "human";
}
/** May an agent write this line without being told to overwrite? An empty line, or one still "Machine" — also when the
 *  game's text changed since (stale): the agent's own line made for the old text is what `lines --state stale` hands out
 *  (DEF-171). A stale line a person wrote or proofread stays protected. */
const writable = (e) => !translated(e) || (!!e.mt && !(e.proof || []).some(Boolean));

/** Is this text long enough for repeats (DEF-249, 2026-12-12)? Three words or more. A word or two — a title's piece, a
 *  zone, a crest, a button ("Seafarer", "Forge", "Pilgrim", "Play") — can need another form or gender in another place
 *  (Silksong: «Мореплавець» on the crest, «Каплиця / Мореплавця» on the chapel card), so the agent gets each such line
 *  on its own and a save fills no other line. The editor's repeats (roadmap B5) are a person's and stay as they were. */
export const repeatable = (text) => letterRuns(text).length >= 3;
/** What a source is to an agent: "words" (hasWords), "short" (letters, but only short words — "No", "OK", "SIT",
 *  "ACT 1": DEF-248, offered and marked `short`) or "technical" (no letters once the markup, numbers and identifiers are
 *  out — "...", "-", "Act1Start": never offered; `apply` with `copyTechnical` saves each as its own copy). */
export function textKind(s) {
  if (hasWords(s)) return "words";
  return letterRuns(s).length ? "short" : "technical";
}

// A key says something only when the developer named it (menu.settings.audio); a text key, a hash or a number does not.
const tellingKey = (k) => /[A-Za-z]{3}/.test(k) && !/^txt_[0-9a-f]{12}$/.test(k) && !/^[0-9a-f-]{16,}$/i.test(k);

function open(appid, locale) {
  const game = store.getGame(appid);
  if (!game || game.sample || !store.getSource(appid)) return null;
  const view = store.buildView(appid, locale);
  if (!view?.files) return null;
  const qa = store.getQa(appid, locale);
  return { game, view, rules: effectiveRules(game.blocks, store.getBlocks(appid)), glossary: store.getGlossary(appid),
    policy: policyFor(qa, locale), ignore: qa.ignore,
    // the person's list of Russianisms (every game) joins the short list; the dictionaries' hints are the person's alone
    ruHints: hintOpts(locale, { hints: false }, store.getRuList(locale)) };
}

/**
 * A batch of lines for an agent. `o` = { block?, group?, state = "empty" (empty · machine · stale · todo = empty + stale ·
 * all), limit = 40, chars = 12 000, after? (the id the last batch ended with — for a state lines don't leave) }.
 * Left out: lines marked "not for translation" and technical lines (no letters: a number, a placeholder, "...", an
 * identifier — `technical` = how many empty ones the filter holds; `apply` with `copyTechnical` copies them). A line of
 * short words only ("No", "OK", "SIT") is given with `short: true` (DEF-248). Among empty lines a text of three words or
 * more said again by the same speaker to the same listener is given once, with `repeats` = how many other empty lines of
 * the GAME (any block, any group) say it: saving it fills them all; `o.repeats === false` gives every line on its own (DEF-249).
 * → { game, source, target, policy, glossary, before, lines, left, total, technical } or null (nothing extracted).
 */
/** A given state / block that isn't one → the refusal's words (the route answers 400), or null. An unknown one was taken as
 *  "empty" / every block: "--block dialog" gave all lines with a normal-looking answer (inventory 31). */
export function badFilter(o = {}) {
  if (o.state != null && o.state !== "" && !STATES.has(o.state)) return `state: one of ${[...STATES].join(", ")}`;
  if (o.block != null && o.block !== "" && !BLOCKS.includes(o.block)) return `block: one of ${BLOCKS.join(", ")}`;
  return null;
}
export function packLines(appid, locale = "uk", o = {}) {
  const p = open(appid, locale);
  if (!p) return null;
  const state = STATES.has(o.state) ? o.state : "empty";
  const block = BLOCKS.includes(o.block) ? o.block : null;
  const limit = Math.max(1, Math.min(Number(o.limit) || 40, MAX_LINES));
  const chars = Math.max(200, Math.min(Number(o.chars) || 12000, MAX_CHARS));
  const want = (e) => { const s = stateOf(e); return state === "all" || s === state || (state === "todo" && (s === "empty" || s === "stale")); };

  const fold = o.repeats !== false;                               // repeats folded into one line (DEF-249: off = each on its own)
  const repeatKey = (e) => e.source + SEP + (e.speaker || "") + SEP + (e.listener || "");
  const kinds = new Map(), kindOf = (s) => kinds.get(s) ?? kinds.set(s, textKind(s)).get(s);
  const empties = new Map();                                       // the game's empty lines per text + speakers: what a save fills
  if (fold) for (const f of p.view.files) for (const e of f.entries) if (!translated(e) && !e.skip && kindOf(e.source) !== "technical" && repeatable(e.source)) empties.set(repeatKey(e), (empties.get(repeatKey(e)) || 0) + 1);
  const all = [], seen = new Set();
  let technical = 0;
  for (const f of p.view.files) {
    if (o.group && f.file !== o.group) continue;
    f.entries.forEach((e, i) => {
      if (e.skip || !want(e)) return;
      const kind = kindOf(e.source);
      if (kind === "technical") { if (!translated(e) && (!block || blockOf(f.file, e, p.rules).block === block)) technical++; return; }
      const b = blockOf(f.file, e, p.rules).block;
      if (block && b !== block) return;
      if (fold && !translated(e) && repeatable(e.source)) {        // a repeat of an empty line already listed
        const k = repeatKey(e);
        if (seen.has(k)) return;
        seen.add(k);
        all.push({ f, e, i, b, repeats: empties.get(k) - 1, short: kind === "short" });
      } else all.push({ f, e, i, b, repeats: 0, short: kind === "short" });
    });
  }
  let from = 0;
  if (o.after) { const at = all.findIndex((r) => lineId(r.f.file, r.e.key, r.e.source) === o.after); if (at >= 0) from = at + 1; }
  const picked = [];
  let size = 0;
  for (const r of all.slice(from)) {
    if (picked.length >= limit || (picked.length && size + r.e.source.length > chars)) break;
    picked.push(r); size += r.e.source.length;
  }
  const lines = picked.map(({ f, e, b, repeats, short }) => {
    const marks = (e.source.match(markupRe(p.policy.markup)) || []).filter((m) => !isBracketText(m, p.policy));   // text in this game: translated, not copied
    const sg = GENDER[genderOfName(p.glossary, e.speaker)], lg = GENDER[genderOfName(p.glossary, e.listener)];
    return { id: lineId(f.file, e.key, e.source), text: e.source, group: f.file, ...(tellingKey(e.key) ? { key: e.key } : {}), block: b,
      state: stateOf(e), ...(e.target ? { current: e.target } : {}), ...(e.blank ? { blank: true } : {}),
      ...(e.speaker ? { speaker: e.speaker, ...(sg ? { speakerGender: sg } : {}) } : {}),
      ...(e.listener ? { listener: e.listener, ...(lg ? { listenerGender: lg } : {}) } : {}),
      ...(e.scene ? { scene: String(e.scene).slice(0, 200) } : {}), ...(e.note ? { note: String(e.note).slice(0, 400) } : {}),
      ...(e.max ? { max: e.max } : {}), ...(marks.length ? { marks } : {}), ...(repeats ? { repeats } : {}),
      ...(short ? { short: true } : {}) };
  });
  // what was said just before the batch, already translated — the voice and the terms to carry on with
  const before = [];
  if (picked.length) {
    const { f, i } = picked[0];
    for (let n = i - 1; n >= 0 && before.length < 3; n--) {
      const e = f.entries[n];
      if (picked[0].e.scene && e.scene !== picked[0].e.scene) break;   // a conversation: only its own lines
      if (e.target && !e.stale) before.unshift({ text: e.source, translation: e.target, ...(e.speaker ? { speaker: e.speaker } : {}) });
    }
  }
  const glossary = glossaryForText(p.glossary, picked.map((r) => r.e.source).join("\n")).slice(0, 60)
    .map((g) => ({ term: g.term, ...(g.translation ? { translation: g.translation } : {}), ...(g.type ? { type: g.type } : {}),
      ...(g.gender && g.gender !== "?" ? { gender: GENDER[g.gender] || g.gender } : {}), ...(g.note ? { note: g.note } : {}) }));
  return { game: { appid: String(appid), name: p.game.name }, source: p.view.source, target: locale, policy: p.policy,
    glossary, before, lines, left: all.length - from - picked.length, total: all.length, ...(technical ? { technical } : {}) };
}

/** A new text's issues without what the person dismissed in the line (DEF-279, `/api/qa` → "Not an error"), as `problems`
 *  leaves it out. `off` = the kinds dismissed, `now` = the issues of the line's text as it is. A dismissed `tags` /
 *  `placeholders` covers only the marks that text already lacks or adds («[Утримання]» for "[Held]"): one more lost mark is
 *  still an error, named alone. `russian` is never left out: an agent's ы э ъ ё stay refused. */
function unsettled(issues, off, now) {
  if (!off?.length) return issues;
  return issues.flatMap((x) => {
    if (x.kind === "russian" || !off.includes(x.kind)) return [x];
    if (x.sev !== "error") return [];
    const was = now.find((y) => y.kind === x.kind), missing = minus(x.missing, was?.missing || []), extra = minus(x.extra, was?.extra || []);
    return missing.length || extra.length ? [{ ...x, missing, extra }] : [];
  });
}

/**
 * An agent's translations. `b` = { agent?, items: [{ id, text, question?, variants? } | { id, blank: true, question?, variants? }], overwrite? }.
 * `variants` (roadmap B12) = up to 3 other texts for the person to choose from, shown under the line with its question.
 * Saved: only what passes —
 * the id is a line of the current text; the line isn't "not for translation"; it is empty or still "Machine" (a person's
 * or a proofread line only with `overwrite`, and then the project is copied first); no placeholder or tag of the game is
 * lost or added, but for the ones the person dismissed in this line (`unsettled`); no letter Ukrainian doesn't have in a Ukrainian line. Saved lines are "Machine", their origin
 * `agent:<name>`; the same text of the same speaker fills its empty repeats; `question` becomes a question on the line.
 * `repeats: false` = save only the lines given (DEF-249); else a line of three words or more fills its empty repeats.
 * `copyTechnical: true` (+ `group`?) = every EMPTY technical line (`textKind`: no letters — "...", "-", "{0}",
 * Act1Start) of the game, or of that group, is saved as its own copy, Machine, `copied` = how many (DEF-248: the editor's
 * auto-translate does the same with its "technical rows as they are"; `items` may then be empty).
 * `blank: true` = the line is left blank ON PURPOSE (a piece with no Ukrainian equivalent — an article "The" alone): no
 * text with it (`blank-and-text`), and never for a source with the game's markup (`markup`, every mark `lost`).
 * → { saved, repeats, overwritten, questions, rejected: [{ id, reason, … }], warnings: [{ id, text, issues: [{ kind, … }] }],
 * copied? } or null (nothing extracted).
 */
export function applyLines(appid, locale = "uk", b = {}) {
  const p = open(appid, locale);
  if (!p) return null;
  const agent = agentName(b.agent);
  const byId = new Map();
  for (const f of p.view.files) for (const e of f.entries) byId.set(lineId(f.file, e.key, e.source), { file: f.file, e });
  const save = [], rejected = [], warnings = [], questions = [], dropped = [], taken = new Set();
  let overwritten = 0;
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const id = String(it?.id ?? ""), text = typeof it?.text === "string" ? it.text : "", blank = it?.blank === true;
    const no = (reason, more) => rejected.push({ id, reason, ...more });
    const hit = byId.get(id);
    if (!hit) { no("stale"); continue; }                           // not a line of the text as it is now
    if (taken.has(id)) { no("twice"); continue; }
    if (blank && text.trim()) { no("blank-and-text"); continue; }   // blank on purpose OR a translation: which one?
    if (!blank && !text.trim()) { no("empty"); continue; }
    const { file, e } = hit;
    // an optional piece (a title card's half the English leaves empty, store.mjs → optionalLine) is filled on purpose:
    // to split a long name — never left "blank", it is empty already
    if (e.skip && !e.optional) { no("skipped"); continue; }
    if (e.optional && blank) { no("empty"); continue; }
    if (!writable(e) && b.overwrite !== true) { no("protected", { state: stateOf(e) }); continue; }
    // a blank line answers only for the markup: a source with a placeholder or tag can't be left blank (an error, so refused)
    // what the person dismissed in the line counts for a new text of the SAME source: not for a blank, not for a stale line
    const check = { lang: locale, max: e.max, policy: p.policy, glossary: p.glossary, ruHints: p.ruHints };
    const off = !blank && !e.stale && e.target ? p.ignore?.[`${file}|${e.key}`] : null;
    const now = off?.length ? checkLine(e.source, e.target, check) : [];
    const issues = unsettled(checkLine(e.source, blank ? "" : text, { ...check, blank }), off, now);
    const broken = issues.filter((x) => x.sev === "error");
    if (broken.length) { no("markup", { lost: broken.flatMap((x) => x.missing || []), added: broken.flatMap((x) => x.extra || []) }); continue; }
    // ы э ъ ё in a Ukrainian line: the checks' `russian` kind (a warning in the editor) — for an agent, a refusal
    if (issues.some((x) => x.kind === "russian")) { no("russian-letters"); continue; }
    taken.add(id);
    if (!writable(e)) overwritten++;
    save.push(blank ? { file, key: e.key, value: "", blank: true, mt: true } : { file, key: e.key, value: text, mt: true });
    if (issues.length) warnings.push({ id, text, issues: issues.map(({ sev: _sev, ...x }) => x) });
    const q = typeof it.question === "string" ? it.question.trim() : "";
    // variants to choose from (roadmap B12): each one checked as the line is — the markup, ы э ъ ё —, up to 3, with a
    // question that says what they differ in; a refused one is named in `variantsDropped` and the line itself still saved
    const variants = [];
    for (const v of Array.isArray(it.variants) ? it.variants : []) {
      if (typeof v !== "string" || !v.trim() || v === text || variants.includes(v)) continue;
      const drop = (reason, more) => dropped.push({ id, variant: v, reason, ...more });   // the line is saved; this variant not
      if (!q) { drop("needs-question"); continue; }
      if (variants.length >= 3) { drop("too-many"); continue; }
      const vi = unsettled(checkLine(e.source, v, check), off, now);
      const vb = vi.filter((x) => x.sev === "error");
      if (vb.length) { drop("markup", { lost: vb.flatMap((x) => x.missing || []), added: vb.flatMap((x) => x.extra || []) }); continue; }
      if (vi.some((x) => x.kind === "russian")) { drop("russian-letters"); continue; }
      variants.push(v);
    }
    if (q) questions.push({ file, key: e.key, text: q, variants });
  }
  let copied = 0;
  if (b.copyTechnical === true) for (const f of p.view.files) {    // the technical lines as they are (DEF-248)
    if (b.group && f.file !== b.group) continue;
    for (const e of f.entries) {
      if (translated(e) || e.skip || textKind(e.source) !== "technical" || taken.has(lineId(f.file, e.key, e.source))) continue;
      save.push({ file: f.file, key: e.key, value: e.source, mt: true }); copied++;
    }
  }
  if (overwritten) store.snapshot(appid, "agent");                 // a person's work is about to change: a copy first
  const r = save.length ? store.setEntries(appid, locale, save, { origin: `agent:${agent}`, repeats: b.repeats === false ? false : repeatable })
    : { saved: 0, repeats: 0 };
  for (const q of questions) store.commentLine(appid, locale, q.file, q.key, { add: { text: q.text, kind: "question", author: agent, ...(q.variants.length ? { variants: q.variants } : {}) } });
  return { saved: r?.saved || 0, repeats: r?.repeats || 0, overwritten, questions: questions.length, rejected, warnings, ...(dropped.length ? { variantsDropped: dropped } : {}),
    ...(b.copyTechnical === true ? { copied } : {}) };
}

/**
 * What the checks find in the translation, as lines an agent can fix. `o` = { kind?, limit = 50 } → { errorLines,
 * warnLines, counts: { kind → lines }, lines: [{ id, group, text, current, state, kinds, max? }], more } or null.
 */
export function listProblems(appid, locale = "uk", o = {}) {
  const p = open(appid, locale);
  if (!p) return null;
  const r = checkProject(p.view.files, { lang: locale, policy: p.policy, glossary: p.glossary, ignore: p.ignore, ruHints: p.ruHints });
  const at = new Map();
  for (const f of p.view.files) for (const e of f.entries) at.set(f.file + SEP + e.key, { file: f.file, e });
  const limit = Math.max(1, Math.min(Number(o.limit) || 50, MAX_LINES));
  const lines = [];
  let matching = 0;
  for (const [key, found] of r.issues) {
    const kinds = found.map((x) => x.kind);
    if (o.kind && !kinds.includes(o.kind)) continue;
    matching++;
    const hit = at.get(key);
    if (!hit || lines.length >= limit) continue;
    const { file, e } = hit;
    lines.push({ id: lineId(file, e.key, e.source), group: file, text: e.source, current: e.target, ...(e.blank ? { blank: true } : {}), state: stateOf(e), kinds, ...(e.max ? { max: e.max } : {}) });
  }
  return { errorLines: r.errorLines, warnLines: r.warnLines, counts: r.counts, lines, more: Math.max(0, matching - lines.length) };
}

/** The player package's machine-translation label an agent may ask for: never better than the lines are. Any line
 *  still "Machine" → "unedited"; none → what the translator chose in the app before (`remembered`), "edited" when
 *  nothing was chosen — an agent can't call a translation human. */
export function machineLabel(progress, remembered) {
  if ((progress?.machine || 0) > 0) return "unedited";
  return ["edited", "unedited"].includes(remembered) ? remembered : "edited";
}
