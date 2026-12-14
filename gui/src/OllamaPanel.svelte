<script>
  // The editor's "Local models (Ollama)…" modal: OllamaManager (the same block as Settings → Translation & AI) in a
  // dialog. `bind:open`, `bind:trEngine` (a chosen / first pulled model becomes the engine), `onChanged` (the editor
  // refreshes its model list after a pull / delete / start).
  import { t } from "./lib/i18n.js";
  import OllamaManager from "./OllamaManager.svelte";

  export let open = false;
  export let trEngine = "google";
  export let onChanged = () => {};
  const close = () => (open = false);
</script>

<svelte:window on:keydown={(e) => { if (open && e.key === "Escape") close(); }} />
{#if open}
  <div class="gloss-back" on:click|self={close} role="presentation">
    <div class="ol-modal" role="dialog" aria-modal="true" aria-label={$t("ol.title")}>
      <button class="icon-btn x" aria-label={$t("modal.close")} on:click={close}>✕</button>
      <OllamaManager bind:trEngine {onChanged} active={open} />
    </div>
  </div>
{/if}

<style>
  .ol-modal { position: relative; width: min(760px, calc(100vw / var(--z) - 32px)); max-height: calc(100vh / var(--z) - 64px); overflow: auto; border-radius: var(--r-lg); }
  .x { position: absolute; right: 12px; top: 12px; z-index: 1; }
  .ol-modal :global(.ohead) { padding-right: 36px; }   /* room for the close button */
</style>
