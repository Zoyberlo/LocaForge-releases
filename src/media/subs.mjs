// Subtitle formats — pure functions, no I/O. A cue is { start, end, text } with times in milliseconds and "\n"
// between lines. Read: SRT, WebVTT, ASS/SSA (Dialogue events, override tags stripped). Write: SRT, WebVTT, ASS (one
// style). `layout` turns translated cues into readable subtitles: ≤ 2 lines of ≤ maxLine characters each, a longer
// text split into several cues with the time shared by length.

const pad = (n, w = 2) => String(n).padStart(w, "0");
function hms(ms) {
  ms = Math.max(0, Math.round(ms));
  return { h: Math.floor(ms / 3600000), m: Math.floor(ms / 60000) % 60, s: Math.floor(ms / 1000) % 60, ms: ms % 1000 };
}
export const fmtSrtTime = (ms) => { const t = hms(ms); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)},${pad(t.ms, 3)}`; };
export const fmtVttTime = (ms) => { const t = hms(ms); return `${pad(t.h)}:${pad(t.m)}:${pad(t.s)}.${pad(t.ms, 3)}`; };
export const fmtAssTime = (ms) => { const t = hms(ms); return `${t.h}:${pad(t.m)}:${pad(t.s)}.${pad(Math.floor(t.ms / 10))}`; };
/** "00:01:02.500 → 00:01:05.000" — how a cue's time shows as a line's context in the editor. */
export const fmtSpan = (c) => `${fmtVttTime(c.start)} → ${fmtVttTime(c.end)}`;

/** "01:02:03,456" / "01:02:03.456" / "02:03.456" / "0:01:02.34" → ms (null when it isn't a time). */
export function parseTime(s) {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(s || "");
  if (!m) return null;
  const frac = m[4] ? Number(m[4].padEnd(3, "0")) : 0;
  return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + frac;
}

const clean = (t) => t.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join("\n");

// The cues in the order of their start (a stable sort keeps a track's order for equal starts): a track stored out of
// order broke the neighbour rule of a cue edit (`bad-time` for a fitting time) and the transcript's paragraphs.
const byStart = (cues) => cues.sort((a, b) => a.start - b.start);

// SRT's own tags only: any "<word …>" took "if a<b then c>d" for a tag and lost text (inventory 32)
const SRT_TAG = /<\/?(?:[ibus]|font(?:\s[^>]*)?)>/gi;
export function parseSrt(text) {
  const cues = [];
  let last = null;
  for (const block of String(text).replace(/^\uFEFF/, "").replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) {
      // a blank line inside a cue (ffmpeg's SRT of an ASS "\N\N") ended it: the rest is still its text (inventory 32)
      const more = clean(block.replace(SRT_TAG, "").replace(/\{\\[^}]*\}/g, ""));
      if (last && more && !/^\d+$/.test(more)) last.text += "\n" + more;
      continue;
    }
    const [a, b] = lines[at].split("-->");
    const start = parseTime(a), end = parseTime((b || "").trim().split(/\s+/)[0]);
    // <i>, <font …>, and the override blocks ffmpeg leaves in from an ASS track ({\an8}, {\i1}): they went to translation
    // and into a burned copy as text (DEF-189)
    const body = clean(lines.slice(at + 1).join("\n").replace(SRT_TAG, "").replace(/\{\\[^}]*\}/g, ""));
    last = start != null && end != null && body ? { start, end, text: body } : null;
    if (last) cues.push(last);
  }
  return byStart(cues);
}

export function parseVtt(text) {
  const cues = [];
  for (const block of String(text).replace(/^\uFEFF/, "").replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const [a, b] = lines[at].split("-->");
    const start = parseTime(a), end = parseTime((b || "").trim().split(/\s+/)[0]);   // cue settings follow the time
    const body = clean(lines.slice(at + 1).join("\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));   // &amp; last: "&amp;lt;" is "&lt;"
    if (start != null && end != null && body) cues.push({ start, end, text: body });
  }
  return byStart(cues);
}

export function parseAss(text) {
  const cues = [];
  let fields = null, inEvents = false;
  for (const raw of String(text).replace(/^\uFEFF/, "").replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); continue; }
    if (!inEvents) continue;
    if (/^format\s*:/i.test(line)) { fields = line.slice(line.indexOf(":") + 1).split(",").map((f) => f.trim().toLowerCase()); continue; }
    if (!/^dialogue\s*:/i.test(line) || !fields) continue;
    const parts = line.slice(line.indexOf(":") + 1).split(",");
    const val = (name) => (parts[fields.indexOf(name)] || "").trim();
    const textAt = fields.indexOf("text");
    // an override block is a brace NOT escaped (`\{` is a brace to show); then `toAss`'s escapes read back
    const body = clean(parts.slice(textAt).join(",").replace(/(?<!\\)\{[^}]*\}/g, "").replace(/\\N/gi, "\n").replace(/\\h/g, " ")
      .replace(/\\([{}])/g, "$1").replace(/\\\u200B/g, "\\"));
    const start = parseTime(val("start")), end = parseTime(val("end"));
    if (start != null && end != null && body) cues.push({ start, end, text: body });
  }
  return cues.sort((x, y) => x.start - y.start);
}

export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${c.text}\n`).join("\n");
}
// WebVTT reads `&` and `<` as markup (and `-->` as a cue's timing): a line holding them lost text in a player; escaped as
// `parseVtt` reads them back (DEF-192)
const vttText = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function toVtt(cues) {
  return "WEBVTT\n\n" + cues.map((c) => `${fmtVttTime(c.start)} --> ${fmtVttTime(c.end)}\n${vttText(c.text)}\n`).join("\n");
}

