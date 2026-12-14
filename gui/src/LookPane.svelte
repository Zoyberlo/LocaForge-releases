<script>
  // The game page's Install tab → "The look in the game" (Вигляд у грі; the author's plan of 2026-12-11,
  // src/install/look.mjs): the size of the translation's texts in the game, as settings the separate locale's plugin
  // applies while the game runs — a scale for every text, the fit that shrinks a text past the screen (and its smallest
  // size), the letters' weight (a dilation of the Ukrainian glyphs: DEF-252), one text's own size (by its line, or by its
  // place in the game). A change is saved in the project and written
  // into an installed game at once (POST /api/look with the analysis — the installer's live update, `look: true`): the
  // plugin reads it again within a second. Below, "Doesn't fit in the game": the texts the plugin saw run past the
  // screen in the game's last run (/api/look/overflows), each with a one-button shrink (an override at the size it fits).
  // Shown for a game whose separate locale sizes its texts (`eligible` = /api/separate-locale's `look`) or whose install
  // has such a system.
  import { t } from "./lib/i18n.js";
  import { getJson, postJson } from "./lib/api.js";
  import { notifyError } from "./lib/notify.js";

  export let appid = "";
  export let analysis = null;
  export let eligible = false;        // /api/separate-locale said `look: true`
  export let installedSep = null;     // the install's `info.separateLocale` ({systems, …}) or null
  export let installed = false;
  export let busy = false;

  const LOCALE = "uk";                // the Install tab installs Ukrainian
  const SHOWN = 200;                  // overrides / overflow texts listed, at most
  let data = null, loadedFor = null, game = null, liveAt = 0, saving = false;
  let over = null, overBusy = false, overFor = null, setNow = {};
  const enc = encodeURIComponent;
  const pct = (v) => Math.round(Number(v) * 100);
  const time = (at) => (at ? new Date(at).toLocaleString($t("num.locale"), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString($t("num.locale"), { maximumFractionDigits: 1 }) : "?");

  $: show = !!data && (eligible || !!installedSep?.systems?.some((s) => data.systems?.includes(s)));
  $: look = data?.look;
  let dragPct = null, dragWeight = null;                  // a slider while it is dragged (saved when let go)
  $: scalePct = dragPct ?? (look ? pct(look.scale) : 100);
  $: weightPct = dragWeight ?? (look ? pct(look.weight || 0) : 0);
  $: weightShown = (weightPct > 0 ? "+" : weightPct < 0 ? "−" : "") + (Math.abs(weightPct) / 100).toLocaleString($t("num.locale"), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  $: minPct = look ? pct(look.fit.min) : 55;
  $: lim = { scale: [0.5, 1.5], override: [0.3, 2], min: [0.3, 1], weight: [-0.5, 0.5], ...(data?.limits || {}) };

  $: if (appid && loadedFor !== appid) load();
  async function load() {
    const id = appid;
    loadedFor = id; data = null; game = null; over = null; overFor = null; setNow = {};
    try { const r = await getJson(`/api/look?appid=${enc(id)}&locale=${LOCALE}`); if (loadedFor === id) data = r; } catch { /* no look: the section stays hidden */ }
  }
  // would a change reach the game now? (nothing written) — asked again when the install changes
  $: probe(show && appid, installed, installedSep);
  async function probe(id) {
    if (!id || !analysis) { game = null; return; }
    try {
      const r = await postJson("/api/install-live", { appid: id, analysis, target: LOCALE, look: true, probe: true });
      if (appid === id) game = r.supported === false ? { live: false, reason: "not-supported" } : { live: !!r.live, reason: r.reason };
    } catch { game = null; }
  }
  $: if (show && installed && overFor !== appid) readOver();
  async function readOver() {
    const id = appid;
    overFor = id; overBusy = true;
    try {
      let r = await postJson("/api/look/overflows", { appid: id, analysis, target: LOCALE });
      if (r.incomplete) { await new Promise((ok) => setTimeout(ok, 700)); r = await postJson("/api/look/overflows", { appid: id, analysis, target: LOCALE }); }
      if (overFor === id) over = r;
    } catch (e) { if (overFor === id) over = { error: e.message }; }
    finally { if (overFor === id) overBusy = false; }
  }

  /** A change → saved, and into an installed game at once. → whether the server took it. */
  async function save(change) {
    const id = appid;
    saving = true;
    try {
      const r = await postJson("/api/look", { appid: id, locale: LOCALE, ...change, ...(analysis ? { analysis } : {}) });
      if (appid !== id) return false;
      data = { ...data, look: r.look };
      if (r.game) { game = r.game; if (r.game.live) liveAt = Date.now(); }
      return true;
    } catch (e) { notifyError($t("look.saveFailed", { msg: e.message })); return false; }
    finally { saving = false; }
  }
  const ref = (o) => (o.path ? { path: o.path } : { group: o.group, key: o.key });
  const asPct = (v, [lo, hi]) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi * 100, Math.max(lo * 100, Math.round(n))) / 100 : null; };
  function setOverride(o, scaleIn, wrap) {
    const scale = scaleIn == null ? o.scale : asPct(scaleIn, lim.override);
    if (scale == null) return;
    save({ add: [{ ...ref(o), scale, ...(wrap === "on" ? { wrap: true } : wrap === "off" ? { wrap: false } : wrap === "own" ? {} : o.wrap != null ? { wrap: o.wrap } : {}) }] });
  }
  async function shrink(e) {
    if (e.suggest == null) return;
    const o = e.group != null ? { group: e.group, key: e.key } : { path: e.path };
    if (await save({ add: [{ ...o, scale: e.suggest }] })) setNow = { ...setNow, [e.path + "\u0000" + e.text]: e.suggest };
  }
  const wrapOf = (o) => (o.wrap === true ? "on" : o.wrap === false ? "off" : "own");
  $: liveKey = !game ? "" : game.live ? (liveAt ? "look.live.done" : "look.live.on") : game.reason === "no-look" ? "look.live.reinstall" : "look.live.later";
