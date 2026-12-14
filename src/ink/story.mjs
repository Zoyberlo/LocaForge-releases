// The text of an inkcpp story (./inkb.mjs): which of its strings a translator gets, each string's parts, and the story
// written back with a translation. Engine-agnostic — it works on buffers; src/godot/ finds the stories in a .pck.
//
// Which strings: only what an instruction OUTPUTS (STR) — never a tag (TAG): no language of Until Then translates one.
// When the game ships its own translations of the story (the same story, string for string, under locales/<lang>/), a
// string is text exactly when one of them changed it — the game's localizers already decided what is text (Until
// Then: 21 512 distinct strings of 30 586; the commands, ids, image paths and emoticons stay). Without translations,
// a string that has a real word is text (`hasWords`), a command only for its quoted part.
//
// A string's parts — the translator gets the TEXT, the rest comes back as it was:
//   "Louise: How's[.] the slide deck?"            speaker "Louise", text after "Louise: " (every language keeps the name)
//   ":: Did homework for a minute then…"           a thought / narration marker ":: ", then the text
//   "$ say CathyPortillo \"Hey Mark!\""            a command: the text between its quotes (a quote left open: to the end
//                                                  — the game goes on with a variable); the speaker its first Name arg
//   "What do you mean?"                            a choice or a plain line: all of it
// A "Name: " a translation changed is not a speaker: the string is text as a whole.
import crypto from "node:crypto";
import { parseInkb, writeInkb, stringUse } from "./inkb.mjs";
import { hasWords } from "../qa/checks.mjs";

/** A string's key in a project: `ink_` + 12 hex of SHA-1 of the WHOLE string (its speaker and command included), so
 *  "Mark: Okay." and "Louise: Okay." are two lines, and a string the game changes is a new one. */
export const storyKey = (s) => "ink_" + crypto.createHash("sha1").update(String(s), "utf8").digest("hex").slice(0, 12);

/** Is `k` a story line's key (`storyKey`'s exact shape)? A game's own key may start with "ink_" (`ink_pen`): only this shape is a story's (DEF-162). */
export const isStoryKey = (k) => /^ink_[0-9a-f]{12}$/.test(String(k));

const SPEAKER = /^([A-Z][\w.'-]*(?: [A-Z][\w.'-]*)?): ([\s\S]*)$/;

/** A string's parts → { kind: "speaker" | "thought" | "command" | "text", prefix, text, suffix, speaker?, verb? } or null
 *  (nothing a translator could translate: a command without quotes, an empty line after a name). */
export function partsOf(s) {
  if (s.startsWith("$ ")) {
    const q = s.indexOf("\"");
    if (q < 0) return null;
    const close = s.indexOf("\"", q + 1), text = close < 0 ? s.slice(q + 1) : s.slice(q + 1, close);
    if (!hasWords(text)) return null;
    const words = s.slice(2, q).trim().split(/\s+/), verb = words[0];
    const who = words.slice(1).find((w) => /^%?[A-Z][A-Za-z]/.test(w));
    return { kind: "command", verb, prefix: s.slice(0, q + 1), text, suffix: close < 0 ? "" : s.slice(close), ...(who ? { speaker: who.replace(/^%/, "") } : {}) };
  }
  const th = /^(::\s*)([\s\S]*)$/.exec(s);
  if (th) return hasWords(th[2]) ? { kind: "thought", prefix: th[1], text: th[2], suffix: "" } : null;
  const sp = SPEAKER.exec(s);
  if (sp) return hasWords(sp[2]) ? { kind: "speaker", prefix: `${sp[1]}: `, text: sp[2], suffix: "", speaker: sp[1] } : null;
  return hasWords(s) ? { kind: "text", prefix: "", text: s, suffix: "" } : null;
}

const NOTE = { thought: "a thought or narration (\":: \")", command: (v) => `inside the game's command "${v}"` };

/**
 * The lines of a story's strings: `texts` = the candidate strings in the story's order, `translations` = the same
 * strings in the game's own translations (arrays of the same length; others are left out). A string is a line when a
 * translation changed it (or, with none, when it has a real word); its parts (`partsOf`) give the line's text and
 * context; each whole string once. `extra(i)` may add fields to the i-th string's line (a note). → [{ key, source,
 * speaker?, note?, ctx? }]
 */
