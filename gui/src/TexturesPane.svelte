<script>
  // The game page's Textures tab (roadmap stage E, v1 — Unity): the game's textures with text. "Find textures" scans
  // (a job: every Texture2D listed, the candidates drawn, Windows' text recognition reads them) → a grid with filters
  // (with text / interface / marked / edited, size, name), a mark "translate", "Open in editor" (the full original
  // exported, a copy made and opened in the system's image editor) or "Show the file" (for Photoshop, GIMP, Krita…).
  // A saved edit is picked up by itself (the copy's bytes differ from the original — checked on focus and every few
  // seconds while a copy is open). Edited pictures go into the game with the next install, through XUnity.
  // After a game update (a scan of another build) an opened texture whose picture changed gets a mark: «Порівняти» (the
  // original beside the new one), «Взяти новий оригінал» or «Залишити старий» (/api/textures/newer).
  import { onDestroy } from "svelte";
  import { t } from "./lib/i18n.js";
  import { getJson, postJson, pollJob } from "./lib/api.js";
  import { jobSet, jobEnd } from "./stores.js";
  import { notifyError, toast } from "./lib/notify.js";
  import { askPython, isNeedPython } from "./lib/python.js";

  export let analysis = null;
  export let appid = "";
  export let live = false;

  let data = null, loadedFor = null, busy = false, pct = 0, filter = "text", size = "any", q = "", openBusy = "";
  let poll = new AbortController();
  const isAbort = (e) => e?.name === "AbortError";
  $: engine = analysis?.engine?.name || "";
  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));
  const enc = encodeURIComponent;

  $: if (appid && engine && loadedFor !== appid) load();
  async function load(quiet = false) {
    loadedFor = appid;
    try {
      const r = await getJson(`/api/textures?appid=${enc(appid)}&engine=${enc(engine)}`);
      if (loadedFor !== appid) return;
      if (!quiet) filter = (r.items || []).some((x) => x.ocr?.english) ? "text" : "all";   // no text read → everything
      data = r;
    } catch (e) { if (!quiet) notifyError(e.message); }
  }

  async function scan(again = false) {
    if (busy) return;
    busy = true; pct = 0;
    const id = "textures:" + appid;
    try {
      const r = await postJson("/api/textures-scan", { appid, analysis });
      if (r.needPython) { busy = false; if (!again && (await askPython())) return scan(true); return; }
      if (r.supported === false) return;
      jobSet(id, { label: $t("tex.scanning"), done: 0, total: 100 });
      const s = await pollJob(`/api/textures-progress?appid=${enc(appid)}`, (x) => { pct = x.percent || 0; jobSet(id, { done: x.done, total: x.total }); }, { signal: poll.signal });
      if (s.error) { if (isNeedPython(s.error) && !again) { busy = false; if (await askPython()) return scan(true); return; } notifyError($t("tex.failed", { error: s.error })); }
      else {
        toast($t("tex.found", { n: fmt(s.result?.textures), c: fmt(s.result?.drawn), w: fmt(s.result?.withText) }), "success");
        if (s.result?.changed) toast($t("tex.changedFound", { n: fmt(s.result.changed) }), "warning", 8000);
      }
      await load();
    } catch (e) { if (!isAbort(e)) notifyError($t("tex.failed", { error: e.message })); }
    finally { busy = false; jobEnd(id); }
  }

  async function mark(it, on) {
    try { Object.assign(it, await postJson("/api/textures/mark", { appid, id: it.id, translate: on })); data = data; }
    catch (e) { notifyError(e.message); }
  }
  async function open(it, how) {
    openBusy = it.id;
    try {
      const r = await postJson("/api/textures/open", { appid, id: it.id, analysis, how });
      if (r.needPython) { if (await askPython()) return open(it, how); return; }
      if (r.supported === false) return;
      Object.assign(it, r); data = data;
      if (how === "edit") toast($t("tex.opened"), "info");
    } catch (e) { notifyError($t("tex.openFailed", { error: e.message })); }
    finally { openBusy = ""; }
  }
  // the updated game's picture: take it as the original (the edit kept aside) or keep the old one
  let comparing = "";
  async function newer(it, take) {
    try {
      const r = await postJson("/api/textures/newer", { appid, id: it.id, take });
      Object.assign(it, r); data = data; comparing = "";
      if (take) toast(r.oldEdit ? $t("tex.tookNew", { file: r.oldEdit.split(/[\\/]/).pop() }) : $t("tex.tookNewClean"), "success");
    } catch (e) { notifyError(e.message); }
  }
  async function resetEdit(it) {
    try { Object.assign(it, await postJson("/api/textures/reset", { appid, id: it.id })); data = data; }
    catch (e) { notifyError(e.message); }
  }

  // a saved edit is picked up by itself: on coming back to the window, and every 4 s while a copy exists
  $: watching = !!data?.items?.some((x) => x.hasEdit);
  let timer = null;
  function watch(on) { clearInterval(timer); timer = on ? setInterval(() => load(true), 4000) : null; }
  $: watch(watching && live);
  const onFocus = () => { if (data?.scanned) load(true); };
  onDestroy(() => { clearInterval(timer); poll.abort(); });

  const SIZES = { any: () => true, small: (x) => Math.max(x.w, x.h) < 256, medium: (x) => Math.max(x.w, x.h) >= 256 && Math.max(x.w, x.h) < 1024, large: (x) => Math.max(x.w, x.h) >= 1024 };
  const FILTERS = { text: (x) => x.ocr?.english, ui: (x) => x.ui, marked: (x) => x.translate, edited: (x) => x.edited, changed: (x) => x.changed, all: () => true };
  $: items = data?.items || [];
  $: counts = Object.fromEntries(Object.keys(FILTERS).map((k) => [k, items.filter(FILTERS[k]).length]));
  $: shown = items.filter((x) => FILTERS[filter](x) && SIZES[size](x) && (!q || x.name.toLowerCase().includes(q.toLowerCase())));
  $: when = data?.at ? new Date(data.at).toLocaleString($t("num.locale")) : "";
  const pic = (it, kind) => `/api/textures/image?appid=${enc(appid)}&id=${it.id}&kind=${kind}&v=${data?.at}`;
  const thumb = (it) => `/api/textures/image?appid=${enc(appid)}&id=${it.id}&kind=${it.edited ? "edit" : "thumbs"}&v=${it.edited ? it.editedAt : data?.at}`;
