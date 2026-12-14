<script>
  // Local models (Ollama): detect / start / install the server, the installed models with their role (the biggest one
  // does the AI review, the chosen one translates), models recommended for this machine (fits VRAM / runs on RAM /
  // too big), pull and delete. Inline in Settings → Translation & AI; OllamaPanel wraps it as the editor's modal.
  import { onDestroy } from "svelte";
  import { t } from "./lib/i18n.js";
  import { postJson, pollJob, getJson } from "./lib/api.js";
  import { toast, notifyError, confirmDialog } from "./lib/notify.js";

  export let trEngine = "google";     // "google" | "ollama:<model>" (bind)
  export let active = true;           // (re)load the status whenever this becomes true
  export let onChanged = () => {};    // a model was pulled / deleted / the server started

  let st = null, busy = "", pullName = "";
  let poll = null;
  const isAbort = (e) => e?.name === "AbortError";
  let was = false;
  $: { if (active && !was) load(); was = active; }
  $: if (!active && poll) { poll.abort(); poll = null; busy = ""; }   // hidden → stop watching an install / pull
  onDestroy(() => poll?.abort());

  async function load() {
    try { st = await getJson("/api/ollama-status"); } catch { st = { installed: false, running: false, models: [], recommended: [] }; }
  }
  async function start() {
    busy = $t("ol.starting");
    try { const r = await postJson("/api/ollama-start", {}); if (!r.running) notifyError(r.error || $t("ol.startFail")); } catch (e) { notifyError(e.message); }
    busy = ""; await load(); onChanged();
  }
  async function install() {
    if (!(await confirmDialog($t("ol.installConfirm")))) return;
    busy = $t("ol.installing");
    try {
      await postJson("/api/ollama-install", {});
      poll = new AbortController();
      const s = await pollJob("/api/ollama-install-progress", (x) => (busy = $t("ol.installingN", { pct: x.percent || 0 })), { signal: poll.signal });
      busy = ""; if (s.error) return notifyError($t("ol.installFailed", { e: s.error }));   // the detail framed in the interface language (DEF-201)
      toast($t("ol.installedOk"), "success");
    } catch (e) { busy = ""; if (!isAbort(e)) notifyError($t("ol.installFailed", { e: e.message })); }
    await load(); onChanged();
  }
  async function pull(name) {
    name = (name || "").trim(); if (!name || busy) return;
    busy = $t("ol.pulling", { name });
    try {
      const r = await postJson("/api/ollama-pull", { name });
      if (r.error) { busy = ""; return notifyError($t("ol.pullFailed", { name, e: r.error })); }
      poll = new AbortController();
      const s = await pollJob("/api/ollama-pull-progress", (x) => (busy = $t("ol.pullingN", { name, pct: x.percent || 0 })), { signal: poll.signal });
      busy = ""; if (s.error) return notifyError($t("ol.pullFailed", { name, e: s.error }));
      pullName = ""; toast($t("ol.pulled", { name }), "success");
      if (!trEngine.startsWith("ollama:")) trEngine = "ollama:" + name;   // the first local model becomes the engine
    } catch (e) { busy = ""; if (!isAbort(e)) notifyError($t("ol.pullFailed", { name, e: e.message })); }
    await load(); onChanged();
  }
  async function remove(name) {
    if (!(await confirmDialog($t("ol.delConfirm", { name })))) return;
    try { await postJson("/api/ollama-delete", { name }); } catch (e) { notifyError($t("ol.delFailed", { name, e: e.message })); }
    if (trEngine === "ollama:" + name) trEngine = "google";
    await load(); onChanged();
  }
  // "ok" = fits VRAM (fast), "slow" = runs on RAM (CPU, slower), "no" = too big for this machine, "" = unknown
  function fit(m) {
    const g = st?.gpu; if (!g || !m.vram) return "";
    if (m.vram <= (g.vramGB || 0)) return "ok";
    if (m.vram <= (g.ramGB || 0)) return "slow";
    return "no";
  }
  const paramSize = (n) => { const m = /(\d+(?:\.\d+)?)\s*b/i.exec(n || ""); return m ? parseFloat(m[1]) : 0; };
  $: reviewer = [...(st?.models || [])].sort((a, b) => paramSize(b.name) - paramSize(a.name))[0]?.name || "";
  $: installedNames = new Set((st?.models || []).map((m) => m.name));
  $: TIERS = [["best", $t("ol.tier.best")], ["light", $t("ol.tier.light")], ["heavy", $t("ol.tier.heavy")]];
</script>

