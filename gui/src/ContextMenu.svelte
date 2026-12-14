<script>
  // A context menu at the pointer (the library: right-click on a game, or Shift+F10 / the Menu key on a focused row).
  // The position comes in screen px (MouseEvent.clientX/Y, a rect) and is divided by the interface scale — left/top
  // are zoomed CSS px (lib/scale.js) — then kept inside the window. ↑/↓ move, Enter / Space pick; Escape, Tab, a click
  // elsewhere, scrolling, resizing or leaving the window close it.
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { zoomFactor } from "./lib/scale.js";
  export let x = 0, y = 0;              // screen px
  export let items = [];                // [{ id, label, disabled?, danger?, title? } | { sep: true }]
  export let label = "";

  const dispatch = createEventDispatcher();
  const z = zoomFactor();
  let el, left = x / z, top = y / z, placed = false;

  const close = () => dispatch("close");
  function pick(it) { if (it.disabled) return; dispatch("pick", it.id); close(); }   // pick first: "close" drops the target
  const enabled = () => [...el.querySelectorAll("button:not(:disabled)")];
  function onKey(e) {
    const b = enabled(), i = b.indexOf(document.activeElement);
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); b[(i + 1) % b.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); b[(i - 1 + b.length) % b.length]?.focus(); }
  }

  onMount(() => {
    const out = (e) => { if (!el.contains(e.target)) close(); };
    document.addEventListener("mousedown", out, true);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    tick().then(async () => {
      const vw = window.innerWidth / z, vh = window.innerHeight / z, w = el.offsetWidth, h = el.offsetHeight;
      left = Math.max(4, Math.min(left, vw - w - 4));
      if (top + h > vh - 4) top = Math.max(4, top - h);    // no room below the pointer → open upwards
      placed = true;
      await tick();                                         // visible first: a hidden button can't take focus
      enabled()[0]?.focus();
    });
    return () => {
      document.removeEventListener("mousedown", out, true);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  });
</script>

<div class="cmenu" role="menu" tabindex="-1" aria-label={label} bind:this={el} style="left:{left}px; top:{top}px" class:placed
  on:keydown={onKey} on:contextmenu|preventDefault>
  {#each items as it}
    {#if it.sep}<hr />{:else}
      <button role="menuitem" class:danger={it.danger} disabled={it.disabled} title={it.title || null} on:click={() => pick(it)}>{it.label}</button>
    {/if}
  {/each}
</div>

<style>
  .cmenu { position: fixed; z-index: 1000; min-width: 230px; max-width: 340px; padding: 6px; display: flex; flex-direction: column;
    background: var(--card); border: 1px solid var(--border-strong); border-radius: var(--r-lg); box-shadow: 0 18px 40px rgba(0, 0, 0, .45);
    visibility: hidden; }
  .cmenu.placed { visibility: visible; }
  button { text-align: left; height: 34px; padding: 0 10px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text);
    font: 14px var(--font-ui); white-space: nowrap; cursor: pointer; filter: none; }
  button:hover:not(:disabled), button:focus-visible { background: var(--hover); outline: none; filter: none; }
  button:disabled { opacity: .45; cursor: not-allowed; }
  button.danger { color: var(--danger); }
  hr { border: 0; border-top: 1px solid var(--border-soft); margin: 4px 2px; }
</style>
