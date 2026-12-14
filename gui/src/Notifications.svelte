<script>
  import { tick } from "svelte";
  import { toasts, modal, closeModal, enterAnswer } from "./lib/notify.js";
  import { openReport } from "./lib/report.js";
  import { t } from "./lib/i18n.js";

  function copy(text) { try { navigator.clipboard?.writeText(text); } catch { /* ignore */ } }
  // an error → "Report a problem" with the error in the text (roadmap F2)
  function report(m) { closeModal(true, m); openReport(`${m.title ? m.title + ": " : ""}${m.msg}\n\n`); }
  const dismissVal = (m) => (m && m.kind === "confirm" ? false : m && m.kind === "choose" ? null : true);
  function dismiss() { closeModal(dismissVal($modal), $modal); }
  let chooseVal, seenModal, box, before = null;
  // Seed the select value ONCE when a new modal opens — not on every flush, else the bound value would
  // snap back to the default on each click (a Svelte reactive-feedback footgun). The focus goes into the dialog (its list,
  // else its main button): left on the control that opened it, Enter opened it again behind the answer. When the last
  // modal closes it goes back where it was (a field being typed in when an error came)
  $: if ($modal !== seenModal) {
    const was = seenModal;
    seenModal = $modal;
    if ($modal && $modal.kind === "choose") chooseVal = $modal.value;
    if ($modal) { if (!was) before = document.activeElement; tick().then(focusIn); }
    else if (was) giveBack();
  }
  function focusIn() { (box?.querySelector(".modal-select") || box?.querySelector(".primary-btn"))?.focus(); }
  function giveBack() { const el = before; before = null; if (el?.isConnected && typeof el.focus === "function") el.focus(); }
  function onKey(e) {
    if (!$modal) return;
    if (e.key === "Escape") { e.preventDefault(); dismiss(); return; }
    if (e.key !== "Enter") return;
    if (e.repeat) { e.preventDefault(); return; }   // a held Enter: one answer, never the next dialog's (inventory 40)
    // a button of the dialog answers by itself, by its click (DEF-174)
    const a = enterAnswer($modal, { onDialogButton: e.target?.tagName === "BUTTON" && !!box?.contains(e.target), chooseVal });
    if (!a) return;
    e.preventDefault();
    closeModal(a.value, $modal);
  }
</script>

<svelte:window on:keydown={onKey} />

<div class="toasts">
  {#each $toasts as t (t.id)}
    <div class="toast {t.type}">{t.msg}</div>
  {/each}
</div>

{#if $modal}
  <div class="modal-back" on:click|self={dismiss} role="presentation">
    <div class="modal {$modal.kind}" role="dialog" aria-modal="true" bind:this={box}>
      <div class="modal-h">{$modal.title || (($modal.kind === "confirm") ? $t("modal.confirmTitle") : ($modal.kind === "choose") ? $t("modal.chooseTitle") : $t("modal.errorTitle"))}</div>
      <div class="modal-body">{$modal.msg}</div>
      {#if $modal.kind === "choose"}
        <select class="modal-select" bind:value={chooseVal}>
          {#each $modal.options as o}<option value={o.value}>{o.label}</option>{/each}
        </select>
      {/if}
      <div class="modal-actions">
        {#if $modal.kind === "confirm"}
          <button class="btn-ghost" on:click={() => closeModal(false)}>{$t("modal.cancel")}</button>
          <button class="primary-btn" on:click={() => closeModal(true)}>{$t("modal.ok")}</button>
        {:else if $modal.kind === "choose"}
          <button class="btn-ghost" on:click={() => closeModal(null)}>{$t("modal.cancel")}</button>
          <button class="primary-btn" on:click={() => closeModal(chooseVal)}>{$modal.okLabel || $t("ed.install")}</button>
        {:else}
          <button class="btn-ghost" on:click={() => report($modal)}>{$t("modal.report")}</button>
          <button class="btn-ghost" on:click={() => copy($modal.msg)}>{$t("modal.copy")}</button>
          <button class="primary-btn" on:click={() => closeModal(true)}>{$t("modal.close")}</button>
        {/if}
      </div>
    </div>
  </div>
{/if}
