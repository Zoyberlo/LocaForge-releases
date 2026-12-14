<script>
  // Asset Inspector as a full PAGE ("get this game's text out"). Problem-first + ADDITIVE:
  //   ① what the default extraction gave us  ② assets we didn't use (click to ADD)  ③ missed files / custom code
  // Nothing narrows the default scan — every action only adds. Raw config JSON lives under "Advanced".
  import { onMount, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { t } from "./lib/i18n.js";
  import { groupName } from "./lib/groups.js";
  import { postJson, pollJob } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { view, editorCtx, inspectCurrent } from "./stores.js";
  import { icon } from "./lib/icons.js";

  const ctx = get(editorCtx) || {};
  const appid = ctx.appid;
  const analysis = ctx.analysis || {};
  const current = get(inspectCurrent);   // { total, system, sample[], back? } stashed by the editor or the game page (block ①)

  let busy = "";                // inventory-scan status
  let report = null;            // { types, textAssets, monoBehaviourSignatures }
  let folders = [];             // candidate StreamingAssets subfolders to add
  let cfgText = "";             // config JSON (everything EXCEPT the custom code)
  let cfgErr = "";
  let customCode = "";          // the Python for the "script" strategy (block ③)
  let showCode = false, showAdv = false, showHelp = false;
  let addPath = "";
  let previewBusy = "";
  let preview = null;           // { total, files, system }

  const CODE_PLACEHOLDER = "# objects = this file's UnityPy objects; call emit(key, text)\nfor o in objects:\n    if o.type.name == 'MonoBehaviour':\n        tt = o.read_typetree()\n        if 'dialogueText' in tt:\n            emit(tt.get('m_Name', '?'), tt['dialogueText'])";

  const STRATEGIES = [
    ["unity-localization", { type: "unity-localization" }],
    ["i2", { type: "i2" }],
    ["dialogue-system", { type: "dialogue-system" }],
    ["text-table", { type: "text-table" }],
    ["textasset-csv", { type: "textasset-csv", names: ["*"] }],
    ["textasset-json", { type: "textasset-json", names: ["*"], mode: "flat" }],
    ["monobehaviour", { type: "monobehaviour", entriesField: "", keyField: "", valueField: "" }],
  ];

  // Abort in-flight inspect/preview polls if the user navigates away from this page.
  const poll = new AbortController();
  const isAbort = (e) => e?.name === "AbortError";
  onDestroy(() => poll.abort());

  onMount(inspect);
  // back where it was opened: the game page sets `back: "browse"` (inventory 6a #6); the editor's leaves it out
  function back() { view.set(current?.back || "editor"); }

  function splitCfg(cfg) {
    cfg = cfg || {};
    const strat = Array.isArray(cfg.strategies) ? cfg.strategies : [];
    const scr = strat.find((s) => s && s.type === "script");
    return { json: { ...cfg, strategies: strat.filter((s) => !s || s.type !== "script") }, code: (scr && scr.code) || "" };
  }
  function mergeCfg() {
    const base = parseCfg();
    if (!base) return null;
    const strat = (Array.isArray(base.strategies) ? base.strategies : []).filter((s) => s.type !== "script");
    if (customCode.trim()) strat.push({ type: "script", file: "Script", code: customCode });
    return { ...base, strategies: strat };
  }

  async function inspect() {
    if (!appid) { notifyError($t("insp.noCtx")); return; }
    report = null; preview = null; busy = $t("insp.scanning");
    try {
      const r = await postJson("/api/inspect", { appid, analysis });
      if (r.error) { busy = ""; return notifyError(r.error); }
      const s = await pollJob(`/api/inspect-progress?appid=${encodeURIComponent(appid)}`, (x) => (busy = $t("insp.scanningN", { pct: x.percent || 0 })), { signal: poll.signal });
      busy = "";
      if (s.error) return notifyError(s.error);
      report = s.result?.report || {};
      folders = s.result?.folders || [];
      const cfg = s.result?.saved || s.result?.draft || { source: s.result?.source || "en", strategies: [] };
      const sp = splitCfg(cfg);
      cfgText = JSON.stringify(sp.json, null, 2);
      customCode = sp.code;
      if (sp.code) showCode = true;
      cfgErr = "";
    } catch (e) { busy = ""; if (!isAbort(e)) notifyError(e.message); }
  }

  function parseCfg() {
    try { const c = JSON.parse(cfgText); cfgErr = ""; return c; }
    catch (e) { cfgErr = e.message; return null; }
  }
  function mutate(fn) {
    const c = parseCfg(); if (!c) return notifyError($t("insp.badJson", { msg: cfgErr }));
    if (!Array.isArray(c.strategies)) c.strategies = [];
    fn(c);
    cfgText = JSON.stringify(c, null, 2);
  }
  function addStrategy(tpl) {
    mutate((c) => {
      const key = JSON.stringify(tpl);
      if (c.strategies.some((s) => JSON.stringify(s) === key)) return toast($t("insp.dupStrategy"));
      c.strategies.push(tpl);
    });
  }
  function addTextAsset(name, mode) {
    addStrategy(mode === "json" ? { type: "textasset-json", names: [name], mode: "flat" } : { type: "textasset-csv", names: [name] });
    toast($t("insp.added", { what: name }));
  }
  function addSignature(sig) {
    addStrategy({ type: "monobehaviour", entriesField: (sig.listFields && sig.listFields[0]) || "", keyField: "", valueField: "" });
    showAdv = true;
  }
  function addFolder(folder) {
    const f = folder.replace(/\/+$/, "");
    mutate((c) => {
      c.extraFiles = [...new Set([...(c.extraFiles || []), f + "/**/*"])];
      c.looseDirs = [...new Set([...(c.looseDirs || []), f])];
    });
    toast($t("insp.added", { what: folder }));
  }
  function addTypedPath() {
    const p = addPath.trim(); if (!p) return;
    mutate((c) => { c.extraFiles = [...new Set([...(c.extraFiles || []), p])]; });
    toast($t("insp.added", { what: p })); addPath = "";
  }
  async function browseFolder() {
    try { const r = await postJson(`/api/pick-folder?title=${encodeURIComponent($t("pick.sourceTitle"))}`, {}); if (r.path) addFolder(r.path); }
    catch (e) { notifyError(e.message); }
  }

  async function runPreview() {
    const cfg = mergeCfg();
    if (!cfg) return notifyError($t("insp.badJson", { msg: cfgErr }));
    preview = null; previewBusy = $t("insp.previewing");
    try {
      const r = await postJson("/api/preview-extract", { appid, analysis, config: cfg });
      if (r.error) { previewBusy = ""; return notifyError(r.error); }
      const s = await pollJob(`/api/preview-progress?appid=${encodeURIComponent(appid)}`, (x) => (previewBusy = $t("insp.previewingN", { pct: x.percent || 0 })), { signal: poll.signal });
      previewBusy = "";
      if (s.error) return notifyError(s.error);
      preview = s.result || { total: 0, files: [] };
    } catch (e) { previewBusy = ""; if (!isAbort(e)) notifyError(e.message); }
  }
  async function saveCfg() {
    const cfg = mergeCfg();
    if (!cfg) return notifyError($t("insp.badJson", { msg: cfgErr }));
    try {
      await postJson("/api/save-config", { appid, config: cfg });
      toast($t("insp.saved"), "success");
      view.set("editor");   // editor remounts → re-extracts with the new config
    } catch (e) { notifyError(e.message); }
  }

  // IL2CPP key finder — surfaces crypto usage + candidate keys from metadata/GameAssembly string literals.
  let keysBusy = "", keysResult = null;
  async function findKeys() {
    keysBusy = $t("insp.keysScanning"); keysResult = null;
    try { const r = await postJson("/api/il2cpp-keys", { appid, analysis }); if (r.error) notifyError(r.error); else keysResult = r; }
    catch (e) { notifyError(e.message); }
    finally { keysBusy = ""; }
  }

  const topTypes = (r) => Object.entries(r?.types || {}).slice(0, 14);
  const looksJson = (ta) => { const s = (ta.first || "").trim(); return s.startsWith("{") || s.startsWith("["); };
  $: sigsWithText = (report?.monoBehaviourSignatures || []).filter((s) => s.listFields?.length);
</script>

<div id="inspectorView" class="view insp-view">
  <div class="insp-bar">
    <button class="icon-btn" data-tip={$t("ed.back")} on:click={back}>{@html icon("back")}</button>
    <span class="insp-title"><b>{$t("insp.title")}</b> <span class="dim">— {ctx.name || ""}</span></span>
    <span class="spacer"></span>
    <button class="icon-btn" class:active={showHelp} data-tip={$t("insp.help.toggle")} on:click={() => (showHelp = !showHelp)}>?</button>
  </div>

  <div class="insp-hint">{$t("insp.hint")}</div>

  {#if showHelp}
    <div class="insp-help">
      <div class="insp-help-title">{$t("insp.help.title")}</div>
      <p>{$t("insp.help.intro")}</p>
      <ol>
        <li>{$t("insp.help.s1")}</li>
        <li>{$t("insp.help.s2")}</li>
        <li>{$t("insp.help.s3")}</li>
        <li>{$t("insp.help.s4")}</li>
      </ol>
      <div class="insp-help-ex"><b>{$t("insp.help.exLabel")}</b> {$t("insp.help.ex")}</div>
    </div>
  {/if}

  {#if busy}
    <div class="insp-busy dim">{busy}</div>
  {:else if report}
    <div class="insp-cols">
      <!-- LEFT: what we have + what we didn't use -->
      <div class="insp-col">
        <div class="insp-card">
          <div class="insp-num">①</div>
          <div class="insp-cbody">
            <div class="insp-sec-title">{$t("insp.gotTitle")}</div>
            {#if current && current.total}
              <div class="insp-got">{$t("insp.found", { n: current.total })}{current.system ? " · " + current.system : ""}</div>
              {#if current.sample?.length}<div class="insp-samples">{#each current.sample.slice(0, 5) as s}<div class="insp-sample dim">{s}</div>{/each}</div>{/if}
            {:else}
              <div class="dim">{$t("insp.gotNone")}</div>
            {/if}
          </div>
        </div>

        <div class="insp-card">
          <div class="insp-num">②</div>
          <div class="insp-cbody">
            <div class="insp-sec-title">{$t("insp.unusedTitle")}</div>
            <div class="insp-sub2 dim">{$t("insp.unusedHint")}</div>

            {#if report.textAssets?.length}
              <div class="insp-grp">{$t("insp.textAssets")} <span class="dim">({report.textAssets.length})</span></div>
              <div class="insp-list">
                {#each report.textAssets as ta}
                  <div class="insp-item">
                    <span class="insp-nm">{ta.name}</span>
                    <span class="insp-sub dim">{ta.first}</span>
                    <button class="chip mini" on:click={() => addTextAsset(ta.name, looksJson(ta) ? "json" : "csv")}>+ {looksJson(ta) ? "JSON" : "CSV"}</button>
                  </div>
                {/each}
              </div>
            {/if}

            {#if folders.length}
              <div class="insp-grp">{$t("insp.folders")} <span class="dim">({folders.length})</span></div>
              <div class="insp-list">
                {#each folders as fd}
                  <div class="insp-item"><span class="insp-nm insp-nm-wide">{fd}</span><button class="chip mini" on:click={() => addFolder(fd)}>+ {$t("insp.scanIt")}</button></div>
                {/each}
              </div>
            {/if}

            {#if sigsWithText.length}
              <div class="insp-grp">{$t("insp.mbSigs")} <span class="dim">({sigsWithText.length})</span></div>
              <div class="insp-list">
                {#each sigsWithText as sig}
                  <div class="insp-item">
                    <span class="insp-nm">{sig.sampleName || "—"}</span>
                    <span class="dim">×{sig.count}</span>
                    <span class="insp-sub dim">{sig.listFields.join(", ")}</span>
                    <button class="chip mini" on:click={() => addSignature(sig)}>+ {$t("insp.pullFields")}</button>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </div>

      <!-- RIGHT: escalation + advanced + live preview -->
      <div class="insp-col">
        <div class="insp-card">
          <div class="insp-num">③</div>
          <div class="insp-cbody">
            <div class="insp-sec-title">{$t("insp.moreTitle")}</div>
            <div class="insp-addrow">
              <input class="insp-input" placeholder={$t("insp.pathPlaceholder")} bind:value={addPath} on:keydown={(e) => e.key === "Enter" && addTypedPath()} />
              <button class="chip add" on:click={browseFolder}>{$t("insp.browse")}</button>
              <button class="chip add" on:click={addTypedPath}>+ {$t("insp.add")}</button>
            </div>
            <button class="chip add insp-codetoggle" class:active={showCode} on:click={() => (showCode = !showCode)}>&lt;/&gt; {$t("insp.customCode")}</button>
            {#if showCode}
              <div class="insp-codehint dim">{$t("insp.codeHint")}</div>
              <textarea class="insp-json insp-code" bind:value={customCode} spellcheck="false" placeholder={CODE_PLACEHOLDER}></textarea>
            {/if}
          </div>
        </div>

        <button class="insp-advtoggle" on:click={() => (showAdv = !showAdv)}>{showAdv ? "▾" : "▸"} {$t("insp.advanced")}</button>
        {#if showAdv}
          <div class="insp-adv">
            <div class="insp-chips">
              {#each STRATEGIES as [label, tpl]}<button class="chip add" on:click={() => addStrategy(tpl)}>+ {label}</button>{/each}
            </div>
            <textarea class="insp-json" bind:value={cfgText} spellcheck="false"></textarea>
            {#if cfgErr}<div class="insp-err">{cfgErr}</div>{/if}
            <div class="insp-types dim">{#each topTypes(report) as [name, cnt]}<span>{name} {cnt}</span>{/each}</div>
            <button class="btn-ghost" on:click={inspect}>{$t("insp.rescan")}</button>
          </div>
        {/if}

        <div class="insp-keys">
          <button class="btn-ghost" on:click={findKeys} disabled={!!keysBusy}>🔑 {keysBusy || $t("insp.findKeys")}</button>
          {#if keysResult}
            {#if keysResult.cryptoHints?.length}
              <div class="keys-hints">{$t("insp.keysCrypto")}: {#each keysResult.cryptoHints as h}<span class="cap-chip">{h}</span>{/each}</div>
            {:else}
              <div class="dim">{$t("insp.keysNoCrypto")}</div>
            {/if}
            {#if keysResult.encrypted}<div class="caveat">{keysResult.note}</div>{/if}
            {#if keysResult.candidates?.length}
              <div class="dim keys-sub">{$t("insp.keysCandidates", { n: keysResult.candidateCount })}</div>
              <div class="keys-list">
                {#each keysResult.candidates as c}<div class="keys-row"><code>{c.value}</code><span class="dim">{c.why}</span></div>{/each}
              </div>
            {/if}
            <div class="dim keys-note">{keysResult.note}</div>
          {/if}
        </div>

        {#if preview}
          <div class="insp-previewbox">
            <div class="insp-total">{$t("insp.found", { n: preview.total })}{preview.system ? " · " + preview.system : ""}</div>
            <div class="insp-list">
              {#each preview.files.slice(0, 14) as f}<div class="insp-item"><span class="insp-nm">{$groupName(f.file)}</span><span class="dim">{f.count}</span></div>{/each}
            </div>
            {#if preview.files[0]?.sample?.length}<div class="insp-samples">{#each preview.files[0].sample.slice(0, 6) as e}<div class="insp-sample dim">{e.source}</div>{/each}</div>{/if}
            {#if !preview.total}<div class="dim insp-none">{$t("insp.none")}</div>{/if}
          </div>
        {/if}
      </div>
    </div>

    <div class="insp-actionbar">
      <button class="primary-btn" on:click={runPreview} disabled={!!previewBusy}>{previewBusy || $t("insp.test")}</button>
      <span class="spacer"></span>
      <button class="ok-btn" on:click={saveCfg}>{$t("insp.save")}</button>
    </div>
  {/if}
</div>

<style>
  .insp-view { display: flex; flex-direction: column; height: 100%; padding: 0 20px 12px; overflow: hidden; }
  .dim { color: var(--text3); }
  .insp-bar { display: flex; align-items: center; gap: 10px; padding: 12px 0 6px; }
  .insp-title { font-size: 15px; }
  .icon-btn.active { border-color: var(--accent); color: var(--accent); }
  .insp-hint { color: var(--dim); font-size: 12.5px; margin-bottom: 8px; }
  .insp-help { background: color-mix(in srgb, var(--accent) 9%, var(--panel2)); border: 1px solid var(--border); border-radius: 8px; padding: 10px 14px; color: var(--text); font-size: 12.5px; line-height: 1.5; margin-bottom: 10px; }
  .insp-help-title { font-weight: 700; margin-bottom: 4px; }
  .insp-help p { margin: 0 0 6px; color: var(--dim); }
  .insp-help ol { margin: 0 0 6px; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
  .insp-help-ex { border-top: 1px solid var(--border); padding-top: 6px; color: var(--dim); }
  .insp-help-ex b { color: var(--accent); }

  .insp-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; overflow: auto; flex: 1; align-content: start; padding-right: 4px; }
  @media (max-width: 900px) { .insp-cols { grid-template-columns: 1fr; } }
  .insp-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .insp-card { display: flex; gap: 12px; }
  .insp-num { font-weight: 800; color: var(--accent); font-size: 18px; line-height: 1.3; flex-shrink: 0; width: 22px; }
  .insp-cbody { flex: 1; min-width: 0; }
  .insp-sec-title { font-size: 14px; font-weight: 700; color: var(--text); margin: 0 0 2px; }
  .insp-sub2 { font-size: 12px; margin-bottom: 6px; }
  .insp-grp { font-size: 11px; font-weight: 600; color: var(--dim); text-transform: uppercase; letter-spacing: .03em; margin: 10px 0 3px; }
  .insp-got { font-size: 14px; font-weight: 600; color: var(--text); }

  .insp-list { display: flex; flex-direction: column; gap: 1px; max-height: 260px; overflow: auto; font-size: 12px; color: var(--text); }
  .insp-item { display: flex; gap: 8px; align-items: center; padding: 3px 4px; border-radius: 4px; }
  .insp-item:hover { background: var(--panel2); }
  .insp-nm { font-family: ui-monospace, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 210px; flex-shrink: 0; }
  .insp-nm-wide { max-width: 360px; }
  .insp-sub { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; flex: 1; min-width: 0; }

  .chip.add, .chip.mini { flex-direction: row; align-items: center; min-width: 0; border-radius: 999px; background: var(--panel2); color: var(--text); border: 1px solid var(--border); cursor: pointer; font-size: 12px; padding: 3px 10px; white-space: nowrap; }
  .chip.add:hover, .chip.mini:hover { border-color: var(--accent); color: var(--accent); }
  .chip.mini { font-size: 10px; padding: 1px 8px; margin-left: auto; flex-shrink: 0; }
  .chip.add.active { border-color: var(--accent); color: var(--accent); }

  .insp-addrow { display: flex; gap: 6px; margin-bottom: 8px; }
  .insp-input { flex: 1; height: 32px; padding: 0 9px; font-size: 12px; background: var(--panel2); color: var(--text); border: 1px solid var(--border); border-radius: 7px; font-family: ui-monospace, monospace; }
  .insp-input:focus { outline: none; border-color: var(--accent); }
  .insp-codetoggle { align-self: flex-start; }
  .insp-codehint { font-size: 11.5px; margin: 6px 0 4px; }

  .insp-json { width: 100%; min-height: 160px; font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; box-sizing: border-box; background: var(--panel2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
  .insp-json:focus { outline: none; border-color: var(--accent); }
  .insp-code { min-height: 220px; }
  .insp-err { color: var(--bad); font-size: 12px; margin-top: 4px; }

  .insp-advtoggle { align-self: flex-start; background: none; border: none; color: var(--dim); cursor: pointer; font-size: 12px; padding: 2px 0; }
  .insp-advtoggle:hover { color: var(--text); }
  .insp-adv { display: flex; flex-direction: column; gap: 8px; }
  .insp-chips { display: flex; flex-wrap: wrap; gap: 5px; }
  .insp-types { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; }

  .insp-previewbox { border: 1px solid var(--accent); border-radius: 8px; padding: 10px 12px; background: color-mix(in srgb, var(--accent) 6%, var(--panel2)); }
  .insp-total { font-size: 13px; font-weight: 700; color: var(--text); margin-bottom: 4px; }
  .insp-samples { margin-top: 4px; }
  .insp-sample { font-size: 11px; padding-left: 8px; border-left: 2px solid var(--border); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .insp-busy { padding: 40px; text-align: center; }
  .insp-none { padding: 6px 4px; }

  .insp-actionbar { display: flex; align-items: center; gap: 10px; padding: 12px 0 0; border-top: 1px solid var(--border); margin-top: 10px; }
  .spacer { flex: 1; }
</style>
