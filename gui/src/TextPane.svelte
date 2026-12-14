<script>
  // The work page's «Текст» tab (docs/PLAN-GAME-PAGE-2026-12.md step 1; before 2026-12-12 the game page's Text tab):
  // how many lines were found and in which source language, search again, what the search found and what it skipped
  // (`TextSources`), and for Unity the tools when text is missing — capture while playing, the dump hook (Mono), the
  // Inspector and diagnose. Its jobs are the game's (`lib/gamejobs.js`): the game page shows the same ones, and a job's
  // end reaches whichever page shows the game. `extracted` tells the editor to read its lines again.
  import { createEventDispatcher, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { t, langName } from "./lib/i18n.js";
  import { postJson, postQuiet, pollJob, getJson } from "./lib/api.js";
  import { selected, view, editorCtx, gameInfo, projects, inspectCurrent } from "./stores.js";
  import { toast, notifyError, confirmDialog } from "./lib/notify.js";
  import { notRussian } from "@core/translate/russian.mjs";
  import { askPython, askCpp2il } from "./lib/python.js";
  import { busyAll, busyId, busy, unbusy, begin, finished, ended, shown, forGame, busyText } from "./lib/gamejobs.js";
  import TextSources from "./TextSources.svelte";
  import GameVideos from "./GameVideos.svelte";

  export let analysis = null;            // the game's analysis (the editor's ctx.analysis)
  export let appid = "";
  export let name = "";
  const dispatch = createEventDispatcher();
  const isAbort = (e) => e?.name === "AbortError";
  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));
  let prog = null, sources, srcPick = "", srcPickFor = null;

  $: a = analysis;
  $: engine = a?.engine?.name || "";
  $: unreal = engine === "Unreal";
  $: unity = engine === "Unity";
  $: gameDir = a?.unity?.dataDir ? a.unity.dataDir.replace(/[\\/][^\\/]+$/, "") : (a?.root || "");
  $: total = prog?.sample ? 0 : (prog?.total || 0);
  $: extracted = total > 0;
  $: here = String(appid ?? "");
  $: busyMsg = busyText($busyAll[busyId("main", here)], $t);
  $: capBusy = busyText($busyAll[busyId("cap", here)], $t);
  $: dumpBusy = busyText($busyAll[busyId("dump", here)], $t);

  async function refreshProgress() {
    const id = appid;
    let p = null;
    try { p = await getJson(`/api/progress?appid=${encodeURIComponent(id)}&target=uk`); } catch { p = null; }
    if (String(id) === String(appid)) prog = p;
    try { projects.set(await getJson("/api/projects")); } catch { /* the library keeps its list */ }
  }
  $: if (appid) refreshProgress();

  async function extractNow(reextract = false, asked = false, noCpp2il = false) {
    if (!appid) return;
    if (reextract && !asked && !(await confirmDialog($t("ed.reextractConfirm")))) return;
    const id = String(appid), nm = name;
    const job = begin({ kind: "extract", appid: id, name: nm, key: "ed.extracting", label: "gp.job.extract" });
    let again = false, without = noCpp2il, s = null;     // Python / Cpp2IL was asked for on the way (roadmap F1, U2)
    try {
      const r = await postJson(reextract ? "/api/refresh" : "/api/project", { appid: id, name: nm, analysis: a, target: "uk", noCpp2il });
      if (r.needKey) notifyError(forGame(id, nm, $t("ed.needKeyFirst")));
      else if (r.needPython) { job.end(); again = await askPython(); }
      else if (r.needCpp2il) { job.end(); without = !(await askCpp2il()); again = true; }   // closed = without it
      else if (r.extracting || r.refreshing) s = await pollJob(`/api/extract-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal });
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, e.message)); }
    finally { job.end(); }
    if (again) return shown(id) ? extractNow(reextract, true, without) : undefined;
    if (s) extractSaid(id, nm, s);
    finished("extract", id, s);
  }
  /** What an extraction says at its end, wherever the user is (the same words as the game page's). */
  function extractSaid(id, nm, s) {
    if (s.error) notifyError(forGame(id, nm, s.error));
    const why = s.result?.reason, kept = s.result?.kept;
    if (kept) notifyError(forGame(id, nm, $t("gp.extractKept") + (why ? ` ${why}` : "")));   // nothing found: the project stays (DEF-30)
    else if (why) notifyError(forGame(id, nm, why));
    const d = s.result?.diff;
    if (d) toast(forGame(id, nm, $t("gp.diff.toast", { a: fmt(d.added), c: fmt(d.changed), r: fmt(d.removed) })), "success", 7000);
    if (!why && !kept && !s.error) gameInfo.update((m) => (m[id]?.updated ? { ...m, [id]: { ...m[id], updated: false } } : m));
  }

  // the source language: shown for every game, chosen for Unreal (its cultures are codes the extractor and the installer
  // take as they are); never Russian
  $: if (prog?.source && srcPickFor !== prog.source) { srcPick = prog.source; srcPickFor = prog.source; }
  $: srcOptions = notRussian([...new Set([prog?.source, ...(prog?.locales || [])].filter(Boolean))]);
  async function applySource() {
    try { await postJson("/api/source-language", { appid, source: srcPick }); }
    catch (e) { return notifyError(e.message); }
    await extractNow(true, true);
  }

  function launch() { postQuiet("/api/launch-game", { appid }); toast($t("cap.launched"), "info"); }
  // capture while playing (Unity): the server's install job (install:<appid>), shown on its own button
  const jobFail = (s) => (s?.code === "in-use" ? $t("ed.installInUse") : s?.error);
  const instError = (e) => (e?.code === "install-running" ? $t("gp.inst.running") : e?.message);
  async function captureInstall() {
    const id = String(appid), nm = name;
    const job = begin({ kind: "install", appid: id, name: nm, key: "cap.installing", slot: "cap" });
    try {
      await postJson("/api/install-capture", { appid: id, analysis: a, target: "uk" });
      const s = await pollJob(`/api/install-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal });
      if (s.error) notifyError(forGame(id, nm, jobFail(s))); else toast(forGame(id, nm, $t("cap.installed")), "success");
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, instError(e))); }
    finally { job.end(); }
  }
  async function captureImport() {
    try {
      const r = await postJson("/api/capture-import", { appid, name, analysis: a, target: "uk" });
      if (r.missing) return notifyError($t("cap.noDump"));
      if (!r.imported) return notifyError($t("cap.empty"));
      toast($t("cap.imported", { n: r.imported }), "success");
      await refreshProgress(); dispatch("extracted");
    } catch (e) { notifyError(e.message); }
  }
  async function dumperInstall() {
    const id = String(appid), nm = name;
    busy("dump", id, "dump.installing");
    try { await postJson("/api/install-dumper", { appid: id, analysis: a }); toast(forGame(id, nm, $t("dump.installed")), "success"); }
    catch (e) { notifyError(forGame(id, nm, e.message)); }
    finally { unbusy("dump", id); }
  }
  async function dumperImport() {
    const id = String(appid), nm = name;
    let s = null;
    try {
      const r = await postJson("/api/import-dumps", { appid: id, name: nm, analysis: a });
      if (r.missing) return notifyError($t("dump.noBundles"));
      const job = begin({ kind: "extract", appid: id, name: nm, key: "dump.importing", slot: "dump" });
      try { s = await pollJob(`/api/extract-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal }); }
      finally { job.end(); }
      if (s.error) notifyError(forGame(id, nm, s.error)); else toast(forGame(id, nm, $t("dump.imported")), "success");
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, e.message)); }
    finished("dump", id, s);
  }
  async function diagnose() {
    if (!(await confirmDialog($t("ed.diagnoseConfirm")))) return;
    const id = String(appid), nm = name;
    const job = begin({ kind: "diagnose", appid: id, name: nm, key: "ed.diagnosing", label: "gp.job.diagnose" });
    let s = null;
    try {
      const r = await postJson("/api/diagnose", { appid: id, analysis: a });
      if (!r?.unreal) {
        s = await pollJob(`/api/diagnose-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal });
        if (s.error) notifyError(forGame(id, nm, s.error));
      }
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, e.message)); }
    finally { job.end(); }
    finished("diagnose", id, s);
  }
  // the Inspector shows what THIS game's extraction gave; its Back comes to the work page (`back: "editor"`)
  function openInspector() {
    inspectCurrent.set(extracted ? { total, system: "", sample: [], back: "editor" } : { back: "editor" });
    editorCtx.set({ ...get(editorCtx), view: "text" }); view.set("inspector");
  }

  // a job of this game ended (here, on the game page, or re-attached there): read the lines again — a subscription, never
  // a `$:` (DEF-247)
  let endSeen = get(ended)?.n || 0;
  onDestroy(ended.subscribe((e) => {
    if (!e || e.n === endSeen) return;
    endSeen = e.n;
    if (String(e.appid) !== String(appid)) return;
    if (e.kind === "extract" || e.kind === "dump" || e.kind === "diagnose") { refreshProgress(); sources?.load(); dispatch("extracted"); }
  }));
  $: void $selected;   // `shown()` reads the store; keep it subscribed while the tab is open
