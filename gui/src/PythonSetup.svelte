<script>
  // Python for Unity games (roadmap F1, src/server/python.mjs): the state; one click installs python.org's embeddable
  // Python with UnityPy into LocaForge's own folder (tools/python — nothing goes into Windows), with the step, progress
  // and Cancel; Remove takes away what LocaForge installed. In the "Python is needed" dialog (PythonDialog) and in
  // Settings → About (`manage`). An install outlives this card: the top-bar pill follows it (lib/jobs.js), and a card
  // opened later takes it back. Dispatches `ready` once Python can be used (at once in the dialog when it already can)
  // and `change` after an install or a removal.
  import { onMount, onDestroy, createEventDispatcher } from "svelte";
  import { t } from "./lib/i18n.js";
  import { getJson, postJson, pollJob } from "./lib/api.js";
  import { confirmDialog, toast, notifyError } from "./lib/notify.js";
  import { jobSet, jobEnd } from "./stores.js";
  import { followJob, unfollowJob } from "./lib/jobs.js";

  export let manage = false;          // Settings → About: what is in use, Remove
  export let busy = false;            // read by the dialog (bind:busy): an install is running
  const dispatch = createEventDispatcher();
  const JOB = "python-install", PROG = "/api/python/install-progress";
  let st = null, run = null, err = "", poll = null, loaded = false;
  $: busy = !!run;

  onMount(load);
  onDestroy(() => { if (poll) { poll.abort(); poll = null; followJob(JOB, PROG, $t("py.job")); } });

  async function load() {
    try { st = await getJson("/api/python"); } catch { st = null; }
    loaded = true;
    if (st?.ready && !manage) return dispatch("ready", st);          // installed meanwhile: what was started goes on
    const s = await getJson(PROG).catch(() => null);
    if (s && !s.finished) follow();                                 // an install is running (the dialog was hidden)
  }
  async function install() {
    err = "";
    try { await postJson("/api/python/install", {}); } catch (e) { err = $t("py.failed", { e: e.message }); return; }
    follow();
  }
  async function follow() {
    unfollowJob(JOB);
    run = { pct: 0, step: "python" };
    const ac = (poll = new AbortController());
    let s = null;
    try {
      s = await pollJob(PROG, (x) => {
        run = { pct: x.percent || 0, step: x.meta?.step || run?.step || "python" };
        jobSet(JOB, { label: $t("py.job"), done: run.pct, total: 100 });
      }, { signal: ac.signal, intervalMs: 600 });
    } catch (e) {
      if (e?.name === "AbortError") return;                         // the card closed: lib/jobs.js follows the install
      err = $t("py.failed", { e: e.message });
    }
    poll = null; run = null; jobEnd(JOB);
    if (s?.cancelled) toast($t("py.cancelled"));
    else if (s?.error) err = $t("py.failed", { e: s.error });
    try { st = await getJson("/api/python"); } catch { /* keep the last state */ }
    if (s && !s.error && !s.cancelled) {
      dispatch("change", st);
      if (st?.ready) { toast($t("py.ready"), "success"); dispatch("ready", st); }
    }
  }
  const cancel = () => postJson("/api/python/cancel", {}).catch(() => {});
  async function remove() {
    if (!(await confirmDialog($t("py.removeConfirm")))) return;
    try { st = await postJson("/api/python/remove", {}); toast($t("py.removed"), "success"); dispatch("change", st); }
    catch (e) { notifyError(e.message); }
  }
</script>

<div class="py" class:manage>
  {#if !loaded}
    <p class="dim">{$t("py.checking")}</p>
  {:else if run}
    <div class="dl" role="status">
      <span>{$t("py.step." + run.step)}</span><span class="mono">{run.pct}%</span>
      <div class="bar"><span style:width="{run.pct}%"></span></div>
      <button class="gbtn btn-sm" on:click={cancel}>{$t("modal.cancel")}</button>
    </div>
  {:else if st?.ready}
    {#if manage}
      <div class="have">
        <span>{st.version} · UnityPy {st.unitypy}<span class="dim small note">{st.local ? $t("py.local") : $t("py.own")}</span></span>
        <span class="dim small mono">{st.exe}</span>
      </div>
      {#if st.installed}<button class="gbtn btn-sm" on:click={remove}>{$t("py.remove")}</button>{/if}
    {/if}
  {:else}
    {#if manage}<span class="warn">{$t("about.noPython")}</span>{/if}
    {#if st?.version && !st.unitypy}<span class="dim small">{$t("py.noUnityPy", { v: st.version })}</span>{/if}
    {#if st && !st.installable}
      <p class="warn">{$t("py.noVenv")}</p>
    {:else}
      <p class="what">{$t(st?.offer ? "py.what" : "py.whatVenv", { v: st?.offer || "" })}</p>
      <div class="acts">
        <button class={manage ? "sbtn btn-sm" : "pbtn"} on:click={install}>{$t(err ? "py.retry" : "py.install")}</button>
        {#if st?.installed}<button class="gbtn btn-sm" on:click={remove}>{$t("py.remove")}</button>{/if}
      </div>
    {/if}
  {/if}
  {#if err}<p class="err" role="alert">{err}</p>{/if}
</div>

<style>
  .py { display: flex; flex-direction: column; gap: 10px; align-items: flex-start; min-width: 0; }
  .py.manage { gap: 6px; }
  .py p { margin: 0; }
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