<section class="olm" aria-label={$t("ol.title")}>
  <div class="ohead">
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>
    <h3>{$t("ol.title")}</h3>
    {#if st}
      <span class="state" class:on={st.running} class:mid={!st.running && st.installed}><span class="dot" aria-hidden="true"></span>
        {st.running ? $t("ol.running") : st.installed ? $t("ol.stopped") : $t("ol.notInstalled")}</span>
    {/if}
    <span class="grow"></span>
    {#if st?.gpu}<span class="hw">{st.gpu.gpu ? `${st.gpu.gpu} · ${st.gpu.vramGB} GB VRAM` : $t("ol.noGpu")} · {st.gpu.ramGB} GB RAM</span>{/if}
  </div>

  {#if !st}
    <p class="dim">{$t("ol.checking")}</p>
  {:else}
    {#if !st.installed}
      <div class="row-acts"><button class="pbtn" on:click={install} disabled={!!busy}>{$t("ol.install")}</button></div>
    {:else if !st.running}
      <div class="row-acts"><button class="pbtn" on:click={start} disabled={!!busy}>{$t("ol.start")}</button></div>
    {/if}
    {#if busy}<p class="busy" role="status">{busy}</p>{/if}

    {#if st.running}
      <div class="grp">
        <h4>{$t("ol.yourModels")}</h4>
        {#each st.models as m (m.name)}
          <div class="model">
            <code class="mono">{m.name}</code>
            {#if m.size}<span class="dim small">{(m.size / 1e9).toFixed(1)} GB</span>{/if}
            {#if m.name === reviewer}<span class="badge info">{$t("ol.forReview")}</span>{/if}
            {#if trEngine === "ollama:" + m.name}<span class="badge brand">{$t("ol.forTr")}</span>{/if}
            <span class="grow"></span>
            {#if trEngine !== "ollama:" + m.name}<button class="gbtn btn-sm" on:click={() => (trEngine = "ollama:" + m.name)}>{$t("ol.useThis")}</button>{/if}
            <button class="gbtn btn-sm" on:click={() => remove(m.name)}>{$t("ol.delete")}</button>
          </div>
        {:else}
          <p class="dim small">{$t("ol.noModels")}</p>
        {/each}
      </div>

      <div class="grp">
        <div class="h4row"><h4>{$t("ol.getModel")}</h4><span class="dim small">{$t("ol.byHardware")}</span></div>
        {#each TIERS as [tier, label]}
          {#if (st.recommended || []).some((r) => r.tier === tier)}
            <div class="tier">{label}</div>
            <ul class="recs">
              {#each (st.recommended || []).filter((r) => r.tier === tier) as r (r.name)}
                <li title={r.note || ""}>
                  <span class="rtxt"><code class="mono">{r.name}</code>
                    <span class="fit fit-{fit(r)}"><span class="fdot" aria-hidden="true"></span>{fit(r) ? $t("ol.fit." + fit(r)) : $t("ol.fit.unknown")} · {r.vram} GB{#if r.tr} · {$t("ol.forTranslation")}{/if}</span></span>
                  {#if installedNames.has(r.name)}<span class="badge ok">{$t("ol.have")}</span>
                  {:else}<button class="sbtn btn-sm" aria-label={$t("ol.pullName", { name: r.name })} on:click={() => pull(r.name)} disabled={!!busy}>{$t("ol.pull")}</button>{/if}
                </li>
              {/each}
            </ul>
          {/if}
        {/each}
        <div class="custom">
          <label class="cinput"><span class="sr">{$t("ol.customLabel")}</span>
            <input class="mono" placeholder={$t("ol.customPlaceholder")} bind:value={pullName} on:keydown={(e) => e.key === "Enter" && pull(pullName)} /></label>
          <button class="sbtn" on:click={() => pull(pullName)} disabled={!!busy || !pullName.trim()}>{$t("ol.pull")}</button>
        </div>
      </div>
    {/if}
    <p class="note"><b>{$t("ol.depthTitle")}</b> {$t("ol.depth")}</p>
  {/if}
</section>

<style>
  .olm { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; }
  .ohead { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; color: var(--text2); }
  h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  h4 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text2); }
  .h4row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
  .state { display: flex; align-items: center; gap: 7px; font-size: 13px; color: var(--text3); }
  .state .dot { width: 8px; height: 8px; border-radius: 999px; background: var(--text3); }
  .state.on { color: var(--ok); } .state.on .dot { background: var(--ok); }
  .state.mid { color: var(--warn); } .state.mid .dot { background: var(--warn); }
  .hw { font-size: 12.5px; color: var(--text3); }
  .grow { flex: 1; }
  .grp { display: flex; flex-direction: column; gap: 8px; }
  .model { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 10px 12px; border-radius: var(--r-md); background: var(--panel); }
  .model code { font-size: 13px; }
  .tier { font-size: 12px; color: var(--text3); margin-top: 4px; }
  .recs { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr)); gap: 8px; }
  .recs li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--border); }
  .rtxt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .rtxt code { font-size: 13px; color: var(--text); }
  .fit { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text3); }
  .fdot { width: 7px; height: 7px; border-radius: 999px; background: currentColor; }
  .fit-ok { color: var(--ok); } .fit-slow { color: var(--warn); } .fit-no { color: var(--danger); }
  .custom { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
  .cinput { flex: 1 1 240px; }
  .cinput input { width: 100%; height: 36px; padding: 0 12px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 13px; }
  .busy { margin: 0; font-size: 13px; color: var(--info); }
  .note { margin: 0; padding: 12px 14px; border-radius: var(--r-md); background: var(--panel); font-size: 13px; color: var(--text2); }
  .note b { color: var(--text); font-weight: 600; }
  .row-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .dim { color: var(--text3); margin: 0; }
  .small { font-size: 12.5px; }
</style>
