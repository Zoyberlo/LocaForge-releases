<script>
  // Cpp2IL for newer Unity IL2CPP games (roadmap U2, src/server/cpp2il.mjs) — PythonSetup's twin: the state; one click
  // downloads the ONE pinned Cpp2IL release (≈15 MB, MIT, from its author's GitHub page) into LocaForge's own folder
  // (tools/cpp2il), with the percent and Cancel; Remove takes it away with the games' dummy DLLs. In the dialog
  // (PythonDialog, askCpp2il) and in Settings → About (`manage`). A download outlives this card: the top-bar pill follows
  // it (lib/jobs.js). Dispatches `ready` once it can be used (at once in the dialog when it already can) and `change`.
  import { onMount, onDestroy, createEventDispatcher } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson, pollJob } from "./lib/api.js";
  import { confirmDialog, toast, notifyError } from "./lib/notify.js";
  import { jobSet, jobEnd } from "./stores.js";
  import { followJob, unfollowJob } from "./lib/jobs.js";

  export let manage = false;          // Settings → About: what is there, Remove
  export let busy = false;            // read by the dialog (bind:busy): a download is running
  const dispatch = createEventDispatcher();
  const JOB = "cpp2il-install", PROG = "/api/cpp2il/install-progress";
  let st = null, run = null, err = "", poll = null, loaded = false;
  $: busy = !!run;
  const mb = (b) => Math.max(1, Math.round((b || 0) / 1048576));

  onMount(load);
  onDestroy(() => { if (poll) { poll.abort(); poll = null; followJob(JOB, PROG, $t("c2.job")); } });

  async function load() {
    try { st = await getJson("/api/cpp2il"); } catch { st = null; }
    loaded = true;
    if (st?.ok && !manage) return dispatch("ready", st);            // downloaded meanwhile: what was started goes on
    const s = await getJson(PROG).catch(() => null);
    if (s && !s.finished) follow();                                 // a download is running (the dialog was hidden)
  }
  async function install() {
    err = "";
    try { await postJson("/api/cpp2il/install", {}); } catch (e) { err = $t("c2.failed", { e: e.message }); return; }
    follow();
  }
  async function follow() {
    unfollowJob(JOB);
    run = { pct: 0 };
    const ac = (poll = new AbortController());
    let s = null;
    try {
      s = await pollJob(PROG, (x) => {
        run = { pct: x.percent || 0 };
        jobSet(JOB, { label: $t("c2.job"), done: run.pct, total: 100 });
      }, { signal: ac.signal, intervalMs: 500 });
    } catch (e) {
      if (e?.name === "AbortError") return;                         // the card closed: lib/jobs.js follows the download
      err = $t("c2.failed", { e: e.message });
    }
    poll = null; run = null; jobEnd(JOB);
    if (s?.cancelled) toast($t("c2.cancelled"));
    else if (s?.error) err = $t("c2.failed", { e: s.error });
    try { st = await getJson("/api/cpp2il"); } catch { /* keep the last state */ }
    if (s && !s.error && !s.cancelled) {
      dispatch("change", st);
      if (st?.ok) { toast($t("c2.ready"), "success"); dispatch("ready", st); }
    }
  }
  const cancel = () => postJson("/api/cpp2il/cancel", {}).catch(() => {});
  async function remove() {
    if (!(await confirmDialog($t("c2.removeConfirm")))) return;
    try { st = await postJson("/api/cpp2il/remove", {}); toast($t("c2.removed"), "success"); dispatch("change", st); }
    catch (e) { notifyError(e.message); }
  }
</script>

<div class="c2" class:manage>
  {#if !loaded}
    <p class="dim">{$t("py.checking")}</p>
  {:else if run}
    <div class="dl" role="status">
      <span>{$t("c2.downloading")}</span><span class="mono">{run.pct}%</span>
      <div class="bar"><span style:width="{run.pct}%"></span></div>
      <button class="gbtn btn-sm" on:click={cancel}>{$t("modal.cancel")}</button>
    </div>
  {:else if st?.ok}
    {#if manage}
      <div class="have">
        <span>Cpp2IL {st.version}<span class="dim small note">{$t("c2.builds", { n: $fmtNum(st.builds), mb: $fmtNum(mb(st.bytes)) })}</span></span>
        <span class="dim small mono">{st.exe}</span>
      </div>
      <button class="gbtn btn-sm" on:click={remove}>{$t("py.remove")}</button>
    {/if}
  {:else}
    {#if manage && !st?.installed}<span class="dim">{$t("c2.none")}</span>{/if}
    {#if st?.installed}<span class="warn">{$t("c2.damaged")}</span>{/if}
    {#if st && !st.installable}
      <p class="warn">{$t("c2.windowsOnly")}</p>
    {:else}
      <p class="what">{$t("c2.what", { v: st?.version || "", mb: $fmtNum(mb(st?.size)) })}</p>
      <div class="acts">
        <button class={manage ? "sbtn btn-sm" : "pbtn"} on:click={install}>{$t(err ? "py.retry" : "c2.install")}</button>
        {#if st?.installed}<button class="gbtn btn-sm" on:click={remove}>{$t("py.remove")}</button>{/if}
      </div>
    {/if}
  {/if}
  {#if err}<p class="err" role="alert">{err}</p>{/if}
</div>

<style>
  .c2 { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; min-width: 0; }
  .c2.manage { gap: 6px; }
  .c2 p { margin: 0; }
  .dim { color: var(--text3); }              /* .dim / .small are not global — another component's never reach here */
  .small { font-size: 12px; }
  .what { color: var(--text2); font-size: 13px; line-height: 1.5; }
  .have { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .have .note { margin-left: 8px; }
  .mono { overflow-wrap: anywhere; }
  .acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .warn { color: var(--warn); }
  .err { color: var(--danger); font-size: 12px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 9em; overflow: auto; }
  .dl { align-self: stretch; display: grid; grid-template-columns: 1fr auto auto; gap: 6px 10px; align-items: center; font-size: 13px; }
  .dl button { grid-column: 3; grid-row: 1 / 3; }
  .dl .bar { grid-column: 1 / 3; height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .dl .bar span { display: block; height: 100%; background: var(--info); transition: width .3s; }
</style>
