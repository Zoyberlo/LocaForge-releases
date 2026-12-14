// Media projects: one video/audio file → translatable subtitle lines, kept in the ordinary project store
// (projects/media-<id>/: game.json with kind "media", source.json, locales/) so the editor, machine translation,
// glossary and AI review work unchanged. media.json keeps the file, what ffprobe saw, where the text came from and the
// timed cues. Source lines are the cues' texts under text keys (one translation per text, like the runtime overlay),
// ctx = the time of their first appearance. Exports go to the project's own export/ folder — never next to the
// video, which may sit in a game's folder.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as store from "../translate/store.mjs";
import { isRussian, NO_RUSSIAN } from "../translate/russian.mjs";

// an error the Video page words in the interface language by its `code` (DEF-200); the message stays for the log
const fail = (code, message) => Object.assign(new Error(message), { code });
import * as run from "./run.mjs";
import * as subs from "./subs.mjs";

const WIN = process.platform === "win32";
export const isMediaId = (id) => /^media-[0-9a-f]{12}$/.test(String(id || ""));
export function mediaId(file) {
  const p = path.resolve(file);
  return "media-" + crypto.createHash("sha1").update(WIN ? p.toLowerCase() : p, "utf8").digest("hex").slice(0, 12);
}
const dirOf = (id) => store.paths(id).dir;
const metaPath = (id) => path.join(dirOf(id), "media.json");
const exportDir = (id) => path.join(dirOf(id), "export");
export function getMedia(id) {
  if (!isMediaId(id)) return null;
  // the store's read (DEF-136 / DEF-33): a file held for a moment (an antivirus scanning the one just renamed in) is
  // tried again, then an error — read as "no project" it made an edit right after another one a 400 `no-lines` (seen
  // once in a full test run, 2026-12-11) —, and a damaged one is moved aside, never written over
  return store.readJSON(metaPath(id));
}
function saveMedia(m) {
  fs.mkdirSync(dirOf(m.id), { recursive: true });
  const tmp = metaPath(m.id) + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2), "utf8");
  fs.renameSync(tmp, metaPath(m.id));
}

// ISO 639-2 (ffprobe stream tags) → the two-letter codes the translators take.
const ISO3 = { eng: "en", ukr: "uk", rus: "ru", jpn: "ja", kor: "ko", chi: "zh", zho: "zh", fre: "fr", fra: "fr", ger: "de",
  deu: "de", spa: "es", ita: "it", por: "pt", pol: "pl", cze: "cs", ces: "cs", tur: "tr", dut: "nl", nld: "nl", swe: "sv",
  ara: "ar", tha: "th", hun: "hu", fin: "fi", dan: "da", nor: "no", nob: "nb", nno: "nn", gre: "el", ell: "el", heb: "he",
  hin: "hi", ind: "id", vie: "vi", rum: "ro", ron: "ro", bul: "bg", hrv: "hr", srp: "sr", slo: "sk", slk: "sk", slv: "sl",
  est: "et", lav: "lv", lit: "lt", cat: "ca", may: "ms", msa: "ms", per: "fa", fas: "fa", bel: "be", kaz: "kk", geo: "ka",
  kat: "ka", arm: "hy", hye: "hy", ice: "is", isl: "is", gle: "ga", wel: "cy", cym: "cy", baq: "eu", eus: "eu", glg: "gl",
  tgl: "tl", fil: "fil", ben: "bn", tam: "ta", tel: "te", urd: "ur", mal: "ml", aze: "az", uzb: "uz" };
/** A track's language tag → its two-letter code: a BCP 47 tag by its first part (`pt-BR` → pt, `ru-RU` → ru — it fell
 *  through as "" and past the Russian check, DEF-187), an ISO 639-2 one by the table; else "". */
export const lang2 = (code) => {
  const c = String(code || "").toLowerCase().split(/[-_]/)[0];
  return c.length === 2 ? c : ISO3[c] || "";
};
/** A language code that may name a file: `uk`, `pt-BR`, `zh_Hans` — a target went into the export's file name as it came,
 *  so `x/../../escape` wrote outside `export/` (DEF-185). */
export const validTarget = (t) => typeof t === "string" && /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8}){0,3}$/.test(t);

