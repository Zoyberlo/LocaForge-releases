<script>
  // Exchange with tables and translation tools (roadmap B4), from the editor's ⋯ menu.
  // Export: a format (CSV, XLSX, XLIFF 1.2, PO) and which lines → the server writes the file → a download.
  // Import: a file → its preview (new, different, machine lines the file confirms, the same, unknown keys, broken
  // placeholders) → for the lines whose translation differs from the project's, the translator picks per line or all at
  // once (the author's call) → the import (a copy of the project first; the confirmed lines become the translator's).
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { groupName } from "./lib/groups.js";
  import { postJson } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { getPref, setPref } from "./lib/prefs.js";
  export let mode = "export";           // "export" | "import"
  export let appid = "", target = "uk";
  export let scopes = null;             // { all, empty, problems, group: { n, ids, g? } }
  export let labels = {};               // a problem kind → its name (the export's "problems" column)

  const dispatch = createEventDispatcher();
  const close = () => dispatch("close");
  const FORMATS = ["csv", "xlsx", "xliff", "po"];
  let format = FORMATS.includes(getPref("lf.exFormat", "csv")) ? getPref("lf.exFormat", "csv") : "csv";
  let scope = "all", busy = false, dlg;

  async function doExport() {
    busy = true;
    setPref("lf.exFormat", format);
    try {
      const r = await fetch("/api/exchange/export", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appid, locale: target, format, ids: scopes[scope].ids, labels }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "HTTP " + r.status);
      const file = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get("content-disposition") || "")?.[1] || `${appid}-${target}`);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await r.blob()); link.download = file; link.click(); URL.revokeObjectURL(link.href);
      toast($t("ex.exported", { file, n: $fmtNum(Number(r.headers.get("x-rows") || 0)) }), "success", 6000);
      close();
    } catch (e) { notifyError(e.message); }
    finally { busy = false; }
  }

  // ── import ──
  let fileName = "", data = "", preview = null, take = new Set();
  function pick() {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".csv,.tsv,.txt,.xlsx,.xlf,.xliff,.xml,.po";
    inp.onchange = async () => {
      const f = inp.files[0];
      if (!f) return;
      busy = true; preview = null;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        fileName = f.name; data = btoa(bin);
        preview = await postJson("/api/exchange/preview", { appid, locale: target, name: fileName, data });
        take = new Set(preview.changed.map((c) => c.id));       // what the file says, unless the translator keeps theirs
      } catch (e) { notifyError(e.message); }
      finally { busy = false; }
    };
    inp.click();
  }
  $: listed = preview && preview.changed.length === preview.changedCount;   // > 2 000 differences: the bulk choice only
  $: allTaken = preview ? take.size === preview.changed.length : false;
  function setAll(on) { take = on ? new Set(preview.changed.map((c) => c.id)) : new Set(); }
  function setOne(id, on) { const next = new Set(take); if (on) next.add(id); else next.delete(id); take = next; }
  $: nothing = preview && !preview.added && !preview.changedCount && !preview.confirmed;
  async function doImport() {
    busy = true;
    try {
      const r = await postJson("/api/exchange/import", { appid, locale: target, name: fileName, data, take: allTaken || !listed ? (allTaken ? "all" : []) : [...take] });
      toast($t(r.confirmed ? "ex.importedConfirmed" : "ex.imported", { n: $fmtNum(r.imported), a: $fmtNum(r.added), r: $fmtNum(r.replaced),
        c: $fmtNum(r.confirmed || 0) }), "success", 6000);
      dispatch("imported");
    } catch (e) { notifyError(e.message); }
    finally { busy = false; }
  }
  onMount(() => tick().then(() => dlg?.querySelector("input, button.pick")?.focus()));
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape" && !busy) close(); }} />

