// The processes behind video subtitles: ffprobe (what the file holds), ffmpeg (a subtitle track as SRT, the audio as
// 16 kHz mono WAV, a copy with burned-in subtitles), whisper-cli (speech → timed segments). Every runner polls
// `shouldStop()` and kills its process when it returns true; progress comes from ffmpeg's `-progress pipe:1` and
// whisper's `--print-progress`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { ffmpegPaths, whisperPath, modelPath, vadPath, knownModel } from "./tools.mjs";
import * as subs from "./subs.mjs";

// the Video page words these by `code` (DEF-200): a missing tool / model, or a tool that failed (its own words as `{e}`)
const fail = (code, message) => Object.assign(new Error(message), { code });

/** A process to its end → { code, out, err }; cancelled → rejects "cancelled". Exported for its test. */
export function run(exe, args, { cwd, onStdout, onStderr, shouldStop } = {}) {
  return new Promise((resolve, reject) => {
    const cp = spawn(exe, args, { cwd, windowsHide: true });
    let out = "", err = "", stopped = false;
    const timer = shouldStop ? setInterval(() => { if (!stopped && shouldStop()) { stopped = true; cp.kill(); } }, 400) : null;
    // decoded as a stream: a chunk's own toString() cut a letter split across two chunks into U+FFFD (a Ukrainian
    // subtitle line from ffmpeg / whisper — DEF-196, the twin of DEF-149)
    cp.stdout.setEncoding("utf8"); cp.stderr.setEncoding("utf8");
    cp.stdout.on("data", (s) => { out += s; onStdout?.(s); });
    cp.stderr.on("data", (s) => { err += s; onStderr?.(s); });
    cp.on("error", (e) => { clearInterval(timer); reject(e); });
    cp.on("close", (code) => { clearInterval(timer); if (stopped) reject(new Error("cancelled")); else resolve({ code, out, err }); });
  });
}
function needFfmpeg() {
  const ff = ffmpegPaths();
  if (!ff || !ff.ffprobe) throw fail("no-ffmpeg", "ffmpeg is not installed");
  return ff;
}
/** ffmpeg's `-progress pipe:1` stream → percent of `durationMs`. */
function ffProgress(durationMs, onProgress) {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m && durationMs) onProgress?.(Math.min(99, Math.round(Number(m[1]) / 1000 / durationMs * 100)));
    }
  };
}

const TEXT_SUBS = new Set(["subrip", "ass", "ssa", "webvtt", "mov_text", "text", "microdvd", "subviewer", "subviewer1", "jacosub",
  "realtext", "sami", "stl", "mpl2", "pjs", "vplayer", "eia_608"]);

/** What a media file holds: duration (ms), the video stream, audio streams, subtitle streams (`text` = readable as text). */
export async function probe(file) {
  const ff = needFfmpeg();
  const r = await run(ff.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  if (r.code !== 0) throw fail("tool-failed", "ffprobe: " + (r.err.trim().split("\n").pop() || "cannot read the file"));
  const j = JSON.parse(r.out || "{}");
  const st = j.streams || [];
  const tags = (s) => s.tags || {};
  const v = st.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  return {
    duration: Math.round(parseFloat(j.format?.duration || "0") * 1000) || 0,
    container: j.format?.format_name || "",
    video: v ? { index: v.index, codec: v.codec_name, width: v.width, height: v.height } : null,
    audio: st.filter((s) => s.codec_type === "audio").map((s) => ({ index: s.index, codec: s.codec_name, channels: s.channels, lang: tags(s).language || "", title: tags(s).title || "" })),
    subs: st.filter((s) => s.codec_type === "subtitle").map((s) => ({ index: s.index, codec: s.codec_name, lang: tags(s).language || "", title: tags(s).title || "", text: TEXT_SUBS.has(s.codec_name) })),
  };
}

/** A text subtitle stream as cues (ffmpeg converts ASS / mov_text / WebVTT to SRT). */
export async function extractTrack(file, index, { shouldStop } = {}) {
  const ff = needFfmpeg();
  const r = await run(ff.ffmpeg, ["-v", "error", "-i", file, "-map", `0:${index}`, "-f", "srt", "-"], { shouldStop });
  if (r.code !== 0) throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "cannot read the subtitle track"));
  return subs.parseSrt(r.out);
}

