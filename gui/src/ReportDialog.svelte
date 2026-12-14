<script>
  // "Report a problem" (roadmap F2), mounted once in App: opened by openReport() (lib/report.js) — Settings → About, or an
  // error message's "Report…" with the error prefilled. The user writes what happened; /api/report makes one zip in
  // logs/reports (their words + the facts + LocaForge's logs; keys masked, the home folder → ~) and says where; nothing
  // is sent anywhere.
  import { tick } from "svelte";
  import { reportAsk, closeReport, clientDiag } from "./lib/report.js";
  import { t } from "./lib/i18n.js";
  import { postJson, postQuiet } from "./lib/api.js";

  let text = "", busy = false, done = null, err = "", seen = null, area;
  $: if ($reportAsk !== seen) { seen = $reportAsk; if ($reportAsk) open($reportAsk); }
  async function open(a) { text = a.text; done = null; err = ""; busy = false; await tick(); area?.focus(); }
  async function make() {
    busy = true; err = "";
    try { done = await postJson("/api/report", { text, diag: clientDiag() }); }
    catch (e) { err = e.message; }
    finally { busy = false; }
  }
  const showFolder = () => done && postQuiet("/api/open-folder", { dir: done.dir });
  async function copyPath() { try { await navigator.clipboard.writeText(done.file); } catch { /* the path is on screen */ } }
  const kb = (n) => `${Math.max(1, Math.round(n / 1024))} KB`;
  function onKey(e) { if ($reportAsk && e.key === "Escape" && !busy) closeReport(); }
</script>

<svelte:window on:keydown={onKey} />

{#if $reportAsk}
  <div class="modal-back" on:click|self={() => !busy && closeReport()} role="presentation">
    <div class="modal rep" role="dialog" aria-modal="true" aria-labelledby="rep-h">
      <div class="modal-h" id="rep-h">{$t("report.title")}</div>
      <div class="modal-body">
        {#if !done}
          <p>{$t("report.lead")}</p>
          <textarea bind:this={area} bind:value={text} rows="7" maxlength="20000" placeholder={$t("report.placeholder")} disabled={busy}></textarea>
          <p class="what">{$t("report.what")}</p>
          {#if err}<p class="err" role="alert">{err}</p>{/if}
        {:else}
          <p>{$t("report.done")}</p>
          <p class="file mono">{done.file}</p>
          <p class="what">{$t("report.holds", { size: kb(done.size), list: done.entries.join(", ") })}</p>
          <p>{$t("report.send")}</p>
        {/if}
      </div>
      <div class="modal-actions">
        {#if !done}
          <button class="btn-ghost" on:click={closeReport} disabled={busy}>{$t("modal.cancel")}</button>
          <button class="primary-btn" on:click={make} disabled={busy}>{busy ? $t("report.making") : $t("report.make")}</button>
        {:else}
          <button class="btn-ghost" on:click={copyPath}>{$t("report.copyPath")}</button>
          <button class="btn-ghost" on:click={showFolder}>{$t("report.show")}</button>
          <button class="primary-btn" on:click={closeReport}>{$t("modal.close")}</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .rep { width: min(560px, calc(92vw / var(--z))); border-top: 3px solid var(--info); }
  .rep .modal-body { white-space: normal; display: flex; flex-direction: column; gap: 10px; max-height: calc(70vh / var(--z)); }
  .rep p { margin: 0; line-height: 1.5; }
  .rep textarea { width: 100%; box-sizing: border-box; resize: vertical; min-height: 120px; padding: 10px 12px; border-radius: 8px;
    border: 1px solid var(--border); background: var(--field); color: var(--text); font: 13px/1.5 var(--font-ui); }
  .rep textarea:focus { outline: none; border-color: var(--brand); }
  .what { color: var(--text2); font-size: 12px; }
  .file { padding: 8px 10px; border-radius: 8px; background: var(--field); border: 1px solid var(--border-soft); font-size: 12px; overflow-wrap: anywhere; }
  .err { color: var(--danger); font-size: 12px; }
</style>
