<script>
  // A search across all games (roadmap B5): the translated lines of every project whose source and/or translation contain
  // the words — how a term was translated before. Opened from the editor: the ⋯ menu, the translation memory section and
  // Ctrl+K (with the selected words). Results: this game's first, then the shortest sources; the same pair once, ×count.
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson } from "./lib/api.js";
  import { toast } from "./lib/notify.js";
  import { markAll } from "./lib/tmdiff.js";
  export let appid = "", target = "uk", query = "";

  const dispatch = createEventDispatcher();
  const close = () => dispatch("close");
  const LIMIT = 200;
  let q = query, where = "both", res = null, busy = false, err = "", inp, timer, seq = 0;

  async function run(text, w) {
    const s = text.trim();
    if (s.length < 2) { res = null; err = ""; return; }
    const my = ++seq;
    busy = true;
    try {
      const r = await getJson(`/api/tm/search?q=${encodeURIComponent(s)}&where=${w}&appid=${encodeURIComponent(appid)}&locale=${encodeURIComponent(target)}&limit=${LIMIT}`);
      if (my === seq) { res = r; err = ""; }
    } catch (e) { if (my === seq) err = e.message; }
    finally { if (my === seq) busy = false; }
  }
  $: { clearTimeout(timer); const text = q, w = where; timer = setTimeout(() => run(text, w), 250); }

  const stateKey = (r) => (r.state === "proof" ? "ed.s.proof" : "ed.s." + r.state);
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast($t("tms.copied"), "success", 1500); }
    catch { toast($t("tms.copyFailed"), "warning"); }
  }
  onMount(() => tick().then(() => { inp?.focus(); inp?.select(); }));
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="tmdlg" role="dialog" aria-modal="true" aria-label={$t("tms.title")}>
    <div class="head"><b>{$t("tms.title")}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close}>✕</button></div>
    <div class="qrow">
      <input class="field" bind:this={inp} bind:value={q} placeholder={$t("tms.placeholder")} aria-label={$t("tms.placeholder")} />
      <select class="field" bind:value={where} aria-label={$t("tms.where")}>
        {#each ["both", "source", "target"] as w (w)}<option value={w}>{$t("tms.w." + w)}</option>{/each}
      </select>
    </div>
    <p class="dim small">{$t("tms.hint")}</p>

    {#if err}<p class="bad small">{err}</p>
    {:else if q.trim().length < 2}<p class="dim small">{$t("tms.min")}</p>
    {:else if res && !res.total}<p class="dim small">{busy ? $t("tms.searching") : $t("tms.none")}</p>
    {:else if res}
      <p class="small">{res.total > res.results.length ? $t("tms.shown", { n: $fmtNum(res.results.length), total: $fmtNum(res.total) }) : $t("tms.count", { n: $fmtNum(res.total) })}</p>
      <div class="results" aria-busy={busy}>
        {#each res.results as r, i (i + "\0" + r.source + "\0" + r.target)}
          <div class="res">
            <div class="meta">
              <span class="game">{r.same ? $t("ed.tm.thisGame") : r.game}</span>
              <span class="lchip s-{r.state}">{$t(stateKey(r), { n: r.proof })}</span>
              {#if r.count > 1}<span class="dim small">{$t("ed.tm.times", { n: $fmtNum(r.count) })}</span>{/if}
              <span class="grow"></span>
              <button class="gbtn btn-sm" on:click={() => copy(r.target)}>{$t("tms.copy")}</button>
            </div>
            <div class="src">{#each markAll(r.source, where === "target" ? "" : q) as p}{#if p.hl}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</div>
            <div class="tgt">{#each markAll(r.target, where === "source" ? "" : q) as p}{#if p.hl}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}</div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .tmdlg { width: min(760px, calc(94vw / var(--z))); height: min(calc(80vh / var(--z)), 720px); display: flex; flex-direction: column;
    gap: 10px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  .qrow { display: flex; gap: 8px; }
  .qrow input { flex: 1; min-width: 0; }
  .qrow select { flex: 0 0 auto; width: auto; }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .bad { color: var(--danger); }
  .grow { flex: 1; }
  .results { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 4px; }
  .results[aria-busy="true"] { opacity: .7; }
  .res { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); }
  .meta { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .game { font-size: 12.5px; font-weight: 600; color: var(--text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .src { font-size: 13px; color: var(--text2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .tgt { font-size: 13.5px; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
  mark { background: var(--warn-bg); color: inherit; border-radius: 3px; box-shadow: 0 0 0 1px var(--warn-line); }
  .lchip { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
    border: 1px solid var(--border); color: var(--text2); flex: 0 0 auto; }
  .s-mt { color: var(--info); border-color: var(--info-line); background: var(--info-bg); }
  .s-done { color: var(--brand-ink); border-color: var(--brand-line); background: var(--brand-bg); }
  .s-proof { color: var(--ok); border-color: var(--ok-line); background: var(--ok-bg); }
</style>