/** The audio (one stream, or ffmpeg's default) as 16 kHz mono 16-bit WAV — what whisper.cpp reads. */
export async function extractAudio(file, wav, { audioIndex, durationMs, onProgress, shouldStop } = {}) {
  const ff = needFfmpeg();
  const map = audioIndex != null ? ["-map", `0:${audioIndex}`] : [];
  const r = await run(ff.ffmpeg, ["-v", "error", "-y", "-i", file, "-vn", ...map, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
    "-progress", "pipe:1", "-nostats", wav], { shouldStop, onStdout: ffProgress(durationMs, onProgress) });
  if (r.code !== 0 || !fs.existsSync(wav)) throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "no audio in the file"));
  return wav;
}

/** Speech → [{ start, end, text }] + the language whisper heard. `lang` "auto" lets it detect. */
export async function transcribe(wav, { model, lang = "auto", onProgress, shouldStop } = {}) {
  // a model by its name from the list and a language code: "x/../../y" named any .bin under tools/ (inventory 32)
  if (!knownModel(model)) throw fail("no-model", "unknown Whisper model " + model);
  if (lang && lang !== "auto" && !/^[a-z]{2,3}$/i.test(String(lang))) throw fail("bad-lang", "not a language code: " + lang);
  const wh = whisperPath();
  if (!wh) throw fail("no-whisper", "whisper.cpp is not installed");
  const mp = modelPath(model);
  if (!fs.existsSync(mp)) throw fail("no-model", "the Whisper model " + model + " is not downloaded");
  const outBase = wav.replace(/\.wav$/i, "");
  const threads = String(Math.min(16, Math.max(4, (os.cpus()?.length || 4) - 2)));
  const args = ["-m", mp, "-f", wav, "-l", lang || "auto", "-t", threads, "-oj", "-of", outBase, "-pp"];
  if (fs.existsSync(vadPath())) args.push("--vad", "-vm", vadPath());   // keeps music and silence from becoming "lines"
  const r = await run(wh.exe, args, {
    cwd: path.dirname(wh.exe), shouldStop,
    onStderr: (s) => { for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress?.(Number(m[1])); },
  });
  const json = outBase + ".json";
  if (r.code !== 0 || !fs.existsSync(json)) throw fail("tool-failed", "whisper.cpp: " + (r.err.trim().split("\n").filter((l) => /error|fail/i.test(l)).pop() || "exit " + r.code));
  const j = JSON.parse(fs.readFileSync(json, "utf8"));
  const segments = (j.transcription || []).map((s) => ({ start: s.offsets?.from ?? 0, end: s.offsets?.to ?? 0, text: (s.text || "").trim() }))
    .filter((s) => s.text && !subs.isNoise(s.text) && s.end > s.start);
  return { segments, lang: j.result?.language || (lang !== "auto" ? lang : "") };
}

/** A copy the window can play — H.264 at most 720 p high + AAC, in MP4 — for a file it can't decode (Godot's Theora
 *  `.ogv`, HEVC, an odd container). `video` = the probe's video stream (none → audio only). Written as `<out>.part`,
 *  renamed in only when ffmpeg ended well, like the burn-in. */
export async function makePreview(file, out, { video, durationMs, onProgress, shouldStop } = {}) {
  const ff = needFfmpeg();
  const part = out + ".part";
  // an even height (yuv420p needs one), never upscaled
  const v = video ? ["-map", `0:${video.index}`, "-map", "0:a:0?", "-vf", "scale=-2:'min(720,trunc(ih/2)*2)'",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p"] : ["-map", "0:a:0", "-vn"];
  let r;
  try {
    r = await run(ff.ffmpeg, ["-v", "error", "-y", "-i", file, ...v, "-c:a", "aac", "-b:a", "128k", "-ac", "2",
      "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-f", "mp4", part],
    { shouldStop, onStdout: ffProgress(durationMs, onProgress) });
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  if (r.code !== 0 || !fs.existsSync(part)) {
    fs.rmSync(part, { force: true });
    throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "exit " + r.code));
  }
  fs.renameSync(part, out);
  return out;
}

