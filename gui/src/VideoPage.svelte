<script>
  // Video → subtitles (src/media/), three panes (the author's call, 2026-12-08): a slim list of the videos on the left
  // (+ Video, a gear → the tools in a dialog), the video in the middle — a drop zone while none is
  // open, else the player with the subtitles drawn over it as the export will (VideoPlayer) and Export / ⋯ above it —, and
  // the subtitles on the right (VideoCues: time, original, translation edited in place), or, before there are any, how to
  // get them (a text subtitle track, or speech recognized by whisper.cpp). A video dropped on the window is opened where
  // it lies: the desktop app hands the page its path (lib/drop.js). A video the window can't decode (Godot's Theora, HEVC)
  // gets a copy for viewing (H.264 ≤ 720p, in the project's folder). Exports go to the project's own folder.
  import { onMount, onDestroy } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson, pollJob } from "./lib/api.js";
  import { notifyError, toast, confirmDialog } from "./lib/notify.js";
  import { mediaSel, editorCtx, view } from "./stores.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { resizer } from "./lib/resize.js";
  import { onFileDrop, dragging, pathName } from "./lib/drop.js";
  import { isRussian } from "@core/translate/russian.mjs";
  import MediaTools from "./MediaTools.svelte";
  import VideoPlayer from "./VideoPlayer.svelte";
  import VideoCues from "./VideoCues.svelte";
  import ContextMenu from "./ContextMenu.svelte";

  let list = [], cur = null, tools = null, opening = false, showTools = false;
  let cues = [], cueFile = "", redo = false;                // the right pane: the cues, or (redo / none) how to get them
  let src = "whisper", lang = "auto", audio = null;          // how to get the lines
  // video id → { pct } while its job runs; the shown video's own only — one global run showed video A's progress and Cancel
  // on video B, and B's own job was never followed (DEF-179)
  let textRuns = {}, burnRuns = {}, prevRuns = {}, selSeq = 0;
  $: textRun = cur ? textRuns[cur.id] || null : null;
  $: burnRun = cur ? burnRuns[cur.id] || null : null;
  $: prevRun = cur ? prevRuns[cur.id] || null : null;
  const without = (m, id) => { const n = { ...m }; delete n[id]; return n; };
  let formats = { srt: true, vtt: false, ass: false };
  let target = "uk";                                        // the translation shown and exported (the editor can make others)
  // the subtitles' look — the player shows it, the .ass and the video copies keep it (subs.mjs subLook)
  let style = { size: getPref("lf.subSize", "m"), position: getPref("lf.subPos", "bottom"), color: getPref("lf.subColor", "#ffffff"),
    back: getPref("lf.subBack", "outline"), backColor: getPref("lf.subBackColor", "#000000") };
  $: setPref("lf.subSize", style.size);
  $: setPref("lf.subPos", style.position);
  $: setPref("lf.subColor", style.color);
  $: setPref("lf.subBack", style.back);
  $: setPref("lf.subBackColor", style.backColor);
  const TEXT_COLORS = [["#ffffff", "vid.c.white"], ["#ffe14d", "vid.c.yellow"], ["#7fe3ff", "vid.c.cyan"]];
  // the right pane: the transcript (the recognized text, fixed in place) or the translation — the author's call, 2026-12-08
  let panel = getPref("lf.vidMode", "tr") === "src" ? "src" : "tr";
  $: setPref("lf.vidMode", panel);
  $: srcMode = panel === "src" || !!cur?.russian;
  // the player's volume, 0–300 % (above 100 = louder than the video's maximum — VideoPlayer). The pref held only the
  // boost (100–300) before the player had its own bar; those values mean the same now.
  const volPref = Number(getPref("lf.vidGain", "100"));
  let volPct = Number.isFinite(volPref) ? Math.min(300, Math.max(0, volPref)) : 100;
  $: setPref("lf.vidGain", String(volPct));
  let lookOpen = false;
  let show = getPref("lf.subShow", "tr");                   // the subtitles over the video: tr | src | off
  $: setPref("lf.subShow", show);
  let player, time = 0, paused = true, cantPlay = null, exportOpen = false, menu = null;
  // the overlay: in the transcript there is no translation to show
  $: overlay = srcMode && show === "tr" ? "src" : show;
  const SIDE_MIN = 300, SIDE_DEF = 380;
  let sideEl, sideW = Number(getPref("lf.vidSideW", 0)) || 0;
  // the list and the subtitles fold to a strip, the video takes the room (the author, 2026-12-08)
  let listOpen = getPref("lf.vidList", "1") !== "0", sideOpen = getPref("lf.vidSide", "1") !== "0";
  $: setPref("lf.vidList", listOpen ? "1" : "0");
  $: setPref("lf.vidSide", sideOpen ? "1" : "0");
  const poll = new AbortController();
  onDestroy(() => poll.abort());
  const isAbort = (e) => e?.name === "AbortError";
  // a video's refusal worded by its code (DEF-200): the server's English only for a code without words here; a tool's
  // own failure is shown inside a sentence (`{e}` = its words)
  const ERR = { "no-russian": "vid.noRussian", "file-gone": "vid.err.fileGone", "not-text-track": "vid.err.notText",
    "track-empty": "vid.err.trackEmpty", "no-speech": "vid.err.noSpeech", "no-lines": "vid.err.noLines", "no-video": "vid.err.noVideo",
    "no-ffmpeg": "vid.err.noFfmpeg", "no-whisper": "vid.err.noWhisper", "no-model": "vid.err.noModel", "tool-failed": "vid.err.tool" };
  const errText = (x) => { const msg = x?.message ?? x?.error ?? ""; return ERR[x?.code] ? $t(ERR[x.code], { e: msg }) : msg; };

  const dur = (ms) => { const s = Math.round((ms || 0) / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`; };
  const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

  async function loadList() { try { list = (await getJson(`/api/media/list?target=${encodeURIComponent(target)}`)).media || []; } catch { list = []; } }
  async function loadTools() { try { tools = await getJson("/api/media/status"); } catch { tools = null; } }
  let wModel = getPref("lf.whisperModel", "");
  function toolsChanged(e) { tools = e.detail; wModel = getPref("lf.whisperModel", ""); }
  // only the LAST read's answer: two reloads in a row (two cue edits saved) may answer out of order
  let cuesSeq = 0;
  async function loadCues(id) {
    const my = ++cuesSeq;
    try { const v = await getJson(`/api/media/cues?id=${encodeURIComponent(id)}&target=${encodeURIComponent(target)}`); if (my === cuesSeq && cur?.id === id) { cues = v.cues || []; cueFile = v.file || ""; } }
    catch { if (my === cuesSeq && cur?.id === id) cues = []; }
  }
  async function select(id, keepPlace = false) {
    mediaSel.set(id);
    const seq = ++selSeq;                                   // two quick clicks: only the last one's answer is shown
    let got;
    try { got = await getJson(`/api/media/get?id=${encodeURIComponent(id)}&target=${encodeURIComponent(target)}`); }
    catch (e) { if (seq === selSeq) { cur = null; notifyError(e.message); } return; }
    if (seq !== selSeq) return;
    const other = cur?.id !== id;
    cur = got;
    if (cur.locales?.length && !cur.locales.includes(target)) { target = cur.locales.includes("uk") ? "uk" : cur.locales[0]; return select(id, keepPlace); }
    if (other) {
      cantPlay = null; redo = false; exportOpen = false; cues = [];
      // a Russian track can be a transcript (never translated), but another is the default pick
      const tracks = (cur.probe?.subs || []).filter((s) => s.text).sort((a, b) => isRussian(a.lang) - isRussian(b.lang));
      src = cur.origin?.kind === "track" ? String(cur.origin.index) : tracks.length && !cur.origin ? String(tracks[0].index) : "whisper";
      audio = cur.probe?.audio?.[0]?.index ?? null;
    }
    if (cur.preview) cantPlay = null;
    await loadCues(id);
    if (!keepPlace) reattach(id);
  }
  let offDrop;
  onMount(async () => {
    offDrop = onFileDrop(takeDrop);
    loadTools(); await loadList();
    if ($mediaSel) select($mediaSel);
  });
  onDestroy(() => offDrop?.());

  // ── opening: the file dialog, or files dropped on the window ──
  const MEDIA = /\.(mp4|m4v|webm|mkv|mov|avi|wmv|ogv|ogg|oga|opus|mpg|mpeg|ts|m2ts|mts|flv|bik|mp3|m4a|aac|wav|flac|wma)$/i;
  const NO_READ = /\.(bk2|usm)$/i;                          // Bink 2, CRI USM: ffmpeg doesn't read them
  async function openPaths(paths) {
    if (!tools?.ffmpeg) { toast($t("vid.needFfmpeg"), "info"); showTools = true; return; }
    opening = true;
    let last = null;
    for (const p of paths) {
      try { last = await postJson("/api/media/open", { path: p }); }
      catch (e) { notifyError($t("vid.openFailed", { name: pathName(p), e: errText(e) })); }
    }
    opening = false;
    await loadList();
    if (!last) return;
    await select(last.id);
    // Transcript mode: a video opened without lines is transcribed at once (the language detected) — the author's ask
    if (panel === "src" && cur?.id === last.id && !cur.lines && !textRuns[cur.id] && cur.exists && (src !== "whisper" || canWhisper)) makeText();
  }
  async function openFile() {
    if (!tools?.ffmpeg) { showTools = true; return; }
    try {
      const r = await getJson("/api/media/pick-file");
      if (r.path) await openPaths([r.path]);
    } catch (e) { notifyError(errText(e)); }
  }
  async function takeDrop({ paths, files }) {
    const vids = paths.filter((p) => MEDIA.test(p)), bad = paths.filter((p) => NO_READ.test(p));
    if (bad.length) toast($t("vid.unreadable", { names: bad.map(pathName).join(", ") }), "warning", 8000);
    if (vids.length) { openPaths(vids); return true; }
    if (bad.length) return true;
    // a browser: the file comes without its path, and the server opens videos where they lie
    if (files.some((f) => MEDIA.test(f.name) || NO_READ.test(f.name))) { toast($t("vid.dropBrowser"), "info", 9000); return true; }
    return false;
  }

  async function removeCur() {
    if (!cur || !(await confirmDialog($t("vid.removeConfirm", { name: cur.name })))) return;
    try { await postJson("/api/media/remove", { id: cur.id }); }
    catch (e) { return notifyError(e.code === "job-running" ? $t("vid.removeRunning") : e.message); }   // DEF-194
    selSeq++;                                               // a select() still on its way must not bring it back
    mediaSel.set(null); cur = null; cues = []; loadList();
  }

  // ── the lines ──
  $: textTracks = (cur?.probe?.subs || []).filter((s) => s.text);
  $: imageTracks = (cur?.probe?.subs || []).filter((s) => !s.text);
  $: installed = (tools?.models || []).filter((m) => m.installed);
  $: model = installed.find((m) => m.name === wModel)?.name || installed[0]?.name || "";
  // the model is picked where it is used; the tools dialog and Settings → Video read the same pref
  function pickModel(name) { wModel = name; setPref("lf.whisperModel", name); }
  $: hwDesc = tools?.whisper?.variant === "cuda" ? $t("vid.whisperGpu") : tools?.whisper?.variant === "cpu" ? $t("vid.whisperCpu") : $t("vid.whisperDesc");
  $: canWhisper = !!(tools?.ffmpeg && tools?.whisper && model);
  $: canTrack = !!tools?.ffmpeg;
  async function makeText() {
    if (!cur) return;
    if (cur.lines && !(await confirmDialog($t("vid.redoConfirm")))) return;
    const id = cur.id;                                      // another video clicked while the request goes: this one's job
    const body = src === "whisper" ? { id, model, lang, audio } : { id, track: Number(src) };
    try { await postJson("/api/media/text", body); } catch (e) { return notifyError(errText(e)); }
    followText(id);
  }
  async function follow(kind, id, runs, set, done) {
    set({ ...runs(), [id]: { pct: 0 } });
    try {
      const s = await pollJob(`/api/media/${kind}-progress?id=${encodeURIComponent(id)}`, (x) => set({ ...runs(), [id]: { pct: x.percent || 0 } }), { signal: poll.signal, intervalMs: 800, maxMs: 6 * 3600e3 });
      set(without(runs(), id));
      if (s.error) { if (s.error !== "cancelled") notifyError(errText(s)); }
      else done?.(s);
    } catch (e) { set(without(runs(), id)); if (isAbort(e)) return; notifyError(errText(e)); }
    if ($mediaSel === id) select(id, true);
  }
  const followText = (id) => follow("text", id, () => textRuns, (v) => (textRuns = v), (s) => { redo = false; toast($t("vid.textDone", { n: s.result?.lines ?? 0 }), "success"); loadList(); });
  const followBurn = (id) => follow("burn", id, () => burnRuns, (v) => (burnRuns = v), (s) => toast($t("vid.burnDone", { file: s.result?.file || "" }), "success"));
  const followPrev = (id) => follow("preview", id, () => prevRuns, (v) => (prevRuns = v), () => { if ($mediaSel === id) cantPlay = null; });
  // A job started before this page was (re)opened keeps running on the server: show it again.
  async function reattach(id) {
    for (const [kind, fn, runs] of [["text", followText, () => textRuns], ["burn", followBurn, () => burnRuns], ["preview", followPrev, () => prevRuns]]) {
      const s = await getJson(`/api/media/${kind}-progress?id=${encodeURIComponent(id)}`).catch(() => null);
      if (s && s.total != null && !s.finished && !runs()[id]) fn(id);
    }
  }
  const cancel = (kind) => cur && postJson("/api/media/cancel", { job: `media-${kind}:${cur.id}` }).catch(() => {});

  // ── the player ──
  $: streamUrl = cur?.exists ? `/api/media/stream?id=${encodeURIComponent(cur.id)}${cur.preview ? "&kind=preview" : ""}` : "";
  $: codec = [cur?.probe?.video?.codec, cur?.probe?.container?.split(",")[0]].filter(Boolean).join(" · ");
  // one string: a leading space inside an {#if} block is dropped ("1:50· 1920×1080")
  $: metaLine = cur ? [dur(cur.probe?.duration), cur.probe?.video ? `${cur.probe.video.width}×${cur.probe.video.height}` : "", codec,
    cur.probe?.audio?.length > 1 ? $t("vid.audioN", { n: cur.probe.audio.length }) : "", cur.preview ? $t("vid.previewOn") : ""].filter(Boolean).join(" · ") : "";
  const rowMeta = (m, run) => [dur(m.probe?.duration), run ? `${run.pct}%…` : m.lines ? `${m.progress?.percent ?? 0}%` : ""].filter(Boolean).join(" · ");
  // a frame of each video for the list and the folded strip (`/api/media/thumb`, made by ffmpeg on the first ask; `thumb`
  // = the file's stamp, so a changed file gets a new address). None, or one that failed → an icon (`noThumb`).
  let noThumb = {};
  // `$:` so the markup follows `noThumb` (a plain function hides it from Svelte's tracking)
  // eslint-disable-next-line svelte/no-reactive-functions -- deliberate: the markup must re-run when `noThumb` changes
  $: thumbUrl = (m) => (m.thumb && !noThumb[m.id] ? `/api/media/thumb?id=${encodeURIComponent(m.id)}&v=${m.thumb}` : "");
  const thumbFailed = (id) => (noThumb = { ...noThumb, [id]: true });
  function unplayable(e) { if (!cur?.preview) cantPlay = e.detail.code; }
  async function makePreview() {
    const id = cur.id;
    try { await postJson("/api/media/preview", { id }); } catch (e) { return notifyError(errText(e)); }
    followPrev(id);
  }
  const seek = (ms) => player?.seek(ms, true);
  const focusCue = (e) => { if (paused) player?.seek(e.detail.start); };   // paused: the picture shows the line being translated

  // ── translate in the editor, export ──
  function toEditor() { editorCtx.set({ appid: cur.id, name: cur.name, media: true }); view.set("editor"); }
  let saveTimer;
  function cueSaved() { clearTimeout(saveTimer); saveTimer = setTimeout(loadList, 800); }    // the list's percent
  onDestroy(() => clearTimeout(saveTimer));
  $: chosen = Object.keys(formats).filter((k) => formats[k]);
  $: which = srcMode ? "source" : undefined;
  async function exportSubs() {
    const id = cur.id;
    try {
      const r = await postJson("/api/media/export", { id, target, formats: chosen, style, which });
      toast(r.untranslated ? $t("vid.exportedPart", { n: r.files.length, u: $fmtNum(r.untranslated) }) : $t("vid.exported", { n: r.files.length }), r.untranslated ? "info" : "success");
    } catch (e) { notifyError(errText(e)); }
    if ($mediaSel === id) select(id, true);                // its saved files; another video shown by now is left as it is
  }
  async function burn(soft = false) {
    const id = cur.id;
    try { await postJson("/api/media/burn", { id, target, style, which, soft }); } catch (e) { return notifyError(errText(e)); }
    followBurn(id);
  }
  async function saveTo(file) {
    try {
      const r = await postJson("/api/media/save-to", { id: cur.id, file, title: $t("vid.saveToTitle") });
      if (!r.cancelled) toast($t("vid.savedTo", { path: r.path }), "success", 7000);
    } catch (e) { notifyError(errText(e)); }
  }
  // a cue's text fixed: its line (key) is another now — read the cues again, and the list's percent
  function srcSaved() { if (cur) select(cur.id, true); cueSaved(); }
  const openDir = (dir) => postJson("/api/open-folder", { dir }).catch((e) => notifyError(e.message));
  const parentDir = (p) => String(p || "").replace(/[\\/][^\\/]*$/, "");
  function openMenu(e) { const r = e.currentTarget.getBoundingClientRect(); menu = { x: r.right - 220, y: r.bottom + 4 }; }
  $: menuItems = cur ? [
    { id: "reveal", label: $t("vid.reveal"), disabled: !cur.exists },
    { id: "exports", label: $t("vid.exportDir"), disabled: !cur.exports?.length },
    ...(cur.lines ? [{ id: "redo", label: $t("vid.again") }] : []),
    { sep: true },
    { id: "remove", label: $t("vid.remove"), danger: true },
  ] : [];
  function menuPick(id) {
    if (id === "reveal") openDir(parentDir(cur.path));
    else if (id === "exports") openDir(cur.exportDir);
    else if (id === "redo") redo = true;
    else if (id === "remove") removeCur();
  }
  // the player's keys, as video players have them: F fullscreen, Space / K play-pause, ← / → 5 s, M sound — not while
  // typing, and Space / arrows not on a control (a button takes Space itself, a slider the arrows), nor under a dialog
  const PLAYER_KEYS = { f: "fs", k: "play", " ": "play", m: "mute", arrowleft: "back", arrowright: "fwd" };
  function onKey(e) {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
    const act = PLAYER_KEYS[e.key?.toLowerCase()];
    const onControl = !!e.target?.closest?.("button, a, [role=button], [role=slider], [role=menuitem], [role=menuitemradio], [role=menu]");
    const inDialog = !!e.target?.closest?.("[role=dialog], [role=alertdialog]");
    if (act && !typing && !inDialog && !e.ctrlKey && !e.metaKey && !e.altKey && player && !showTools && (act === "fs" || act === "mute" || !onControl)) {
      e.preventDefault();
      if (act === "fs") return player.toggleFullscreen();
      if (act === "play") return player.togglePlay();
      if (act === "mute") return player.toggleMute();
      return player.skip(act === "back" ? -5000 : 5000);
    }
    if (e.key !== "Escape") return;
    if (showTools) showTools = false;
    else if (exportOpen) exportOpen = false;
    else if (lookOpen) lookOpen = false;
  }
  function outside(node) {                                  // a popover (Export, Look) closes on a click elsewhere
    const f = (e) => { if (!node.parentElement?.contains(e.target)) { exportOpen = false; lookOpen = false; } };
    // added after the click that opened it; a popover closed before that tick must not leave the listener behind
    const t = setTimeout(() => document.addEventListener("pointerdown", f, true));
    return { destroy: () => { clearTimeout(t); document.removeEventListener("pointerdown", f, true); } };
  }

  // the tools: a gear beside + Video (the author's call, 2026-12-08 — a status line at the list's foot was out of the way);
  // a dot and its tooltip say what is missing
  $: toolsOk = !!(tools?.ffmpeg && canWhisper);
  $: toolsTip = !tools || toolsOk ? $t("media.title") : `${$t("media.title")}: ${!tools.ffmpeg ? $t("vid.toolsNone") : $t("vid.toolsNoSpeech")}`;
  const LANGS = ["auto", "en", "ja", "ko", "zh", "de", "fr", "es", "it", "pt", "pl", "uk"];   // never Russian (russian.mjs)
</script>

<svelte:window on:keydown={onKey} />

<div class="vp">
  {#if !listOpen}
  <aside class="strip" aria-label={$t("vid.list")}>
    <button class="gbtn btn-icon" on:click={() => (listOpen = true)} aria-label={$t("vid.listOpen")} title={$t("vid.listOpen")}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 17 5-5-5-5M13 17l5-5-5-5"/></svg></button>
    <button class="pbtn btn-icon" on:click={openFile} disabled={opening} aria-label={$t("vid.open")} title={$t("vid.open")}>
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>
    <button class="sbtn btn-icon gear" class:warn={tools && !toolsOk} on:click={() => (showTools = true)} aria-label={toolsTip} title={toolsTip}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      {#if tools && !toolsOk}<span class="gdot" aria-hidden="true"></span>{/if}</button>
    {#if list.length}
      <div class="slist">
        {#each list as m (m.id)}
          <button class="sth" class:on={cur?.id === m.id} aria-current={cur?.id === m.id ? "true" : undefined} aria-label={m.name}
            data-tip="{m.name} · {rowMeta(m, textRuns[m.id])}" on:click={() => select(m.id)}>
            {#if thumbUrl(m)}
              <img src={thumbUrl(m)} alt="" loading="lazy" on:error={() => thumbFailed(m.id)} />
            {:else}
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                {#if m.probe?.video}<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>{:else}<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>{/if}
              </svg>
            {/if}
            {#if textRuns[m.id]}<span class="sdot" aria-hidden="true"></span>{/if}
          </button>
        {/each}
      </div>
    {/if}
  </aside>
  {:else}
  <aside class="rail" aria-label={$t("vid.list")}>
    <div class="railtop">
      <button class="pbtn add" on:click={openFile} disabled={opening} title={$t("vid.open")}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        {$t("vid.add")}</button>
      <button class="sbtn btn-icon gear" class:warn={tools && !toolsOk} on:click={() => (showTools = true)} aria-label={toolsTip} title={toolsTip}>
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        {#if tools && !toolsOk}<span class="gdot" aria-hidden="true"></span>{/if}</button>
      <button class="gbtn btn-icon fold" on:click={() => (listOpen = false)} aria-label={$t("vid.listFold")} title={$t("vid.listFold")}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 17-5-5 5-5M11 17l-5-5 5-5"/></svg></button>
    </div>
    <div class="vlist">
      {#each list as m (m.id)}
        <button class="vrow" class:on={cur?.id === m.id} aria-current={cur?.id === m.id ? "true" : undefined} data-tip={m.name} data-tip-delay="600"
          on:click={() => select(m.id)}>
          <span class="vth" aria-hidden="true">
            {#if thumbUrl(m)}
              <img src={thumbUrl(m)} alt="" loading="lazy" on:error={() => thumbFailed(m.id)} />
            {:else}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                {#if m.probe?.video}<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>{:else}<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>{/if}
              </svg>
            {/if}
          </span>
          <span class="vtx">
            <span class="vname">{m.name}</span>
            <span class="vmeta">{rowMeta(m, textRuns[m.id])}</span>
          </span>
        </button>
      {:else}
        <p class="empty">{$t("vid.none")}</p>
      {/each}
    </div>
  </aside>
  {/if}

  <div class="stage">
    {#if !cur}
      <div class="drop" class:hot={$dragging}>
        <svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4.5-2.5z"/></svg>
        <h2>{$t("vid.dropTitle")}</h2>
        {#if tools && !tools.ffmpeg}
          <p class="sub">{$t("vid.needTools")}</p>
          <button class="pbtn" on:click={() => (showTools = true)}>{$t("vid.setup")}</button>
        {:else}
          <p class="sub">{$t("vid.dropOr")} <button class="linkbtn" on:click={openFile} disabled={opening}>{$t("vid.choose")}</button></p>
          <p class="dim small">{$t("vid.dropFormats")}</p>
        {/if}
        <ol class="how"><li>{$t("vid.how1")}</li><li>{$t("vid.how2")}</li><li>{$t("vid.how3")}</li></ol>
      </div>
    {:else}
      <header class="mhead">
        <div class="mtitle" title={cur.path}><h2>{cur.name}</h2>
          <span class="dim small">{metaLine}</span></div>
        {#if cues.length}
          <div class="seg" role="group" aria-label={$t("vid.show")}>
            {#if !srcMode}<button aria-pressed={overlay === "tr"} on:click={() => (show = "tr")}>{$t("vid.show.tr")}</button>{/if}
            <button aria-pressed={overlay === "src"} on:click={() => (show = "src")}>{$t("vid.show.src")}</button>
            <button aria-pressed={overlay === "off"} on:click={() => (show = "off")}>{$t("vid.show.off")}</button>
          </div>
          <div class="exwrap">
            <button class="sbtn btn-sm" aria-expanded={lookOpen} on:click={() => { lookOpen = !lookOpen; exportOpen = false; }}>
              {$t("vid.look")} <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></button>
            {#if lookOpen}
              <div class="pop" use:outside role="dialog" aria-label={$t("vid.look")}>
                <div class="opts">
                  <label>{$t("vid.size")}<select bind:value={style.size}><option value="s">{$t("vid.sizeS")}</option><option value="m">{$t("vid.sizeM")}</option><option value="l">{$t("vid.sizeL")}</option></select></label>
                  <label>{$t("vid.pos")}<select bind:value={style.position}><option value="bottom">{$t("vid.bottom")}</option><option value="top">{$t("vid.top")}</option></select></label>
                </div>
                <fieldset class="swatches"><legend>{$t("vid.color")}</legend>
                  {#each TEXT_COLORS as [hex, key] (hex)}
                    <button class="swatch" style:background={hex} aria-label={$t(key)} title={$t(key)} aria-pressed={style.color === hex} on:click={() => (style.color = hex)}></button>
                  {/each}
                  <input type="color" class="cpick" bind:value={style.color} aria-label={$t("vid.colorPick")} title={$t("vid.colorPick")} />
                </fieldset>
                <div class="opts">
                  <label>{$t("vid.back")}<select bind:value={style.back}><option value="outline">{$t("vid.back.outline")}</option><option value="box">{$t("vid.back.box")}</option><option value="solid">{$t("vid.back.solid")}</option></select></label>
                  <label>{style.back === "outline" ? $t("vid.olColor") : $t("vid.boxColor")}<input type="color" class="cpick" bind:value={style.backColor} /></label>
                </div>
                <p class="dim small">{$t("vid.lookHint")}</p>
              </div>
            {/if}
          </div>
        {/if}
        <div class="exwrap">
          <button class="sbtn btn-sm" aria-expanded={exportOpen} disabled={!cur.lines} title={cur.lines ? "" : $t("vid.s2wait")} on:click={() => { exportOpen = !exportOpen; lookOpen = false; }}>
            {$t("vid.s3")} <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></button>
          {#if exportOpen}
            <div class="pop" use:outside role="dialog" aria-label={$t("vid.s3")}>
              <p class="dim small">{srcMode ? $t("vid.exSrc") : $t("vid.exTr", { lang: target })}</p>
              <fieldset class="fmts"><legend>{$t("vid.formats")}</legend>
                <label><input type="checkbox" bind:checked={formats.srt} /> .srt</label>
                <label><input type="checkbox" bind:checked={formats.vtt} /> .vtt</label>
                <label><input type="checkbox" bind:checked={formats.ass} /> .ass</label></fieldset>
              <div class="acts"><button class="pbtn btn-sm" on:click={exportSubs} disabled={!chosen.length}>{$t("vid.export")}</button></div>
              {#if !burnRun}
                <div class="copies">
                  <span class="chead">{$t("vid.copies")}</span>
                  <button class="sbtn btn-sm" on:click={() => burn(true)} disabled={!cur.exists || !tools?.ffmpeg}>{$t("vid.soft")}</button>
                  <span class="dim small">{$t("vid.softHint")}</span>
                  <button class="sbtn btn-sm" on:click={() => burn(false)} disabled={!cur.exists || !cur.probe?.video || !tools?.ffmpeg}>{$t("vid.burn")}</button>
                  <span class="dim small">{$t("vid.burnHint")}</span>
                </div>
              {:else}
                <div class="run" role="status"><span>{$t("vid.burning")}</span><span class="mono">{burnRun.pct}%</span>
                  <div class="bar"><span style:width="{burnRun.pct}%"></span></div><button class="gbtn btn-sm" on:click={() => cancel("burn")}>{$t("modal.cancel")}</button></div>
              {/if}
              {#if cur.exports.length}
                <div class="files">
                  <div class="fhead"><span>{$t("vid.files")}</span><button class="linkbtn" on:click={() => openDir(cur.exportDir)}>{$t("vid.openDir")}</button></div>
                  {#each cur.exports as f (f.file)}
                    <div class="file"><span class="mono">{f.file}</span><span class="dim small">{size(f.size)}</span>
                      <button class="linkbtn" on:click={() => saveTo(f.file)}>{$t("vid.saveTo")}</button></div>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        </div>
        <button class="gbtn btn-sm btn-icon" aria-label={$t("vid.more")} aria-haspopup="menu" on:click={openMenu}>⋯</button>
      </header>
      {#if burnRun && !exportOpen}
        <div class="run" role="status"><span>{$t("vid.burning")}</span><span class="mono">{burnRun.pct}%</span>
          <div class="bar"><span style:width="{burnRun.pct}%"></span></div><button class="gbtn btn-sm" on:click={() => cancel("burn")}>{$t("modal.cancel")}</button></div>
      {/if}

      <div class="screen">
        {#if !cur.exists}
          <div class="gone"><p class="warnbox">{$t("vid.gone")}</p></div>
        {:else}
          <VideoPlayer bind:this={player} bind:time bind:paused bind:volume={volPct} src={streamUrl} {cues} mode={overlay} {style}
            audio={(cur.probe?.audio || []).length > 0} picture={!!cur.probe?.video} on:unplayable={unplayable}>
            {#if cantPlay || prevRun}
              <div class="cant" role="status">
                {#if prevRun}
                  <p>{$t("vid.previewing")}</p>
                  <div class="run"><span class="mono">{prevRun.pct}%</span><div class="bar"><span style:width="{prevRun.pct}%"></span></div>
                    <button class="gbtn btn-sm" on:click={() => cancel("preview")}>{$t("modal.cancel")}</button></div>
                {:else}
                  <p>{$t("vid.cantPlay", { codec: codec || "?" })}</p>
                  <button class="pbtn btn-sm" on:click={makePreview} disabled={!tools?.ffmpeg}>{$t("vid.makePreview")}</button>
                  <p class="dim small">{$t("vid.previewHint")}</p>
                {/if}
              </div>
            {/if}
          </VideoPlayer>
        {/if}
      </div>
    {/if}
  </div>

  {#if cur && !sideOpen}
    <aside class="strip right" aria-label={$t("vid.subs")}>
      <button class="gbtn btn-icon" on:click={() => (sideOpen = true)} aria-label={$t("vid.sideOpen")} title={$t("vid.sideOpen")}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 17-5-5 5-5M11 17l-5-5 5-5"/></svg></button>
      <button class="vlabel" on:click={() => (sideOpen = true)}>{srcMode ? $t("vid.mode.src") : $t("vid.mode.tr")}</button>
    </aside>
  {:else if cur}
    <!-- a focusable separator with aria-valuenow is the ARIA splitter widget; Svelte counts it non-interactive -->
    <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
    <div class="resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-valuenow={sideW || SIDE_DEF}
      aria-label={$t("vid.resize")} data-tip={$t("pane.resizeTip")}
      use:resizer={{ pane: () => sideEl, edge: "left", min: SIDE_MIN, max: () => Math.max(SIDE_MIN, Math.round((sideEl?.parentElement?.offsetWidth || 0) / 2)),
        set: (w) => (sideW = w), save: (w) => setPref("lf.vidSideW", String(w)), reset: () => { sideW = 0; setPref("lf.vidSideW", null); } }}></div>
    <aside class="side" bind:this={sideEl} style:--side-w={sideW ? `${sideW}px` : null}>
      {#if cues.length && !redo && !textRun}
        <VideoCues appid={cur.id} file={cueFile} {target} bind:cues {time} playing={!paused} bind:mode={panel} russian={!!cur.russian} lang={cur.origin?.lang || ""} duration={cur.probe?.duration || 0}
          on:seek={(e) => seek(e.detail)} on:focuscue={focusCue} on:saved={cueSaved} on:srcsaved={srcSaved} on:editor={toEditor}>
          <svelte:fragment slot="actions">
            {#if (cur.locales || []).length > 1}
              <select class="tgt" bind:value={target} on:change={() => select(cur.id, true)} aria-label={$t("ed.tgtLang")}>{#each cur.locales as l}<option value={l}>{l}</option>{/each}</select>
            {/if}
          </svelte:fragment>
          <svelte:fragment slot="close">
            <button class="gbtn btn-icon btn-sm" on:click={() => (sideOpen = false)} aria-label={$t("vid.sideFold")} title={$t("vid.sideFold")}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 17 5-5-5-5M13 17l5-5-5-5"/></svg></button>
          </svelte:fragment>
        </VideoCues>
      {:else}
        <section class="getl">
          <div class="vct"><h2>{cur.lines ? $t("vid.again") : $t("vid.noLinesTitle")}</h2>
            {#if redo && !textRun}<button class="linkbtn" on:click={() => (redo = false)}>{$t("vid.backToSubs")}</button>{/if}
            <span class="grow"></span>
            <button class="gbtn btn-icon btn-sm" on:click={() => (sideOpen = false)} aria-label={$t("vid.sideFold")} title={$t("vid.sideFold")}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 17 5-5-5-5M13 17l5-5-5-5"/></svg></button></div>
          {#if !cur.lines}<p class="sub">{$t("vid.noLinesHint")}</p>{/if}
          {#if cur.lines}<p class="ok">{$t("vid.have", { n: $fmtNum(cur.lines) })} · {cur.origin?.kind === "track" ? $t("vid.fromTrack", { i: cur.origin.index }) : $t("vid.fromWhisper", { model: cur.origin?.model || "", lang: cur.origin?.lang || "?" })}</p>{/if}
          <fieldset class="choices" disabled={!!textRun}>
            <legend class="sr">{$t("vid.s1")}</legend>
            {#each textTracks as s (s.index)}
              <label class="choice" class:on={src === String(s.index)}><input type="radio" bind:group={src} value={String(s.index)} disabled={!canTrack} />
                <span><b>{$t("vid.track", { i: s.index })}</b><span class="desc">{[s.lang, s.title, s.codec].filter(Boolean).join(" · ")}{#if isRussian(s.lang)} · {$t("vid.ruTranscript")}{/if}</span></span></label>
            {/each}
            <label class="choice" class:on={src === "whisper"}><input type="radio" bind:group={src} value="whisper" />
              <span><b>{$t("vid.whisper")}</b><span class="desc">{canWhisper ? hwDesc : $t("vid.whisperNeed")}</span></span></label>
          </fieldset>
          {#if imageTracks.length}<p class="dim small">{$t("vid.imageSubs", { n: imageTracks.length })}</p>{/if}
          {#if src === "whisper"}
            <div class="opts">
              {#if installed.length}
                <div class="mpick">
                  <label>{$t("vid.model")}<select value={model} on:change={(e) => pickModel(e.currentTarget.value)} disabled={!!textRun}>
                    {#each installed as m (m.name)}<option value={m.name}>{m.name}</option>{/each}</select></label>
                  <button class="linkbtn" on:click={() => (showTools = true)}>{$t("vid.models")}</button>
                </div>
              {/if}
              <label>{$t("vid.lang")}<select bind:value={lang} disabled={!!textRun}>{#each LANGS as l}<option value={l}>{l === "auto" ? $t("vid.auto") : l}</option>{/each}</select></label>
              {#if (cur.probe?.audio || []).length > 1}
                <label>{$t("vid.audio")}<select bind:value={audio} disabled={!!textRun}>{#each cur.probe.audio as a (a.index)}<option value={a.index}>#{a.index} {[a.lang, a.title, a.codec].filter(Boolean).join(" · ")}</option>{/each}</select></label>
              {/if}
            </div>
          {/if}
          {#if textRun}
            <div class="run" role="status"><span>{src === "whisper" ? $t("vid.recognizing") : $t("vid.reading")}</span><span class="mono">{textRun.pct}%</span>
              <div class="bar"><span style:width="{textRun.pct}%"></span></div><button class="gbtn btn-sm" on:click={() => cancel("text")}>{$t("modal.cancel")}</button></div>
          {:else}
            <div class="acts"><button class="pbtn" on:click={makeText} disabled={!cur.exists || (src === "whisper" ? !canWhisper : !canTrack)}>{cur.lines ? $t("vid.again") : $t("vid.get")}</button>
              {#if src === "whisper" && !canWhisper}<button class="gbtn" on:click={() => (showTools = true)}>{$t("vid.setup")}</button>{/if}</div>
          {/if}
        </section>
      {/if}
    </aside>
  {/if}

  {#if $dragging}
    <div class="dropveil" aria-hidden="true"><div>{$t("vid.dropHere")}</div></div>
  {/if}
</div>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menuItems} label={cur?.name || ""} on:pick={(e) => menuPick(e.detail)} on:close={() => (menu = null)} />
{/if}

{#if showTools}
  <div class="modal-back" on:click|self={() => (showTools = false)} role="presentation">
    <div class="modal tdlg" role="dialog" aria-modal="true" aria-label={$t("media.title")}>
      <button class="gbtn btn-sm btn-icon tclose" aria-label={$t("modal.close")} on:click={() => (showTools = false)}>✕</button>
      <MediaTools on:change={toolsChanged} />
    </div>
  </div>
{/if}

<style>
  .vp { position: relative; flex: 1; min-height: 0; display: flex; background: var(--bg); }
  /* the list: slim */
  .rail { flex: 0 0 220px; min-height: 0; display: flex; flex-direction: column; gap: 8px; padding: 14px 10px 10px;
    background: var(--panel); border-right: 1px solid var(--border-soft); }
  .railtop { display: flex; gap: 6px; }
  .fold { flex: 0 0 auto; color: var(--text3); }
  /* a folded pane: a strip with its open button */
  .strip { flex: 0 0 48px; min-height: 0; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 14px 0 10px;
    background: var(--panel); border-right: 1px solid var(--border-soft); }
  .strip.right { border-right: 0; border-left: 1px solid var(--border-soft); }
  .strip .gear { flex: 0 0 auto; }
  .vlabel { writing-mode: vertical-rl; padding: 10px 4px; border: 0; background: none; color: var(--text2); font: 500 13px var(--font-ui);
    letter-spacing: .02em; cursor: pointer; filter: none; }
  .vlabel:hover { color: var(--brand-ink); filter: none; }
  .add { flex: 1; min-width: 0; justify-content: center; gap: 6px; }
  .gear { position: relative; flex: 0 0 36px; width: 36px; color: var(--text2); }
  .gear .gdot { position: absolute; top: 4px; right: 4px; width: 8px; height: 8px; border-radius: 999px; background: var(--warn);
    box-shadow: 0 0 0 2px var(--panel); }
  .vlist { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
  .vrow { display: flex; align-items: center; gap: 9px; padding: 6px 8px; border-radius: var(--r-md); border: 0;
    background: transparent; color: var(--text); text-align: left; cursor: pointer; font: 13.5px var(--font-ui); filter: none; }
  .vrow:hover { background: var(--hover); filter: none; }
  .vrow.on { background: var(--hover); box-shadow: inset 3px 0 0 var(--brand); }
  /* a video's frame: 16:9 in the list, a square from its middle in the folded strip; black behind (a player's colour) */
  .vth, .sth { flex: 0 0 auto; display: grid; place-items: center; overflow: hidden; background: #000; color: var(--text3); border-radius: 5px; }
  .vth { width: 64px; height: 36px; }
  .vth img, .sth img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .vtx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .slist { flex: 1; min-height: 0; width: 100%; overflow-y: auto; display: flex; flex-direction: column; align-items: center; gap: 6px;
    padding: 6px 0 2px; margin-top: 2px; border-top: 1px solid var(--border-soft); scrollbar-width: none; }
  .sth { position: relative; width: 36px; height: 36px; padding: 0; border: 0; cursor: pointer; filter: none; opacity: .8;
    transition: opacity .12s; }
  .sth:hover, .sth:focus-visible { opacity: 1; filter: none; }
  .sth.on { opacity: 1; box-shadow: 0 0 0 2px var(--panel), 0 0 0 4px var(--brand); }
  .sth .sdot { position: absolute; top: 3px; right: 3px; width: 7px; height: 7px; border-radius: 999px; background: var(--brand);
    box-shadow: 0 0 0 2px #000; }
  .vname { font-weight: 500; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vmeta { font-size: 12px; color: var(--text3); }
  .empty { margin: 6px 4px; color: var(--text3); font-size: 13px; }
  /* the video */
  .stage { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 12px; padding: 16px 20px 20px; }
  .drop { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 32px; text-align: center;
    border: 2px dashed var(--border-strong); border-radius: var(--r-lg); color: var(--text2); transition: border-color .15s, background .15s; }
  .drop.hot { border-color: var(--brand); background: var(--brand-bg); }
  .drop svg { color: var(--text3); }
  .drop h2 { margin: 0; font-size: 18px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  .how { margin: 18px 0 0; padding-left: 20px; max-width: 520px; text-align: left; color: var(--text3); font-size: 13px; display: flex; flex-direction: column; gap: 4px; }
  .mhead { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .mtitle { flex: 1 1 240px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .mtitle h2 { margin: 0; font-size: 16px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .seg { display: inline-flex; border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; }
  .seg button { height: 30px; padding: 0 10px; border: 0; background: transparent; color: var(--text2); font: 12.5px var(--font-ui); cursor: pointer; filter: none; }
  .seg button + button { border-left: 1px solid var(--border); }
  .seg button[aria-pressed="true"] { background: var(--brand-bg); color: var(--brand-ink); }
  .exwrap { position: relative; }
  .exwrap > .sbtn { display: inline-flex; align-items: center; gap: 6px; }
  .swatches { margin: 0; padding: 0; border: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .swatches legend { font-size: 12.5px; color: var(--text2); margin-bottom: 5px; padding: 0; }
  .swatch { width: 26px; height: 26px; padding: 0; border-radius: 999px; border: 2px solid var(--border-strong); cursor: pointer; filter: none; }
  .swatch[aria-pressed="true"] { border-color: var(--brand); box-shadow: 0 0 0 2px var(--brand-bg); }
  .cpick { width: 44px; height: 30px; padding: 2px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); cursor: pointer; }
  .copies { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 6px 10px; padding-top: 10px; border-top: 1px solid var(--border-soft); }
  .copies .chead { grid-column: 1 / -1; font-size: 12.5px; color: var(--text2); }
  .copies .sbtn { justify-self: start; }
  .file .linkbtn { font-size: 12.5px; flex: 0 0 auto; }
  .pop { position: absolute; right: 0; top: calc(100% + 6px); z-index: 20; width: 360px; display: flex; flex-direction: column; gap: 12px;
    padding: 14px 16px; border-radius: var(--r-lg); border: 1px solid var(--border); background: var(--card); box-shadow: 0 10px 30px rgba(0, 0, 0, .35); }
  .screen { flex: 1; min-height: 0; display: flex; }
  .gone { flex: 1; display: flex; align-items: center; justify-content: center; border-radius: var(--r-md); background: var(--panel); padding: 24px; }
  .cant { position: absolute; inset: 0 0 44px 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 24px;
    text-align: center; background: rgba(0, 0, 0, .72); color: white; }
  .cant p { margin: 0; max-width: 460px; font-size: 13.5px; line-height: 1.5; }
  .cant .dim { color: rgba(255, 255, 255, .65); }
  .cant .run { width: min(360px, 90%); background: rgba(255, 255, 255, .08); border-color: rgba(255, 255, 255, .2); color: white; }
  /* the subtitles */
  .side { flex: 0 0 var(--side-w, 380px); min-width: 0; min-height: 0; background: var(--panel); border-left: 1px solid var(--border-soft); display: flex; flex-direction: column; }
  .getl { display: flex; flex-direction: column; gap: 12px; padding: 16px; overflow-y: auto; }
  .vct { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  .vct h2 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  .tgt { height: 26px; padding: 0 6px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 12.5px; }
  .sub { margin: 0; color: var(--text2); font-size: 13.5px; }
  .ok { margin: 0; color: var(--ok); font-size: 13px; }
  .choices { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 8px; }
  .choice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--border); background: var(--card); cursor: pointer; }
  .choice.on { border-color: var(--brand-line); background: var(--brand-bg); }
  .choice input { margin-top: 3px; accent-color: var(--brand); }
  .choice > span { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .desc { font-size: 12.5px; color: var(--text2); font-weight: 400; overflow-wrap: anywhere; }
  .opts { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 16px; }
  .opts label { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--text2); }
  .mpick { display: flex; align-items: flex-end; gap: 8px; }
  .mpick .linkbtn { height: 32px; font-size: 12.5px; }
  .opts select { height: 32px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 13px; }
  .fmts { margin: 0; padding: 0; border: 0; display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
  .fmts legend { font-size: 12.5px; color: var(--text2); margin-bottom: 5px; padding: 0; }
  .fmts label { display: flex; align-items: center; gap: 6px; font-size: 13.5px; color: var(--text); }
  .fmts input { accent-color: var(--brand); }
  .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .run { display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 6px 12px; padding: 10px 12px; border-radius: var(--r-md);
    background: var(--info-bg); border: 1px solid var(--info-line); font-size: 13px; }
  .run .bar { grid-column: 1 / 3; height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .run .bar span { display: block; height: 100%; background: var(--info); transition: width .3s; }
  .run button { grid-column: 3; grid-row: 1 / 3; }
  .files { display: flex; flex-direction: column; gap: 4px; padding-top: 10px; border-top: 1px solid var(--border-soft); }
  .fhead { display: flex; justify-content: space-between; align-items: center; font-size: 13px; color: var(--text2); }
  .file { display: flex; align-items: baseline; gap: 10px; font-size: 12.5px; }
  .file .mono { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .linkbtn { background: none; border: 0; padding: 0; color: var(--brand-ink); font: inherit; cursor: pointer; filter: none; }
  .linkbtn:hover { text-decoration: underline; filter: none; }
  .warnbox { margin: 0; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--warn-line); background: var(--warn-bg); font-size: 13px; max-width: 520px; }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .dropveil { position: absolute; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; pointer-events: none;
    background: color-mix(in srgb, var(--bg) 70%, transparent); border: 2px dashed var(--brand); border-radius: var(--r-lg); }
  .dropveil div { padding: 14px 22px; border-radius: var(--r-lg); background: var(--brand); color: var(--on-brand); font: 600 15px var(--font-ui); }
  .tdlg { position: relative; width: min(760px, calc(92vw / var(--z))); max-height: calc(88vh / var(--z)); overflow-y: auto; padding: 0; }
  .tdlg :global(.mt) { border: 0; }
  .tdlg :global(.mt .head) { padding-right: 40px; }
  .tclose { position: absolute; top: 12px; right: 12px; z-index: 1; }
  @media (max-width: 1100px) { .rail { flex-basis: 180px; } .side { flex-basis: var(--side-w, 320px); } }
</style>
