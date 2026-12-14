<script>
  // Global tooltip: renders at <body> level with position:fixed so it escapes any modal/scroll container's
  // overflow clipping (a CSS ::after tooltip can't). Reads `data-tip` from whatever the pointer is over.
  import { onMount, tick } from "svelte";
  import { zoomFactor } from "./lib/scale.js";

  let tip = "", x = 0, y = 0, show = false, below = false, el, curEl = null;

  async function place(t) {
    const z = zoomFactor();                              // rects are screen px, left/top are zoomed CSS px
    const r = t.getBoundingClientRect();
    below = r.top / z < 96;                              // near the top edge → drop the tooltip below instead
    x = (r.left + r.width / 2) / z;
    y = below ? r.bottom / z + 8 : r.top / z - 8;
    show = true;
    await tick();
    if (!el) return;
    const w = el.offsetWidth, half = w / 2, pad = 8;     // keep inside the viewport horizontally
    x = Math.max(pad + half, Math.min(x, window.innerWidth / z - pad - half));
  }
  // `data-tip-delay` (ms) = show only after the pointer rests there — the library's rows, where an instant tooltip
  // would flicker while the pointer runs down the list.
  let wait = null;
  function onOver(e) {
    const t = e.target.closest?.("[data-tip]");
    if (!t || t === curEl) return;
    clearTimeout(wait);
    const txt = t.getAttribute("data-tip");
    if (!txt) { show = false; curEl = null; return; }
    curEl = t; tip = txt;
    const delay = Number(t.getAttribute("data-tip-delay")) || 0;
    if (!delay) { place(t); return; }
    show = false;
    wait = setTimeout(() => { if (curEl === t) place(t); }, delay);
  }
  function onOut(e) {
    if (!curEl) return;
    if (e.relatedTarget && curEl.contains(e.relatedTarget)) return;   // moving within the same element → keep
    clearTimeout(wait); show = false; curEl = null;
  }
  function onScrollOrKey() { clearTimeout(wait); show = false; curEl = null; }

  onMount(() => {
    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mouseout", onOut, true);
    window.addEventListener("scroll", onScrollOrKey, true);
    window.addEventListener("keydown", onScrollOrKey, true);
    return () => {
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mouseout", onOut, true);
      window.removeEventListener("scroll", onScrollOrKey, true);
      window.removeEventListener("keydown", onScrollOrKey, true);
    };
  });
</script>

{#if show && tip}
  <div class="tip {below ? 'below' : 'above'}" bind:this={el} style="left:{x}px; top:{y}px">{tip}</div>
{/if}

<style>
  .tip {
    position: fixed; transform: translate(-50%, -100%); z-index: 9999; pointer-events: none;
    background: #0c0e12; color: var(--text, #e6e6e6); border: 1px solid var(--border, #333);
    padding: 5px 9px; border-radius: 6px; font-size: 12px; line-height: 1.35; max-width: 280px;
    white-space: normal; text-align: left; box-shadow: 0 8px 24px rgba(0, 0, 0, .45);
  }
  .tip.below { transform: translate(-50%, 0); }
</style>
