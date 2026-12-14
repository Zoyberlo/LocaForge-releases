<script>
  // One library row, one line as in Steam's library: the game's small artwork, its name, and on the right a small mark
  // for its state — the progress (✓ when installed, ! when Steam updated the game under the translation), "UA" when it
  // has Ukrainian, "fan" for a known fan translation, a key when its text is encrypted. A game LocaForge can't work
  // with is greyed out. The engine and the state in words are the row's tooltip (shown after a pause, not while the
  // pointer runs down the list). Right-click — or Shift+F10 / the Menu key on the focused row — asks the library for
  // the game's context menu (launch, pin, folder, analyze again); pinning has no control of its own on the row.
  import { createEventDispatcher } from "svelte";
  import GameAvatar from "./GameAvatar.svelte";
  export let r;               // { g, state, mark: { kind, text?, icon? } | null, tip }
  export let active = false;
  export let showIcons = true;

  const dispatch = createEventDispatcher();
  function menuKey(e) {
    if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
    e.preventDefault();
    const b = e.currentTarget.getBoundingClientRect();
    dispatch("menu", { x: b.left + 30, y: b.bottom - 4 });
  }
  const ICONS = {
    check: '<polyline points="20 6 9 17 4 12"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.5v.01"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3"/><path d="m17 6 3 3"/><path d="m14.5 8.5 2 2"/>',
  };
</script>

<button class="row s-{r.state}" class:active aria-current={active ? "true" : undefined} aria-label={`${r.g.name} · ${r.tip}`}
  data-tip={r.tip} data-tip-delay="600" on:click={() => dispatch("select")}
  on:contextmenu|preventDefault={(e) => dispatch("menu", { x: e.clientX, y: e.clientY })} on:keydown={menuKey}>
  <GameAvatar appid={r.g.appid} name={r.g.name} size={18} showIcon={showIcons} />
  <span class="nm">{r.g.name}</span>
  {#if r.mark}
    <span class="mk {r.mark.kind}" aria-hidden="true">
      {#if r.mark.icon}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"
        stroke-linecap="round" stroke-linejoin="round">{@html ICONS[r.mark.icon]}</svg>{/if}{r.mark.text || ""}
    </span>
  {/if}
</button>

<style>
  .row { position: relative; width: 100%; display: flex; align-items: center; gap: 9px; height: 28px; padding: 0 8px;
    border-radius: var(--r-sm); border: 0; background: transparent; color: var(--text); text-align: left; cursor: pointer;
    font: 13.5px var(--font-ui); filter: none; }
  .row:hover { background: var(--hover); filter: none; }
  .row.active { background: var(--hover); box-shadow: inset 3px 0 0 var(--brand); }
  .nm { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .s-ua .nm { color: var(--text2); }
  .s-unsupported .nm { color: var(--text3); }
  .mk { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px; font: 500 11.5px var(--font-mono); color: var(--text3); }
  .mk.brand { color: var(--brand-ink); }
  .mk.ok { color: var(--ok); }
  .mk.warn { color: var(--warn); }
  .mk.info { color: var(--info); }
</style>