</script>

<svelte:window on:focus={onFocus} />

<article class="card wide">
  {#if data && !data.supported}
    <h3>{$t("tex.title")}</h3>
    <p class="sub">{$t("tex.unsupported")}</p>
  {:else if !data?.scanned}
    <h3>{$t("tex.title")}</h3>
    <p>{$t("tex.intro")}</p>
    <p class="sub">{$t("tex.how")}</p>
    <div class="acts"><button class="pbtn btn-lg" on:click={() => scan()} disabled={busy || !live}>{busy ? $t("tex.scanningPct", { n: pct }) : $t("tex.scan")}</button></div>
  {:else}
    <h3>{$t("tex.title")}</h3>
    <p>{$t("tex.summary", { n: fmt(data.counts.textures), c: fmt(data.counts.candidates), d: fmt(data.counts.drawn), w: fmt(data.counts.withText) })}
      {#if data.counts.capped}<span class="dim">{$t("tex.capped", { n: fmt(data.counts.capped) })}</span>{/if}</p>
    <p class="sub">{data.ocr?.available ? $t("tex.ocr", { lang: data.ocr.lang || "—" }) : $t("tex.noOcr")} · {$t("tex.when", { when })}</p>
    <p class="sub">{$t("tex.install")}</p>
    <div class="acts"><button class="sbtn" on:click={() => scan()} disabled={busy || !live}>{busy ? $t("tex.scanningPct", { n: pct }) : $t("tex.rescan")}</button></div>
  {/if}
</article>

{#if data?.scanned}
  <div class="tbar">
    <div class="chips" role="group" aria-label={$t("tex.filter")}>
      {#each Object.keys(FILTERS).filter((k) => k !== "changed" || counts.changed) as k}
        <button class="chipbtn" aria-pressed={filter === k} on:click={() => (filter = k)}>{$t("tex.f." + k)} <span class="mono">{fmt(counts[k])}</span></button>
      {/each}
    </div>
    <select class="field" bind:value={size} aria-label={$t("tex.size")}>
      {#each Object.keys(SIZES) as k}<option value={k}>{$t("tex.s." + k)}</option>{/each}
    </select>
    <input class="field field-search" type="search" bind:value={q} placeholder={$t("tex.search")} aria-label={$t("tex.search")} />
  </div>

  {#if !shown.length}
    <p class="sub empty">{$t("tex.none")}</p>
  {:else}
    <div class="grid">
      {#each shown as it (it.id)}
        <div class="tile" class:marked={it.translate} class:edited={it.edited} class:changed={it.changed}>
          {#if comparing === it.id}
            <div class="cmp">
              <figure><img src={pic(it, "orig")} alt={$t("tex.cmpOld")} /><figcaption class="dim small">{$t("tex.cmpOld")}</figcaption></figure>
              <figure><img src={pic(it, "newer")} alt={$t("tex.cmpNew")} /><figcaption class="dim small">{$t("tex.cmpNew")}</figcaption></figure>
            </div>
          {/if}
          <div class="pic">{#if !it.error}<img src={thumb(it)} alt={it.name} loading="lazy" />{:else}<span class="dim small">{$t("tex.noPicture")}</span>{/if}</div>
          <div class="info">
            <div class="name mono" title={it.name}>{it.name}</div>
            <div class="dim small">{it.w}×{it.h} · {it.format}{#if it.sprites} · {$t("tex.sprites", { n: it.sprites })}{/if}</div>
            <div class="badges">
              {#if it.ocr?.english}<span class="badge ok" title={(it.ocr.lines || []).map((l) => l.text).join(" · ")}>{$t("tex.b.text")}</span>{/if}
              {#if it.ui}<span class="badge info">{$t("tex.b.ui")}</span>{/if}
              {#if it.edited}<span class="badge brand">{$t("tex.b.edited")}</span>{/if}
              {#if it.changed}<span class="badge warn" data-tip={$t("tex.changedTip")}>{$t("tex.b.changed")}</span>{/if}
              {#if it.dupes}<span class="badge warn" data-tip={$t("tex.dupesTip")}>{$t("tex.b.dupes", { n: it.dupes })}</span>{/if}
            </div>
            {#if it.ocr?.words?.length}<div class="words small" title={(it.ocr.lines || []).map((l) => l.text).join(" · ")}>«{it.ocr.words.slice(0, 6).join(" ")}»</div>{/if}
            <label class="chk small"><input type="checkbox" checked={it.translate} on:change={(e) => mark(it, e.currentTarget.checked)} /> {$t("tex.translate")}</label>
            <div class="row">
              <button class="sbtn btn-sm" on:click={() => open(it, "edit")} disabled={!!openBusy || !live || !!it.error}>{openBusy === it.id ? $t("tex.exporting") : $t("tex.open")}</button>
              <button class="gbtn btn-sm" on:click={() => open(it, "reveal")} disabled={!!openBusy || !live || !!it.error}>{$t("tex.reveal")}</button>
              {#if it.hasEdit}<button class="gbtn btn-sm" on:click={() => resetEdit(it)} data-tip={$t("tex.resetTip")}>{$t("tex.reset")}</button>{/if}
            </div>
            {#if it.changed}
              <div class="row">
                <button class="gbtn btn-sm" aria-pressed={comparing === it.id} on:click={() => (comparing = comparing === it.id ? "" : it.id)}>{comparing === it.id ? $t("tex.compareHide") : $t("tex.compare")}</button>
                <button class="sbtn btn-sm" on:click={() => newer(it, true)} data-tip={$t("tex.takeNewTip")}>{$t("tex.takeNew")}</button>
                <button class="gbtn btn-sm" on:click={() => newer(it, false)} data-tip={$t("tex.keepOldTip")}>{$t("tex.keepOld")}</button>
              </div>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .tbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: 100%; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .tbar select { width: auto; }
  .tbar input { flex: 1 1 200px; max-width: 320px; }
  .empty { margin: 8px 2px; }
  .grid { width: 100%; display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; }
  .tile { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden; display: flex; flex-direction: column; }
  .tile.marked { border-color: var(--brand-line, var(--brand)); }
  .tile.edited { border-color: var(--brand); }
  .tile.changed { border-color: var(--warn-line, var(--warn)); }
  .cmp { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 6px; border-bottom: 1px solid var(--border-soft); }
  .cmp figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 2px; min-width: 0; }
  .cmp img { max-width: 100%; max-height: 140px; object-fit: contain;
    background: repeating-conic-gradient(var(--hover) 0 25%, var(--field) 0 50%) 0 0 / 12px 12px; }
  .pic { height: 150px; display: flex; align-items: center; justify-content: center; border-bottom: 1px solid var(--border-soft);
    background: repeating-conic-gradient(var(--hover) 0 25%, var(--field) 0 50%) 0 0 / 16px 16px; }
  .pic img { max-width: 100%; max-height: 100%; object-fit: contain; image-rendering: auto; }
  .info { padding: 10px 12px; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
  .small { font-size: 12px; }
  .dim { color: var(--text3); }
  .badges { display: flex; flex-wrap: wrap; gap: 4px; min-height: 0; }
  .words { color: var(--text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chk { display: inline-flex; align-items: center; gap: 6px; color: var(--text2); cursor: pointer; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; }
</style>