/** Register a file (probe it); its text comes later from makeText. Re-opening refreshes the probe, keeps the rest. */
export async function openMedia(file) {
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error("no such file");
  const id = mediaId(file), old = getMedia(id) || {};
  const m = { ...old, id, path: path.resolve(file), name: path.basename(file), probe: await run.probe(file),
    created: old.created || Date.now(), updated: Date.now() };
  saveMedia(m);
  return mediaSummary(id);
}

function exportsOf(id) {
  try {
    return fs.readdirSync(exportDir(id)).filter((f) => f !== "burn.ass" && !f.endsWith(".part"))   // burn.ass = a copy's own subtitles while it is made
      .map((f) => ({ file: f, size: fs.statSync(path.join(exportDir(id), f)).size }));
  } catch { return []; }
}
/** What the Video page shows for one project. */
export function mediaSummary(id, target = "uk") {
  const m = getMedia(id);
  if (!m) return null;
  const p = store.progress(id, target);
  return { id, name: m.name, path: m.path, exists: fs.existsSync(m.path), probe: m.probe, origin: m.origin || null,
    lines: m.cues?.length || 0, russian: isRussianText(m), source: store.getGame(id)?.source || "", locales: store.listLocales(id),
    progress: p ? { total: p.total, translated: p.translated, percent: p.percent } : null,
    preview: hasPreview(m), exportDir: exportDir(id), exports: exportsOf(id), updated: m.updated, thumb: thumbKey(m) };
}

// ── a frame for the list (the author, 2026-12-08) ──
// `thumb-<size>-<mtime>.jpg` in the project's folder: the name is the source's stamp, so a changed file gets a new frame
// and the page's `?v=` (`thumbKey`) a new address past the day-long image cache. Made on the first ask, at most two ffmpeg
// at a time (a list of many videos asks for all at once); a file ffmpeg can't take a frame from isn't asked again until
// the server restarts. No ffmpeg / no video stream / the file gone → none (the page shows an icon).
const thumbKey = (m) => { const st = m.probe?.video && stampOf(m.path); return st ? `${st.size}-${st.mtime}` : null; };
const thumbBusy = new Map(), thumbFailed = new Set(), thumbQueue = [];
let thumbsRunning = 0;
function thumbSlot(fn) {
  return new Promise((resolve, reject) => {
    const go = () => { thumbsRunning++; fn().then(resolve, reject).finally(() => { thumbsRunning--; thumbQueue.shift()?.(); }); };
    if (thumbsRunning < 2) go(); else thumbQueue.push(go);
  });
}
/** The list frame's file, made if it isn't there → a path | null. */
export async function thumbFile(id) {
  const m = getMedia(id), key = m && thumbKey(m);
  if (!key) return null;
  const file = path.join(dirOf(id), `thumb-${key}.jpg`), job = id + ":" + key;
  if (fs.existsSync(file)) return file;
  if (thumbFailed.has(job)) return null;
  if (!thumbBusy.has(job)) {
    thumbBusy.set(job, thumbSlot(async () => {
      try {
        await run.grabFrame(m.path, file, { atMs: Math.round((m.probe.duration || 0) * 0.1), video: m.probe.video });
      } catch (e) {
        if (e.code !== "no-ffmpeg") thumbFailed.add(job);   // installed later → asked again
        return null;
      }
      try {                                                // the frames of the file as it was
        for (const f of fs.readdirSync(dirOf(id))) if (/^thumb-.*\.jpg$/.test(f) && f !== path.basename(file)) fs.rmSync(path.join(dirOf(id), f), { force: true });
      } catch { /* the project was removed meanwhile */ }
      return fs.existsSync(file) ? file : null;
    }).finally(() => thumbBusy.delete(job)));
  }
  return thumbBusy.get(job);
}