</script>

<div class="tp">
  {#if busyMsg}<div class="busy" role="status"><span class="spin"></span>{busyMsg}<span class="hint">{$t("job.background")}</span></div>{/if}
  <article class="card">
    <h3>{extracted ? $t("gp.text.found", { n: fmt(total) }) : $t("gp.text.none")}</h3>
    <p class="sub">{extracted ? $t("gp.text.foundHint") : prog?.sample ? $t("gp.text.sample") : $t("gp.v.can.text")}</p>
    {#if extracted && prog?.source}
      <div class="srcrow">
        <span>{$t("gp.src.lang")}</span>
        {#if unreal && srcOptions.length > 1}
          <select class="field" bind:value={srcPick} disabled={!!busyMsg} aria-label={$t("gp.src.lang")}>
            {#each srcOptions as c}<option value={c}>{langName(c)} ({c})</option>{/each}
          </select>
          {#if srcPick !== prog.source}<button class="sbtn btn-sm" on:click={applySource} disabled={!!busyMsg}>{$t("gp.src.apply")}</button>{/if}
        {:else}
          <b>{langName(prog.source)}</b><span class="mono dim">{prog.source}</span>
        {/if}
      </div>
      {#if prog.sourceGuessed && !prog.sourceOverride}<p class="warnline">{$t("gp.src.guessed", { lang: langName(prog.source) })}</p>{/if}
      {#if prog.order}
        <!-- the order the lines are shown in (DEF-266): the game's, or key order for the groups it stores scrambled -->
        <p class="sub" data-tip={$t("gp.text.orderTip")}>{!prog.order.byKey ? $t("gp.text.orderGame")
          : prog.order.byKey === prog.order.groups ? $t(prog.order.series ? "gp.text.orderAll" : "gp.text.orderAllHashed", { out: fmt(prog.order.out), series: fmt(prog.order.series) })
          : $t("gp.text.orderSome", { n: fmt(prog.order.byKey), total: fmt(prog.order.groups), out: fmt(prog.order.out), series: fmt(prog.order.series) })}</p>
      {/if}
    {/if}
    <div class="acts">
      {#if extracted}<button class="sbtn" on:click={() => extractNow(true)} disabled={!!busyMsg}>{$t("gp.text.again")}</button>
      {:else}<button class="pbtn" on:click={() => extractNow(false)} disabled={!a || !!busyMsg}>{$t("ed.findText")}</button>{/if}
    </div>
  </article>
  {#if a}<TextSources bind:this={sources} {appid} busy={!!busyMsg} on:reextract={() => extractNow(true, true)} />{/if}
  {#if a && gameDir}<GameVideos dir={gameDir} />{/if}
  {#if a && unity}
    <h2 class="sec">{$t("gp.src.notFound")}</h2>
    <article class="card">
      <h3>{$t("gp.cap.title")}</h3>
      <p class="sub">{$t("gp.cap.text")}</p>
      <ol class="steps">
        <li><span>{$t("gp.cap.s1")}</span><button class="sbtn btn-sm" on:click={captureInstall} disabled={!!capBusy}>{capBusy || $t("cap.install")}</button></li>
        <li><span>{$t("gp.cap.s2")}</span><button class="sbtn btn-sm" on:click={launch}>{$t("cap.launch")}</button></li>
        <li><span>{$t("gp.cap.s3")}</span><button class="sbtn btn-sm" on:click={captureImport}>{$t("cap.import")}</button></li>
      </ol>
    </article>
    <article class="card" class:muted={a.unity?.scriptingBackend !== "Mono"}>
      <h3>{$t("gp.dump.title")}</h3>
      {#if a.unity?.scriptingBackend === "Mono"}
        <p class="sub">{$t("dump.hint")}</p>
        <ol class="steps">
          <li><span>{$t("dump.step1")}</span><button class="sbtn btn-sm" on:click={dumperInstall} disabled={!!dumpBusy}>{dumpBusy || $t("dump.install")}</button></li>
          <li><span>{$t("dump.step2")}</span><button class="sbtn btn-sm" on:click={launch}>{$t("cap.launch")}</button></li>
          <li><span>{$t("dump.step3")}</span><button class="sbtn btn-sm" on:click={dumperImport} disabled={!!dumpBusy}>{$t("dump.import")}</button></li>
        </ol>
      {:else}
        <p class="sub">{$t("gp.dump.il2cpp", { name })}</p>
      {/if}
    </article>
    <article class="card">
      <h3>{$t("gp.adv")}</h3>
      <div class="actlist">
        <button class="gbtn" on:click={openInspector}>{$t("gp.adv.inspector")}</button>
        <button class="gbtn" on:click={diagnose}>{$t("ed.diagnose")}</button>
      </div>
    </article>
  {/if}
</div>

<style>
  /* the scroll box spans the work area (its scrollbar at the window's edge); the cards keep their width (DEF-263) */
  .tp { padding: 20px 24px 40px; display: flex; flex-direction: column; gap: 16px; overflow: auto; height: 100%; box-sizing: border-box; }
  .tp > :global(*) { max-width: 1192px; box-sizing: border-box; }   /* = the 1240 px box less its padding, as before */
  .busy { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--r-md); background: var(--info-bg); color: var(--text); font-size: 13.5px; }
  .busy .hint { color: var(--text3); margin-left: auto; font-size: 12px; }
  .spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--info-line); border-top-color: var(--info); animation: lf-spin .8s linear infinite; }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .card.muted { opacity: .75; }
  .card h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); }
  .card p { margin: 0; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .sub { color: var(--text3) !important; font-size: 13px; }
  .actlist { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; margin-left: -10px; }
  .steps { margin: 4px 0 0; padding-left: 20px; display: flex; flex-direction: column; gap: 8px; width: 100%; }
  .steps li { color: var(--text2); font-size: 13.5px; }
  .steps li span { margin-right: 10px; }
  .warnline { color: var(--warn) !important; font-size: 13px; }
  .srcrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font-size: 13.5px; color: var(--text2); }
  .srcrow b { color: var(--text); font-weight: 600; }
  .srcrow select { height: 32px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 13.5px var(--font-ui); }
  h2.sec { margin: 12px 0 0; font-size: 17px; font-weight: 600; }
</style>
