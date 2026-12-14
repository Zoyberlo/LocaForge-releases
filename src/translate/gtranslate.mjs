// Free machine translation through Google's unofficial endpoints (no API key). Good enough for drafts.
// Up to 50 lines go in ONE request to the batch endpoint (the Chrome dictionary client's): sending one request per
// line got the gtx endpoint throttled for hours after ~1 200 lines (the beta run, 2026-10-09). A batch that fails falls
// back to the one-line gtx endpoint. The game's markup is masked first (mask.mjs), and a capital the line starts with
// is kept (Google writes "Sword" as "меч"). Server-side, to avoid CORS.
import { maskMarkup, unmaskMarkup, firstLetterAt } from "./mask.mjs";

/** Map our locale codes to Google translate codes. */
export function gtCode(locale) {
  const map = { "zh-Hans": "zh-CN", "zh-Hant": "zh-TW", "pt-BR": "pt", "es-419": "es" };
  return map[locale] || locale;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (attempt) => 400 * 2 ** attempt + Math.floor(Math.random() * 300);   // 0.4s, 0.8s, 1.6s (+jitter)
const GT_TIMEOUT = Number(process.env.LOCAFORGE_GT_TIMEOUT) || 20000;
const BATCH_URL = "https://clients5.google.com/translate_a/t?client=dict-chrome-ex";
const BATCH_LINES = 50, BATCH_CHARS = 8000;

/** One line through the gtx endpoint. Retries on 429/5xx/timeout with exponential backoff. */
async function gtxOne(text, from, to, retries = 3) {
  const url = "https://translate.googleapis.com/translate_a/single?client=gtx" +
    `&sl=${encodeURIComponent(gtCode(from))}&tl=${encodeURIComponent(gtCode(to))}&dt=t&q=${encodeURIComponent(text)}`;
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(GT_TIMEOUT) }); }
    catch (e) { if (attempt >= retries) throw e; await sleep(backoff(attempt)); continue; }   // network/timeout → retry
    if (res.ok) {
      const data = await res.json();
      // data[0] = [ [translatedSegment, originalSegment, ...], ... ]
      const out = (Array.isArray(data?.[0]) ? data[0] : []).map((seg) => seg?.[0] ?? "").join("");
      if (!out.trim()) throw new Error("translate: an empty answer");    // it was written as the translation (inventory 37)
      return out;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(backoff(attempt)); continue; }
    throw Object.assign(new Error("translate HTTP " + res.status), { status: res.status });
  }
}

/** Many lines in one POST to the batch endpoint → one translation per line (in order). Throws on anything else. */
async function batchRequest(texts, from, to, retries = 3) {
  const url = `${BATCH_URL}&sl=${encodeURIComponent(gtCode(from))}&tl=${encodeURIComponent(gtCode(to))}`;
  const body = texts.map((t) => "q=" + encodeURIComponent(t)).join("&");
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(GT_TIMEOUT),
        headers: { "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } });
    } catch (e) { if (attempt >= retries) throw e; await sleep(backoff(attempt)); continue; }
    if (res.ok) {
      const data = await res.json();
      // a string per line; with sl=auto, [translation, detectedLanguage] pairs instead
      const out = (Array.isArray(data) ? data : []).map((x) => (Array.isArray(x) ? x[0] : x));
      if (out.length !== texts.length || out.some((x) => typeof x !== "string")) throw new Error(`translate: ${out.length} of ${texts.length} lines came back`);
      return out;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(backoff(attempt)); continue; }
    throw Object.assign(new Error("translate HTTP " + res.status), { status: res.status });
  }
}

/** The engine's text → the line's: markup back, and a capital the source starts with kept. */
function finish(source, translated, marks) {
  let t = unmaskMarkup(translated, marks).text;
  const s = firstLetterAt(source), i = firstLetterAt(t);
  if (s >= 0 && i >= 0 && /\p{Lu}/u.test(source[s]) && /\p{Ll}/u.test(t[i])) t = t.slice(0, i) + t[i].toLocaleUpperCase() + t.slice(i + 1);
  return t;
}

/** Many lines: masked, up to 50 per request (`concurrency` requests at a time); a batch that fails is retried line by
 *  line through gtx. A line that still fails comes back as null; an empty line as itself. */
export async function gtranslateMany(texts, from, to, concurrency = 2) {
  const out = texts.map((t) => (String(t ?? "").trim() ? null : (t ?? "")));
  const masked = texts.map((t) => maskMarkup(t));
  const todo = texts.map((_, i) => i).filter((i) => out[i] === null);
  const batches = [];
  for (const i of todo) {
    const last = batches[batches.length - 1];
    const size = masked[i].text.length;
    if (last && last.ids.length < BATCH_LINES && last.chars + size <= BATCH_CHARS) { last.ids.push(i); last.chars += size; }
    else batches.push({ ids: [i], chars: size });
  }
  let next = 0, throttled = false;
  async function worker() {
    while (next < batches.length && !throttled) {
      const { ids } = batches[next++];
      try {
        const got = await batchRequest(ids.map((i) => masked[i].text), from, to);
        // a blank answer for a line with text is no translation (it was written as one; inventory 37)
        ids.forEach((i, j) => { out[i] = String(got[j]).trim() ? finish(texts[i], got[j], masked[i].marks) : null; });
      } catch (e) {
        // throttled: one request per line is the very flood that got gtx blocked for hours (50 lines made ~200 calls) —
        // the rest stays untranslated, for a later run (inventory 37)
        if (e?.status === 429) { throttled = true; break; }
        for (const i of ids) { try { out[i] = finish(texts[i], await gtxOne(masked[i].text, from, to), masked[i].marks); } catch (e2) { out[i] = null; if (e2?.status === 429) { throttled = true; break; } } }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length || 1) }, worker));
  return out;
}

/** One line (the same path as many). Returns the translation, or the input when it is empty; throws on failure. */
export async function gtranslate(text, from, to) {
  if (!text || !String(text).trim()) return text || "";
  const [t] = await gtranslateMany([text], from, to, 1);
  if (t == null) throw new Error("translate: no answer from Google");
  return t;
}