/** `#rrggbb` → itself lower-cased, anything else → `fallback` (a colour comes from the request). */
export const hexColor = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toLowerCase() : fallback);
/** The look of the subtitles — the player draws the same (VideoPlayer): `color` the text, `back` = "outline" (an outline +
 *  a soft shadow in `backColor`), "box" (a box behind each line, 60 % opaque) or "solid" (an opaque box). */
export function subLook(style = {}) {
  return { color: hexColor(style.color, "#ffffff"), back: ["box", "solid"].includes(style.back) ? style.back : "outline",
    backColor: hexColor(style.backColor, "#000000") };
}
export const BOX_OPACITY = 0.6;
// ASS colours are &HAABBGGRR, AA = transparency (00 opaque … FF clear)
const assColor = (hex, opacity = 1) => {
  const a = Math.round((1 - opacity) * 255).toString(16).padStart(2, "0"), h = hex.slice(1);
  return `&H${a}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
};

/** One-style ASS; `style` = { size: "s"|"m"|"l", position: "bottom"|"top", width, height } + the look (`subLook`): an
 *  outline is BorderStyle 1 (OutlineColour, BackColour = the shadow at half), a box BorderStyle 3 — libass fills the box
 *  with OutlineColour and its padding is the Outline width. */
export function toAss(cues, style = {}) {
  const W = style.width || 1920, H = style.height || 1080;
  const size = Math.round(H * ({ s: 0.045, m: 0.055, l: 0.065 }[style.size] || 0.055));
  const margin = Math.round(H * 0.05), look = subLook(style), box = look.back !== "outline";
  const outline = box ? Math.max(2, Math.round(size * 0.2)) : Math.max(1, Math.round(size * 0.07));
  const edge = assColor(look.backColor, look.back === "box" ? BOX_OPACITY : 1);
  const shadow = box ? edge : assColor(look.backColor, 0.5);
  const align = style.position === "top" ? 8 : 2;
  // libass draws every backslash, except as `\N` `\n` `\h` `\{` `\}`: a doubled one was drawn twice (a 1-backslash
  // text burned as 2, measured 2026-12-11). Only those five get a zero-width space after the backslash — drawn as
  // nothing, so the frame is pixel-identical — and a brace is `\{` (libass draws `{`, no backslash).
  const esc = (t) => t.replace(/\\(?=[Nnh{}])/g, "\\\u200B").replace(/\{/g, "\\{").replace(/\n/g, "\\N");
  // a font name comes from the request: a comma shifted every field after it, a new line added its own line (DEF-198)
  const font = String(style.font || "").replace(/[,\r\n]+/g, " ").trim() || "Arial";
  return [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${font},${size},${assColor(look.color)},&H000000FF,${edge},${shadow},0,0,0,0,100,100,0,0,${box ? 3 : 1},${outline},${box ? 0 : 1},${align},${margin},${margin},${margin},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...cues.map((c) => `Dialogue: 0,${fmtAssTime(c.start)},${fmtAssTime(c.end)},Default,,0,0,0,,${esc(c.text)}`),
    "",
  ].join("\n");
}

const PUNCT_END = /[,.;:!?…—]$/;

/** Words → lines of ≤ max characters. Two lines when they can hold the text: the most balanced split, a break after
 *  punctuation preferred while it is within a few characters of that (two even lines read better than a long and a
 *  tiny one); greedy lines otherwise. */
export function wrapLines(text, max = 42) {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const flat = words.join(" ");
  if (flat.length <= max) return flat ? [flat] : [];
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" "), b = words.slice(i).join(" ");
    if (a.length > max || b.length > max) continue;
    const score = Math.abs(a.length - b.length) - (PUNCT_END.test(a) ? 12 : 0);
    if (!best || score < best.score) best = { score, lines: [a, b] };
  }
  if (best) return best.lines;
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > max) { lines.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** `words` cut into `n` pieces of even length, a cut after punctuation preferred. */
function evenPieces(words, n) {
  const cum = [];
  let len = 0;
  words.forEach((w, i) => { len += (i ? 1 : 0) + w.length; cum.push(len); });
  const cuts = [];
  let from = 0;
  for (let k = 1; k < n; k++) {
    const target = (len * k) / n;
    let bestI = -1, bestScore = Infinity;
    for (let i = from; i < words.length - (n - k); i++) {
      const score = Math.abs(cum[i] - target) - (PUNCT_END.test(words[i]) ? 6 : 0);
      if (score < bestScore) { bestScore = score; bestI = i; }
    }
    cuts.push(bestI);
    from = bestI + 1;
  }
  const out = [];
  let start = 0;
  for (const c of [...cuts, words.length - 1]) { out.push(words.slice(start, c + 1).join(" ")); start = c + 1; }
  return out;
}

/** Pieces of ≤ maxLines lines each: cut at sentence ends first, then clause punctuation, then into even word runs —
 *  never a lone word left over. */
function pieces(text, maxLine, maxLines) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (wrapLines(flat, maxLine).length <= maxLines) return [flat];
  const cap = maxLine * maxLines;
  for (const re of [/(?<=[.!?…])\s+/, /(?<=[,;:—])\s+/]) {
    const parts = flat.split(re).filter(Boolean);
    if (parts.length < 2) continue;
    const out = [];
    let cur = "";
    for (const p of parts) {
      if (cur && (cur + " " + p).length > cap) { out.push(cur); cur = p; } else cur = cur ? cur + " " + p : p;
    }
    if (cur) out.push(cur);
    if (out.length > 1) return out.flatMap((o) => pieces(o, maxLine, maxLines));
  }
  const words = flat.split(" ");
  for (let n = Math.ceil(wrapLines(flat, maxLine).length / maxLines); n <= words.length; n++) {
    const out = evenPieces(words, n);
    if (out.every((p) => wrapLines(p, maxLine).length <= maxLines)) return out;
  }
  return words;
}

/** Readable subtitles from (translated) cues: lines wrapped, long texts split with the time shared by length. */
export function layout(cues, { maxLine = 42, maxLines = 2 } = {}) {
  const out = [];
  for (const c of cues) {
    const parts = pieces(c.text, maxLine, maxLines);
    const total = parts.reduce((n, p) => n + p.length, 0) || 1;
    let t = c.start;
    parts.forEach((p, i) => {
      const end = i === parts.length - 1 ? c.end : Math.round(t + ((c.end - c.start) * p.length) / total);
      out.push({ start: t, end, text: wrapLines(p, maxLine).join("\n") });
      t = end;
    });
  }
  return out;
}

/** Whisper's non-speech captions — "[Music]", "(upbeat music)", "*sigh*", "♪" — are not lines to translate. A bracket,
 *  a parenthesis or an asterisk counts only CLOSED around the whole line: an opener whose body ran to the line's end took
 *  "*sigh* he said" for noise, and the speech was dropped. A sung line (♪ …) stays noise, closed or not. */
// several marks on one line too: "[Music] [Applause]" went to translation (inventory 32)
export const isNoise = (text) => /^\s*(?:(?:\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫][^\])]*[\])♪♫*]?|♪+|♫+)\s*)+$/.test(text) || !/[\p{L}\p{N}]/u.test(text);
