<script>
  // Video tools (src/media/tools.mjs): ffmpeg, whisper.cpp (CPU or NVIDIA build) and the Whisper models — status,
  // download on demand (one at a time, cancellable), remove. On the Video page (the gear, the get-lines form's "Models…")
  // and in Settings → Video. The model used (`lf.whisperModel`) is also picked in the Video page's get-lines form.
  // Dispatches "change" with the fresh status after anything is installed or removed.
  import { onDestroy, createEventDispatcher } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson, pollJob } from "./lib/api.js";
  import { notifyError, confirmDialog, toast } from "./lib/notify.js";
  import { getPref, setPref } from "./lib/prefs.js";

  export let active = true;
  const dispatch = createEventDispatcher();
  let st = null, dl = null, poll = null;           // dl = { what, pct } while a download runs
  let model = getPref("lf.whisperModel", "");
  $: if (model) { setPref("lf.whisperModel", model); if (st) dispatch("change", st); }   // the page reads the pref
  let was = false;
  $: { if (active && !was) load(); was = active; }
  onDestroy(() => poll?.abort());
  const gb = (bytes) => (bytes / 1e9 >= 1 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

  async function load() {
    try { st = await getJson("/api/media/status"); } catch { st = null; }
    if (st && (!model || !st.models.some((m) => m.name === model))) model = st.recommended.model;
    const s = await getJson("/api/media/dl-progress").catch(() => null);
    if (s && s.total != null && !s.finished && !poll) follow(s.meta?.what || "");
    dispatch("change", st);
  }
  async function follow(what) {
    dl = { what, pct: 0 };
    poll = new AbortController();
    try {
      const s = await pollJob("/api/media/dl-progress", (x) => (dl = { what, pct: x.percent || 0 }), { signal: poll.signal, intervalMs: 700 });
      if (s.error && s.error !== "cancelled") notifyError(s.error);
      else if (!s.error) {
        toast($t("media.done"), "success");
        // the pinned build was gone (BtbN prunes its daily builds): the newest one, checked only by its own server's digest
        if (s.result?.pinned === false) toast($t("media.notPinned", { name: s.result.name || "" }), "warning", 9000);
      }
    } catch (e) { if (e?.name === "AbortError") return; notifyError(e.message); }
    dl = null; poll = null;
    await load();
  }
  async function install(body, what) {
    try { await postJson("/api/media/install", body); follow(what); } catch (e) { notifyError(e.message); }
  }
  const cancel = () => postJson("/api/media/cancel", { job: "media-dl" }).catch(() => {});
  async function remove(body, label) {
    if (!(await confirmDialog($t("media.removeConfirm", { name: label })))) return;
    try { await postJson("/api/media/remove-tool", body); }
    catch (e) {   // DEF-195, DEF-197
      notifyError(e.code === "download-running" ? $t("media.removeBusy") : e.code === "media-running" ? $t("media.removeInUse") : e.message);
    }
    await load();
  }
  $: win = st?.platform === "win32";                 // the CUDA build is published for Windows only
  $: recW = st?.recommended?.whisper;
</script>

<section class="mt" aria-label={$t("media.title")}>
  <div class="head">
    <h3>{$t("media.title")}</h3>
    <span class="grow"></span>
    {#if st?.gpu}<span class="hw">{st.gpu.gpu ? `${st.gpu.gpu} · ${st.gpu.vramGB} GB VRAM` : $t("ol.noGpu")} · {st.gpu.ramGB} GB RAM</span>{/if}
  </div>
  {#if !st}
    <p class="dim">{$t("ol.checking")}</p>
  {:else}
    {#if dl}
      <div class="dl" role="status">
        <span>{$t("media.downloading", { what: dl.what })}</span><span class="mono">{dl.pct}%</span>
        <div class="bar"><span style:width="{dl.pct}%"></span></div>
        <button class="gbtn btn-sm" on:click={cancel}>{$t("modal.cancel")}</button>
      </div>
    {/if}

    <div class="tool">
      <div class="ttxt"><b>ffmpeg</b><span class="desc">{$t("media.ffmpegDesc")}</span>
        <span class="state" class:ok={st.ffmpeg}>{st.ffmpeg ? $t("media.have", { v: st.ffmpeg.version || "" }) + (st.ffmpeg.local ? "" : " · PATH") : $t("media.missing")}</span></div>
      {#if !st.ffmpeg}<button class="pbtn btn-sm" disabled={!!dl} on:click={() => install({ tool: "ffmpeg" }, "ffmpeg")}>{$t("media.get", { size: "~90 MB" })}</button>
      {:else if st.ffmpeg.local}<button class="gbtn btn-sm" disabled={!!dl} on:click={() => remove({ tool: "ffmpeg" }, "ffmpeg")}>{$t("ol.delete")}</button>{/if}
    </div>

    <div class="tool">
      <div class="ttxt"><b>whisper.cpp</b><span class="desc">{$t("media.whisperDesc")}</span>
        <span class="state" class:ok={st.whisper}>{st.whisper ? $t("media.have", { v: (st.whisper.variant === "cuda" ? "NVIDIA" : st.whisper.variant === "cpu" ? $t("media.cpu") : "PATH") + (st.whisper.build ? " · " + st.whisper.build : "") }) : $t("media.missing")}</span></div>
      {#if !st.whisper}
        <div class="btns">
          {#if win}<button class={recW === "cuda" ? "pbtn btn-sm" : "sbtn btn-sm"} disabled={!!dl} on:click={() => install({ tool: "whisper", variant: "cuda" }, "whisper.cpp NVIDIA")}>{$t("media.getCuda", { size: "675 MB" })}</button>{/if}
          <button class={recW === "cpu" || !win ? "pbtn btn-sm" : "sbtn btn-sm"} disabled={!!dl} on:click={() => install({ tool: "whisper", variant: "cpu" }, "whisper.cpp")}>{$t("media.getCpu", { size: win ? "9 MB" : "10 MB" })}</button>
        </div>
      {:else if st.whisper.local}<button class="gbtn btn-sm" disabled={!!dl} on:click={() => remove({ tool: "whisper" }, "whisper.cpp")}>{$t("ol.delete")}</button>{/if}
    </div>

    <div class="models">
      <h4>{$t("media.models")}</h4>
      {#each st.models as m (m.name)}
        <label class="model" class:sel={model === m.name}>
          <input type="radio" name="wmodel" value={m.name} bind:group={model} disabled={!m.installed} />
          <span class="mtxt"><code class="mono">{m.name}</code>
            <span class="desc">{$t("media.tier." + m.tier)} · {gb(m.size)}</span></span>
          {#if m.name === st.recommended.model}<span class="badge brand">{$t("media.rec")}</span>{/if}
          {#if m.installed}<button class="gbtn btn-sm" disabled={!!dl} on:click|preventDefault={() => remove({ model: m.name }, m.name)}>{$t("ol.delete")}</button>
          {:else}<button class="sbtn btn-sm" disabled={!!dl} on:click|preventDefault={() => install({ model: m.name }, m.name)}>{$t("ol.pull")}</button>{/if}
        </label>
      {/each}
      <p class="note">{$t("media.where", { dir: st.dir })} {$t("media.licenses")}</p>
    </div>
    {#if st.models.some((x) => x.installed) && !st.vad}<p class="warn">{$t("media.noVad")}</p>{/if}
    <p class="dim small">{$t("media.total", { n: $fmtNum(st.models.filter((x) => x.installed).length) })}</p>
  {/if}
</section>

<style>
  .mt { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
  h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  h4 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text2); }
  .grow { flex: 1; }
  .hw { font-size: 12.5px; color: var(--text3); }
  .tool { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 12px 14px; border-radius: var(--r-md); background: var(--panel); }
  .ttxt { flex: 1 1 280px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .desc { font-size: 12.5px; color: var(--text2); font-weight: 400; }
  .state { font-size: 12.5px; color: var(--warn); }
  .state.ok { color: var(--ok); }
  .btns { display: flex; flex-wrap: wrap; gap: 8px; }
  .models { display: flex; flex-direction: column; gap: 8px; }
  .model { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--border); cursor: pointer; }
  .model.sel { border-color: var(--brand-line); background: var(--brand-bg); }
  .model input { accent-color: var(--brand); }
  .mtxt { flex: 1 1 200px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .mtxt code { font-size: 13px; color: var(--text); }
  .dl { display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 6px 12px; padding: 10px 12px; border-radius: var(--r-md); background: var(--info-bg); border: 1px solid var(--info-line); font-size: 13px; }
  .dl .bar { grid-column: 1 / 3; height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .dl .bar span { display: block; height: 100%; background: var(--info); transition: width .3s; }
  .dl button { grid-column: 3; grid-row: 1 / 3; }
  .note { margin: 4px 0 0; font-size: 12.5px; color: var(--text3); overflow-wrap: anywhere; }
  .warn { margin: 0; font-size: 12.5px; color: var(--warn); }
  .dim { color: var(--text3); margin: 0; }
  .small { font-size: 12.5px; }
</style>
