<script>
  // Updates (roadmap F3, src/server/update.mjs), in Settings → About: which version this is and whether a newer one is out
  // (the public releases repository), what's new; a packaged build gets it in one click — download (progress, Cancel; the
  // SHA-256 checked by the server), then "Restart LocaForge": the server copies it over itself and starts again, and the
  // page reloads once the new version answers. A git checkout is told to `git pull`, another copy gets the download page.
  // "Check once a day" = lf.updateCheck (App.svelte asks at start; the server keeps the answer for a day).
  import { onMount, onDestroy } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson, pollJob, postQuiet } from "./lib/api.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { notifyError, toast } from "./lib/notify.js";
  import { updateInfo, jobSet, jobEnd } from "./stores.js";

  let busy = "", dl = null, poll = null, auto = getPref("lf.updateCheck", "1") !== "0";
  $: u = $updateInfo;
  onMount(async () => {
    if (!u) await check(false);
    const s = await getJson("/api/update/progress").catch(() => null);
    if (s && !s.finished) follow();                                 // a download is running (the page was left)
  });
  onDestroy(() => poll?.abort());

  async function check(force = true) {
    busy = "check";
    try { updateInfo.set(await getJson(`/api/update${force ? "?force=1" : ""}`)); } catch (e) { notifyError(e.message); }
    finally { busy = ""; }
  }
  async function download() {
    try { await postJson("/api/update/download", {}); } catch (e) { return notifyError(e.message); }
    follow();
  }
  async function follow() {
    dl = { pct: 0 };
    poll = new AbortController();
    let s = null;
    try {
      s = await pollJob("/api/update/progress", (x) => { dl = { pct: x.percent || 0 }; jobSet("update", { label: $t("upd.job"), done: dl.pct, total: 100 }); },
        { signal: poll.signal, intervalMs: 700 });
    } catch (e) { if (e?.name === "AbortError") return; notifyError(e.message); }
    dl = null; poll = null; jobEnd("update");
    if (s?.cancelled) toast($t("upd.cancelled"));
    else if (s?.error) notifyError($t("upd.failed", { e: s.error }));
    try { updateInfo.set(await getJson("/api/update")); } catch { /* keep */ }
  }
  const cancel = () => postQuiet("/api/update/cancel", {});
  async function restart() {
    busy = "restart";
    const to = u?.pending?.version;
    try { await postJson("/api/update/apply", {}); }
    catch (e) { busy = ""; return notifyError(e.message); }
    for (let i = 0; i < 90; i++) {                                  // the new server takes over the port: ~2–5 s
      await new Promise((r) => setTimeout(r, 1000));
      const s = await getJson("/api/update").catch(() => null);
      if (s && s.current === to) { location.reload(); return; }
    }
    busy = ""; notifyError($t("upd.noRestart"));
  }
  function setAuto(on) { auto = on; setPref("lf.updateCheck", on ? "1" : "0"); }
  const mb = (n) => $t("upd.mb", { n: $fmtNum(Math.max(1, Math.round((n || 0) / 1e6))) });
  const when = (iso) => { try { return new Date(iso).toLocaleDateString($t("num.locale"), { day: "numeric", month: "long", year: "numeric" }); } catch { return ""; } };
  const openPage = () => postQuiet("/api/open-external", { url: u?.url });
</script>

<div class="upd">
  <div class="state">
    {#if busy === "restart"}
      <span class="spin" aria-hidden="true"></span><span>{$t("upd.restarting")}</span>
    {:else if !u}
      <span class="dim">{$t("upd.checking")}</span>
    {:else if u.pending}
      <span class="badge ok">{$t("upd.ready", { v: u.pending.version })}</span>
    {:else if u.error}
      <span class="warn">{$t("upd.error", { e: u.error })}</span>
    {:else if u.newer}
      <span class="badge brand">{$t("upd.newer", { v: u.latest })}</span>{#if u.published}<span class="dim small">{when(u.published)}</span>{/if}
    {:else if u.latest === null}
      <span class="dim">{$t("upd.noRelease")}</span>
    {:else}
      <span class="ok">{$t("upd.latest", { v: u.current })}</span>
    {/if}
  </div>
  {#if u?.newer && u.notes && !u.pending}
    <details class="notes"><summary>{$t("upd.whatsNew")}</summary><p>{u.notes}</p></details>
  {/if}
  {#if dl}
    <div class="dl" role="status">
      <span>{$t("upd.downloading")}</span><span class="mono">{dl.pct}%</span>
      <div class="bar"><span style:width="{dl.pct}%"></span></div>
      <button class="gbtn btn-sm" on:click={cancel}>{$t("modal.cancel")}</button>
    </div>
  {/if}
  <div class="acts">
    {#if u?.pending && u.canApply}
      <button class="pbtn btn-sm" on:click={restart} disabled={!!busy}>{$t("upd.restart")}</button>
    {:else if u?.newer && !dl}
      {#if u.how === "self" && u.asset}
        <button class="pbtn btn-sm" on:click={download} disabled={!!busy}>{$t("upd.get", { size: mb(u.asset.size) })}</button>
      {:else if u.how === "git"}
        <span class="dim small">{$t("upd.git")}</span>
      {/if}
      {#if u.how !== "self" || !u.asset}<button class="sbtn btn-sm" on:click={openPage}>{$t("upd.page")}</button>{/if}
    {/if}
    <!-- bordered: a quiet button alone under the status read as text indented by its padding -->
    <button class="sbtn btn-sm" on:click={() => check(true)} disabled={!!busy || !!dl}>{busy === "check" ? $t("upd.checking") : $t("upd.check")}</button>
  </div>
  <label class="auto"><input type="checkbox" checked={auto} on:change={(e) => setAuto(e.currentTarget.checked)} /> {$t("upd.auto")}</label>
</div>

<style>
  .upd { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .dim { color: var(--text3); }
  .small { font-size: 12px; }
  .state { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
  .ok { color: var(--ok); }
  .warn { color: var(--warn); }
  .notes summary { cursor: pointer; color: var(--text2); font-size: 13px; }
  .notes p { margin: 6px 0 0; white-space: pre-wrap; font-size: 13px; line-height: 1.5; color: var(--text); max-height: 14em; overflow: auto; }
  .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .auto { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text2); cursor: pointer; width: fit-content; }
  .dl { display: grid; grid-template-columns: 1fr auto auto; gap: 6px 10px; align-items: center; font-size: 13px; }
  .dl button { grid-column: 3; grid-row: 1 / 3; }
  .dl .bar { grid-column: 1 / 3; height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .dl .bar span { display: block; height: 100%; background: var(--info); transition: width .3s; }
  .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--info-line); border-top-color: var(--info); animation: upd-spin .8s linear infinite; }
  @keyframes upd-spin { to { transform: rotate(360deg); } }
</style>
