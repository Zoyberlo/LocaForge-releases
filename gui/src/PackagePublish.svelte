<!-- The player package's publishing tabs (docs/PLAN-PUBLISH-VARIANTS-2026-12.md): «LBK» — what LBK Launcher's form
     asks for, in its own steps, with copy buttons and the built zips' freshness; «Посібник Steam» — the guide's text in
     Steam's markup, one section per copy, and each variant's download link. Both read GET /api/package-publish (the
     project + game.json `package.built`); a link is saved with POST /api/package-links. Nothing is uploaded anywhere. -->
<script>
  import { createEventDispatcher } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { getJson, postJson, postQuiet } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";

  export let appid;
  export let mode = "lbk";          // "lbk" | "guide"
  export let bump = 0;              // a new build → read again
  export let busy = false;          // a job of this game runs: no rebuild button

  const dispatch = createEventDispatcher();
  let info = null, err = "", loadedFor = "", links = {};
  $: key = `${appid}|${bump}`;
  $: if (appid && key !== loadedFor) load(key);
  async function load(k) {
    loadedFor = k; err = "";
    try {
      const r = await getJson(`/api/package-publish?appid=${encodeURIComponent(appid)}`);
      if (loadedFor === k) { info = r; links = { ...(r.links || {}) }; }
    } catch (e) { if (loadedFor === k) err = e.message; }
  }
  const reload = () => load(`${appid}|${bump}|${Date.now()}`);
  function copy(text) {
    navigator.clipboard?.writeText(String(text ?? "")).then(() => toast($t("pub.copied"), "info", 2500), () => notifyError($t("pub.copyFailed")));
  }
  const baseName = (p) => String(p || "").split(/[\\/]/).pop();
  const dirOf = (p) => String(p || "").replace(/[\\/][^\\/]*$/, "");
  const mb = (n) => (Number(n || 0) / 1048576).toFixed(1);
  async function saveLink(name) {
    try { const r = await postJson("/api/package-links", { appid, links: { [name]: links[name] || "" } }); links = { ...r.links }; reload(); }
    catch (e) { notifyError(e?.body?.code === "bad-link" ? $t("pub.g.badLink") : e.message); }
  }
  $: lbkBuilt = (info?.built || []).filter((b) => b.lbkZip);
  $: guideBuilt = (info?.built || []).filter((b) => b.zip);
  $: stale = (info?.built || []).filter((b) => !b.fresh);
  // a guide's preview: square, 195 px or more by users' reports (no Valve page says) — the 32 px icon isn't one
  $: square = (info?.images || []).filter((i) => i.w === i.h && i.w >= 195);
</script>

