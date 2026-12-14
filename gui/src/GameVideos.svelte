<script>
  // The game page's Text tab: the game's video files (/api/game-videos) — which formats can be read — and "Subtitles"
  // to open one on the Video page. Cutscene subtitles that live in the game's text are already in the extraction.
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson } from "./lib/api.js";
  import { notifyError } from "./lib/notify.js";
  import { mediaSel, view } from "./stores.js";

  export let dir = "";
  let videos = null, loadedFor = null, showAll = false, opening = "";
  $: if (dir && dir !== loadedFor) load();
  async function load() {
    loadedFor = dir; videos = null; showAll = false;
    try { videos = (await getJson(`/api/game-videos?dir=${encodeURIComponent(dir)}`)).videos || []; } catch { videos = []; }
  }
  async function open(v) {
    opening = v.path;
    try { const m = await postJson("/api/media/open", { path: v.path }); mediaSel.set(m.id); view.set("video"); }
    catch (e) { notifyError(e.message); }
    finally { opening = ""; }
  }
  const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(0.1, b / 1e6).toFixed(1)} MB`);
  $: byExt = Object.entries((videos || []).reduce((m, v) => ((m[v.ext] = (m[v.ext] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  $: shown = showAll ? videos : (videos || []).slice(0, 8);
</script>

{#if videos?.length}
  <article class="card wide">
    <h3>{$t("gvid.title", { n: $fmtNum(videos.length) })}</h3>
    <p class="sub">{$t("gvid.hint")}</p>
    <div class="exts">
      {#each byExt as [ext, n]}
        <span class="ext" class:bad={ext === "bk2" || ext === "usm"}>.{ext} <span class="mono">{$fmtNum(n)}</span></span>
      {/each}
    </div>
    {#if videos.some((v) => v.support === "bink2")}<p class="note">{$t("gvid.bink2")}</p>{/if}
    {#if videos.some((v) => v.support === "usm")}<p class="note">{$t("gvid.usm")}</p>{/if}
    <ul class="vids">
      {#each shown as v (v.path)}
        <li>
          <span class="vtxt"><span class="mono vrel">{v.rel}</span><span class="dim small">{size(v.size)}</span></span>
          {#if v.support === "ok"}
            <button class="sbtn btn-sm" on:click={() => open(v)} disabled={!!opening}>{opening === v.path ? "…" : $t("gvid.make")}</button>
          {:else}
            <span class="badge">{v.support === "bink2" ? "Bink 2" : "USM"}</span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if videos.length > 8 && !showAll}<button class="link" on:click={() => (showAll = true)}>{$t("gp.src.showMore", { n: videos.length - 8 })}</button>{/if}
  </article>
{/if}

<style>
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; width: 100%; }
  h3 { margin: 0; font-size: 15px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); }
  .sub { margin: 0; color: var(--text2); font-size: 13px; }
  .note { margin: 0; color: var(--text3); font-size: 12.5px; }
  .exts { display: flex; flex-wrap: wrap; gap: 6px; }
  .ext { font-size: 12px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--border); color: var(--text2); }
  .ext.bad { color: var(--text3); border-style: dashed; }
  .vids { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; }
  .vids li { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid var(--border-soft); }
  .vtxt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .vrel { font-size: 12.5px; overflow-wrap: anywhere; }
  .dim { color: var(--text3); }
  .small { font-size: 12px; }
  .link { align-self: flex-start; background: none; border: 0; padding: 4px 0; color: var(--brand-ink); font: 500 13px var(--font-ui); cursor: pointer; filter: none; }
</style>
