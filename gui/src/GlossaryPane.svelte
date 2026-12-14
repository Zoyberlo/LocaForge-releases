<script>
  // The editor's Glossary (redesign B5; reworked 2026-12-12 on the author's OK of the canvas "LocaForge — права панель
  // редактора"): names and terms that must be translated the same everywhere, with type and grammatical gender (to
  // decline them: «Гленне», «Багряних Крил»). Edits save themselves; "Find terms with AI" builds the list with the AI
  // helper — a local model, or a cloud one with the user's key (Gemini, Claude, GPT — roadmap B8; Settings picks which).
  // `glossary` + `useGlossary` are the editor's (two-way bind): it loads the list, highlights the terms in source lines,
  // and sends them with machine translation.
  //
  // Two places, two jobs (decisions.md → "The glossary: a table in its tab, a reference in the side panel"):
  // `wide` = the editor's own Glossary tab — a table, the description its own column shown whole, how many lines use each
  // term; without `wide` = the side panel's REFERENCE: the selected line's terms (`lineTerms`) first, then a compact list
  // whose entry opens for editing on a click. The side panel no longer widens for it.
  import { onMount, onDestroy, createEventDispatcher } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { postJson, pollJob, getJson } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { GLOSS_TYPES } from "./lib/gloss.js";

  export let glossary = [];
  export let useGlossary = true;
  export let appid;
  export let target = "uk";
  export let engine = "";           // the AI helper that BUILDS the glossary: "ollama:<model>" · "claude:<model>" … ("" → unavailable)
  export let engineName = "";       // …as the interface names it ("Claude · claude-opus-5-5")
  // `ok` = the editor read the glossary from disk; `reload` reads it again (→ true when read). Until it is read the tab
  // edits nothing: a save writes the whole list over the file, so an unread glossary saved as empty lost every term
  // (DEF-109). The tab tries once more when it opens.
  export let ok = true;
  export let reload = async () => true;
  // `wide` = the editor's own Glossary tab (the author, 2026-12-12: «глосарій … на окремий таб або і так і так»): the
  // whole width, more filters, and how many lines of the game use each term (`uses`: term lower-cased → lines, from the
  // editor; null while counted) — a click shows those lines (`show` event).
  export let wide = false;
  export let uses = null;
  // the side panel's reference: the glossary entries found in the selected line's source (the editor's `termsIn`)
  export let lineTerms = [];
  const dispatch = createEventDispatcher();
  // `u` passed in, never read from the closure: Svelte re-runs a template expression or `$:` only for the names it can
  // SEE (decisions.md → the editor's reactive closures) — `usesOf(g)` stayed "…" after the count arrived
  const usesOf = (g, u) => u?.get(String(g.term || "").trim().toLowerCase()) ?? null;
  const hasVariants = (g) => g.variants?.length > 0 || /(^|[\s(;,])(вар\.|var\.|variants?:)/iu.test(g.note || "");
  const needGender = (g) => g.type === "character" && (!g.gender || g.gender === "?");
  // roadmap B12: a variant put in as the term's translation; the translation it replaces becomes a variant — nothing lost
  function pickVariant(g, v) {
    const was = (g.translation || "").trim();
    g.variants = [...g.variants.filter((x) => x !== v), ...(was ? [was] : [])].slice(0, 3);
    g.translation = v;
    glossary = glossary; dirty();
  }
  function dropVariants(g) { delete g.variants; glossary = glossary; dirty(); }
  let only = "";                       // "" · "noTr" · "noGender" · "variants" · "unused" (the side panel: noGender only)
  let byUses = false;                  // wide: the Lines column's header sorts by it (most first), again = the file's order
  let open = null;                     // the side panel: the entry being edited (the glossary object)

  let q = "", kind = "all", buildOpen = false, busy = "", saveState = "", reading = false;
  let want = { characters: true, places: true, factions: true, items: true, terms: true };
  let poll = null, timer = null;
  const isAbort = (e) => e?.name === "AbortError";
  onMount(() => { if (!ok) readAgain(); });
  onDestroy(() => { poll?.abort(); if (timer) { clearTimeout(timer); save(); } });   // leaving saves pending edits
  async function readAgain() { reading = true; try { await reload(); } finally { reading = false; } }

  // Edits mutate the shared objects; any input/change inside the list schedules ONE save.
  function dirty() { if (!ok) return; saveState = "pending"; clearTimeout(timer); timer = setTimeout(save, 700); }
  async function save() {
    timer = null;
    if (!ok) return;
    saveState = "saving";
    try { await postJson("/api/glossary-save", { appid, terms: glossary.filter((g) => g.term && g.term.trim()) }); saveState = "saved"; }
    catch (e) { saveState = "error"; notifyError(e.message); }
  }
  function add() {
    if (!ok) return;
    const g = { term: "", type: "character", gender: "?", translation: "", note: "" };
    glossary = [g, ...glossary]; kind = "all"; q = ""; only = ""; byUses = false; open = g;
  }
  // a term of the selected line opens in the list below: the filters that would hide it are dropped, and it is scrolled to
  function openTerm(g) { if (!view.includes(g)) { kind = "all"; only = ""; q = ""; } open = g; }
  const reveal = (node) => { node.scrollIntoView({ block: "nearest" }); };
  function del(g) { glossary = glossary.filter((x) => x !== g); if (open === g) open = null; dirty(); }
  async function build() {
    buildOpen = false;
    if (!ok) return notifyError($t("gloss.loadFailed"));
    if (!engine) return notifyError($t("gloss.needAi"));
    const kinds = Object.keys(want).filter((k) => want[k]);
    if (!kinds.length) return notifyError($t("gloss.pickKinds"));
    // an edit still waiting for its debounced save is written first: the search merges into the glossary on disk, and a
    // save landing during it was overwritten by the result built from the older file (inventory 6a, code-only)
    if (timer) { clearTimeout(timer); await save(); }
    busy = $t("gloss.analyzing");
    try {
      const resp = await postJson("/api/glossary-build", { appid, engine, to: target, want: kinds });
      if (resp.error) { busy = ""; return notifyError(resp.error); }
      poll = new AbortController();
      const s = await pollJob(`/api/glossary-progress?appid=${encodeURIComponent(appid)}`, (x) => (busy = $t("gloss.analyzingN", { pct: x.percent || 0 })), { signal: poll.signal });
      busy = "";
      if (s.error) return notifyError(s.error);
      glossary = (await getJson(`/api/glossary?appid=${encodeURIComponent(appid)}`)).terms || [];
      useGlossary = true;
      // merged, not replaced (DEF-94): what the search added and filled in, and the glossary's size now
      toast($t("gloss.done", { added: s.result?.added ?? 0, filled: s.result?.filled ?? 0, n: glossary.length }), "success");
      // terms the translator removed earlier are not brought back (DEF-94) — said, so a rebuild after a bulk delete is not a mystery (review 7)
      if (s.result?.skipped) toast($t("gloss.skipped", { n: s.result.skipped }), "info", 7000);
    } catch (e) { busy = ""; if (!isAbort(e)) notifyError(e.message); }
  }

  const KINDS = GLOSS_TYPES;                          // [value, i18n kind key]
  const kindName = (tr, type) => { const k = KINDS.find(([v]) => v === type); return k ? tr("gloss.kind1." + k[1]) : ""; };
  const genderName = (tr, g) => (g && g !== "?" ? tr("gloss.g." + g) : tr("gloss.g.none"));
  // the side list's grey line: kind · gender (a character's) · how many lines use it (once counted)
  const metaOf = (tr, g, u, num) => { const n = usesOf(g, u);
    return [kindName(tr, g.type), g.type === "character" ? genderName(tr, g.gender) : "", n == null ? "" : tr("gloss.usesN", { n: num(n) })].filter(Boolean).join(" · "); };
  $: counts = Object.fromEntries(KINDS.map(([v]) => [v, glossary.filter((g) => g.type === v).length]));
  const ONLY = { noTr: (g) => !String(g.translation || "").trim(), noGender: needGender,
    variants: hasVariants, unused: (g, u) => usesOf(g, u) === 0 };
  $: onlyKeys = wide ? Object.keys(ONLY) : ["noGender"];
  $: onlyCounts = Object.fromEntries(onlyKeys.map((k) => [k, glossary.filter((g) => g.term && ONLY[k](g, uses)).length]));
  $: picked = glossary.filter((g) => (kind === "all" || g.type === kind) && (!only || !g.term || ONLY[only](g, uses)) &&
    (!q.trim() || `${g.term} ${g.translation} ${g.note}`.toLowerCase().includes(q.trim().toLowerCase())));
  // the Lines sort keeps a new, still empty term on top (it is being typed)
  $: view = wide && byUses && uses ? [...picked].sort((a, b) => (!a.term) - (!b.term) || (usesOf(b, uses) ?? -1) - (usesOf(a, uses) ?? -1)) : picked;
</script>

<div class="gp" class:wide>
  {#if wide}
    <div class="ghead">
      <div class="trow">
        <h2>{$t("gloss.paneTitle")}</h2>
        <p class="hint">{$t("gloss.paneHint")}</p>
        <div class="pop-wrap">
          <button class="gbtn btn-sm" aria-expanded={buildOpen} on:click={() => (buildOpen = !buildOpen)} disabled={!!busy || !ok}
            data-tip={engine ? $t("gloss.findAiTip") : $t("gloss.needAi")}>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/></svg>
            {busy || $t("gloss.findAi")}</button>
          {#if buildOpen}
            <div class="pop" role="dialog" aria-label={$t("gloss.findAi")}>
              <p class="small">{engine ? $t("gloss.findAiHint", { model: engineName }) : $t("gloss.needAi")}</p>
              {#each Object.keys(want) as k}
                <label class="pchk"><input type="checkbox" bind:checked={want[k]} /> {$t("gloss.kind." + k)}</label>
              {/each}
              <div class="pacts"><button class="gbtn btn-sm" on:click={() => (buildOpen = false)}>{$t("modal.cancel")}</button>
                <button class="pbtn btn-sm" on:click={build} disabled={!engine}>{$t("gloss.build")}</button></div>
            </div>
          {/if}
        </div>
        <button class="sbtn btn-sm" on:click={add} disabled={!ok} data-tip={$t("gloss.addTip")}>+ {$t("gloss.term")}</button>
      </div>
      <div class="frow">
        <label class="find"><span class="sr">{$t("gloss.search")}</span>
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" placeholder={$t("gloss.searchWide")} bind:value={q} /></label>
        <div class="kinds" role="group" aria-label={$t("gloss.col.type")}>
          <button class="chipbtn" aria-pressed={kind === "all"} on:click={() => (kind = "all")}>{$t("ed.f.all")} <span class="mono">{$fmtNum(glossary.length)}</span></button>
          {#each KINDS as [v, k]}
            {#if counts[v] || kind === v}
              <button class="chipbtn" aria-pressed={kind === v} on:click={() => (kind = v)}>{$t("gloss.kind." + k)} <span class="mono">{$fmtNum(counts[v])}</span></button>
            {/if}
          {/each}
        </div>
        <span class="vsep" aria-hidden="true"></span>
        <div class="kinds" role="group" aria-label={$t("gloss.f.label")}>
          <span class="dim small">{$t("gloss.f.label")}:</span>
          {#each onlyKeys as k}
            {#if onlyCounts[k] || only === k}
              <button class="chipbtn" class:warnchip={k === "noGender"} aria-pressed={only === k} data-tip={$t("gloss.f." + k + "Tip")}
                on:click={() => (only = only === k ? "" : k)}>{$t("gloss.f." + k)} <span class="mono">{$fmtNum(onlyCounts[k])}</span></button>
            {/if}
          {/each}
          {#if uses === null}<span class="dim small">{$t("gloss.counting")}</span>{/if}
        </div>
      </div>
    </div>
  {:else}
    <div class="shead">
      <label class="find"><span class="sr">{$t("gloss.search")}</span>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input type="search" placeholder={$t("gloss.searchSide")} bind:value={q} /></label>
      <button class="sbtn btn-sm btn-icon" on:click={add} disabled={!ok} aria-label={$t("gloss.addTip")} data-tip={$t("gloss.addTip")}>+</button>
      <button class="gbtn btn-sm" on:click={() => dispatch("wide")} data-tip={$t("gloss.openWideTip")}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-8 8M10 6H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5"/></svg>
        {$t("gloss.openWide")}</button>
    </div>
  {/if}

  {#if !ok}
    <div class="gbody loadfail" role="alert">
      <p>{$t("gloss.loadFailed")}</p>
      <button class="sbtn btn-sm" on:click={readAgain} disabled={reading}>{reading ? $t("gloss.reading") : $t("gloss.readAgain")}</button>
    </div>
  {:else if wide}
    <div class="gbody" on:input={dirty} on:change={dirty}>
      {#if view.length}
        <div class="ghdr">
          <span>{$t("gloss.col.term")}</span><span>{$t("gloss.col.trans")}</span>
          <span><span class="u" data-tip={$t("gloss.col.noteTip")}>{$t("gloss.col.note")}</span></span>
          <span><span class="u" data-tip={$t("gloss.col.typeTip")}>{$t("gloss.col.type")}</span></span>
          <span><span class="u" data-tip={$t("gloss.col.genderTip")}>{$t("gloss.col.gender")}</span></span>
          <button class="sorth" aria-pressed={byUses} disabled={!uses} data-tip={$t("gloss.col.usesTip")} on:click={() => (byUses = !byUses)}>
            {$t("gloss.col.uses")}<span aria-hidden="true">{byUses ? " ↓" : ""}</span></button>
          <span></span>
        </div>
      {/if}
      {#each view as g (g)}
        {@const n = usesOf(g, uses)}
        <div class="grow-row" class:needg={needGender(g)}>
          <label class="c-term"><span class="sr">{$t("gloss.col.term")}</span><input class="term" bind:value={g.term} placeholder={$t("gloss.egTerm")} /></label>
          <div class="trcell c-tr">
            <label><span class="sr">{$t("gloss.trOf", { term: g.term })}</span><input bind:value={g.translation} placeholder={$t("gloss.egTrans")} /></label>
            {#if g.variants?.length}
              <div class="gvars" role="group" aria-label={$t("gloss.variantsOf", { term: g.term })}>
                {#each g.variants as v}<button class="chipbtn" data-tip={$t("gloss.variantTip")} on:click={() => pickVariant(g, v)}>{v}</button>{/each}
                <button class="icon-btn" aria-label={$t("gloss.dropVariants", { term: g.term })} data-tip={$t("gloss.dropVariants", { term: g.term })} on:click={() => dropVariants(g)}>✕</button>
              </div>
            {/if}
          </div>
          <label class="c-note"><span class="sr">{$t("gloss.col.note")}</span><textarea class="note" rows="1" bind:value={g.note} placeholder={$t("gloss.notePh")}></textarea></label>
          <label class="c-type"><span class="sr">{$t("gloss.col.type")}</span>
            <select bind:value={g.type}>{#each KINDS as [val, key]}<option value={val}>{$t("gloss.kind1." + key)}</option>{/each}</select></label>
          <label class="c-gen"><span class="sr">{$t("gloss.col.gender")}</span>
            <select class="gsel" bind:value={g.gender}><option value="?">?</option><option value="m">{$t("gloss.g.m")}</option><option value="f">{$t("gloss.g.f")}</option><option value="n">{$t("gloss.g.n")}</option></select></label>
          <button class="uses mono c-uses" disabled={!n || !g.term.trim()} aria-label={$t("gloss.showLines", { term: g.term, n: n ?? 0 })}
            data-tip={n ? $t("gloss.showLines", { term: g.term, n }) : undefined} on:click={() => dispatch("show", g.term.trim())}>{n === null ? "…" : $fmtNum(n)}</button>
          <button class="icon-btn del c-del" aria-label={$t("gloss.del", { term: g.term })} on:click={() => del(g)}>✕</button>
        </div>
      {:else}
        <p class="empty">{glossary.length ? $t("gloss.noMatch") : $t("gloss.empty")}</p>
      {/each}
    </div>
  {:else}
    <div class="gbody side" on:input={dirty} on:change={dirty}>
      {#if lineTerms.length && !q.trim()}
        <section class="inline" aria-label={$t("gloss.inLine")}>
          <h3>{$t("gloss.inLine")}</h3>
          {#each lineTerms as g (g)}
              <button class="lterm" class:on={open === g} on:click={() => openTerm(g)} data-tip={$t("gloss.editTip")}>
                <span class="lt1"><b>{g.term}</b><span class="dim" aria-hidden="true">→</span><b class="tr">{g.translation || "?"}</b>
                  <span class="grow"></span><span class="meta" class:warn={needGender(g)}>{metaOf($t, g, uses, $fmtNum)}</span></span>
                {#if g.note}<span class="lnote">{g.note}</span>{/if}
              </button>
          {/each}
        </section>
      {/if}
      <div class="kinds schips" role="group" aria-label={$t("gloss.col.type")}>
        <button class="chipbtn" aria-pressed={kind === "all" && !only} on:click={() => { kind = "all"; only = ""; }}>{$t("ed.f.all")} <span class="mono">{$fmtNum(glossary.length)}</span></button>
        {#each KINDS as [v, k]}
          {#if counts[v] || kind === v}
            <button class="chipbtn" aria-pressed={kind === v} on:click={() => (kind = v)}>{$t("gloss.kind." + k)} <span class="mono">{$fmtNum(counts[v])}</span></button>
          {/if}
        {/each}
        {#if onlyCounts.noGender || only === "noGender"}
          <button class="chipbtn warnchip" aria-pressed={only === "noGender"} data-tip={$t("gloss.f.noGenderTip")}
            on:click={() => (only = only === "noGender" ? "" : "noGender")}>{$t("gloss.f.noGenderShort")} <span class="mono">{$fmtNum(onlyCounts.noGender)}</span></button>
        {/if}
      </div>
      {#each view as g (g)}
        {#if open === g}
          <div class="gedit" use:reveal role="group" aria-label={g.term || $t("gloss.term")}>
            <div class="egrid">
              <label class="lbl">{$t("gloss.col.term")}<input class="term" bind:value={g.term} placeholder={$t("gloss.egTerm")} /></label>
              <label class="lbl">{$t("gloss.col.trans")}<input bind:value={g.translation} placeholder={$t("gloss.egTrans")} /></label>
              <label class="lbl" data-tip={$t("gloss.col.typeTip")}>{$t("gloss.col.type")}
                <select bind:value={g.type}>{#each KINDS as [val, key]}<option value={val}>{$t("gloss.kind1." + key)}</option>{/each}</select></label>
              <label class="lbl" data-tip={$t("gloss.col.genderTip")}>{$t("gloss.col.gender")}
                <select class:warnsel={needGender(g)} bind:value={g.gender}><option value="?">?</option><option value="m">{$t("gloss.g.m")}</option><option value="f">{$t("gloss.g.f")}</option><option value="n">{$t("gloss.g.n")}</option></select></label>
            </div>
            <label class="lbl">{$t("gloss.col.noteLong")}<textarea class="enote" rows="3" bind:value={g.note} placeholder={$t("gloss.notePh")}></textarea></label>
            {#if g.variants?.length}
              <div class="gvars" role="group" aria-label={$t("gloss.variantsOf", { term: g.term })}>
                <span class="dim small">{$t("ed.variants")}</span>
                {#each g.variants as v}<button class="chipbtn" data-tip={$t("gloss.variantTip")} on:click={() => pickVariant(g, v)}>{v}</button>{/each}
                <button class="icon-btn" aria-label={$t("gloss.dropVariants", { term: g.term })} data-tip={$t("gloss.dropVariants", { term: g.term })} on:click={() => dropVariants(g)}>✕</button>
              </div>
            {/if}
            <div class="eacts">
              <button class="sbtn btn-sm" on:click={() => (open = null)}>{$t("gloss.collapse")}</button>
              <span class="grow"></span>
              <button class="gbtn btn-sm dangerTxt" on:click={() => del(g)}>{$t("gloss.delShort")}</button>
            </div>
          </div>
        {:else}
          <button class="item" class:needg={needGender(g)} aria-expanded="false" on:click={() => (open = g)}>
            <span class="lt1"><b>{g.term || "…"}</b><span class="dim" aria-hidden="true">→</span><span class="tr">{g.translation || "?"}</span>
              <span class="grow"></span><span class="meta" class:warn={needGender(g)}>{metaOf($t, g, uses, $fmtNum)}</span></span>
            {#if g.note}<span class="inote">{g.note}</span>{/if}
          </button>
        {/if}
      {:else}
        <p class="empty">{glossary.length ? $t("gloss.noMatch") : $t("gloss.empty")}</p>
      {/each}
    </div>
  {/if}

  <div class="gfoot">
    <label class="sw"><input type="checkbox" role="switch" bind:checked={useGlossary} /> {$t("gloss.useShort")}</label>
    <button type="button" class="info" aria-label={$t("gloss.useTip")} data-tip={$t("gloss.useTip")}>i</button>
    <span class="grow"></span>
    {#if saveState === "saved"}<span class="ok">✓ {$t("gloss.savedShort")}</span>
    {:else if saveState === "saving" || saveState === "pending"}<span class="dim">{$t("gloss.saving")}</span>
    {:else if saveState === "error"}<span class="err">{$t("ed.saveFailed")}</span>{/if}
  </div>
</div>

<style>
  .gp { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .gp.wide { container-type: inline-size; }
  .ghead { flex: 0 0 auto; padding: 16px 18px 12px; display: flex; flex-direction: column; gap: 12px; border-bottom: 1px solid var(--border-soft); }
  .trow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
  h2 { margin: 0; font-size: 17px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); }
  .grow { flex: 1; }
  .hint { flex: 1 1 320px; margin: 0 0 0 6px; font-size: 13px; color: var(--text2); }
  .frow { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
  .vsep { width: 1px; height: 22px; background: var(--border); }
  .find { position: relative; flex: 0 1 340px; color: var(--text3); }
  .find svg { position: absolute; left: 10px; top: 9px; }
  .find input { width: 100%; height: 34px; padding: 0 10px 0 32px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 13.5px; }
  .kinds { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .kinds .mono { font-size: 11px; opacity: .8; }
  .warnchip:not([aria-pressed="true"]) { border-color: var(--warn-line); color: var(--warn); }
  .pop-wrap { position: relative; }
  .pop { position: absolute; right: 0; top: calc(100% + 6px); z-index: 20; width: 280px; background: var(--card); border: 1px solid var(--border-strong);
    border-radius: var(--r-lg); padding: 14px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .pchk { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
  .pchk input { accent-color: var(--brand); }
  .pacts { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
  .small { margin: 0; font-size: 12.5px; color: var(--text2); }
  .dim { color: var(--text3); }
  .u { cursor: help; text-decoration: underline dotted var(--text3); text-underline-offset: 3px; }
  .gbody { flex: 1; min-height: 0; overflow: auto; padding: 0 18px 16px; }

  /* the tab: one row per term, the description its own column shown whole (it grows with its text) — every field on
     the row's first line (align-items: start), never the translation a line below the term */
  .ghdr, .grow-row { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.2fr) minmax(0, 2.6fr) 128px 92px 64px 32px; gap: 8px; align-items: start; }
  .ghdr { position: sticky; top: 0; z-index: 2; padding: 10px 8px 8px; background: var(--panel); border-bottom: 1px solid var(--border);
    font-size: 12px; font-weight: 600; color: var(--text3); }
  .sorth { justify-self: end; height: 22px; padding: 0 4px; border: 0; border-radius: var(--r-sm); background: none; color: var(--text3);
    font: 600 12px var(--font-ui); cursor: pointer; text-decoration: underline dotted var(--text3); text-underline-offset: 3px; filter: none; }
  .sorth[aria-pressed="true"] { color: var(--text); }
  .sorth:disabled { cursor: default; text-decoration: none; }
  .grow-row { padding: 8px; border-bottom: 1px solid var(--border-soft); }
  .grow-row.needg { background: var(--warn-bg); border-radius: var(--r-md); }
  .grow-row input, .grow-row select { width: 100%; height: 32px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border);
    background: var(--field); color: var(--text); font-size: 13px; }
  .grow-row .term { font-weight: 600; }
  .grow-row.needg .gsel { border-color: var(--warn-line); color: var(--warn); }
  .trcell { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .note { display: block; width: 100%; min-height: 32px; box-sizing: border-box; resize: none; field-sizing: content; padding: 6px 8px;
    border-radius: var(--r-sm); border: 1px solid transparent; background: transparent; color: var(--text2); font: 13px/1.45 var(--font-ui); }
  .note:hover { border-color: var(--border); }
  .note:focus { border-color: var(--border-strong); background: var(--field); color: var(--text); outline: none; }
  .uses { height: 32px; padding: 0 8px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--brand-ink); font-size: 12.5px; text-align: right; cursor: pointer; }
  .uses:hover:not(:disabled) { background: var(--hover); text-decoration: underline; }
  .uses:disabled { color: var(--text3); cursor: default; }
  .gvars { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
  /* a narrow tab (a small window, a wide side panel): each term on three lines — term · translation, the description,
     then type · gender · lines — the columns' header goes (each field keeps its label for screen readers) */
  @container (max-width: 760px) {
    .ghdr { display: none; }
    .grow-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 64px 32px;
      grid-template-areas: "term tr tr del" "note note note note" "type gen uses uses"; }
    .c-term { grid-area: term; } .c-tr { grid-area: tr; } .c-note { grid-area: note; } .c-type { grid-area: type; }
    .c-gen { grid-area: gen; } .c-uses { grid-area: uses; } .c-del { grid-area: del; }
    .note { border-color: var(--border-soft); }
  }
  .del { width: 32px; height: 32px; }
  .empty { margin: 16px 8px; color: var(--text3); font-size: 13px; }
  .loadfail { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 16px 18px; }
  .loadfail p { margin: 0; font-size: 13px; color: var(--warn); }

  /* the side panel: a reference — the line's terms, then a compact list; a click opens an entry for editing */
  .shead { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--border-soft); }
  .shead .find { flex: 1 1 auto; }
  .gbody.side { padding: 0 0 12px; }
  .inline { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-bottom: 1px solid var(--border-soft); }
  .inline h3 { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--text3); text-transform: none; letter-spacing: 0; }
  .lterm { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border-radius: var(--r-md); border: 1px solid var(--border);
    background: var(--card); color: var(--text); text-align: left; font: 13.5px var(--font-ui); cursor: pointer; filter: none; }
  .lterm:hover, .lterm.on { border-color: var(--border-strong); filter: none; }
  .lnote { font-size: 12.5px; line-height: 1.45; color: var(--text2); white-space: pre-wrap; }
  .schips { padding: 10px 14px 6px; }
  .item { width: 100%; display: flex; flex-direction: column; gap: 2px; padding: 8px 14px; border: 0; border-bottom: 1px solid var(--border-soft);
    border-radius: 0; background: transparent; color: var(--text); text-align: left; font: 13.5px var(--font-ui); cursor: pointer; filter: none; }
  .item:hover { background: var(--hover); filter: none; }
  .item.needg { background: var(--warn-bg); }
  .lt1 { display: flex; align-items: baseline; gap: 8px; width: 100%; min-width: 0; }
  .lt1 b { font-weight: 600; }
  .lt1 .tr { color: var(--brand-ink); font-weight: 500; overflow-wrap: anywhere; }
  .meta { flex: 0 0 auto; font-size: 12px; color: var(--text3); white-space: nowrap; }
  .meta.warn { color: var(--warn); }
  .inote { width: 100%; font-size: 12.5px; color: var(--text3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gedit { margin: 6px 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; border-radius: var(--r-lg);
    border: 1px solid var(--border-strong); background: var(--card); }
  .egrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .lbl { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 500; color: var(--text2); text-align: left; }
  .gedit input, .gedit select { width: 100%; height: 34px; padding: 0 9px; border-radius: var(--r-sm); border: 1px solid var(--border);
    background: var(--field); color: var(--text); font-size: 13.5px; }
  .gedit .term { font-weight: 600; }
  .gedit .warnsel { border-color: var(--warn-line); color: var(--warn); }
  .enote { width: 100%; box-sizing: border-box; resize: vertical; field-sizing: content; min-height: 64px; padding: 8px 9px; border-radius: var(--r-sm);
    border: 1px solid var(--border); background: var(--field); color: var(--text); font: 13px/1.45 var(--font-ui); }
  .eacts { display: flex; align-items: center; gap: 8px; }
  .dangerTxt { color: var(--danger); }

  .gfoot { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-top: 1px solid var(--border-soft); font-size: 13px; }
  .wide .gfoot { padding: 12px 18px; }
  .gfoot .dim { color: var(--text3); }       /* the editor's .dim is scoped to Editor.svelte */
  .gfoot .err { color: var(--danger); }
  .info { flex: 0 0 auto; width: 18px; height: 18px; padding: 0; border-radius: 999px; border: 1px solid var(--border-strong); background: none;
    color: var(--text2); font: 600 11px var(--font-ui); display: inline-flex; align-items: center; justify-content: center; cursor: help; filter: none; }
  .sw { display: flex; align-items: center; gap: 10px; cursor: pointer; font-size: 13.5px; }
  .ok { color: var(--ok); } .err { color: var(--danger); }
</style>