/** One frame of the video at `atMs` as a JPEG `width` pixels wide — the Video page's list shows it. `video` = the probe's
 *  video stream. Seeks before opening (fast: from the nearest keyframe); a point past the end gives no frame, so then the
 *  first one. Written as `<out>.part`, renamed in only when ffmpeg made it. */
export async function grabFrame(file, out, { atMs = 0, video, width = 320 } = {}) {
  const ff = needFfmpeg();
  const part = out + ".part";
  const grab = (ms) => run(ff.ffmpeg, ["-v", "error", "-y", ...(ms > 0 ? ["-ss", (ms / 1000).toFixed(3)] : []), "-i", file,
    "-map", `0:${video?.index ?? "v:0"}`, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "5", "-f", "image2", "-c:v", "mjpeg",
    "-update", "1", part]);
  const made = () => { try { return fs.statSync(part).size > 0; } catch { return false; } };
  let r = await grab(atMs);
  if ((r.code !== 0 || !made()) && atMs > 0) r = await grab(0);
  if (r.code !== 0 || !made()) {
    fs.rmSync(part, { force: true });
    throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "no frame"));
  }
  fs.renameSync(part, out);
  return out;
}

/** A copy of `file` with the ASS subtitles drawn into the picture: H.264 + AAC in MP4, whatever the input was. */
export async function burnIn(file, assFile, out, { durationMs, onProgress, shouldStop } = {}) {
  const ff = needFfmpeg();
  // Written beside it as `<out>.part` (the export list leaves `.part` out) and renamed in only when ffmpeg ended well: a
  // cancelled or failed burn-in wrote over the last good copy with a cut-off one, listed as an export (DEF-188).
  // `-f mp4`: the name no longer says the format.
  const part = out + ".part";
  // The filter reads the .ass by a bare name from cwd: Windows drive letters and backslashes need escaping in a
  // filtergraph, a plain name does not. Then a pixel of border to an even size: yuv420p needs one — a 321×241 video gave
  // no frame at all ("Nothing was written", 2026-12-11); the subtitles are drawn first, at the video's own size (PlayRes).
  let r;
  try {
    r = await run(ff.ffmpeg, ["-v", "error", "-y", "-i", file, "-vf", `subtitles=${path.basename(assFile)},pad=ceil(iw/2)*2:ceil(ih/2)*2`,
      "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-f", "mp4", part],
    { cwd: path.dirname(assFile), shouldStop, onStdout: ffProgress(durationMs, onProgress) });
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  if (r.code !== 0 || !fs.existsSync(part)) {
    fs.rmSync(part, { force: true });
    throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "exit " + r.code));
  }
  fs.renameSync(part, out);
  return out;
}

/** A copy of `file` with the ASS subtitles as a track a player can switch on and off: MKV, every video and audio stream
 *  COPIED (no re-encoding — seconds, not minutes), the subtitles the default track, tagged with their language (ISO 639-2)
 *  and title. The source's own subtitle / data streams are left out (an MP4's mov_text and timecode tracks can't be copied
 *  into MKV). `.part` + rename, like the burn-in. */
export async function muxSubs(file, assFile, out, { lang = "und", title = "", durationMs, onProgress, shouldStop } = {}) {
  const ff = needFfmpeg();
  const part = out + ".part";
  let r;
  try {
    r = await run(ff.ffmpeg, ["-v", "error", "-y", "-i", file, "-i", assFile, "-map", "0:v?", "-map", "0:a?", "-map", "1:0",
      "-c", "copy", "-metadata:s:s:0", `language=${lang}`, ...(title ? ["-metadata:s:s:0", `title=${title}`] : []),
      "-disposition:s:0", "default", "-progress", "pipe:1", "-nostats", "-f", "matroska", part],
    { shouldStop, onStdout: ffProgress(durationMs, onProgress) });
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  if (r.code !== 0 || !fs.existsSync(part)) {
    fs.rmSync(part, { force: true });
    throw fail("tool-failed", "ffmpeg: " + (r.err.trim().split("\n").pop() || "exit " + r.code));
  }
  fs.renameSync(part, out);
  return out;
}