// ── what the Video page plays ──
const previewPath = (id) => path.join(dirOf(id), "preview.mp4");
const stampOf = (file) => { try { const s = fs.statSync(file); return { size: s.size, mtime: Math.round(s.mtimeMs) }; } catch { return null; } };
/** The preview copy is there and was made from the file as it is now (a changed file → none). */
function hasPreview(m) {
  const st = stampOf(m.path);
  return !!(m.preview && st && m.preview.size === st.size && m.preview.mtime === st.mtime && fs.existsSync(previewPath(m.id)));
}
/** Make the preview copy (`run.makePreview`): for a video the window can't play. Lives in the project's folder. */
export async function makePreview(id, { onProgress, shouldStop } = {}) {
  const m = getMedia(id);
  if (!m) throw new Error("no such media project");
  if (!fs.existsSync(m.path)) throw fail("file-gone", "the file is gone: " + m.path);
  const stamp = stampOf(m.path);
  await run.makePreview(m.path, previewPath(id), { video: m.probe?.video, durationMs: m.probe?.duration, onProgress, shouldStop });
  const now = getMedia(id) || m;                         // a text job may have written media.json meanwhile
  now.preview = stamp;
  saveMedia(now);
  onProgress?.(100);
  return mediaSummary(id);
}
const PLAY_TYPES = { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime",
  ogv: "video/ogg", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", avi: "video/x-msvideo", wmv: "video/x-ms-wmv",
  mpg: "video/mpeg", mpeg: "video/mpeg", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac" };
/** The file the player streams: `kind` "preview" = the preview copy (only while fresh), else the video itself — only ever
 *  a media project's own file, never a path from the request → { file, type } | null. */
export function playFile(id, kind) {
  const m = getMedia(id);
  if (!m) return null;
  if (kind === "preview") return hasPreview(m) ? { file: previewPath(m.id), type: "video/mp4" } : null;
  if (!fs.existsSync(m.path)) return null;
  return { file: m.path, type: PLAY_TYPES[path.extname(m.path).slice(1).toLowerCase()] || "application/octet-stream" };
}
/** The timed cues with this target's translation of each — the editor's lines are the cues' texts, so a text said twice
 *  is one line (`key`; none for a Russian transcript) → { file, cues: [{ start, end, text, key, target, mt?, skip?, stale?,
 *  edited? }] } | null — `stale` = translated before the original was fixed, `edited` = the user fixed what was heard. */
export function cuesView(id, target = "uk") {
  if (!validTarget(target)) throw Object.assign(new Error(`not a language code: ${String(target).slice(0, 40)}`), { code: "bad-target" });
  const m = getMedia(id);
  if (!m) return null;
  const f = m.cues?.length ? store.buildView(id, target)?.files?.[0] : null;
  const bySource = new Map((f?.entries || []).map((e) => [e.source, e]));
  return {
    file: f?.file || m.name,
    cues: (m.cues || []).map((c) => {
      const e = bySource.get(c.text);
      return { start: c.start, end: c.end, text: c.text, key: e ? e.key : null, target: e && !e.skip ? e.target || "" : "",
        ...(e?.mt ? { mt: true } : {}), ...(e?.skip ? { skip: true } : {}), ...(e?.stale && e.target ? { stale: true } : {}),
        ...(c.edited ? { edited: true } : {}) };
    }),
  };
}
/** Every media project, newest first. */
export function listMedia(target = "uk") {
  let dirs = [];
  try { dirs = fs.readdirSync(path.dirname(dirOf("media-000000000000"))).filter(isMediaId); } catch { /* no projects yet */ }
  // a project whose file is held right now is left out of this answer, as `store.listProjects` does
  return dirs.map((id) => { try { return mediaSummary(id, target); } catch { return null; } }).filter(Boolean).sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
export function removeMedia(id) {
  if (!isMediaId(id)) throw new Error("not a media project");
  fs.rmSync(dirOf(id), { recursive: true, force: true });
  return { ok: true };
}

/** The lines are a Russian transcript: shown, edited and exported as they are, never translated (russian.mjs). */
const isRussianText = (m) => isRussian(m?.origin?.lang);

/** Get the lines: a text subtitle stream (`track` = stream index) or speech recognition (`model`, `lang`). The lines are
 *  the video's TRANSCRIPT (media.json `cues`); they become translatable lines of the store — except Russian ones: a
 *  Russian track or Russian speech is kept as a transcript only (the author's call, 2026-12-08: a transcript translates
 *  nothing), and the project's lines are taken out of the store, so nothing can translate them. */
export async function makeText(id, { track, model, lang, audio } = {}, { onProgress, shouldStop } = {}) {
  const m = getMedia(id);
  if (!m) throw new Error("no such media project");
  if (!fs.existsSync(m.path)) throw fail("file-gone", "the file is gone: " + m.path);
  let cues, origin;
  if (track != null) {
    const s = (m.probe?.subs || []).find((x) => x.index === Number(track));
    if (!s?.text) throw fail("not-text-track", "not a text subtitle track");
    onProgress?.(5);
    cues = await run.extractTrack(m.path, Number(track), { shouldStop });
    // a tag Russian by any of its names (`ru-RU`, `rus`, "Russian" — DEF-187) is "ru": the transcript's mark
    origin = { kind: "track", index: s.index, codec: s.codec, lang: isRussian(s.lang, lang2(s.lang)) ? "ru" : lang2(s.lang) };
  } else {
    const work = path.join(dirOf(id), "work");
    fs.mkdirSync(work, { recursive: true });
    const wav = path.join(work, "audio.wav");
    try {
      await run.extractAudio(m.path, wav, { audioIndex: audio, durationMs: m.probe?.duration, shouldStop, onProgress: (p) => onProgress?.(Math.round(p * 0.1)) });
      const r = await run.transcribe(wav, { model, lang, shouldStop, onProgress: (p) => onProgress?.(10 + Math.round(p * 0.89)) });
      cues = r.segments;
      const heard = r.lang || (lang !== "auto" ? lang : "");
      origin = { kind: "whisper", model, lang: isRussian(heard) ? "ru" : heard };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }
  if (!cues.length) throw origin.kind === "track" ? fail("track-empty", "the track has no text") : fail("no-speech", "no speech found");
  const now = getMedia(id) || m;                         // read again: a preview copy made meanwhile is recorded there
  now.cues = cues; now.origin = origin; now.updated = Date.now();
  saveMedia(now);
  syncLines(now);
  onProgress?.(100);
  return mediaSummary(id);
}

/** The store's lines from the transcript: one line per distinct cue text (`ctx` = its first time). A Russian transcript
 *  has none — its source and game files are removed (`setSource` refuses a Russian source; a stale English set left
 *  there would be translated as this video's), the translations stay in `locales/` (keyed by text: a re-run that hears
 *  another language finds them again). */
function syncLines(m) {
  const p = store.paths(m.id);
  if (isRussianText(m)) {
    for (const f of [p.source, p.game]) fs.rmSync(f, { force: true });
    return;
  }
  const seen = new Set(), entries = [];
  for (const c of m.cues || []) {
    if (seen.has(c.text)) continue;
    seen.add(c.text);
    entries.push({ key: store.textKey(c.text), source: c.text, ctx: subs.fmtSpan(c) });
  }
  const o = m.origin || {}, src = o.lang || "en";
  store.setSource(m.id, m.name, { source: src, locales: [src], kind: "media", files: [{ file: m.name, entries }],
    system: o.kind === "track" ? `Subtitle track #${o.index} (${o.codec})` : `Whisper ${o.model || ""}`.trim() });
}

const MAX_CUE = 2000, MIN_CUE_MS = 200;
/** Cue `index` of a project with lines; `at` (its start as the page saw it) guards against an index that moved since —
 *  a cue removed in another window. → { m, i, c } | throws `no-lines` / `bad-cue` / `cue-moved`. */
function cueAt(id, index, at) {
  const m = getMedia(id);
  if (!m?.cues?.length) throw fail("no-lines", "this video has no lines yet");
  const i = Number(index), c = Number.isInteger(i) ? m.cues[i] : null;
  if (!c) throw fail("bad-cue", "no such cue");
  if (at != null && Number(at) !== c.start) throw fail("cue-moved", "the cues changed meanwhile: read them again");
  return { m, i, c };
}
/** The user fixed a cue: its `text` (what was heard) and / or its time (`start`, `end` in ms). One cue — the same words
 *  elsewhere may have been heard right. A new text takes the old text's translation along, marked "check it"
 *  (`store.carryText`). A time keeps the cues in order (no earlier than the cue before, no later than the cue after,
 *  by start), lasts ≥ 200 ms and stays inside the video. `change` may be the text alone (a string).
 *  → { cue } | throws `no-lines` / `bad-cue` / `cue-moved` / `empty-text` / `bad-time`. */
export function editCue(id, index, change) {
  const { text, start, end, at } = typeof change === "string" ? { text: change } : change || {};
  const { m, i, c } = cueAt(id, index, at);
  let t = c.text;
  if (text != null) {
    t = String(text).replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    if (!t) throw fail("empty-text", "a cue needs some text");
    if (t.length > MAX_CUE) throw fail("bad-cue", "the text is too long");
  }
  const ms = (v, was) => (v == null ? was : Math.round(Number(v)));
  const s = ms(start, c.start), e = ms(end, c.end);
  if (s !== c.start || e !== c.end) {
    const prev = m.cues[i - 1], next = m.cues[i + 1], dur = Number(m.probe?.duration) || 0;
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e - s < MIN_CUE_MS) throw fail("bad-time", "a cue lasts at least 0.2 s");
    if ((prev && s < prev.start) || (next && s > next.start)) throw fail("bad-time", "a cue can't move past its neighbours");
    if (dur && e > dur) throw fail("bad-time", "past the end of the video");
  }
  if (t === c.text && s === c.start && e === c.end) return { cue: c };
  const old = c.text;
  c.text = t; c.start = s; c.end = e; c.edited = true; m.updated = Date.now();
  saveMedia(m);
  syncLines(m);
  if (t !== old && !isRussianText(m)) store.carryText(id, m.name, old, t);
  return { cue: c };
}
/** The user removed a cue (misheard noise, a doubled line). Its text's line leaves the store with it when no other cue
 *  says it; a translation of it stays in `locales/` (keyed by text, harmless). → { lines } (the cues left). */
export function removeCue(id, index, at) {
  const { m, i } = cueAt(id, index, at);
  m.cues.splice(i, 1);
  m.updated = Date.now();
  saveMedia(m);
  syncLines(m);
  return { lines: m.cues.length };
}

/** The transcript as subtitles: the cues' own text (a Russian one included — it is the video's, translated by nobody). */
function sourceCues(id) {
  const m = getMedia(id);
  if (!m?.cues?.length) throw fail("no-lines", "this video has no lines yet");
  return { m, cues: subs.layout(m.cues.map(({ start, end, text }) => ({ start, end, text }))), untranslated: 0, tag: m.origin?.lang || "orig" };
}

/** The cues with their translations (an untranslated line keeps its original text), laid out as subtitles. */
function translatedCues(id, target) {
  if (!validTarget(target)) throw Object.assign(new Error(`not a language code: ${String(target).slice(0, 40)}`), { code: "bad-target" });
  const m = getMedia(id);
  if (!m?.cues?.length) throw fail("no-lines", "this video has no lines yet");
  // a Russian transcript is never translated: its "translation" would be the Russian text under a `.uk` name
  if (isRussianText(m)) throw fail("no-russian", NO_RUSSIAN);
  const view = store.buildView(id, target);
  const tr = new Map();
  for (const f of view?.files || []) for (const e of f.entries) if (e.target && !e.skip) tr.set(e.source, e.target);
  let untranslated = 0;
  const cues = m.cues.map((c) => { const t = tr.get(c.text); if (!t) untranslated++; return { ...c, text: t || c.text }; });
  return { m, cues: subs.layout(cues), untranslated, tag: target };
}
/** What an export writes: `which` "source" = the transcript, else the `target` translation. */
const cuesFor = (id, target, which) => (which === "source" ? sourceCues(id) : translatedCues(id, target));
// a video named `con` / `nul` / `com1`…: Windows reads `con.uk.srt` as the device, whatever follows the dot (DEF-193)
const WIN_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const baseName = (m, tag) => {
  const stem = path.basename(m.name, path.extname(m.name)).replace(/[^\p{L}\p{N}._ -]+/gu, "_");
  return (WIN_DEVICE.test(stem.split(".")[0].trim()) ? "_" + stem : stem) + "." + (validTarget(tag) ? tag : "orig");
};
const assStyle = (m, style) => ({ ...style, width: m.probe?.video?.width || 1920, height: m.probe?.video?.height || 1080 });
// a language code → the ISO 639-2 tag a subtitle track carries (`uk` → `ukr`), and its own name for the track's title
const ISO3_OF = {};
for (const [k, v] of Object.entries(ISO3)) if (!(v in ISO3_OF)) ISO3_OF[v] = k;
const trackLang = (tag) => ISO3_OF[String(tag).toLowerCase().split(/[-_]/)[0]] || "und";
const trackTitle = (tag) => {
  try { const n = new Intl.DisplayNames([tag], { type: "language" }).of(tag); return n && n !== tag ? n[0].toLocaleUpperCase(tag) + n.slice(1) : ""; }
  catch { return ""; }
};

/** Write the chosen formats (srt / vtt / ass) into export/: the translation, or the transcript (`which: "source"`).
 *  → { dir, files, untranslated } */
export function exportSubs(id, target = "uk", { formats = ["srt"], style = {}, which } = {}) {
  const { m, cues, untranslated, tag } = cuesFor(id, target, which);
  const dir = exportDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const f of formats) {
    const text = f === "srt" ? subs.toSrt(cues) : f === "vtt" ? subs.toVtt(cues) : f === "ass" ? subs.toAss(cues, assStyle(m, style)) : null;
    if (text == null) continue;
    const file = `${baseName(m, tag)}.${f}`;
    fs.writeFileSync(path.join(dir, file), (f === "srt" ? "\uFEFF" : "") + text, "utf8");   // BOM: old players read SRT as ANSI otherwise
    files.push(file);
  }
  return { dir, files, untranslated };
}

/** A copy of the video with the subtitles (the translation, or the transcript — `which: "source"`) in export/: burned
 *  into the picture (MP4, re-encoded), or `soft` = added as a subtitle track the player can switch (MKV, the streams
 *  copied — seconds; the .ass keeps the colours). */
export async function burnMedia(id, target = "uk", style = {}, { onProgress, shouldStop, which, soft } = {}) {
  const { m, cues, untranslated, tag } = cuesFor(id, target, which);
  if (!soft && !m.probe?.video) throw fail("no-video", "the file has no video stream");
  if (!fs.existsSync(m.path)) throw fail("file-gone", "the file is gone: " + m.path);
  const dir = exportDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const ass = path.join(dir, "burn.ass");
  fs.writeFileSync(ass, subs.toAss(cues, assStyle(m, style)), "utf8");
  const out = path.join(dir, `${baseName(m, tag)}.${soft ? "mkv" : "mp4"}`);
  try {
    if (soft) await run.muxSubs(m.path, ass, out, { lang: trackLang(tag), title: trackTitle(tag), durationMs: m.probe?.duration, onProgress, shouldStop });
    else await run.burnIn(m.path, ass, out, { durationMs: m.probe.duration, onProgress, shouldStop });
  } finally { fs.rmSync(ass, { force: true }); }
  onProgress?.(100);
  return { dir, file: path.basename(out), untranslated };
}

/** Copy an export (by its name in export/ — never a path) into a folder the user picked; a name taken there gets " (2)".
 *  → { dir, file, path } */
export function copyExport(id, file, dir) {
  const own = exportsOf(id).find((x) => x.file === file);
  if (!own) throw fail("bad-file", "no such export");
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw fail("bad-dir", "no such folder");
  const ext = path.extname(file), stem = file.slice(0, file.length - ext.length);
  let name = file;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${stem} (${n})${ext}`;
  fs.copyFileSync(path.join(exportDir(id), file), path.join(dir, name), fs.constants.COPYFILE_EXCL);
  return { dir, file: name, path: path.join(dir, name) };
}

// ── a game's videos ──
const SUPPORT = { mp4: "ok", m4v: "ok", webm: "ok", mkv: "ok", mov: "ok", avi: "ok", wmv: "ok", ogv: "ok", mpg: "ok", mpeg: "ok", bik: "ok",
  bk2: "bink2", usm: "usm" };
/** Video files under a game folder (depth-limited, capped): [{ path, rel, ext, size, support: ok | bink2 | usm }]. */
export function scanVideos(root, { maxDepth = 8, cap = 3000 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth || out.length >= cap) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= cap) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!SUPPORT[ext]) continue;
        let size = 0;
        try { size = fs.statSync(full).size; } catch { /* soft */ }
        out.push({ path: full, rel: path.relative(root, full), ext, size, support: SUPPORT[ext] });
      }
    }
  };
  if (root && fs.existsSync(root)) walk(root, 0);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}
