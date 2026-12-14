<script>
  // "Teach the dictionary the glossary's terms" (2026-12-12, the author's OK of the canvas "LocaForge — права панель
  // редактора"): Windblown's spelling flagged 816 lines, 421 of them only for forms of its own glossary terms (пульсора,
  // альтератакою) — words the dictionary can't know. Every word of a glossary translation the speller doesn't know is
  // listed with how it would be declined (a model from `modelsFor`, a preview of the forms) and a tick; the ticked ones go
  // into THIS game's dictionary. Never all of them silently: an AI-built glossary holds calques («Розчавлюючий») that
  // must not become "correct" (lib/spellmodels.js glossaryWords keeps terms out for that reason), so a participle in
  // -учий / -ючий starts unticked and marked, and a word no line uses starts unticked (decisions.md).
  import { createEventDispatcher, onMount } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { MODELS_UK, modelsFor, previewForms } from "./lib/spellmodels.js";
  import { spellKnown, spellAddWord } from "./lib/spell.js";
  import { glossaryTermWords, stemOf, calqueLike } from "./lib/spellgroups.js";
  import { GLOSS_TYPES } from "./lib/gloss.js";
  export let appid;
  export let target = "uk";
  export let glossary = [];
  export let lines = new Map();          // stem → lines whose flagged words hold a form of it (the editor's spelling groups)

  const dispatch = createEventDispatcher();
  const kindLabel = (tr, type) => { const k = GLOSS_TYPES.find(([v]) => v === type); return k ? tr("gloss.kind1." + k[1]) : ""; };
  let rows = null, failed = "", busy = false, done = 0, dlg;
  onMount(async () => {
    const cand = glossaryTermWords(glossary);
    let known = [];
    try { known = await spellKnown(cand.map((x) => x.w)); } catch (e) { failed = e.message; rows = []; return; }
    // a word inside a multi-word name may stand inflected there («Перлина пульсора»): unticked, said why
    rows = cand.filter((_, i) => !known[i]).map(({ w, g, inner }) => {
      const models = modelsFor(w), uses = lines.get(stemOf(w)) || 0, calque = calqueLike(w);
      return { w, g, models, like: models[0] || "", uses, calque, inner, on: uses > 0 && !calque && !inner };
    }).sort((a, b) => b.uses - a.uses || a.w.localeCompare(b.w));
    dlg?.querySelector("button.pbtn")?.focus();
  });
  $: picked = (rows || []).filter((r) => r.on);
  function all(on) { rows = rows.map((r) => ({ ...r, on: on && !r.calque && !r.inner ? true : on ? r.on : false })); }

  async function teach() {
    busy = true; done = 0;
    let data = null;
    for (const r of picked) {
      try { data = await spellAddWord(appid, target, "game", r.w, r.like || undefined); done++; }
      catch (e) { failed = e.message; break; }
    }
    busy = false;
    dispatch("done", { data, n: done, failed });
  }
  const close = () => { if (!busy) dispatch("close"); };
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="stdlg" role="dialog" aria-modal="true" aria-label={$t("spt.title")} bind:this={dlg}>
    <div class="head"><b>{$t("spt.title")}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close} disabled={busy}>✕</button></div>
    <p class="hint">{$t("spt.what")}</p>
    {#if rows === null}
      <p class="dim">{$t("spt.reading")}</p>
    {:else if !rows.length}
      <p class="dim">{failed || $t("spt.none")}</p>
    {:else}
      <div class="tbar">
        <span class="dim">{$t("spt.count", { n: $fmtNum(rows.length), on: $fmtNum(picked.length) })}</span>
        <span class="grow"></span>
        <button class="gbtn btn-sm" on:click={() => all(true)} disabled={busy} data-tip={$t("spt.allTip")}>{$t("spt.all")}</button>
        <button class="gbtn btn-sm" on:click={() => all(false)} disabled={busy}>{$t("spt.none2")}</button>
      </div>
      <div class="list">
        {#each rows as r (r.w)}
          <div class="row" class:off={!r.on}>
            <label class="chk"><input type="checkbox" bind:checked={r.on} disabled={busy} />
              <span class="w">{r.w}</span></label>
            <span class="src dim" data-tip={r.g.note || undefined}>{r.g.term} · {kindLabel($t, r.g.type)}</span>
            <span class="uses mono">{r.uses ? $t("spt.lines", { n: $fmtNum(r.uses) }) : $t("spt.unused")}</span>
            <select bind:value={r.like} disabled={busy || !r.on} aria-label={$t("spt.modelOf", { w: r.w })}>
              {#each r.models as m (m)}<option value={m}>{$t("spt.like", { like: m })}</option>{/each}
              <option value="">{$t("spt.onlyThis")}</option>
            </select>
            <span class="forms dim">{r.like ? previewForms(r.w, r.like) || MODELS_UK[r.like] : $t("spt.onlyThisTip")}</span>
            {#if r.calque}<span class="warn small">{$t("spt.calque")}</span>
            {:else if r.inner}<span class="warn small">{$t("spt.inner", { name: r.g.translation })}</span>{/if}
          </div>
        {/each}
      </div>
      {#if failed}<p class="bad" role="alert">{failed}</p>{/if}
    {/if}
    <div class="acts">
      <span class="dim small">{$t("spt.where")}</span>
      <span class="grow"></span>
      <button class="gbtn" on:click={close} disabled={busy}>{$t("modal.cancel")}</button>
      <button class="pbtn" on:click={teach} disabled={busy || !picked.length}>
        {busy ? $t("spt.busy", { n: done, total: picked.length }) : $t("spt.go", { n: $fmtNum(picked.length) })}</button>
    </div>
  </div>
</div>

<style>
  .stdlg { width: min(760px, calc(94vw / var(--z))); max-height: calc(88vh / var(--z)); display: flex; flex-direction: column;
    gap: 12px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  .hint { margin: 0; font-size: 13px; line-height: 1.5; color: var(--text2); }
  .tbar, .acts { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  .list { flex: 1 1 auto; min-height: 120px; overflow: auto; border: 1px solid var(--border-soft); border-radius: var(--r-md); }
  .row { display: grid; grid-template-columns: minmax(150px, 1.1fr) minmax(0, 1.2fr) 82px 170px; gap: 4px 10px; align-items: center;
    padding: 8px 12px; border-bottom: 1px solid var(--border-soft); font-size: 13px; }
  .row:last-child { border-bottom: 0; }
  .row.off .w { color: var(--text3); }
  .chk { display: flex; align-items: center; gap: 8px; cursor: pointer; min-width: 0; }
  .chk input { accent-color: var(--brand); }
  .w { font-weight: 600; overflow-wrap: anywhere; }
  .src { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .uses { font-size: 12px; color: var(--text2); text-align: right; }
  select { height: 28px; padding: 0 6px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 12.5px; }
  .forms { grid-column: 2 / 5; font-size: 12px; }
  .warn { grid-column: 1 / 5; color: var(--warn); }
  .dim { color: var(--text3); }
  .small { font-size: 12px; }
  .bad { margin: 0; color: var(--danger); font-size: 12.5px; }
</style>
