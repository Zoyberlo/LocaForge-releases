<script>
  // Library home (board "1 · Бібліотека"): shown when no game is selected. Continue work (games with translated
  // lines, newest first) · Can be translated (supported games without Ukrainian, not started — two full rows, however
  // wide the window) · How it works. Uses the window's width (up to 2000 px), like the game page.
  import { t } from "./lib/i18n.js";
  import { rpc, getJson, tauri } from "./lib/api.js";
  import { games, gameCount, projects, gameInfo, selected, editorCtx, view, libFilter, gameTab } from "./stores.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { notifyError } from "./lib/notify.js";
  import { isSupportedEngine, engineShown } from "./lib/engine.js";

  let howHidden = getPref("lf.howHidden", "") === "1";
  const key = (g) => String(g.appid || g.path);
  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));

  $: byApp = Object.fromEntries(($games || []).filter((g) => g.appid).map((g) => [String(g.appid), g]));
  $: work = ($projects || []).filter((p) => p.translated > 0).sort((a, b) => b.updated - a.updated)
    .map((p) => ({ p, g: byApp[String(p.appid)] || { appid: p.appid, name: p.name, path: null }, info: $gameInfo[String(p.appid)] || null }));
  $: workIds = new Set(work.map((w) => String(w.p.appid)));
  const isUa = (g, info) => !!(info?.uk || g.uk);
  $: candidates = ($games || []).filter((g) => {
    const info = $gameInfo[key(g)];
    return isSupportedEngine(g.engine) && info && info.supported !== false && !isUa(g, info) && !info.encrypted && !workIds.has(String(g.appid));
  }).sort((a, b) => a.name.localeCompare(b.name));
  $: uaCount = ($games || []).filter((g) => isUa(g, $gameInfo[key(g)])).length;

  function changed(ts) {
    if (!ts) return "";
    const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 864e5);
    if (days <= 0) return $t("home.changedToday");
    if (days === 1) return $t("home.changedYesterday");
    if (days < 30) return $t("home.changedDays", { n: days });
    return new Date(ts).toLocaleDateString($t("num.locale"));
  }
  function stateOf(w) {
    if (w.info?.updated) return { line: $t("home.updatedLine"), updated: true };
    if (w.info?.installed) return { line: $t("home.installedLine", { n: fmt(w.p.total) }), done: true };
    if (w.p.translated >= w.p.total) return { line: $t("home.readyLine", { n: fmt(w.p.total) }), ready: true };
    return { line: $t("home.workLine", { done: fmt(w.p.translated), total: fmt(w.p.total) }) };
  }
  // `tab` = the game page tab it opens on: a ready card's "Install" opens Install, not the Overview (inventory 6a, code-only)
  const select = (g, tab = "overview") => { gameTab.set(tab); selected.set({ appid: g.appid, name: g.name, path: g.path }); };
  async function continueWork(w) {
    // a game the library has no folder for (uninstalled, or in a library not scanned): its stored project opens without an
    // analysis, as the editor's rail does — its game page analyzed the folder "null" (inventory 6a #7)
    if (!w.g.path) {
      gameTab.set("translation"); selected.set({ appid: w.g.appid, name: w.g.name, path: null });
      editorCtx.set({ appid: w.g.appid, name: w.g.name, analysis: null });
      return view.set("editor");
    }
    try {
      const analysis = await rpc("analyze", { path: w.g.path, appid: w.g.appid });
      select(w.g);
      editorCtx.set({ appid: w.g.appid, name: w.g.name, analysis });
      view.set("editor");
    } catch (e) { notifyError(e.message); }
  }
  async function addFromFolder() {
    if (tauri) return;
    try { const r = await getJson(`/api/pick-folder?title=${encodeURIComponent($t("pick.folderTitle"))}`); if (r.path) selected.set({ appid: null, name: null, path: r.path }); }
    catch (e) { notifyError(e.message); }
  }
  function hideHow() { howHidden = true; setPref("lf.howHidden", "1"); }
  function initials(name) {
    const w = String(name || "?").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
    return ((w[0]?.[0] || "?") + (w[1]?.[0] || w[0]?.[1] || "")).toUpperCase();
  }
  // "Can be translated": exactly two rows of tiles at the current width (TILE px + 12 px gaps).
  const TILE = 200;
  let tilesW = 0;
  $: tileCols = Math.max(1, Math.floor((tilesW + 12) / (TILE + 12)));
  function measure(node) {                   // clientWidth = CSS px also under the interface zoom (bind:clientWidth adds an iframe)
    const set = () => (tilesW = node.clientWidth);
    set();                                   // now — a window that isn't painted yet delivers no ResizeObserver callback
    const ro = new ResizeObserver(set);
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }
  // the art can come seconds late (the background game check keeps the server busy at the start) or not at all: the
  // striped placeholder with the game's initials shows until the image has loaded (a CSS background hid it at once → an
  // empty grey box)
  const artSrc = (g) => (g?.appid && !tauri ? `/api/banner?appid=${encodeURIComponent(g.appid)}` : "");
  const noArt = (e) => { e.currentTarget.style.display = "none"; };