{#if err}<p class="note">{err}</p>
{:else if !info}<p class="note">{$t("pub.loading")}</p>
{:else}
  {#if !(info.built || []).length}
    <p class="note">{$t("pub.noBuild")}</p>
  {:else}
    <!-- freshness first: a stale zip is the slip this tab exists to catch (Windblown v1.0.0, 2026-12-15) -->
    <div class="fresh" class:bad={stale.length}>
      {#each info.built as b}
        <div class="frow">
          <span class="fname">{b.variant || $t("pub.oneVariant")}</span>
          {#if b.fresh}<span class="ok">{$t("pub.fresh")}</span>
          {:else}<span class="warn">{$t("pub.stale")}: {b.reasons.map((r) => $t(`pub.stale.${r}`)).join("; ")}</span>{/if}
          <span class="when">{new Date(b.at).toLocaleString($t("num.locale"))}</span>
        </div>
      {/each}
      <div class="acts">
        {#if stale.length}<button class="sbtn btn-sm" disabled={busy} on:click={() => dispatch("rebuild", { dir: dirOf(info.built[0].zip || info.built[0].lbkZip) })}>{$t("pub.rebuild")}</button>{/if}
        <button class="gbtn btn-sm" on:click={() => postQuiet("/api/open-folder", { dir: dirOf(info.built[0].zip || info.built[0].lbkZip) })}>{$t("gp.pkg.open")}</button>
      </div>
    </div>
  {/if}

  {#if mode === "lbk"}
    <section class="step">
      <h4>{$t("pub.lbk.s2")}</h4>
      <dl>
        <dt>{$t("pub.lbk.type")}</dt><dd><b>{$t(`pub.type.${info.type}`)}</b> <span class="why">{$t("pub.lbk.typeWhy")}</span></dd>
        <dt>{$t("pub.lbk.state")}</dt><dd><b>{$t(`pub.state.${info.state}`)}</b>
          {#if info.reasons.length}<span class="why">{info.reasons.map((r) => $t(`pub.reason.${r}`, { n: $fmtNum(r === "questions" ? info.numbers.questions : info.numbers.total - info.numbers.translated) })).join("; ")}</span>{/if}</dd>
        <dt>{$t("pub.lbk.progT")}</dt><dd><b>{info.progress.translation}%</b> <button class="gbtn btn-sm" on:click={() => copy(info.progress.translation)}>{$t("pub.copy")}</button>
          <span class="why">{$t("pub.lbk.progTWhy", { a: $fmtNum(info.numbers.translated), b: $fmtNum(info.numbers.total) })}</span></dd>
        <dt>{$t("pub.lbk.progE")}</dt><dd><b>{info.progress.editing}%</b> <button class="gbtn btn-sm" on:click={() => copy(info.progress.editing)}>{$t("pub.copy")}</button>
          <span class="why">{$t("pub.lbk.progEWhy", { n: $fmtNum(info.numbers.machine) })}</span></dd>
        <dt>{$t("pub.lbk.fonts")}</dt><dd>{$t(info.progress.fonts ? "pub.yes" : "pub.no")}</dd>
        <dt>{$t("pub.lbk.textures")}</dt><dd>{$t(info.progress.textures ? "pub.yes" : "pub.no")}</dd>
        <dt>{$t("gp.pkg.authors")}</dt><dd>{#if info.authors}{info.authors} <button class="gbtn btn-sm" on:click={() => copy(info.authors)}>{$t("pub.copy")}</button>{:else}<span class="why">{$t("pub.lbk.noAuthors")}</span>{/if}</dd>
      </dl>
    </section>
    <section class="step">
      <h4>{$t("pub.lbk.s3")}</h4>
      <dl>
        <dt>{$t("gp.pkg.version")}</dt><dd><b>{info.version}</b> <button class="gbtn btn-sm" on:click={() => copy(info.version)}>{$t("pub.copy")}</button></dd>
        <dt>{$t("pub.lbk.zip")}</dt><dd>
          {#if lbkBuilt.length}{#each lbkBuilt as b}<div>{baseName(b.lbkZip)} <span class="why">{mb(b.lbkSize)} {$t("pub.mb")}</span></div>{/each}
          {:else}<span class="why">{$t("pub.lbk.noZip")}</span>{/if}
          {#if lbkBuilt.length > 1}<p class="why">{$t("pub.lbk.many")}</p>{/if}</dd>
        <dt>{$t("pub.lbk.runFile")}</dt><dd><b>{$t("pub.lbk.off")}</b> <span class="why">{$t("pub.lbk.runFileWhy")}</span></dd>
        <dt>{$t("pub.lbk.linux")}</dt><dd>
          {#each lbkBuilt.filter((b) => b.linux) as b}
            <div class="code"><code>{b.linux}</code> <button class="gbtn btn-sm" on:click={() => copy(b.linux)}>{$t("pub.copy")}</button>{#if lbkBuilt.length > 1} <span class="why">{b.variant}</span>{/if}</div>
          {:else}<span class="why">{$t("pub.lbk.noLinux")}</span>{/each}
          {#if lbkBuilt.some((b) => b.linux)}<p class="why">{$t("pub.lbk.linuxWhy")}</p>{/if}</dd>
      </dl>
    </section>
    <section class="step">
      <h4>{$t("pub.lbk.s4")}</h4>
      <p class="why">{$t("pub.lbk.imagesWhy")}</p>
      {#each info.images as im}
        <div class="img"><span class="kind">{$t(`pub.img.${im.kind}`)}</span> <span>{im.w}×{im.h}</span> <span class="why">{im.name}</span>
          <button class="gbtn btn-sm" on:click={() => postQuiet("/api/open-folder", { dir: dirOf(im.path) })}>{$t("gp.pkg.open")}</button></div>
      {:else}<p class="note">{$t("pub.noImages")}</p>{/each}
    </section>
    {#if (info.built || []).some((b) => b.summary?.proxies?.length)}<p class="note">{$t("pub.lbk.av")}</p>{/if}
  {:else}
    {@const g = info.guide}
    <section class="step">
      <h4>{$t("pub.g.head")}</h4>
      <dl>
        <dt>{$t("pub.g.title")}</dt><dd>{g.title} <button class="gbtn btn-sm" on:click={() => copy(g.title)}>{$t("pub.copy")}</button></dd>
        <dt>{$t("pub.g.desc")}</dt><dd>{g.description} <button class="gbtn btn-sm" on:click={() => copy(g.description)}>{$t("pub.copy")}</button></dd>
        <dt>{$t("pub.g.preview")}</dt><dd><span class="why">{$t(square.length ? "pub.g.previewHas" : "pub.g.previewNone")}</span></dd>
      </dl>
    </section>
    <section class="step">
      <h4>{$t("pub.g.links")}</h4>
      <p class="why">{$t("pub.g.linksWhy")}</p>
      {#each guideBuilt as b}
        <label class="link"><span>{b.variant || $t("pub.oneVariant")} · {baseName(b.zip)}</span>
          <input class="field" type="url" placeholder="https://…" bind:value={links[b.variant || ""]} on:change={() => saveLink(b.variant || "")} /></label>
      {:else}<p class="note">{$t("pub.g.noZip")}</p>{/each}
    </section>
    {#each g.sections as s}
      <section class="step gsec">
        <div class="ghead"><h4>{s.title}</h4><span class="why">{$t("pub.g.chars", { n: $fmtNum(s.body.length) })}</span>
          <button class="gbtn btn-sm" on:click={() => copy(s.body)}>{$t("pub.g.copySec")}</button></div>
        {#if s.long}<p class="warn">{$t("pub.g.long")}</p>{/if}
        <pre>{s.body}</pre>
      </section>
    {/each}
    <p class="note">{$t("pub.g.howTo")}</p>
  {/if}
{/if}

<style>
  .note, .why { color: var(--text3); font-size: 12.5px; }
  .why { margin-left: 6px; }
  p.why { margin: 4px 0 0; }
  .fresh { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border: 1px solid var(--border-soft); border-radius: var(--r-sm); }
  .fresh.bad { border-color: var(--warn); }
  .frow { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; font-size: 13.5px; }
  .fname { font-weight: 600; color: var(--text); }
  .when { color: var(--text3); font-size: 12px; }
  .ok { color: var(--ok); }
  .warn { color: var(--warn); font-size: 13px; }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .step { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
  .step h4 { margin: 0; font-size: 14px; color: var(--text); }
  dl { display: grid; grid-template-columns: minmax(150px, max-content) 1fr; gap: 8px 14px; margin: 0; font-size: 13.5px; align-items: baseline; }
  dt { color: var(--text2); }
  dd { margin: 0; color: var(--text); }
  .code { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  code { font: 12.5px var(--font-mono, monospace); background: var(--hover); padding: 3px 6px; border-radius: 4px; user-select: all; }
  .img { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; font-size: 13px; }
  .kind { min-width: 90px; color: var(--text2); }
  .link { display: flex; flex-direction: column; gap: 5px; font-size: 13px; color: var(--text2); width: min(640px, 100%); }
  .ghead { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; }
  pre { margin: 0; max-height: 220px; overflow: auto; padding: 10px 12px; border-radius: var(--r-sm); background: var(--field); border: 1px solid var(--border-soft);
    font: 12.5px var(--font-mono, monospace); color: var(--text2); white-space: pre-wrap; word-break: break-word; }
</style>
