<script>
  // The Video page's player: the file streamed by the server in ranges (/api/media/stream — the video itself, or its
  // preview copy) with the subtitles drawn over the PICTURE as the export lays them out (@core/media/subs.mjs `layout`):
  // the translation (an untranslated line shows its original, as in the export) or the original, at the export's size and
  // position (`style`) — so the player is the export's preview. `time` (ms) follows playback frame by frame while it
  // plays. The look (`subLook`: the text's colour, an outline / a box / a solid box and its colour) is the export's too.
  // OUR OWN CONTROLS, not the element's (the author, 2026-12-08): the native bar is the browser's own — a page can't put
  // a button into it, and its fullscreen takes the bare <video>, leaving the subtitles behind; ours sits where players
  // keep it (fullscreen at the bottom right) and fullscreen is the player's BOX. While the bar shows, subtitles at the
  // bottom move up over it; hidden, they sit where the export puts them.
  // `volume` (%, 0 … 300) is the one volume: up to 100 the element's own, above it louder than the video's maximum, like
  // VLC (the author's ask, 2026-12-08): the element's sound goes through Web Audio — a gain, then a soft clipper (see
  // `routeAudio`). Once routed it stays routed (an element can be a source only once; at 100 % and below the sound goes
  // straight through); the context starts on the first play, a browser's rule for sound.
  import { createEventDispatcher, onDestroy } from "svelte";
  import { layout, subLook, BOX_OPACITY } from "@core/media/subs.mjs";
  import { t } from "./lib/i18n.js";

  export let src = "";
  export let cues = [];                 // [{ start, end, text, target }]
  export let mode = "tr";               // tr | src | off
  export let style = { size: "m", position: "bottom" };   // + color, back, backColor (subLook)
  export let volume = 100;              // % 0 … 300 — bound by the page (lf.vidGain)
  export let audio = true;              // the probe found a sound stream: the volume controls are shown
  export let picture = true;            // the probe found a video stream
  export let time = 0;                  // ms — out
  export let paused = true;             // out
  const dispatch = createEventDispatcher();
  let el, raf = 0, vw = 0, vh = 0, bw = 0, bh = 0, dur = 0, buffered = 0;

  /** Play from `ms`; `play` starts it. */
  export function seek(ms, play = false) {
    if (!el) return;
    el.currentTime = Math.max(0, ms) / 1000;
    time = ms;
    if (play) el.play().catch(() => {});
  }
  export function togglePlay() {
    if (!el) return;
    if (el.paused || el.ended) el.play().catch(() => {});
    else el.pause();
  }
  /** ± ms from where it is (the page's ← / →) */
  export function skip(ms) { if (el) seek(Math.min(dur || Infinity, Math.max(0, el.currentTime * 1000 + ms))); }
  let muted = false;
  export function toggleMute() {
    if (muted) muted = false;
    else if (!volume) volume = 100;
    else muted = true;
  }

  $: shown = mode === "off" ? [] : layout(cues.map((c) => ({ start: c.start, end: c.end, text: (mode === "tr" && c.target) || c.text })));
  $: now = shown.find((c) => time >= c.start && time < c.end) || null;
  // the picture's box inside the element (letterboxed: the element's aspect isn't the video's)
  $: rect = fit(bw, bh, vw, vh);
  function fit(W, H, w, h) {
    if (!w || !h) return { x: 0, y: 0, w: W, h: H };
    const s = Math.min(W / w, H / h) || 0;
    return { x: (W - w * s) / 2, y: (H - h * s) / 2, w: w * s, h: h * s };
  }
  // the ASS style's numbers (subs.mjs toAss): text 4.5 / 5.5 / 6.5 % of the picture's height, a 5 % margin, an outline
  $: font = rect.h * ({ s: 0.045, m: 0.055, l: 0.065 }[style?.size] || 0.055);
  $: margin = rect.h * 0.05;
  $: outline = Math.max(1, font * 0.07);
  $: look = subLook(style);
  $: boxed = look.back !== "outline";
  const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
  $: boxBg = boxed ? rgba(look.backColor, look.back === "box" ? BOX_OPACITY : 1) : null;
  // at the bottom: the export's place, or over the bar while it shows (its row and the seek line — not its shade)
  $: subBottom = bh - rect.y - rect.h + margin;
  $: liftTo = barShown ? Math.max(subBottom, ctlH - 14) : subBottom;

  // ── louder than the maximum ──
  // The gain, then a SOFT CLIPPER: the sound passes as it is up to KNEE (−3 dBFS), above it is rounded off towards full
  // scale instead of cut flat (VLC cuts it flat). Not a limiter / compressor: one turns the whole passage down after each
  // loud peak, so a loud video (YouTube's, peaks at full scale) came out only +3 dB louder at 300 % — "it doesn't work"
  // (the author, 2026-12-08; measured: −13.6 → −10.6 dB RMS, where a quiet video gained +8). At 100 % the element's
  // sound goes straight to the speakers, untouched.
  const MAX_GAIN = 3, KNEE = 0.7;
  let actx = null, from = null, gainNode = null, wired = "";
  function softClipCurve() {
    // a WaveShaper reads −1…1 (beyond = its ends), so the boosted sound comes in ÷ MAX_GAIN and the curve scales it back
    const n = 8192, c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = ((i / (n - 1)) * 2 - 1) * MAX_GAIN, a = Math.abs(x);
      c[i] = Math.sign(x) * (a <= KNEE ? a : KNEE + (1 - KNEE) * Math.tanh((a - KNEE) / (1 - KNEE)));
    }
    return c;
  }
  function routeAudio() {
    if (actx || !el) return;
    try {
      actx = new AudioContext();
      from = actx.createMediaElementSource(el);
      gainNode = actx.createGain();
      const down = actx.createGain(), clip = actx.createWaveShaper();
      down.gain.value = 1 / MAX_GAIN;
      clip.curve = softClipCurve(); clip.oversample = "4x";   // oversampled: the rounding adds overtones that would alias
      gainNode.connect(down).connect(clip).connect(actx.destination);
    } catch { actx = null; from = null; gainNode = null; }
  }
  function applyGain(g) {
    const want = g > 1 ? "boost" : "direct";
    if (want !== wired) {
      from.disconnect();
      from.connect(want === "boost" ? gainNode : actx.destination);
      wired = want;
    }
    gainNode.gain.setTargetAtTime(g, actx.currentTime, 0.02);   // no click when the slider moves
  }
  $: vol = Math.min(300, Math.max(0, Number(volume) || 0));
  $: gain = vol > 100 ? vol / 100 : 1;                          // 1 … 3
  $: if (el) { el.volume = Math.min(1, vol / 100); el.muted = muted; }
  $: if (gain > 1 && el) routeAudio();
  $: if (gainNode) applyGain(Math.min(MAX_GAIN, Math.max(1, gain)));
  onDestroy(() => { actx?.close().catch(() => {}); });
  // the slider's track: white up to 100 %, amber for the boost above it, a tick at 100 %; muted reads 0 (the level
  // comes back with the sound)
  $: shownVol = muted ? 0 : vol;
  $: volFill = `linear-gradient(to right, transparent calc(33.33% - 1px), rgba(255, 255, 255, .85) calc(33.33% - 1px) calc(33.33% + 1px), transparent calc(33.33% + 1px)),
    linear-gradient(to right, white 0 ${Math.min(shownVol, 100) / 3}%, #f5a524 ${Math.min(shownVol, 100) / 3}% ${shownVol / 3}%, rgba(255, 255, 255, .28) ${shownVol / 3}% 100%)`;

  $: src, reset();
  function reset() { vw = 0; vh = 0; time = 0; paused = true; dur = 0; buffered = 0; cancelAnimationFrame(raf); }
  function meta() {
    vw = el.videoWidth; vh = el.videoHeight;
    durNow();
    if (picture && !vw) dispatch("unplayable", { code: "no-picture" });   // the sound plays, the picture can't be decoded
  }
  function durNow() { dur = Number.isFinite(el?.duration) ? el.duration * 1000 : 0; }
  function failed() { const c = el?.error?.code; if (c === 3 || c === 4) dispatch("unplayable", { code: c }); }
  function tick() { if (el) { time = el.currentTime * 1000; paused = el.paused; } }
  function loop() {
    paused = false;
    if (actx?.state === "suspended") actx.resume().catch(() => {});
    cancelAnimationFrame(raf);
    const f = () => { if (!el || el.paused) return tick(); time = el.currentTime * 1000; raf = requestAnimationFrame(f); };
    raf = requestAnimationFrame(f);
  }
  onDestroy(() => cancelAnimationFrame(raf));
  // how far the file is loaded past the playhead (the range the playhead is in)
  function progress() {
    const b = el?.buffered, at = el?.currentTime || 0;
    buffered = 0;
    for (let i = 0; b && i < b.length; i++) if (b.start(i) <= at + 0.5 && b.end(i) >= at) buffered = b.end(i) * 1000;
  }

  function size(node) {
    const ro = new ResizeObserver(() => { bw = node.clientWidth; bh = node.clientHeight; });
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }

  // ── fullscreen: the player's BOX (the picture, the subtitles drawn over it and the bar), never the bare <video> — a
  // fullscreen <video> would leave the subtitles behind. The desktop shell turns the window fullscreen with it (main.rs,
  // WebView2's ContainsFullScreenElementChanged).
  let box, full = false;
  export function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else box?.requestFullscreen?.().catch(() => {});
  }
  const fsChange = () => { full = !!box && document.fullscreenElement === box; };

  // ── the bar: shown while the pointer is over the player and the video is paused or the pointer moved in the last 2.5 s,
  // while a control has the keyboard's focus, the speed menu is open or the position is dragged. Paused with the pointer
  // elsewhere (on the Look popover, say) it hides: the subtitles then sit where the export puts them.
  let inside = false, moved = false, idleT = 0, focusIn = false, ctlH = 0;
  function wake() {
    inside = true; moved = true;
    clearTimeout(idleT);
    idleT = setTimeout(() => (moved = false), 2500);
  }
  function leave() { inside = false; moved = false; clearTimeout(idleT); }
  onDestroy(() => clearTimeout(idleT));
  // a mouse click focuses a button too: only the keyboard's focus keeps the bar up
  function focusin(e) { focusIn = !!e.target?.matches?.(":focus-visible"); }
  function focusout(e) { if (!e.currentTarget.contains(e.relatedTarget)) focusIn = false; }
  $: barShown = !!src && (focusIn || speedOpen || dragging || (inside && (paused || moved)));

  // ── the position ──
  let seekEl, dragging = false, hoverAt = null;
  const pct = (ms) => (dur ? Math.min(100, Math.max(0, (ms / dur) * 100)) : 0);
  function atX(e) {
    const r = seekEl.getBoundingClientRect();               // both in screen pixels: the ratio holds under the zoom
    return Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))) * dur;
  }
  function seekDown(e) {
    if (!dur || e.button !== 0) return;
    dragging = true;
    seekEl.setPointerCapture(e.pointerId);
    seek(atX(e));
  }
  function seekMove(e) {
    if (!dur) return;
    hoverAt = atX(e);
    if (dragging) seek(hoverAt);
  }
  function seekUp(e) {
    if (!dragging) return;
    dragging = false;
    seekEl.releasePointerCapture?.(e.pointerId);
  }
  function seekKey(e) {
    const step = { ArrowLeft: -5000, ArrowRight: 5000, ArrowDown: -5000, ArrowUp: 5000, PageDown: -30000, PageUp: 30000 }[e.key];
    if (step) { e.preventDefault(); e.stopPropagation(); skip(step); }
    else if (e.key === "Home") { e.preventDefault(); seek(0); }
    else if (e.key === "End" && dur) { e.preventDefault(); seek(dur - 100); }
  }
  /** 75 000 → "1:15", 3 725 000 → "1:02:05" */
  function clock(ms) {
    const s = Math.floor((ms || 0) / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  // ── the speed ──
  const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
  let rate = 1, speedOpen = false, spWrap;
  function setRate(r) {
    rate = r; speedOpen = false;
    if (el) { el.playbackRate = r; el.defaultPlaybackRate = r; }  // the default: a new file starts at it too
  }
  function speedOutside(e) { if (speedOpen && !spWrap?.contains(e.target)) speedOpen = false; }
  function speedKey(e) { if (e.key === "Escape" && speedOpen) { e.stopPropagation(); speedOpen = false; } }
</script>

<svelte:document on:fullscreenchange={fsChange} />
<svelte:window on:pointerdown={speedOutside} />

<div class="pl" class:full class:idle={!barShown && inside && !paused} bind:this={box} use:size
  on:pointermove={wake} on:pointerenter={wake} on:pointerleave={leave}>
  <!-- the subtitles are drawn by the page over the picture, not as a <track>; our own controls, so no native ones -->
  <!-- svelte-ignore a11y-media-has-caption -->
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <video bind:this={el} {src} preload="metadata" disablepictureinpicture
    on:loadedmetadata={meta} on:durationchange={durNow} on:error={failed} on:play={loop} on:pause={tick} on:seeked={tick} on:timeupdate={tick}
    on:ended={tick} on:progress={progress} on:click={togglePlay} on:dblclick|preventDefault={toggleFullscreen}
    on:contextmenu|preventDefault></video>
  {#if now}
    <div class="sub" class:boxed aria-hidden="true" style:left="{rect.x}px" style:width="{rect.w}px" style:font-size="{font}px" style:--ol="{outline}px"
      style:--oc={look.backColor} style:color={look.color}
      style:top={style?.position === "top" ? `${rect.y + margin}px` : null}
      style:bottom={style?.position === "top" ? null : `${liftTo}px`}><span style:background={boxBg}>{now.text}</span></div>
  {/if}
  <slot />
  {#if src}
    <div class="ctl" class:on={barShown} bind:clientHeight={ctlH} on:focusin={focusin} on:focusout={focusout}>
      <div class="seek" bind:this={seekEl} role="slider" tabindex="0" aria-label={$t("vid.position")}
        aria-valuemin="0" aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(time)} aria-valuetext={$t("vid.posText", { at: clock(time), all: clock(dur) })}
        on:pointerdown={seekDown} on:pointermove={seekMove} on:pointerup={seekUp} on:pointercancel={seekUp} on:pointerleave={() => (hoverAt = null)}
        on:keydown={seekKey}>
        <span class="rail"><span class="buf" style:width="{pct(buffered)}%"></span><span class="done" style:width="{pct(time)}%"></span></span>
        <span class="knob" style:left="{pct(time)}%"></span>
        {#if hoverAt != null}<span class="htime mono" style:left="{pct(hoverAt)}%">{clock(hoverAt)}</span>{/if}
      </div>
      <div class="row">
        <button class="cb" on:click={togglePlay} aria-label={paused ? $t("vid.play") : $t("vid.pause")} title={paused ? $t("vid.play") : $t("vid.pause")}>
          {#if paused}
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>
          {:else}
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24"><path d="M6.5 4.5H10v15H6.5zM14 4.5h3.5v15H14z" fill="currentColor"/></svg>
          {/if}
        </button>
        <span class="clock mono">{clock(time)} / {clock(dur)}</span>
        <span class="grow"></span>
        {#if audio}
          <button class="cb" on:click={toggleMute} aria-label={muted || !vol ? $t("vid.unmute") : $t("vid.mute")} title={muted || !vol ? $t("vid.unmute") : $t("vid.mute")}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor"/>
              {#if muted || !vol}<path d="m16 9 6 6M22 9l-6 6"/>{:else}<path d="M15.5 8.5a5 5 0 0 1 0 7"/>{#if vol > 50}<path d="M19 5a10 10 0 0 1 0 14"/>{/if}{/if}
            </svg>
          </button>
          <input class="vol" type="range" min="0" max="300" step="5" value={muted ? 0 : vol} style:background={volFill}
            on:input={(e) => { volume = Number(e.currentTarget.value); muted = false; }}
            aria-label={$t("vid.volume")} aria-valuetext="{muted ? 0 : vol}%" title={$t("vid.volumeTip")} />
          <span class="vpct mono" class:boost={vol > 100 && !muted}>{muted ? 0 : vol}%</span>
        {/if}
        <span class="spw" bind:this={spWrap}>
          <button class="cb spd mono" aria-haspopup="menu" aria-expanded={speedOpen} on:click={() => (speedOpen = !speedOpen)} title={$t("vid.speed")}
            aria-label="{$t('vid.speed')}: {rate}×">{rate}×</button>
          {#if speedOpen}
            <div class="spmenu" role="menu" aria-label={$t("vid.speed")} tabindex="-1" on:keydown={speedKey}>
              {#each RATES as r (r)}
                <button role="menuitemradio" aria-checked={r === rate} on:click={() => setRate(r)}>{r === 1 ? $t("vid.speedNormal") : `${r}×`}</button>
              {/each}
            </div>
          {/if}
        </span>
        <button class="cb" on:click={toggleFullscreen} aria-label={full ? $t("vid.fsOff") : $t("vid.fsOn")} title={full ? $t("vid.fsOff") : $t("vid.fsOn")}>
          {#if full}
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>
          {:else}
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>
          {/if}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  /* a player's letterbox is black, its subtitles the export's own look and its controls white whatever the theme */
  .pl { position: relative; width: 100%; height: 100%; min-height: 0; background: black; border-radius: var(--r-md); overflow: hidden; }
  .pl.full { border-radius: 0; }
  .pl.idle { cursor: none; }
  video { display: block; width: 100%; height: 100%; object-fit: contain; }
  .sub { position: absolute; padding: 0 4%; box-sizing: border-box; text-align: center; white-space: pre-line; pointer-events: none;
    color: white; font-family: var(--font-ui); font-weight: 600; line-height: 1.2; transition: bottom .15s ease;
    text-shadow: calc(var(--ol) * -1) 0 0 var(--oc), var(--ol) 0 0 var(--oc), 0 calc(var(--ol) * -1) 0 var(--oc), 0 var(--ol) 0 var(--oc),
      calc(var(--ol) * -.7) calc(var(--ol) * -.7) 0 var(--oc), calc(var(--ol) * .7) calc(var(--ol) * .7) 0 var(--oc),
      calc(var(--ol) * -.7) calc(var(--ol) * .7) 0 var(--oc), calc(var(--ol) * .7) calc(var(--ol) * -.7) 0 var(--oc); }
  /* a box behind each line (the .ass's BorderStyle 3: its padding = the outline width, 20 % of the size) */
  .sub.boxed { text-shadow: none; line-height: 1.45; }
  .sub.boxed span { padding: .12em .2em; -webkit-box-decoration-break: clone; box-decoration-break: clone; }

  /* the bar: a shade from below, the position line, then the buttons */
  .ctl { position: absolute; left: 0; right: 0; bottom: 0; z-index: 3; padding: 28px 12px 6px; color: white;
    background: linear-gradient(to top, rgba(0, 0, 0, .72), rgba(0, 0, 0, .35) 60%, transparent);
    opacity: 0; pointer-events: none; transition: opacity .2s ease; }
  .ctl.on { opacity: 1; pointer-events: auto; }
  .seek { position: relative; height: 16px; margin: 0 4px; cursor: pointer; touch-action: none; outline: none; }
  .rail { position: absolute; left: 0; right: 0; top: 6px; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, .25); overflow: hidden;
    transition: top .1s, height .1s; }
  .seek:hover .rail, .seek:focus-visible .rail { top: 5px; height: 6px; }
  .buf, .done { position: absolute; left: 0; top: 0; bottom: 0; }
  .buf { background: rgba(255, 255, 255, .35); }
  .done { background: var(--brand); }
  .knob { position: absolute; top: 2px; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: var(--brand);
    transform: scale(0); transition: transform .1s; pointer-events: none; }
  .seek:hover .knob, .seek:focus-visible .knob { transform: scale(1); }
  .seek:focus-visible { box-shadow: 0 0 0 2px rgba(255, 255, 255, .6); border-radius: 4px; }
  .htime { position: absolute; bottom: 20px; transform: translateX(-50%); padding: 2px 6px; border-radius: 4px; font-size: 11.5px;
    background: rgba(0, 0, 0, .8); pointer-events: none; white-space: nowrap; }
  .row { display: flex; align-items: center; gap: 4px; height: 36px; }
  .grow { flex: 1; }
  .cb { flex: 0 0 auto; height: 34px; min-width: 34px; display: inline-grid; place-items: center; padding: 0 6px; border: 0; border-radius: 6px;
    background: none; color: white; cursor: pointer; filter: none; }
  .cb:hover { background: rgba(255, 255, 255, .14); filter: none; }
  .cb:focus-visible { outline: 2px solid rgba(255, 255, 255, .7); outline-offset: -2px; }
  .clock { margin-left: 6px; font-size: 12.5px; white-space: nowrap; color: rgba(255, 255, 255, .92); }
  .vol { -webkit-appearance: none; appearance: none; width: 96px; height: 4px; margin: 0 4px; border-radius: 2px; cursor: pointer; }
  .vol::-webkit-slider-thumb { -webkit-appearance: none; width: 12px; height: 12px; border-radius: 50%; background: white; border: 0; }
  .vol:focus-visible { outline: 2px solid rgba(255, 255, 255, .7); outline-offset: 4px; }
  .vpct { min-width: 3.3em; font-size: 12px; color: rgba(255, 255, 255, .85); }
  .vpct.boost { color: #f5a524; }
  .spw { position: relative; }
  .spd { font-size: 12.5px; }
  .spmenu { position: absolute; right: 0; bottom: 40px; display: flex; flex-direction: column; min-width: 120px; padding: 4px; border-radius: 8px;
    background: rgba(24, 24, 24, .96); box-shadow: 0 6px 24px rgba(0, 0, 0, .5); }
  .spmenu button { padding: 6px 10px; border: 0; border-radius: 5px; background: none; color: white; text-align: left; font: 13px var(--font-ui); cursor: pointer; filter: none; }
  .spmenu button:hover, .spmenu button:focus-visible { background: rgba(255, 255, 255, .14); outline: none; }
  .spmenu button[aria-checked="true"] { color: var(--brand); font-weight: 600; }
</style>