export function linesOf(texts, translations = [], extra = () => null) {
  const trs = translations.filter((t) => Array.isArray(t) && t.length === texts.length);
  const lines = [], seen = new Set();
  texts.forEach((s, i) => {
    if (trs.length && !trs.some((t) => t[i] !== s)) return;                     // no translation of the game touched it
    let parts = partsOf(s);
    if (!parts) {
      // "JUNKIE: …" has no words after the name — but a translation renamed him ("TOXICO : ..."): the whole is text
      const sp = SPEAKER.exec(s);
      if (!sp || !hasWords(s) || !trs.some((t) => t[i] !== s && !(t[i].startsWith(sp[1]) && /^\s*:/.test(t[i].slice(sp[1].length))))) return;
      parts = { kind: "text", prefix: "", text: s, suffix: "" };
    }
    // the name kept (French writes "JOSH : …") = a speaker; a translated name = text
    const keeps = (t) => t.startsWith(parts.prefix) || (t.startsWith(parts.speaker) && /^\s*:\s/.test(t.slice(parts.speaker.length)));
    if (parts.kind === "speaker" && trs.some((t) => t[i] !== s && !keeps(t[i]))) {
      parts = hasWords(s) ? { kind: "text", prefix: "", text: s, suffix: "" } : null;   // its "name" was translated: text
      if (!parts) return;
    }
    const key = storyKey(s);
    if (seen.has(key)) return;
    seen.add(key);
    const note = parts.kind === "command" ? NOTE.command(parts.verb) : parts.kind === "thought" ? NOTE.thought : null;
    const more = extra(i) || {};
    lines.push({ key, source: parts.text, ...(parts.speaker ? { speaker: parts.speaker } : {}), ...(note ? { note } : {}),
      ...(parts.kind === "command" ? { ctx: `${parts.prefix}…${parts.suffix}` } : {}), ...more });
  });
  return lines;
}

/**
 * One inkcpp story's lines for a project: `base` = the story (Buffer), `translations` = the game's own translations of
 * it (Buffers; those with another number of strings can't be compared and are left out). Only what an instruction
 * outputs (STR) is a candidate. → { lines, strings } — in the story's order, each string once.
 */
export function storyLines(base, translations = []) {
  const pb = parseInkb(base), { out } = stringUse(pb), idx = [...out].sort((x, y) => x - y);
  const trs = [], loose = [];
  for (const t of translations) {
    try {
      const p = parseInkb(t);
      if (p.strings.length === pb.strings.length) trs.push(idx.map((i) => p.strings[i].text));
      else loose.push(new Set(p.strings.map((s) => s.text)));
    } catch { /* not a story this reader knows */ }
  }
  // Translations of ANOTHER revision of the story (another string count) can't be compared by place. They still say
  // what is text: a string they all keep as it is (an id, an expression, a command) is not, one that is missing from
  // one of them was changed (DEF-159). Never drop to "every string with a word" while the game has translations: that
  // offered ids like "MarkBorja" and "wink" for translation. The NUL only marks "changed"; the speaker test still passes.
  if (!trs.length && loose.length) for (const set of loose) trs.push(idx.map((i) => (set.has(pb.strings[i].text) ? pb.strings[i].text : pb.strings[i].text + "\u0000")));
  return { lines: linesOf(idx.map((i) => pb.strings[i].text), trs), strings: pb.strings.length };
}

/**
 * The story with a translation in: `translate(key)` → { source, target } (the line as the project has it) or null.
 * Each string the project has a translated line for gets the translation in the line's place (the speaker's name, the
 * command and its quotes kept); a quote inside a command's translation becomes « » (an inner " would end the game's
 * argument). → { buffer, count } — `count` = the strings changed.
 */
export function writeStory(base, translate) {
  const pb = parseInkb(base), { out } = stringUse(pb);
  let count = 0;
  const texts = pb.strings.map((st, i) => {
    if (!out.has(i)) return st.text;
    const hit = translate(storyKey(st.text));
    if (!hit?.target || !hit.source) return st.text;
    // the line's own place — its parts (`partsOf`), or the whole string — not the first match: "Mark: Mark" and
    // `$ say Nikki "Nikki"` have the text in the name too, which got the translation (DEF-37)
    const parts = partsOf(st.text);
    const at = parts?.text === hit.source ? parts.prefix.length : st.text === hit.source ? 0 : st.text.indexOf(hit.source);
    if (at < 0) return st.text;                                        // not the line this string gave: leave it
    let t = hit.target;
    if (st.text.startsWith("$ ")) { let open = true; t = t.replace(/"/g, () => { const q = open ? "«" : "»"; open = !open; return q; }); }
    if (!t || t.includes("\u0000")) return st.text;
    count++;
    return st.text.slice(0, at) + t + st.text.slice(at + hit.source.length);
  });
  return { buffer: writeInkb(base, texts, pb), count };
}

/** The stories of a package of files: [{ path }] → { bases: Map(base path → entry), mirrors: Map(base path → Map(lang →
 *  entry)) } — a translation lives at <dir>/locales/<lang>/<rest> beside its story at <dir>/<rest> (Until Then:
 *  assets/story/1/1b/1c.inkb ↔ assets/story/locales/de/1/1b/1c.inkb). */
export function storyFiles(entries) {
  const bases = new Map(), mirrors = new Map();
  for (const e of entries) {
    if (!/\.inkb$/i.test(e.path)) continue;
    const m = /^(.*?\/)?locales\/([^/]+)\/(.+)$/.exec(e.path);
    if (!m) { bases.set(e.path, e); continue; }
    const base = (m[1] || "") + m[3];
    if (!mirrors.has(base)) mirrors.set(base, new Map());
    mirrors.get(base).set(m[2], e);
  }
  for (const k of [...mirrors.keys()]) if (!bases.has(k)) mirrors.delete(k);   // a translation without its story
  return { bases, mirrors };
}

/** A story's group in a project: its path without ".inkb" (assets/story/1/1b/1c). */
export const storyGroup = (p) => p.replace(/\.inkb$/i, "");
