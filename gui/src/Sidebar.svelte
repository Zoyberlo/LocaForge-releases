<script>
  // Game library, compact like Steam's (the author's call, 2026-10-09): a filter list with checkboxes · refresh ·
  // add-from-folder · search · the pinned games and the rest as sections that fold, with counts. No Home row: the logo
  // and the Games tab go to the library home. A row is one line — artwork, name, a small mark for the game's state;
  // right-click → the game's context menu: launch, pin / unpin, open its folder, analyze again. Enrichment analyzes each
  // supported game in the background (cached server-side) and is shown as a top-bar job.
  import { onMount } from "svelte";
  import { t } from "./lib/i18n.js";
  import { rpc, tauri, getJson, postJson, postQuiet } from "./lib/api.js";
  import { games, gameCount, searching, selected, analysisBump, enriching, projects, gameInfo, jobSet, jobEnd, libFilter, gameTab,
    refreshGame, LIB_STATES } from "./stores.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { resizer } from "./lib/resize.js";
  import { notifyError, toast } from "./lib/notify.js";
  import LibraryRow from "./LibraryRow.svelte";
  import ContextMenu from "./ContextMenu.svelte";
  import { isSupportedEngine, engineShown } from "./lib/engine.js";

  let query = "";
  let favorites = new Set((() => { try { return JSON.parse(getPref("lf.favorites", "[]")); } catch { return []; } })());
  const showIcons = !tauri;
  const key = (g) => String(g.appid || g.path);

  // The filter = the game states shown (LIB_STATES, each game has exactly one). The pref was one of four chips before
  // (all · work · noua · ua) — read those as the states they meant.
  const OLD_FILTER = { all: LIB_STATES, work: ["work"], noua: ["work", "can", "key", "unsupported"], ua: ["ua"] };
  function readFilter() {
    const v = getPref("lf.libFilter", "all");
    if (OLD_FILTER[v]) return [...OLD_FILTER[v]];
    try { const a = JSON.parse(v); if (Array.isArray(a)) return LIB_STATES.filter((s) => a.includes(s)); } catch { /* not JSON */ }
    return [...LIB_STATES];
  }
  libFilter.set(readFilter());
  $: setPref("lf.libFilter", JSON.stringify($libFilter));

  async function loadGames() {
    searching.set(true);
    try { const list = await rpc("listSteamGames", {}); games.set(list); gameCount.set(list.length); enrich(list); }
    catch { /* the empty list explains itself */ }
    finally { searching.set(false); }
  }
  async function loadProjects() {
    try { projects.set(await getJson("/api/projects")); } catch { /* no server: nothing in progress */ }
  }
  onMount(async () => { searching.set(true); await loadProjects(); loadGames(); });   // projects first: enrichment checks their install state

  // "Refresh all": the server drops cached detection, then every game is re-analyzed in place.
  let lastBump = 0, refreshing = false;
  $: if ($analysisBump !== lastBump) { lastBump = $analysisBump; enrich($games, { fresh: true }); loadProjects(); }
  async function refreshAll() {
    if (refreshing || $enriching) return;
    refreshing = true;
    try { await postJson("/api/refresh-all", {}); analysisBump.update((n) => n + 1); }
    catch (e) { notifyError(e.message); }
    finally { refreshing = false; }
  }

  // Background enrichment: language / fan translation / encryption / backend per game, install state for games in
  // progress. A run token discards results from a superseded run.
  let run = 0;
  async function enrich(list, opts = {}) {
    if (tauri) return;
    const me = ++run;
    const queue = (list || []).filter((g) => g.appid && isSupportedEngine(g.engine));
    const total = queue.length; let done = 0;
    if (!total) return;
    enriching.set(true);
    jobSet("library", { label: $t("job.library"), done, total });
    const worker = async () => {
      while (queue.length && me === run) {
        const g = queue.shift();
        let info = null;
        try { info = await checkGame(g, opts.fresh); } catch { /* leave the row as it was */ }
        if (me !== run) return;
        if (info) putInfo(g, info);
        jobSet("library", { done: ++done });
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (me === run) { enriching.set(false); jobEnd("library"); }
  }
  /** One game's library facts (Ukrainian from the files OR Steam, fan translation, encryption, backend, version; the
   *  install state for a game in progress). */
  async function checkGame(g, fresh) {
    const a = await rpc("analyze", { path: g.path, appid: g.appid, fresh });
    const info = { uk: !!a?.localization?.ukrainianPresent || !!a?.steamUk, known: !!(a?.knownLoc?.length || a?.knownLoc?.entries?.length),
      encrypted: !!a?.localization?.encrypted && !(a?.localization?.locales || []).length,
      backend: a?.unity?.scriptingBackend || null, ver: a?.godot?.godotVersion || a?.unity?.version || null,
      supported: a?.recommendation?.supported !== false, updated: !!a?.update,
      plugin: a?.described ? { name: a.described.pluginName || a.described.plugin, version: a.described.pluginVersion || "" } : null };   // D2
    if (($projects || []).some((p) => p.translated > 0 && String(p.appid) === String(g.appid))) info.installed = await installed(a, g.appid);
    return info;
  }
  function putInfo(g, info) {
    gameInfo.update((m) => ({ ...m, [key(g)]: info }));
    games.update((arr) => arr.map((x) => (key(x) === key(g) ? { ...x, uk: info.uk } : x)));
  }
  async function installed(a, appid) {
    const q = new URLSearchParams({ appid: String(appid) });
    if (a?.described) { q.set("engine", a.engine.name); q.set("root", a.root); }    // a game a plugin describes (D1)
    else if (a?.unity?.dataDir) q.set("data", a.unity.dataDir);
    else if (a?.unreal?.paksDir) q.set("paks", a.unreal.paksDir);
    else if (a?.godot?.pck) q.set("pck", a.godot.pck);
    else return false;
    try { return !!(await getJson("/api/install-status?" + q)).installed; } catch { return false; }
  }

  function togglePin(g) {
    const k = key(g);
    if (favorites.has(k)) favorites.delete(k); else favorites.add(k);
    favorites = favorites;
    setPref("lf.favorites", JSON.stringify([...favorites]));
  }

  // "In progress" = something is translated: an extraction alone (a game merely opened) is not work in progress.
  $: projByApp = Object.fromEntries(($projects || []).filter((p) => p.translated > 0).map((p) => [String(p.appid), p]));
  /** A game's ONE state — the filter's categories, the library home's sections: in progress > has Ukrainian > needs a
   *  key > not supported > can be translated (the rest: a fan translation, or a game not checked yet). */
  function stateOf(g, info, proj) {
    if (proj) return "work";
    if (info?.uk || g.uk) return "ua";
    if (info?.encrypted) return "key";
    if (!isSupportedEngine(g.engine) || info?.supported === false) return "unsupported";
    return "can";
  }
  function markOf(state, info, proj) {
    if (state === "work") {
      const text = `${proj.percent}%`;
      if (info?.updated) return { kind: "warn", icon: "alert", text, tip: $t("badge.updated") };   // Steam updated it under the translation
      if (info?.installed) return { kind: "ok", icon: "check", text, tip: $t("badge.installed") };
      return { kind: "brand", text, tip: $t("lib.s.work") };
    }
    if (state === "ua") return { kind: "ok", text: "UA", tip: $t("badge.ua") };
    if (state === "key") return { kind: "warn", icon: "key", tip: $t("badge.key") };
    if (info?.known) return { kind: "info", text: $t("lib.mk.fan"), tip: $t("badge.fan") };
    return null;
  }
  function metaOf(g, info) {
    const e = engineShown(g) || $t("lib.meta.unknown");
    if (g.engine === "Unity" && info?.backend) return `Unity · ${info.backend}`;
    if (g.engine === "Godot" && info?.ver) return `Godot ${String(info.ver).split(".")[0]}`;
    if (info?.encrypted) return `${e} · ${$t("lib.meta.encrypted")}`;
    if (info?.plugin) return `${e} · ${$t("lib.meta.plugin", { name: info.plugin.name, version: info.plugin.version ? "v" + info.plugin.version : "" }).trim()}`;
    return e;
  }
  $: rows = ($games || []).map((g) => {
    const info = $gameInfo[key(g)] || null, proj = projByApp[String(g.appid)];
    const state = stateOf(g, info, proj), mark = markOf(state, info, proj);
    return { g, state, mark, tip: `${metaOf(g, info)} · ${mark?.tip || $t("lib.s." + state)}`, pinned: favorites.has(key(g)) };
  }).sort((a, b) => a.g.name.localeCompare(b.g.name));
  $: counts = Object.fromEntries(LIB_STATES.map((s) => [s, rows.filter((r) => r.state === s).length]));
  $: on = new Set($libFilter);
  $: shown = rows.filter((r) => on.has(r.state) && (!query || r.g.name.toLowerCase().includes(query.toLowerCase())));
  $: pinned = shown.filter((r) => r.pinned);
  $: rest = shown.filter((r) => !r.pinned);                                  // a pinned game is listed once

  // ── the filter list (Steam's "Games and Software"): its label names what is shown ──
  let fOpen = false, fBar;
  $: filterLabel = labelOf(on, $t);
  function labelOf(on, tr) {
    const name = (s) => tr("lib.s." + s);
    if (on.size === LIB_STATES.length) return tr("lib.fAll");
    if (!on.size) return tr("lib.fNone");
    if (on.size === LIB_STATES.length - 1) return tr("lib.fExcept", { s: name(LIB_STATES.find((s) => !on.has(s))) });
    const a = LIB_STATES.filter((s) => on.has(s)).map(name);
    return a.length < 2 ? a[0] : a.slice(0, -1).join(", ") + tr("lib.fAnd") + a[a.length - 1];
  }
  function toggleState(s) {
    libFilter.update((a) => (a.includes(s) ? a.filter((x) => x !== s) : LIB_STATES.filter((x) => x === s || a.includes(x))));
  }
  function outside(e) { if (fOpen && fBar && !fBar.contains(e.target)) fOpen = false; }
  function escKey(e) { if (fOpen && e.key === "Escape") { e.stopPropagation(); fOpen = false; } }

  // ── sections that fold (Steam's collections), remembered; a search shows everything it found ──
  let folded = new Set((() => { try { return JSON.parse(getPref("lf.libFolded", "[]")); } catch { return []; } })());
  function toggleSec(id) {
    if (folded.has(id)) folded.delete(id); else folded.add(id);
    folded = folded;
    setPref("lf.libFolded", JSON.stringify([...folded]));
  }
  $: found = !!query.trim();
  $: sections = [
    { id: "pinned", label: $t("lib.pinned"), list: pinned },
    { id: "all", label: $t(pinned.length ? "lib.otherGames" : "lib.allGames"), list: rest },
  ].filter((s) => s.list.length);

  // ── the game's context menu (right-click on a row) ──
  let menu = null;                                   // { r, x, y }
  $: menuItems = !menu ? [] : [
    { id: "launch", label: $t("cap.launch"), disabled: !menu.r.g.appid, title: menu.r.g.appid ? "" : $t("lib.m.launchNA") },
    { id: "pin", label: $t(menu.r.pinned ? "lib.unpin" : "lib.pin") },
    { id: "folder", label: $t("lib.m.folder"), disabled: !menu.r.g.path },
    { sep: true },
    { id: "check", label: $t("gp.reanalyze") },
  ];
  function menuPick(id, g) {
    if (id === "launch") { postQuiet("/api/launch-game", { appid: g.appid }); toast($t("lib.launched", { name: g.name }), "info"); }
    else if (id === "pin") togglePin(g);
    else if (id === "folder") postQuiet("/api/open-folder", { dir: g.path });
    else if (id === "check") checkAgain(g);
  }
  // "Analyze again" for one game: its row here, and the game page if it is the open one (refreshGame).
  async function checkAgain(g) {
    const id = "check:" + key(g);
    jobSet(id, { label: $t("lib.checking", { name: g.name }) });
    try { putInfo(g, await checkGame(g, true)); refreshGame.set({ key: key(g), n: Date.now() }); toast($t("lib.checked", { name: g.name }), "success"); }
    catch (e) { notifyError(e.message); }
    finally { jobEnd(id); }
  }

  function select(g) { gameTab.set("overview"); selected.set({ appid: g.appid, name: g.name, path: g.path }); }
  async function addFromFolder() {
    if (tauri) return;
    try { const r = await getJson(`/api/pick-folder?title=${encodeURIComponent($t("pick.folderTitle"))}`); if (r.path) selected.set({ appid: null, name: null, path: r.path }); }
    catch (e) { notifyError(e.message); }
  }
  // The list's width, dragged by its right edge like Steam's library (the author, 2026-12-04): 0 = the default 300 px.
  const LIB_MIN = 220, LIB_MAX = 520;
  let libEl, libW = Number(getPref("lf.libW", "0")) || 0;
</script>

<svelte:window on:pointerdown={outside} on:keydown={escKey} />

<aside class="lib" aria-label={$t("lib.list")} bind:this={libEl} style:--lib-w={libW ? `${libW}px` : null}>
  <div class="lib-head">
    <div class="fbar" bind:this={fBar}>
      <button class="fbtn" aria-haspopup="true" aria-expanded={fOpen} title={filterLabel} on:click={() => (fOpen = !fOpen)}>
        <span class="flabel">{filterLabel}</span>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <button class="sbtn btn-icon" class:spinning={refreshing || $enriching} title={$t("lib.refresh")} aria-label={$t("lib.refresh")} on:click={refreshAll}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg>
      </button>
      <button class="sbtn btn-icon" title={$t("lib.add")} aria-label={$t("lib.add")} on:click={addFromFolder}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
      </button>
      {#if fOpen}
        <div class="fpop" role="group" aria-label={$t("lib.filters")}>
          {#each LIB_STATES as s (s)}
            <label class="fopt"><input type="checkbox" checked={on.has(s)} on:change={() => toggleState(s)} />
              <span>{$t("lib.s." + s)}</span><span class="n mono">{counts[s]}</span></label>
          {/each}
          {#if on.size !== LIB_STATES.length}
            <hr />
            <button class="fall" on:click={() => libFilter.set([...LIB_STATES])}>{$t("lib.fShowAll")}</button>
          {/if}
        </div>
      {/if}
    </div>
    <label class="field-search">
      <span class="sr">{$t("lib.search")}</span>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input class="field" type="search" placeholder={$t("lib.search")} bind:value={query} />
    </label>
  </div>

  <div class="lib-list">
    {#if shown.length}
      {#each sections as sec (sec.id)}
        {@const open = found || !folded.has(sec.id)}
        <button class="sec" aria-expanded={open} on:click={() => toggleSec(sec.id)}>
          <span class="fold" aria-hidden="true">{open ? "—" : "+"}</span>{sec.label} <span class="n">({sec.list.length})</span>
        </button>
        {#if open}
          {#each sec.list as r (key(r.g))}
            <LibraryRow {r} {showIcons} active={!!$selected && key($selected) === key(r.g)} on:select={() => select(r.g)} on:menu={(e) => (menu = { r, ...e.detail })} />
          {/each}
        {/if}
      {/each}
    {:else}
      <p class="empty">{$searching ? $t("status.searching") : !on.size ? $t("lib.fNoneHint") : $t("lib.empty")}</p>
    {/if}
  </div>
</aside>
<!-- a focusable separator with aria-valuenow is the ARIA splitter widget; Svelte counts it non-interactive -->
<!-- svelte-ignore a11y-no-noninteractive-tabindex -->
<div class="resizer" role="separator" aria-orientation="vertical" tabindex="0" aria-valuenow={libW || 300}
  aria-label={$t("lib.resize")} data-tip={$t("pane.resizeTip")}
  use:resizer={{ pane: () => libEl, edge: "right", min: LIB_MIN, max: LIB_MAX,
    set: (w) => (libW = w), save: (w) => setPref("lf.libW", String(w)), reset: () => { libW = 0; setPref("lf.libW", null); } }}></div>

{#if menu}
  {@const g = menu.r.g}
  <ContextMenu x={menu.x} y={menu.y} items={menuItems} label={g.name} on:pick={(e) => menuPick(e.detail, g)} on:close={() => (menu = null)} />
{/if}

<style>
  /* --lib-w = the width the user dragged (lf.libW); max-width keeps room for the game page after a window resize */
  .lib { width: var(--lib-w, 300px); flex: 0 0 var(--lib-w, 300px); max-width: 45%; min-height: 0; display: flex; flex-direction: column; background: var(--panel);
    border-right: 1px solid var(--border-soft); }
  .lib-head { padding: 12px 12px 8px; display: flex; flex-direction: column; gap: 8px; }
  .fbar { position: relative; display: flex; align-items: center; gap: 6px; }
  .fbtn { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 10px; border: 1px solid var(--border);
    border-radius: var(--r-sm); background: var(--field); color: var(--text); font: 500 13px var(--font-ui); text-align: left; cursor: pointer; filter: none; }
  .fbtn:hover, .fbtn[aria-expanded="true"] { border-color: var(--border-strong); filter: none; }
  .fbtn svg { flex: 0 0 auto; color: var(--text3); }
  .flabel { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fpop { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 30; padding: 6px; display: flex; flex-direction: column;
    background: var(--card); border: 1px solid var(--border-strong); border-radius: var(--r-md); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .fopt { display: flex; align-items: center; gap: 9px; height: 32px; padding: 0 8px; border-radius: var(--r-sm); font-size: 13.5px; cursor: pointer; }
  .fopt:hover { background: var(--hover); }
  .fopt input { margin: 0; accent-color: var(--brand); }
  .fopt .n { margin-left: auto; font-size: 12px; color: var(--text3); }
  .fpop hr { width: 100%; border: 0; border-top: 1px solid var(--border-soft); margin: 4px 0; }
  .fall { height: 30px; padding: 0 8px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text2); text-align: left;
    font: 13px var(--font-ui); cursor: pointer; filter: none; }
  .fall:hover { background: var(--hover); color: var(--text); filter: none; }
  .spinning svg { animation: lf-spin .9s linear infinite; }
  .lib-list { flex: 1; min-height: 0; overflow: auto; padding: 0 6px 16px; }
  .sec { display: flex; align-items: center; gap: 6px; width: 100%; margin-top: 6px; padding: 6px 8px 4px; border: 0; background: transparent;
    color: var(--text3); font: 600 11px var(--font-ui); letter-spacing: .06em; text-transform: uppercase; text-align: left; cursor: pointer; filter: none; }
  .sec:hover { color: var(--text2); filter: none; }
  .sec .fold { width: 10px; font-family: var(--font-mono); }
  .sec .n { font-weight: 500; letter-spacing: 0; }
  .empty { color: var(--text3); font-size: 13px; padding: 16px 10px; margin: 0; }
</style>
