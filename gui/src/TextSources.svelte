<script>
  // Text sources (board "3 · Гра — джерела тексту"): what the extraction found, and the Unity field paths it skipped
  // as "candidates" (word lists: item names, labels) — the user adds them, "Check" counts the new lines (from the
  // extraction's own statistics, instantly), "Save" writes fieldPaths.include to the game config and re-extracts.
  import { createEventDispatcher } from "svelte";
  import { t } from "./lib/i18n.js";
  import { groupName } from "./lib/groups.js";
  import { getJson, postJson } from "./lib/api.js";
  import { notifyError } from "./lib/notify.js";

  export let appid;
  export let busy = false;
  const dispatch = createEventDispatcher();
  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));

  let src = null, loadedFor = null, picked = new Set(), saved = new Set(), tested = false, showAll = false, saving = false;
  $: if (appid && appid !== loadedFor) load();
  export async function load() {
    // another game: the last one's candidates go at once, and its answer if it comes late is dropped — it was shown under
    // this game, and Save posted its field paths with this game's appid and re-extracted it (DEF-182)
    const id = appid;
    if (id !== loadedFor) { src = null; saved = new Set(); picked = new Set(); }
    loadedFor = id;
    let got = null;
    try { got = await getJson(`/api/sources?appid=${encodeURIComponent(id)}`); } catch { got = null; }
    if (appid !== id) return;
    src = got;
    saved = new Set(src?.include || []); picked = new Set(saved); tested = false;
  }

  $: candidates = (src?.fieldPaths || []).filter((p) => p.status === "candidate" || p.status === "included");
  $: shown = showAll ? candidates : candidates.slice(0, 6);
  $: changed = picked.size !== saved.size || [...picked].some((p) => !saved.has(p));
  $: plus = candidates.filter((p) => picked.has(p.path) && !saved.has(p.path)).reduce((n, p) => n + (p.new || 0), 0);
  $: total = (src?.files || []).reduce((n, f) => n + f.count, 0);
  function toggle(p) { picked.has(p) ? picked.delete(p) : picked.add(p); picked = picked; tested = false; }
  function label(path) {                            // "Ns.ItemData.items[].displayName" → field + where it lives
    const i = path.lastIndexOf(".");
    return { field: path.slice(i + 1), owner: path.slice(0, i) };
  }
  async function save() {
    saving = true;
    try {
      await postJson("/api/sources", { appid, include: [...picked], exclude: src?.exclude || [] });
      saved = new Set(picked);
      dispatch("reextract");
    } catch (e) { notifyError(e.message); }
    finally { saving = false; }
  }
  const when = (ts) => (ts ? new Date(ts).toLocaleString($t("num.locale"), { dateStyle: "medium", timeStyle: "short" }) : "");
</script>

{#if src && (src.files.length || candidates.length)}
  <article class="card wide">
    <h3>{$t("gp.src.found")}</h3>
    <ul class="groups">
      {#each src.files as f}
        <li><span class="g-name">{$groupName(f.file)}</span><span class="mono dim">{fmt(f.count)}</span></li>
      {/each}
    </ul>
    <p class="note">{$t("gp.src.auto", { when: when(src.at), system: src.system || "—" })}</p>
  </article>
{/if}

{#if candidates.length}
  <article class="card wide">
    <h3>{$t("gp.src.more")}</h3>
    <p class="sub">{$t("gp.src.moreHint")}</p>
    <ul class="cands">
      {#each shown as c (c.path)}
        {@const l = label(c.path)}
        <li>
          <div class="c-txt">
            <span class="c-name">{l.field} <span class="mono dim">{l.owner}</span></span>
            <span class="c-prev">{c.samples.join(" · ")}</span>
          </div>
          <span class="dim c-n">{$t("gp.src.lines", { n: fmt(c.new) })}</span>
          <button class="addbtn" aria-pressed={picked.has(c.path)} on:click={() => toggle(c.path)} disabled={busy || saving}>
            {picked.has(c.path) ? $t("gp.src.added") : $t("gp.src.add")}</button>
        </li>
      {/each}
    </ul>
    {#if candidates.length > 6 && !showAll}<button class="link" on:click={() => (showAll = true)}>{$t("gp.src.showMore", { n: candidates.length - 6 })}</button>{/if}
    <div class="bar-row">
      <span class="sum">{picked.size ? $t("gp.src.selected", { n: picked.size }) : $t("gp.src.noneSelected")}</span>
      <span class="res" class:ok={tested && plus}>{tested ? (plus ? $t("gp.src.check", { n: fmt(plus), total: fmt(total + plus) }) : $t("gp.src.checkNone")) : changed ? $t("gp.src.checkHint") : ""}</span>
      <span class="grow"></span>
      <button class="sbtn" on:click={() => (tested = true)} disabled={!changed || busy}>{$t("gp.src.checkBtn")}</button>
      <button class="pbtn" on:click={save} disabled={!changed || busy || saving}>{$t("gp.src.save")}</button>
    </div>
  </article>
{/if}

<style>
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; width: 100%; }
  h3 { margin: 0; font-size: 15px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); }
  .sub { margin: 0; color: var(--text3); font-size: 13px; }
  .note { margin: 0; color: var(--text3); font-size: 12.5px; }
  .groups { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 18px; }
  .groups li { display: flex; gap: 8px; font-size: 13.5px; }
  .dim { color: var(--text3); }
  .cands { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; }
  .cands li { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border-soft); }
  .c-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .c-name { font-weight: 500; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-name .mono { font-size: 12px; font-weight: 400; }
  .c-prev { font-size: 12.5px; color: var(--text2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .c-n { font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .addbtn { flex: 0 0 auto; height: 32px; min-width: 92px; padding: 0 12px; border-radius: var(--r-sm); cursor: pointer;
    font: 600 13px var(--font-ui); background: transparent; color: var(--text); border: 1px solid var(--border-strong); filter: none; }
  .addbtn:hover:not(:disabled) { background: var(--hover); filter: none; }
  .addbtn[aria-pressed="true"] { background: var(--ok-bg); color: var(--ok); border-color: var(--ok-line); }
  .link { align-self: flex-start; background: none; border: 0; padding: 4px 0; color: var(--brand-ink); font: 500 13px var(--font-ui); cursor: pointer; filter: none; }
  .bar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding-top: 12px; border-top: 1px solid var(--border-soft); margin-top: 4px; }
  .sum { font-weight: 500; font-size: 13.5px; }
  .res { font-size: 13px; color: var(--text3); }
  .res.ok { color: var(--ok); }
  .grow { flex: 1; }
</style>