</script>

{#if show && look}
  <article class="card wide look">
    <h3>{$t("look.title")}</h3>
    <p class="sub">{$t("look.sub")}</p>
    {#if liveKey}<p class={game?.live ? "okline" : game?.reason === "no-look" ? "warnline" : "note"}>{$t(liveKey, { time: liveAt ? new Date(liveAt).toLocaleTimeString($t("num.locale"), { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "" })}</p>{/if}

    <div class="lrow">
      <label class="lbl" for="look-scale" data-tip={$t("look.scaleTip")}>{$t("look.scale")}</label>
      <input id="look-scale" type="range" min={lim.scale[0] * 100} max={lim.scale[1] * 100} step="1" value={scalePct} disabled={busy || saving}
        on:input={(ev) => (dragPct = Number(ev.currentTarget.value))}
        on:change={async (ev) => { await save({ scale: Number(ev.currentTarget.value) / 100 }); dragPct = null; }} />
      <b class="val">{scalePct} %</b>
      {#if scalePct !== 100}<button class="gbtn btn-sm" on:click={() => save({ scale: 1 })} disabled={busy || saving}>{$t("look.reset")}</button>{/if}
    </div>
    <div class="lrow">
      <label class="lbl" for="look-weight" data-tip={$t("look.weightTip")}>{$t("look.weight")}</label>
      <input id="look-weight" type="range" min={lim.weight[0] * 100} max={lim.weight[1] * 100} step="5" value={weightPct} disabled={busy || saving}
        on:input={(ev) => (dragWeight = Number(ev.currentTarget.value))}
        on:change={async (ev) => { await save({ weight: Number(ev.currentTarget.value) / 100 }); dragWeight = null; }} />
      <b class="val">{weightShown}</b>
      {#if weightPct !== 0}<button class="gbtn btn-sm" on:click={() => save({ weight: 0 })} disabled={busy || saving}>{$t("look.weightReset")}</button>{/if}
    </div>
    <div class="lrow">
      <label class="chk"><input type="checkbox" checked={look.fit.on} disabled={busy || saving} on:change={(ev) => save({ fit: ev.currentTarget.checked })} /> {$t("look.fit")}</label>
      <label class="chk min" class:off={!look.fit.on}>{$t("look.min")}
        <input class="field pct" type="number" min={lim.min[0] * 100} max={lim.min[1] * 100} step="1" value={minPct} disabled={busy || saving || !look.fit.on}
          on:change={(ev) => { const v = asPct(ev.currentTarget.value, lim.min); if (v != null) save({ min: v }); }} /> %</label>
    </div>

    <h4>{$t("look.overrides")}{#if look.overrides.length}<span class="count">&nbsp;{look.overrides.length}</span>{/if}</h4>
    {#if !look.overrides.length}<p class="note">{$t("look.overridesNone")}</p>
    {:else}
      <ul class="ovr">
        {#each look.overrides.slice(0, SHOWN) as o (o.path ? "p" + o.path : "l" + o.group + "\u0000" + o.key)}
          <li>
            <span class="what" data-tip={o.path || `${o.group} · ${o.key}`}>
              <span class="badge">{$t(o.path ? "look.byPath" : "look.byLine")}</span>
              <code class="mono">{o.path || `${o.group} · ${o.key}`}</code></span>
            <input class="field pct" type="number" min={lim.override[0] * 100} max={lim.override[1] * 100} step="1" value={pct(o.scale)} disabled={busy || saving}
              aria-label={$t("look.ed.title")} on:change={(ev) => setOverride(o, ev.currentTarget.value)} /> %
            <select class="field wrap" value={wrapOf(o)} disabled={busy || saving} aria-label={$t("look.wrap.label")} on:change={(ev) => setOverride(o, null, ev.currentTarget.value)}>
              <option value="own">{$t("look.wrap.own")}</option>
              <option value="on">{$t("look.wrap.on")}</option>
              <option value="off">{$t("look.wrap.off")}</option>
            </select>
            <button class="gbtn btn-sm" on:click={() => save({ remove: [ref(o)] })} disabled={busy || saving}>{$t("look.remove")}</button>
          </li>
        {/each}
      </ul>
      {#if look.overrides.length > SHOWN}<p class="note">{$t("look.more", { n: look.overrides.length - SHOWN })}</p>{/if}
    {/if}

    <div class="ohead"><h4>{$t("look.over.title")}</h4>
      {#if installed}<button class="gbtn btn-sm" on:click={readOver} disabled={overBusy}>{$t("look.over.refresh")}</button>{/if}</div>
    <p class="sub">{$t("look.over.sub")}</p>
    {#if !installed || over?.installed === false}<p class="note">{$t("look.over.notInstalled")}</p>
    {:else if over?.error && !over?.entries?.length}<p class="warnline">{over.error}</p>
    {:else if over && !over.at && !over.entries?.length}<p class="note">{$t("look.over.notRun")}</p>
    {:else if over}
      {#if over.incomplete}<p class="note">{$t("look.over.incomplete")}</p>{/if}
      {#if !over.entries.length}<p class="okline">{$t("look.over.none", { time: time(over.at) })}</p>
      {:else}
        <p class="note">{$t("look.over.run", { time: time(over.at), n: over.entries.length })}</p>
        <ul class="over">
          {#each over.entries.slice(0, SHOWN) as e (e.path + "\u0000" + e.text)}
            {@const done = setNow[e.path + "\u0000" + e.text] ?? (e.override && e.suggest != null && e.override.scale <= e.suggest + 0.001 ? e.override.scale : null)}
            <!-- set here, or an override already as small as the list asks (the list is the LAST run's: the game shows it from the next) -->
            <li>
              <div class="otext">«{e.text.length > 120 ? e.text.slice(0, 117) + "…" : e.text}»</div>
              <div class="small dim"><code class="mono">{e.path}</code>{#if e.group != null}&nbsp;· {e.group} · {e.key}{/if}</div>
              <div class="small">{$t("look.over.sizes", { size: num(e.size), need: num(e.need), pct: pct(e.need / e.size) })}{#if e.fitted < e.base - 0.01}&nbsp;· {$t("look.over.fitted", { fitted: num(e.fitted) })}{/if}
                {#if e.override && done == null}&nbsp;· {$t("look.over.has", { pct: pct(e.override.scale) })}{/if}</div>
              {#if e.floored}<div class="small warntxt">{$t("look.over.floored")}</div>{/if}
              <div class="oacts">
                {#if done != null}<span class="okline small">{$t("look.over.done", { pct: pct(done) })}</span>
                {:else if e.suggest != null}<button class="sbtn btn-sm" on:click={() => shrink(e)} disabled={busy || saving}>{$t("look.over.shrink", { pct: pct(e.suggest) })}</button>{/if}
              </div>
            </li>
          {/each}
        </ul>
        {#if over.entries.length > SHOWN}<p class="note">{$t("look.more", { n: over.entries.length - SHOWN })}</p>{/if}
      {/if}
    {:else if overBusy}<p class="note">{$t("look.over.reading")}</p>{/if}
  </article>
{/if}

<style>
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .card.wide { width: 100%; }
  h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  h4 { margin: 8px 0 0; font-size: 13.5px; font-weight: 600; color: var(--text); }
  p { margin: 0; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .sub { color: var(--text3); font-size: 13px; }
  .note { color: var(--text3); font-size: 12.5px; }
  .okline { color: var(--ok); font-size: 13.5px; }
  .warnline, .warntxt { color: var(--warn); }
  .small { font-size: 12.5px; }
  .dim { color: var(--text3); }
  .count { font-size: 12px; font-weight: 500; color: var(--text3); }
  .lrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; width: min(640px, 100%); }
  .lbl { font-size: 13.5px; color: var(--text2); min-width: 110px; }
  .lrow input[type="range"] { flex: 1 1 220px; max-width: 360px; accent-color: var(--brand); }
  .val { font: 13.5px var(--font-mono); min-width: 48px; text-align: right; }
  .chk { display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--text2); }
  .chk.off { opacity: .6; }
  .field.pct { width: 72px; height: 30px; padding: 0 8px; }
  .field.wrap { width: auto; height: 30px; padding: 0 8px; }
  .ovr, .over { list-style: none; margin: 0; padding: 0; width: min(760px, 100%); display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow: auto; }
  .ovr li { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text2); }
  .what { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 6px; overflow: hidden; }
  .what code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .over li { border: 1px solid var(--border-soft, var(--border)); border-radius: var(--r-md); padding: 8px 10px; display: flex; flex-direction: column; gap: 3px; }
  .otext { color: var(--text); font-size: 13.5px; }
  .over code { word-break: break-all; }
  .ohead { display: flex; align-items: center; gap: 10px; width: min(760px, 100%); justify-content: space-between; }
  .oacts { display: flex; gap: 8px; margin-top: 2px; }
</style>