<div class="gloss-back" on:click|self={() => { if (!busy) close(); }} role="presentation">
  <div class="exdlg" role="dialog" aria-modal="true" aria-label={$t(mode === "export" ? "ex.exportTitle" : "ex.importTitle")} bind:this={dlg}>
    <div class="head"><b>{$t(mode === "export" ? "ex.exportTitle" : "ex.importTitle")}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close} disabled={busy}>✕</button></div>

    {#if mode === "export"}
      <fieldset>
        <legend>{$t("ex.format")}</legend>
        {#each FORMATS as f (f)}
          <label class="opt"><input type="radio" bind:group={format} value={f} />
            <span><b>{$t("ex.f." + f)}</b> <span class="dim">— {$t("ex.f." + f + "For")}</span></span></label>
        {/each}
      </fieldset>
      <fieldset>
        <legend>{$t("ex.lines")}</legend>
        {#each ["all", "empty", "problems", "group"] as s (s)}
          <label class="opt"><input type="radio" bind:group={scope} value={s} disabled={!scopes?.[s]?.n} />
            <span>{$t("ex.s." + s, { n: $fmtNum(scopes?.[s]?.n || 0), g: scopes?.group?.g ? $groupName(scopes.group.g) : "" })}</span></label>
        {/each}
      </fieldset>
      <p class="dim small">{$t("ex.columns")}</p>
      <div class="acts">
        <button class="gbtn" on:click={close} disabled={busy}>{$t("modal.cancel")}</button>
        <button class="pbtn" on:click={doExport} disabled={busy || !scopes?.[scope]?.n}>{$t("ex.export")}</button>
      </div>
    {:else}
      <div class="pickrow">
        <button class="sbtn pick" on:click={pick} disabled={busy}>{$t("ex.pick")}</button>
        <span class="dim small">{busy && !preview ? $t("ex.reading") : $t("ex.accepts")}</span>
      </div>
      {#if preview}
        <p class="small">{$t("ex.file", { name: fileName, format: preview.format.toUpperCase(), n: $fmtNum(preview.rows) })}</p>
        <div class="stats">
          <span class="stat ok">{$t("ex.p.added", { n: $fmtNum(preview.added) })}</span>
          <span class="stat" class:warn={preview.changedCount}>{$t("ex.p.changed", { n: $fmtNum(preview.changedCount) })}</span>
          {#if preview.confirmed}<span class="stat ok" data-tip={$t("ex.p.confirmedTip")}>{$t("ex.p.confirmed", { n: $fmtNum(preview.confirmed) })}</span>{/if}
          <span class="stat">{$t("ex.p.same", { n: $fmtNum(preview.same) })}</span>
          {#if preview.unknown}<span class="stat warn">{$t("ex.p.unknown", { n: $fmtNum(preview.unknown) })}</span>{/if}
          {#if preview.empty}<span class="stat">{$t("ex.p.empty", { n: $fmtNum(preview.empty) })}</span>{/if}
          {#if preview.byText}<span class="stat">{$t("ex.p.byText", { n: $fmtNum(preview.byText) })}</span>{/if}
        </div>
        {#if preview.broken}<p class="bad small">{$t("ex.broken", { n: $fmtNum(preview.broken) })}</p>{/if}
        {#if preview.changedCount}
          <div class="h3row"><h3>{$t("ex.conflicts")}</h3><span class="grow"></span>
            <button class="gbtn btn-sm" aria-pressed={allTaken} on:click={() => setAll(true)}>{$t("ex.takeAll")}</button>
            <button class="gbtn btn-sm" aria-pressed={!take.size} on:click={() => setAll(false)}>{$t("ex.keepAll")}</button></div>
          {#if listed}
            <div class="conflicts">
              {#each preview.changed as c, i (c.id)}
                <div class="conf">
                  <div class="dim small mono">{$groupName(c.group)} · {c.key}</div>
                  <div class="csrc">{c.source}</div>
                  <label class="opt"><input type="radio" name={"c" + i} checked={!take.has(c.id)} on:change={() => setOne(c.id, false)} />
                    <span><span class="dim">{$t("ex.now")}:</span> {c.current}</span></label>
                  <label class="opt"><input type="radio" name={"c" + i} checked={take.has(c.id)} on:change={() => setOne(c.id, true)} />
                    <span><span class="dim">{$t("ex.fromFile")}:</span> {c.incoming}</span></label>
                </div>
              {/each}
            </div>
          {:else}
            <p class="dim small">{$t("ex.tooMany", { n: $fmtNum(preview.changedCount) })}</p>
          {/if}
        {/if}
        <p class="dim small">{nothing ? $t("ex.nothing") : $t("ex.copy")}</p>
      {/if}
      <div class="acts">
        <button class="gbtn" on:click={close} disabled={busy}>{$t("modal.cancel")}</button>
        <button class="pbtn" on:click={doImport} disabled={busy || !preview || nothing}>{$t("ex.import")}</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .exdlg { width: min(620px, calc(94vw / var(--z))); max-height: calc(88vh / var(--z)); overflow: auto; display: flex; flex-direction: column;
    gap: 12px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 8px; }
  legend { padding: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--text2); }
  .opt { display: flex; align-items: flex-start; gap: 8px; font-size: 13.5px; color: var(--text); cursor: pointer; }
  .opt input { margin-top: 3px; accent-color: var(--brand); flex: 0 0 auto; }
  .opt span { overflow-wrap: anywhere; white-space: pre-wrap; }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .bad { color: var(--danger); }
  .pickrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .stats { display: flex; flex-wrap: wrap; gap: 6px; }
  .stat { padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border); font-size: 12.5px; color: var(--text2); }
  .stat.ok { border-color: var(--ok-line); color: var(--ok); }
  .stat.warn { border-color: var(--warn-line); color: var(--warn); }
  .h3row { display: flex; align-items: center; gap: 6px; }
  h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text2); }
  .grow { flex: 1; }
  .conflicts { display: flex; flex-direction: column; gap: 8px; max-height: calc(40vh / var(--z)); overflow: auto; padding-right: 4px; }
  .conf { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); }
  .csrc { font-size: 13px; color: var(--text2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .acts { display: flex; justify-content: flex-end; gap: 8px; }
</style>
