// ink's own compiled format (the JSON inklecate writes, read by ink's C# runtime — a Unity game keeps it in a TextAsset):
// the text of a story. The Long Reach ships 6 stories × 4 languages (eng, de, es, fr) in resources.assets; the Unity
// extractor hands their JSON over (tools/extract_unity.py `ink`) and this turns them into a project's groups. Only
// read: a Unity game is translated by XUnity over what it shows (decisions → "Install is runtime-only"), so the story
// itself is never written.
//
// Text = the strings that start with "^" (ink's text output), in the story's order. A story and its translations have
// the same SKELETON (the JSON with every "^…" string blanked) — that is how a translation is found, whatever the
// TextAssets are named. The English one is the source (its name, else the one that reads most like English); the
// others decide what is text, as for an inkcpp story (./story.mjs linesOf). A "^" string the game completes at run
// time (followed by a variable or more text before the line ends) gets a note: XUnity sees the finished sentence.
import crypto from "node:crypto";
import { linesOf } from "./story.mjs";

const isText = (x) => typeof x === "string" && x.startsWith("^");
// not glue ("<>"): the text goes on with what follows at run time — half a sentence, to be noted (inventory 27)
const CONTROL_END = new Set(["\n", "done", "end"]);

/** A story's text strings in order: [{ text, fragment }] and its skeleton (a hash of the JSON with the text blanked). */
export function inkJsonStrings(json) {
  const story = typeof json === "string" ? JSON.parse(json) : json;
  if (!story || typeof story !== "object" || !("inkVersion" in story) || !("root" in story)) throw new Error("not a compiled ink story");
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) {
      let inTag = false;                                           // v21 writes a tag as "#", "^text", "/#": its text is no line
      x.forEach((v, k) => {
        if (v === "#") inTag = true;
        else if (v === "/#") inTag = false;
        else if (inTag && isText(v)) { /* a tag's text */ }
        else if (isText(v)) {
          const next = x[k + 1];
          // complete when the line ends right after it (a newline, the end of the container, a divert / done / end, the end
          // of a choice's text "/str", the start of a tag "#")
          const complete = next === undefined || (typeof next === "string" && (CONTROL_END.has(next) || next === "/str" || next === "#")) || (next && typeof next === "object" && !Array.isArray(next) && ("->" in next || "#" in next));
          out.push({ text: v.slice(1), fragment: !complete });
        } else walk(v);
      });
    } else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v);
  };
  walk(story.root);
  const blank = JSON.stringify(story.root, (k, v) => (isText(v) ? "^" : v));
  // the story's first knot names it (The Long Reach names every TextAsset by its language: eng, de…)
  const tail = Array.isArray(story.root) ? story.root[story.root.length - 1] : null;
  const knot = tail && typeof tail === "object" && !Array.isArray(tail) ? Object.keys(tail).find((k) => !k.startsWith("#") && k !== "global decl") : null;
  return { strings: out, skeleton: crypto.createHash("sha1").update(blank).digest("hex").slice(0, 16), version: story.inkVersion, knot: knot || null };
}

const EN_NAME = /(^|[^a-z])(en|eng|english)([^a-z]|$)/i, OTHER_NAME = /(^|[^a-z])(de|deu|ger|german|fr|fra|fre|french|es|esp|spa|spanish|it|ita|italian|pt|ru|ja|jp|ko|zh|cn|pl|tr|uk)([^a-z]|$)/i;
const EN_WORDS = /\b(the|you|and|is|are|to|of|it|that|what|this|with|have|don't|i'm|i)\b/gi;
const englishness = (strings) => { const t = strings.map((s) => s.text).join(" "); return (t.match(EN_WORDS) || []).length / Math.max(1, t.split(/\s+/).length); };

/**
 * The project's groups of a game's ink stories: `stories` = [{ name, text }] (the TextAssets). → { files: [{ file, entries }],
 * stories, sources, skipped } — one group per English story, `ink/<its first knot>` (else its TextAsset's name; made unique).
 */
export function inkJsonFiles(stories) {
  const parsed = [];
  let skipped = 0;
  for (const st of stories || []) { try { parsed.push({ name: st.name || "story", ...inkJsonStrings(st.text) }); } catch { skipped++; } }
  const bySkel = new Map();
  for (const p of parsed) { if (!bySkel.has(p.skeleton)) bySkel.set(p.skeleton, []); bySkel.get(p.skeleton).push(p); }
  const files = [], used = new Map();
  for (const group of bySkel.values()) {
    // the source: named English, else (when no member is named another language) the most English-looking one
    let src = group.find((p) => EN_NAME.test(p.name));
    if (!src) {
      const unnamed = group.filter((p) => !OTHER_NAME.test(p.name));
      const best = unnamed.sort((a, b) => englishness(b.strings) - englishness(a.strings))[0];
      if (best && englishness(best.strings) > 0.08) src = best;
    }
    if (!src) continue;                                            // a translation whose English isn't here
    const trs = group.filter((p) => p !== src).map((p) => p.strings.map((s) => s.text));
    const entries = linesOf(src.strings.map((s) => s.text), trs, (i) => (src.strings[i].fragment
      ? { note: "a part of a sentence the game completes (a name or a number goes after it)" } : null));
    if (!entries.length) continue;
    const base = `ink/${src.knot || src.name}`, n = (used.get(base) || 0) + 1;
    used.set(base, n);
    files.push({ file: n > 1 ? `${base} ${n}` : base, entries });
  }
  return { files, stories: parsed.length, sources: files.length, skipped };
}
