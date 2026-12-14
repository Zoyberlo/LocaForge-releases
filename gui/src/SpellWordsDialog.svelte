<script>
  // The spelling dictionary's own words (roadmap B2): this game's and every game's, each with the word it inflects
  // like. Removing one rebuilds the speller (a Hunspell word can't be taken out on its own).
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { t } from "./lib/i18n.js";
  import { SLANG_UK } from "./lib/spellmodels.js";
  export let game = [], user = [];

  const dispatch = createEventDispatcher();
  const close = () => dispatch("close");
  let dlg;
  onMount(() => tick().then(() => dlg?.querySelector("button")?.focus()));
  $: lists = [["game", "sp.scopeGameN", game], ["user", "sp.scopeAllN", user]];
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="spdlg" role="dialog" aria-modal="true" aria-label={$t("sp.wordsTitle")} bind:this={dlg}>
    <div class="head"><b>{$t("sp.wordsTitle")}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close}>✕</button></div>
    {#each lists as [scope, title, list] (scope)}
      <section aria-label={$t(title, { n: list.length })}>
        <h3>{$t(title, { n: list.length })}</h3>
        {#each list as x (x.w)}
          <div class="wrow"><span class="w">{x.w}</span>{#if x.like}<span class="dim">{$t("sp.likeShort", { like: x.like })}</span>{/if}
            <span class="grow"></span>
            <button class="gbtn btn-sm" aria-label={$t("sp.removeWord", { w: x.w })} on:click={() => dispatch("remove", { w: x.w, scope })}>{$t("sp.remove")}</button></div>
        {:else}
          <p class="dim">{$t("sp.noWords")}</p>
        {/each}
      </section>
    {/each}
    <p class="dim small">{$t("sp.builtIn", { n: SLANG_UK.length })}</p>
  </div>
</div>

<style>
  .spdlg { width: min(500px, calc(94vw / var(--z))); max-height: calc(88vh / var(--z)); overflow: auto; display: flex; flex-direction: column;
    gap: 14px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  section { display: flex; flex-direction: column; gap: 4px; }
  h3 { margin: 0 0 4px; font-size: 13px; font-weight: 600; color: var(--text2); }
  .wrow { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 4px; border-bottom: 1px solid var(--border-soft); font-size: 13.5px; }
  .w { font-weight: 600; }
  .grow { flex: 1; }
  .dim { color: var(--text3); margin: 0; font-size: 13px; }
  .small { font-size: 12.5px; }
</style>
