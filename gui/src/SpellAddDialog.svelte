<script>
  // "Add to the dictionary" (roadmap B2): the word in its dictionary form — a flagged word is often inflected
  // («Айнкрада»: the translator types «Айнкрад») —, then only that form, or every form inflected like a dictionary word
  // (Hunspell addWordWithAffix: «Айнкрад» like «Лондон» → Айнкрада, Айнкраду, Айнкрадом…), for this game or every game.
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { t } from "./lib/i18n.js";
  import { MODELS_UK, modelsFor, previewForms, guessBases } from "./lib/spellmodels.js";
  import { spellKnown } from "./lib/spell.js";
  export let word = "";

  const dispatch = createEventDispatcher();
  const WORD = /^[\p{L}\p{M}'’ʼ`-]{1,64}$/u;              // one word, as the server takes it
  let w = word, choice = modelsFor(word)[0] || "", other = "", otherBad = false, scope = "game", busy = false, dlg;
  const guesses = guessBases(word);                          // «Айнкрада» → «Айнкрад» like «Лондон»: offered, not applied
  function useGuess(g) { w = g.base; choice = g.like; }
  $: clean = w.trim();
  $: okWord = WORD.test(clean) && /\p{L}/u.test(clean);
  $: fits = modelsFor(clean);
  $: keepChoice(fits);
  function keepChoice(list) { if (choice !== "" && choice !== "*other" && !list.includes(choice)) choice = list[0] || ""; }

  async function add() {
    if (!okWord) return;
    let like = choice;
    if (choice === "*other") {
      like = other.trim();
      if (!like) return;
      busy = true;
      try { otherBad = !(await spellKnown([like]))[0]; } catch { otherBad = true; }
      busy = false;
      if (otherBad) return;
    }
    dispatch("add", { w: clean, like: like || undefined, scope });
  }
  const close = () => dispatch("close");
  onMount(() => tick().then(() => { const i = dlg?.querySelector("input.word"); i?.focus(); i?.select(); }));
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="spdlg" role="dialog" aria-modal="true" aria-label={$t("sp.addTitle", { w: word })} bind:this={dlg}>
    <div class="head"><b>{$t("sp.addTitle", { w: word })}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close}>✕</button></div>
    <label class="wlabel">{$t("sp.word")}
      <input class="field word" bind:value={w} aria-invalid={!okWord} on:keydown={(e) => { if (e.key === "Enter") add(); }} /></label>
    <p class="hint" class:bad={!okWord}>{okWord ? $t("sp.wordHint") : $t("sp.wordBad")}</p>
    {#if guesses.length && clean === word}
      <p class="guess">{$t("sp.guess")}
        {#each guesses as g (g.base)}<button class="sbtn btn-sm" on:click={() => useGuess(g)}>{g.base}</button>{/each}</p>
    {/if}
    <fieldset>
      <legend>{$t("sp.forms")}</legend>
      {#each fits as m (m)}
        <label class="opt"><input type="radio" bind:group={choice} value={m} />
          <span>{$t("sp.like", { like: m })} <span class="dim">— {previewForms(clean, m) || MODELS_UK[m]}</span></span></label>
      {/each}
      <label class="opt"><input type="radio" bind:group={choice} value="*other" /> <span>{$t("sp.likeOther")}</span></label>
      {#if choice === "*other"}
        <input class="field" bind:value={other} placeholder={$t("sp.likeOtherPh")} aria-label={$t("sp.likeOther")} on:input={() => (otherBad = false)}
          on:keydown={(e) => { if (e.key === "Enter") add(); }} />
        {#if otherBad}<span class="bad" role="alert">{$t("sp.likeBad", { w: other.trim() })}</span>{/if}
      {/if}
      <label class="opt"><input type="radio" bind:group={choice} value="" /> <span>{$t("sp.only")}</span></label>
    </fieldset>
    <fieldset>
      <legend>{$t("sp.where")}</legend>
      <label class="opt"><input type="radio" bind:group={scope} value="game" /> <span>{$t("sp.scopeGame")}</span></label>
      <label class="opt"><input type="radio" bind:group={scope} value="user" /> <span>{$t("sp.scopeAll")}</span></label>
    </fieldset>
    <div class="acts">
      <button class="gbtn" on:click={close}>{$t("modal.cancel")}</button>
      <button class="pbtn" on:click={add} disabled={busy || !okWord || (choice === "*other" && !other.trim())}>{$t("sp.addBtn")}</button>
    </div>
  </div>
</div>

<style>
  .spdlg { width: min(500px, calc(94vw / var(--z))); max-height: calc(88vh / var(--z)); overflow: auto; display: flex; flex-direction: column;
    gap: 12px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  .wlabel { display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 600; color: var(--text2); }
  .wlabel .field { margin-left: 0; font-weight: 400; }
  .hint { margin: -4px 0 0; font-size: 12.5px; color: var(--text3); }
  .guess { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; color: var(--text2); }
  fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 8px; }
  legend { padding: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--text2); }
  .opt { display: flex; align-items: flex-start; gap: 8px; font-size: 13.5px; color: var(--text); cursor: pointer; }
  .opt input { margin-top: 3px; accent-color: var(--brand); }
  .dim { color: var(--text3); }
  .field { height: 34px; margin-left: 24px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--border-strong);
    background: var(--field); color: var(--text); font: 13.5px var(--font-ui); }
  .bad { color: var(--danger); }
  span.bad { margin-left: 24px; font-size: 12.5px; }
  .acts { display: flex; justify-content: flex-end; gap: 8px; }
</style>