</script>

<div class="home">
  <div class="wrap">
    <div class="head">
      <div class="head-txt">
        <h1 class="display">{$t("home.title")}</h1>
        <p>{$t("home.sub", { n: $gameCount ?? "…", ua: uaCount, work: work.length })}</p>
      </div>
      <button class="sbtn" on:click={addFromFolder}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        {$t("home.notSteam")}
      </button>
    </div>

    {#if work.length}
      <section aria-labelledby="cont-h">
        <h2 id="cont-h">{$t("home.continue")}</h2>
        <div class="cards">
          {#each work.slice(0, 6) as w (w.p.appid)}
            {@const st = stateOf(w)}
            <article class="card">
              <button class="art" aria-label={w.g.name} on:click={() => select(w.g)}>
                <span class="art-ini display" aria-hidden="true">{initials(w.g.name)}</span>
                {#if artSrc(w.g)}<img class="art-img" src={artSrc(w.g)} alt="" on:error={noArt} />{/if}
              </button>
              <div class="body">
                <div>
                  <h3>{w.g.name}</h3>
                  <div class="line">{st.line}</div>
                </div>
                <div class="pbar" role="progressbar" aria-label={$t("home.translated")} aria-valuenow={w.p.percent} aria-valuemin="0" aria-valuemax="100">
                  <div style:width={`${w.p.percent}%`} class:ok={st.done}></div>
                </div>
                <div class="foot">
                  {#if st.done}
                    <span class="ingame">{$t("home.inGame")}</span><span class="when">{$t("home.checkIt")}</span>
                  {:else}
                    <span class="mono pct">{w.p.percent}%</span><span class="when">{changed(w.p.updated)}</span>
                  {/if}
                  <span class="grow"></span>
                  {#if st.updated}
                    <button class="pbtn btn-sm" on:click={() => select(w.g)}>{$t("home.open")}</button>
                  {:else if st.done}
                    <button class="sbtn btn-sm" on:click={() => select(w.g)}>{$t("home.open")}</button>
                  {:else if st.ready}
                    <button class="pbtn btn-sm" on:click={() => select(w.g, "install")}>{$t("home.install")}</button>
                  {:else}
                    <button class="pbtn btn-sm" on:click={() => continueWork(w)}>{$t("home.continueBtn")}</button>
                  {/if}
                </div>
              </div>
            </article>
          {/each}
        </div>
      </section>
    {/if}

    {#if candidates.length}
      <section aria-labelledby="can-h">
        <div class="sec-head">
          <h2 id="can-h">{$t("home.can")}</h2>
          <span class="hint">{$t("home.canHint")}</span>
          <span class="grow"></span>
          {#if candidates.length > tileCols * 2}<button class="link" on:click={() => libFilter.set(["can"])}>{$t("home.showAll", { n: candidates.length })}</button>{/if}
        </div>
        <div class="tiles" use:measure>
          {#each candidates.slice(0, tileCols * 2) as g (key(g))}
            <button class="tile" on:click={() => select(g)}>
              <span class="tile-art"><span class="art-ini display" aria-hidden="true">{initials(g.name)}</span>
                {#if artSrc(g)}<img class="art-img" src={artSrc(g)} alt="" on:error={noArt} />{/if}</span>
              <span class="tile-name">{g.name}</span>
              <span class="tile-meta">{engineShown(g)}</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}

    {#if !howHidden}
      <section class="how" aria-labelledby="how-h">
        <div class="sec-head">
          <h2 id="how-h">{$t("home.how")}</h2>
          <span class="grow"></span>
          <button class="gbtn btn-sm" on:click={hideHow}>{$t("home.hide")}</button>
        </div>
        <ol>
          {#each [1, 2, 3, 4] as i}
            <li><span class="num mono">{i}</span><span><b>{$t(`home.step${i}t`)}</b> {$t(`home.step${i}`)}</span></li>
          {/each}
        </ol>
      </section>
    {/if}
  </div>
</div>

<style>
  .home { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 28px 32px 40px; }
  .wrap { max-width: 2000px; display: flex; flex-direction: column; gap: 32px; }
  .head { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 24px; }
  .head-txt { flex: 1 1 320px; }
  h1 { margin: 0; font-weight: 600; font-size: 26px; letter-spacing: -.01em; }
  .head p { margin: 8px 0 0; color: var(--text2); }
  section { display: flex; flex-direction: column; gap: 14px; }
  h2 { margin: 0; font-size: 17px; font-weight: 600; }
  .sec-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; }
  .hint { color: var(--text3); font-size: 13px; }
  .grow { flex: 1; }
  .link { background: none; border: 0; padding: 0; color: var(--brand-ink); font: 500 13px var(--font-ui); cursor: pointer; filter: none; }
  .link:hover { text-decoration: underline; filter: none; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr)); gap: 16px; }   /* one card ≠ a full-width banner */
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden; display: flex; flex-direction: column; }
  .art { position: relative; height: 92px; border: 0; padding: 0; cursor: pointer; background-color: #222831; background-size: cover;
    background-position: center; background-image: repeating-linear-gradient(135deg, rgba(255,255,255,.035) 0 10px, transparent 10px 20px); filter: none; }
  .art:hover { filter: brightness(1.08); }
  .art-ini { position: absolute; left: 16px; bottom: 10px; font-weight: 700; font-size: 34px; color: rgba(255,255,255,.16); }
  .art-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }   /* covers the initials once it loads */
  .body { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 10px; }
  h3 { margin: 0; font-size: 15px; font-weight: 600; }
  .line { font-size: 12.5px; color: var(--text2); }
  .pbar { height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .pbar > div { height: 100%; background: var(--brand); }
  .pbar > div.ok { background: var(--ok); }
  .foot { display: flex; align-items: center; gap: 10px; }
  .pct { font-size: 12px; color: var(--brand-ink); }
  .when { font-size: 12px; color: var(--text3); }
  .ingame { font-size: 12px; color: var(--ok); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }   /* 200 = TILE */
  .tile { display: flex; flex-direction: column; align-items: stretch; gap: 6px; padding: 0 0 12px; background: var(--card);
    border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; cursor: pointer; text-align: left; color: var(--text);
    font: 14px var(--font-ui); filter: none; }
  .tile:hover { border-color: var(--border-strong); filter: none; }
  .tile-art { position: relative; height: 84px; background-color: #222831; background-size: cover; background-position: center;
    background-image: repeating-linear-gradient(135deg, rgba(255,255,255,.035) 0 10px, transparent 10px 20px); }
  .tile-art .art-ini { font-size: 24px; left: 12px; bottom: 6px; }
  .tile-name { padding: 0 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tile-meta { padding: 0 12px; font-size: 12px; color: var(--text3); }
  .how ol { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  .how li { display: flex; gap: 12px; align-items: flex-start; background: var(--card); border: 1px solid var(--border);
    border-radius: var(--r-md); padding: 14px; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .how b { color: var(--text); font-weight: 600; }
  .num { flex: 0 0 auto; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--brand-bg);
    color: var(--brand-ink); border: 1px solid var(--brand-line); font-size: 12px; }
</style>
