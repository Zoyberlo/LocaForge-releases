<script>
  // Settings (redesign B5, boards "7 · Налаштування — переклад" and "8 · Налаштування — плагіни"): ONE place for what
  // used to be scattered (language in the header, theme on the plugins page, engine and Ollama inside the editor).
  // Sections: General (interface language, theme, interface scale) · Translation & AI (default engine and the cloud keys,
  // the AI helper for the glossary and the review, gender fix, technical lines, local models, video tools) · Plugins
  // (consent + enable / disable, create, folder) · About (versions, port, folders).
  import { onMount } from "svelte";
  import { t, lang, fmtNum } from "./lib/i18n.js";
  import { settingsTab, gameCount, games, analysisBump, welcomeOpen } from "./stores.js";
  import { getJson, postJson, postQuiet } from "./lib/api.js";
  import { notifyError, toast, confirmDialog } from "./lib/notify.js";
  import { theme, setTheme, themeNames } from "./lib/theme.js";
  import { SCALES, uiScale, zoom } from "./lib/scale.js";
  import { reloadContributions } from "./lib/contrib.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import OllamaManager from "./OllamaManager.svelte";
  import PythonSetup from "./PythonSetup.svelte";
  import Cpp2ilSetup from "./Cpp2ilSetup.svelte";
  import UpdateCard from "./UpdateCard.svelte";
  import { pluginInstalled, installPluginFile, savePluginFile } from "./lib/plugins.js";
  import { openReport } from "./lib/report.js";
  import MediaTools from "./MediaTools.svelte";

  const SECTIONS = ["general", "translation", "video", "plugins", "about"];
  $: tab = SECTIONS.includes($settingsTab) ? $settingsTab : "general";

  // ── translation defaults (read by the editor when it opens) ──
  let trEngine = getPref("lf.trEngine", "google");
  let genderFix = getPref("lf.genderFix", "1") !== "0";
  let skipTech = getPref("lf.skipTech", "1") !== "0";
  let repeats = getPref("lf.repeats", "1") !== "0";      // a save fills the game's untranslated lines with the same text (B5)
  let userName = getPref("lf.userName", "");             // signs the editor's comments (B6) — and a teammate's work (B9)
  $: setPref("lf.userName", userName.trim().slice(0, 60));
  $: setPref("lf.trEngine", trEngine);
  $: setPref("lf.genderFix", genderFix ? "1" : "0");
  $: setPref("lf.skipTech", skipTech ? "1" : "0");
  $: setPref("lf.repeats", repeats ? "1" : "0");
  let models = [];
  async function loadModels() { try { models = (await getJson("/api/ollama-models")).models || []; } catch { models = []; } }
  // the AI engines with the user's key: "gemini:<model>" · "claude:<model>" · "openai:<model>" (roadmap B8)
  const LLM = ["gemini", "claude", "openai"];
  const ENGINE_NAME = { gemini: "Gemini", claude: "Claude", openai: "GPT" };
  $: engineKind = trEngine.startsWith("ollama:") ? "ollama" : LLM.find((k) => trEngine.startsWith(k + ":")) || (trEngine === "deepl" ? "deepl" : "google");
  function pickEngine(kind) {
    if (kind === "google") trEngine = "google";
    else if (LLM.includes(kind)) trEngine = kind + ":" + cloudModel[kind];
    else if (kind === "deepl") trEngine = "deepl";
    else if (models.length) trEngine = "ollama:" + (models.includes(trEngine.slice(7)) ? trEngine.slice(7) : models[0]);
  }
  // ── cloud engines with the user's own key (roadmap B8): which keys are set (never the key itself), the AI engines'
  // models, DeepL's use this month. The key goes to the server once, is checked against its service there (a free
  // request), and stays there ──
  const KEYS = {
    gemini: { need: "set.keyNeedGemini", how: "set.keyHowGemini", url: "https://aistudio.google.com/apikey", note: "set.geminiNote" },
    deepl: { need: "set.keyNeedDeepl", how: "set.keyHowDeepl", url: "https://www.deepl.com/pro-api" },
    claude: { need: "set.keyNeedClaude", how: "set.keyHowClaude", url: "https://platform.claude.com/settings/keys", note: "set.claudeNote" },
    openai: { need: "set.keyNeedOpenai", how: "set.keyHowOpenai", url: "https://platform.openai.com/api-keys", note: "set.openaiNote" },
  };
  let mtKeys = { gemini: { set: false }, deepl: { set: false }, claude: { set: false }, openai: { set: false } };
  let cloudModels = { gemini: [], claude: [], openai: [] }, deeplUse = null, deeplFree = true, engErr = "";
  let cloudModel = { gemini: getPref("lf.geminiModel", "gemini-3.5-flash-lite"), claude: getPref("lf.claudeModel", "claude-opus-5-5"), openai: getPref("lf.openaiModel", "gpt-6.1-sol") };
  let keyEdit = "", keyDraft = "", keyBusy = false, keyErr = "";
  $: if (LLM.includes(engineKind) && trEngine.slice(engineKind.length + 1) !== cloudModel[engineKind]) cloudModel[engineKind] = trEngine.slice(engineKind.length + 1) || cloudModel[engineKind];
  $: setPref("lf.geminiModel", cloudModel.gemini);
  $: setPref("lf.claudeModel", cloudModel.claude);
  $: setPref("lf.openaiModel", cloudModel.openai);
  // ── the AI helper — who finds the glossary's terms and does the AI review: "" = auto (a local model when one is
  // installed, else the translation engine when it's an AI one, else the first AI engine with a key) · "ollama" · an AI engine
  let aiEngine = getPref("lf.aiEngine", "");
  $: setPref("lf.aiEngine", aiEngine);
  async function loadKeys() {
    try { mtKeys = await getJson("/api/mt-keys"); } catch { /* the server is away */ }
    engErr = "";
    try {
      for (const k of LLM) if (mtKeys[k]?.set) { const g = await getJson("/api/mt-engine?name=" + k); cloudModels[k] = g.models || []; if (g.error) engErr = g.error; }
      if (mtKeys.deepl?.set) { const d = await getJson("/api/mt-engine?name=deepl"); deeplUse = d.usage || null; deeplFree = d.free !== false; if (d.error) engErr = d.error; }
    } catch { /* offline: the keys stay as they are */ }
  }
  async function saveKey(name) {
    keyBusy = true; keyErr = "";
    try {
      const r = await postJson("/api/mt-keys", { name, key: keyDraft });
      mtKeys = r.keys; keyEdit = ""; keyDraft = "";
      if (LLM.includes(name)) {
        cloudModels[name] = r.models || [];
        if (!cloudModels[name].some((m) => m.id === cloudModel[name])) cloudModel[name] = r.defaultModel || cloudModels[name][0]?.id || cloudModel[name];
        trEngine = name + ":" + cloudModel[name];
      } else { deeplUse = r.usage || null; deeplFree = r.free !== false; trEngine = "deepl"; }
      toast($t("set.keySaved"), "success");
    } catch (e) { keyErr = e.message; }
    finally { keyBusy = false; }
  }
  async function removeKey(name) {
    if (!(await confirmDialog($t("set.keyRemoveConfirm")))) return;
    try { mtKeys = (await postJson("/api/mt-keys", { name, key: "" })).keys; } catch (e) { return notifyError(e.message); }
    if (engineKind === name) trEngine = "google";
    if (aiEngine === name) aiEngine = "";
  }
  function openExternal(u) { postQuiet("/api/open-external", { url: u }); }
  $: if (trEngine.startsWith("ollama:") && models.length && !models.includes(trEngine.slice(7))) trEngine = "google";

  // ── plugins ──
  let plugins = [], pluginsLoaded = false, busy = "", newOpen = false, newId = "", newName = "", creating = false;
  let newKind = "game", fileInput, reloading = false, logOpen = {}, logs = {};      // roadmap D2: a game plugin, .lfplugin, dev mode
  async function loadPlugins() {
    try { plugins = (await getJson("/api/plugins")).plugins || []; } catch (e) { notifyError(e.message); }
    finally { pluginsLoaded = true; }
  }
  async function create() {
    if (!newId.trim()) return;
    creating = true;
    try {
      const r = await postJson("/api/plugins/scaffold", { id: newId.trim(), name: newName.trim() || newId.trim(), kind: newKind });
      plugins = r.plugins || plugins; newOpen = false; newId = ""; newName = "";
      toast($t("plugins.created", { id: r.id }), "success");
    } catch (e) { notifyError($t("plugins.createFailed", { e: e.message })); }   // DEF-201
    finally { creating = false; }
  }
  async function enable(p, hash) {     // hash: the files a .lfplugin just installed — the approval covers exactly those
    // Trusted-local model: enabling grants full privileges — the consent dialog discloses the capabilities.
    const caps = p.capabilities.map((c) => (capRisky(c, $t) ? "⚠ " : "") + capLabel(c, $t)).join(", ") || $t("plugcap.ui-only");   // risky ones marked, as on the card
    // a game description (roadmap D1) runs no code: the dialog says what LocaForge itself will do with the game
    const noCode = p.capabilities.length && p.capabilities.every((c) => c === "game-files");
    if (!(await confirmDialog($t(noCode ? "plugins.consentMsgGame" : "plugins.consentMsg", { name: p.name, caps }), $t("plugins.consentTitle")))) return;
    busy = p.id;
    try { const r = await postJson("/api/plugins/consent", { id: p.id, hash }); plugins = r.plugins || plugins; await reloadContributions(); toast($t("plugins.enabled", { name: p.name }), "success"); }
    catch (e) { notifyError(e.code === "PLUGIN_CHANGED" ? $t("plugins.changedSince", { name: p.name }) : e.message); loadPlugins(); }
    finally { busy = ""; }
  }
  async function disable(p) {
    busy = p.id;
    try { const r = await postJson("/api/plugins/disable", { id: p.id }); plugins = r.plugins || plugins; await reloadContributions(); toast($t("plugins.disabled", { name: p.name }), "success"); }
    catch (e) { notifyError($t("plugins.disableFailed", { name: p.name, e: e.message })); }
    finally { busy = ""; }
  }
  const RISKY = new Set(["server-js", "filesystem", "python-exec", "network", "http-endpoint"]);
  // a capability LocaForge has no words for (a manifest may declare any name — src/plugins/manifest.mjs keeps it, it is
  // the author's disclosure): "Unknown permission: <name>", marked risky — never the raw key "plugcap.<name>" (inventory 6a #11)
  const capKnown = (c, tr) => tr("plugcap." + c) !== "plugcap." + c;   // `tr` = $t, passed so a language switch re-renders
  const capLabel = (c, tr) => (capKnown(c, tr) ? tr("plugcap." + c) : tr("plugcap.unknown", { name: c }));
  const capRisky = (c, tr) => RISKY.has(c) || !capKnown(c, tr);
  // ── a plugin in one file (roadmap D2): installed here or dropped onto the window (App.svelte) → asked to approve, like any
  // plugin; saved for passing on; Reload picks up an edited plugin without a restart; the plugin's last log lines ──
  // handled once: the store goes back to null — it outlives this page, so reopening Settings must not ask again
  $: if ($pluginInstalled) { const { id, hash } = $pluginInstalled; pluginInstalled.set(null); approveInstalled(id, hash); }
  async function approveInstalled(id, hash) {
    await loadPlugins();
    const p = plugins.find((x) => x.id === id);
    if (p?.ok && !(p.enabled && p.consented)) enable(p, hash);
  }
  async function pickPluginFile(e) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    try {
      const r = await installPluginFile(file);
      toast($t(r.replaced ? "plugins.updated" : "plugins.installed", { name: r.name, version: r.version }), "success", 6000);
    } catch (err) { notifyError($t("plugins.installFailed", { e: err.message })); }
  }
  async function savePlugin(p) {
    try { toast($t("plugins.saved", { file: await savePluginFile(p.id) }), "success"); } catch (e) { notifyError($t("plugins.saveFailed", { name: p.name, e: e.message })); }
  }
  async function reloadPlugins() {
    reloading = true;
    try { const r = await postJson("/api/plugins/reload", {}); plugins = r.plugins || plugins; await reloadContributions(); toast($t("plugins.reloaded"), "success"); }
    catch (e) { notifyError($t("plugins.reloadFailed", { e: e.message })); }
    finally { reloading = false; }
  }
  async function toggleLog(p) {
    logOpen = { ...logOpen, [p.id]: !logOpen[p.id] };
    if (!logOpen[p.id]) return;
    let lines = [];
    try { lines = (await getJson(`/api/plugins/log?id=${encodeURIComponent(p.id)}`)).lines || []; } catch { /* none */ }
    logs = { ...logs, [p.id]: lines };
  }

  // ── about ──
  let about = null;
  async function loadAbout() { try { about = await getJson("/api/about"); } catch { about = null; } }
  const openDir = (dir) => dir && postQuiet("/api/open-folder", { dir });
  // the build stamp is the newest code file's time in ms (serve.mjs codeVersion) — a date here, the number in the tooltip
  $: buildShown = !about?.build ? "" : /^\d{12,}$/.test(about.build)
    ? $t("about.build", { d: new Date(Number(about.build)).toLocaleString($t("num.locale"), { dateStyle: "medium", timeStyle: "short" }) }) : about.build;
  $: portNote = !about ? "" : about.portFromEnv ? $t("about.portEnv")
    : about.portSkipped.some((s) => s.port === about.defaultPort && s.code === "EACCES") ? $t("about.portReserved", { port: about.defaultPort })
    : about.portSkipped.some((s) => s.port === about.defaultPort) ? $t("about.portBusy", { port: about.defaultPort })
    : about.port && about.port !== about.defaultPort ? $t("about.portLast") : "";
  $: steamGames = $gameCount ?? $games.length;
  function diagnostics() {
    const a = about || {};
    return [`LocaForge ${a.version || "?"} (build ${a.build || "?"})`, `${a.platform}/${a.arch} · Node ${a.node}`,
      `server 127.0.0.1:${a.port}${portNote ? " — " + portNote : ""}`,
      `Python ${a.python ? `${a.python.version} · UnityPy ${a.python.unitypy || "—"} · ${a.python.exe}` : "not found"}`,
      `Steam games: ${steamGames ?? "?"}`, `plugins: ${plugins.filter((p) => p.enabled && p.consented).map((p) => `${p.id}@${p.version}`).join(", ") || "none"}`,
      `UI: ${$lang} · theme ${$theme} · scale ${$uiScale} (${Math.round($zoom * 100)}%, ${window.innerWidth} px) · engine ${trEngine}`].join("\n");
  }
  async function copyDiag() {
    try { await navigator.clipboard.writeText(diagnostics()); toast($t("about.copied"), "success"); }
    catch { notifyError(diagnostics()); }                     // no clipboard (insecure context) → show it to copy by hand
  }
  let reanalyzing = false;
  async function reanalyze() {
    reanalyzing = true;
    try { await postJson("/api/refresh-all", {}); analysisBump.update((n) => n + 1); toast($t("about.reanalyzed"), "success"); }
    catch (e) { notifyError(e.message); }
    finally { reanalyzing = false; }
  }

  onMount(() => { loadModels(); loadKeys(); loadPlugins(); loadAbout(); });
  const themeLabel = (tr, name) => (["dark", "light", "system"].includes(name) ? tr("theme." + name) : name);
</script>

<div class="settings">
  <nav class="snav" aria-label={$t("set.sections")}>
    <h1 class="display">{$t("nav.settings")}</h1>
    {#each SECTIONS as s}
      <button aria-current={tab === s ? "page" : undefined} on:click={() => settingsTab.set(s)}>{$t("set." + s)}</button>
    {/each}
  </nav>

  <main class="smain">
    <div class="col">
      {#if tab === "general"}
        <section aria-labelledby="s-gen">
          <h2 id="s-gen">{$t("set.general")}</h2>
          <div class="pair">
            <fieldset>
              <legend>{$t("set.uiLang")}</legend>
              <div class="seg">
                {#each [["uk", "Українська"], ["en", "English"]] as [code, name]}
                  <label class:on={$lang === code}><input class="sr" type="radio" name="uilang" checked={$lang === code} on:change={() => lang.set(code)} />{name}</label>
                {/each}
              </div>
            </fieldset>
            <fieldset>
              <legend>{$t("set.theme")}</legend>
              <div class="seg">
                {#each themeNames() as name}
                  <label class:on={$theme === name}><input class="sr" type="radio" name="theme" checked={$theme === name} on:change={() => setTheme(name)} />{themeLabel($t, name)}</label>
                {/each}
              </div>
            </fieldset>
          </div>
          <fieldset>
            <legend>{$t("set.scale")}</legend>
            <div class="seg">
              {#each SCALES as s}
                <label class:on={String($uiScale) === String(s)}><input class="sr" type="radio" name="uiscale" checked={String($uiScale) === String(s)} on:change={() => uiScale.set(s)} />{s === "auto" ? $t("set.scaleAuto") : `${Math.round(s * 100)}%`}</label>
              {/each}
            </div>
            <p class="sub">{$t("set.scaleHint", { z: Math.round($zoom * 100) })}</p>
          </fieldset>
          <fieldset>
            <legend><label for="set-name">{$t("set.userName")}</label></legend>
            <input id="set-name" class="field namein" bind:value={userName} maxlength="60" placeholder={$t("set.userNamePh")} />
            <p class="sub">{$t("set.userNameHint")}</p>
          </fieldset>
        </section>

      {:else if tab === "translation"}
        <section aria-labelledby="s-tr">
          <div><h2 id="s-tr">{$t("set.translation")}</h2><p class="sub">{$t("set.trHint")}</p></div>
          <fieldset>
            <legend class="big">{$t("set.engine")}</legend>
            <div class="cards">
              <label class="opt" class:on={engineKind === "google"}>
                <input type="radio" name="engine" checked={engineKind === "google"} on:change={() => pickEngine("google")} />
                <span><b>Google Translate</b><span class="desc">{$t("set.engGoogle")}</span></span>
              </label>
              <label class="opt" class:on={engineKind === "gemini"}>
                <input type="radio" name="engine" checked={engineKind === "gemini"} on:change={() => pickEngine("gemini")} />
                <span><b>Gemini</b><span class="desc">{$t("set.engGemini")}</span>{#if mtKeys.gemini?.set}<span class="keyok">{$t("set.keyIs", { tail: mtKeys.gemini.tail })}</span>{/if}</span>
              </label>
              <label class="opt" class:on={engineKind === "deepl"}>
                <input type="radio" name="engine" checked={engineKind === "deepl"} on:change={() => pickEngine("deepl")} />
                <span><b>DeepL</b><span class="desc">{$t("set.engDeepl")}</span>{#if mtKeys.deepl?.set}<span class="keyok">{$t("set.keyIs", { tail: mtKeys.deepl.tail })}</span>{/if}</span>
              </label>
              <label class="opt" class:on={engineKind === "claude"}>
                <input type="radio" name="engine" checked={engineKind === "claude"} on:change={() => pickEngine("claude")} />
                <span><b>Claude</b><span class="desc">{$t("set.engClaude")}</span>{#if mtKeys.claude?.set}<span class="keyok">{$t("set.keyIs", { tail: mtKeys.claude.tail })}</span>{/if}</span>
              </label>
              <label class="opt" class:on={engineKind === "openai"}>
                <input type="radio" name="engine" checked={engineKind === "openai"} on:change={() => pickEngine("openai")} />
                <span><b>GPT</b><span class="desc">{$t("set.engOpenai")}</span>{#if mtKeys.openai?.set}<span class="keyok">{$t("set.keyIs", { tail: mtKeys.openai.tail })}</span>{/if}</span>
              </label>
              <label class="opt" class:on={engineKind === "ollama"} class:off={!models.length}>
                <input type="radio" name="engine" checked={engineKind === "ollama"} disabled={!models.length} on:change={() => pickEngine("ollama")} />
                <span><b>{$t("set.engLocal")}</b><span class="desc">{models.length ? $t("set.engLocalDesc") : $t("set.engLocalNone")}</span></span>
              </label>
            </div>
            {#if engineKind === "ollama"}
              <label class="msel">{$t("set.engModel")}
                <select bind:value={trEngine}>{#each models as m}<option value={"ollama:" + m}>{m}</option>{/each}</select></label>
            {/if}
            {#if KEYS[engineKind]}
              {@const name = engineKind}
              <div class="keybox">
                {#if !mtKeys[name]?.set || keyEdit === name}
                  <p class="sub">{$t(KEYS[name].need)}
                    <button class="link" on:click={() => openExternal(KEYS[name].url)}>{$t(KEYS[name].how)}</button></p>
                  <div class="keyrow">
                    <input id="mt-key" class="field mono" type="password" autocomplete="off" spellcheck="false" bind:value={keyDraft}
                      placeholder={$t("set.keyPlaceholder")} aria-label={$t("set.keyLabel")} on:keydown={(e) => e.key === "Enter" && keyDraft.trim() && saveKey(name)} />
                    <button class="pbtn btn-sm" on:click={() => saveKey(name)} disabled={keyBusy || !keyDraft.trim()}>{keyBusy ? $t("set.keyChecking") : $t("set.keySave")}</button>
                    {#if keyEdit === name}<button class="gbtn btn-sm" on:click={() => { keyEdit = ""; keyDraft = ""; keyErr = ""; }}>{$t("modal.cancel")}</button>{/if}
                  </div>
                  {#if keyErr}<p class="warnline">{$t("set.keyError", { error: keyErr })}</p>{/if}
                  <p class="note">{$t("set.keyNote")}</p>
                {:else}
                  {#if LLM.includes(name)}
                    <label class="msel">{$t("set.engModel")}
                      <select bind:value={cloudModel[name]} on:change={() => (trEngine = name + ":" + cloudModel[name])}>
                        {#if !cloudModels[name].some((m) => m.id === cloudModel[name])}<option value={cloudModel[name]}>{cloudModel[name]}</option>{/if}
                        {#each cloudModels[name] as m}<option value={m.id}>{name === "claude" ? m.label : m.id}{m.deprecated ? ` — ${$t("set.modelRetiring")}` : ""}</option>{/each}
                      </select></label>
                    <p class="note">{$t(KEYS[name].note)}</p>
                  {:else if deeplUse}
                    <p class="sub">{$t("set.deeplUse", { used: $fmtNum(deeplUse.count), limit: $fmtNum(deeplUse.limit) })}{deeplFree ? "" : ` · ${$t("set.deeplPro")}`}</p>
                  {/if}
                  {#if engErr}<p class="warnline">{engErr}</p>{/if}
                  <div class="keyrow">
                    <button class="gbtn btn-sm" on:click={() => { keyEdit = name; keyDraft = ""; keyErr = ""; }}>{$t("set.keyChange")}</button>
                    <button class="dbtn btn-sm" on:click={() => removeKey(name)}>{$t("set.keyRemove")}</button>
                  </div>
                {/if}
              </div>
            {/if}
          </fieldset>
          <fieldset>
            <legend class="big"><label for="set-ai">{$t("set.ai")}</label></legend>
            <p class="sub">{$t("set.aiHint")}</p>
            <label class="msel">
              <select id="set-ai" bind:value={aiEngine}>
                <option value="">{$t("set.aiAuto")}</option>
                <option value="ollama" disabled={!models.length}>{$t("set.engLocal")}</option>
                {#each LLM as k}<option value={k} disabled={!mtKeys[k]?.set}>{ENGINE_NAME[k]} · {cloudModel[k]}{mtKeys[k]?.set ? "" : ` — ${$t("set.aiNoKey")}`}</option>{/each}
              </select></label>
          </fieldset>
          <div class="switches">
            <label class="sw">
              <span class="swtxt"><b>{$t("set.genderFix")}</b><span class="desc">{$t("set.genderFixDesc")}</span></span>
              <input type="checkbox" role="switch" bind:checked={genderFix} />
            </label>
            <label class="sw">
              <span class="swtxt"><b>{$t("set.skipTech")}</b><span class="desc">{$t("set.skipTechDesc")}</span></span>
              <input type="checkbox" role="switch" bind:checked={skipTech} />
            </label>
            <label class="sw">
              <span class="swtxt"><b>{$t("set.repeats")}</b><span class="desc">{$t("set.repeatsDesc")}</span></span>
              <input type="checkbox" role="switch" bind:checked={repeats} />
            </label>
          </div>
          <OllamaManager bind:trEngine active={tab === "translation"} onChanged={loadModels} />
        </section>

      {:else if tab === "video"}
        <section aria-labelledby="s-vid">
          <div><h2 id="s-vid">{$t("set.video")}</h2><p class="sub">{$t("set.videoHint")}</p></div>
          <MediaTools active={tab === "video"} />
        </section>

      {:else if tab === "plugins"}
        <section aria-labelledby="s-pl">
          <div class="headrow">
            <div class="grow"><h2 id="s-pl">{$t("set.plugins")}</h2><p class="sub">{$t("plugins.lead")}</p></div>
            <button class="sbtn" on:click={() => fileInput.click()}>{$t("plugins.installFile")}</button>
            <input bind:this={fileInput} type="file" accept=".lfplugin" hidden on:change={pickPluginFile} />
            <button class="sbtn" on:click={() => openDir(about?.dirs?.plugins)} disabled={!about}>{$t("plugins.openDir")}</button>
            <button class="gbtn" on:click={reloadPlugins} disabled={reloading} title={$t("plugins.reloadTip")}>{$t("plugins.reload")}</button>
            <button class="sbtn" aria-expanded={newOpen} on:click={() => (newOpen = !newOpen)}>+ {$t("plugins.new")}</button>
          </div>
          <div class="warnbox" role="note"><b>{$t("plugins.warnTitle")}</b> <span>{$t("plugins.warnText")}</span></div>
          {#if newOpen}
            <div class="newp">
              <div class="seg" role="radiogroup" aria-label={$t("plugins.kind")}>
                <label class:on={newKind === "game"}><input class="sr" type="radio" bind:group={newKind} value="game" />{$t("plugins.kindGame")}</label>
                <label class:on={newKind === ""}><input class="sr" type="radio" bind:group={newKind} value="" />{$t("plugins.kindOther")}</label>
              </div>
              <label><span class="sr">{$t("plugins.idPlaceholder")}</span><input bind:value={newId} placeholder={$t("plugins.idPlaceholder")} /></label>
              <label><span class="sr">{$t("plugins.namePlaceholder")}</span><input bind:value={newName} placeholder={$t("plugins.namePlaceholder")} /></label>
              <button class="pbtn" disabled={creating || !newId.trim()} on:click={create}>{$t("plugins.create")}</button>
            </div>
          {/if}
          {#if !pluginsLoaded}
            <p class="sub">…</p>
          {:else if !plugins.length}
            <p class="sub">{$t("plugins.none")} {$t("plugins.installHint")}</p>
          {:else}
            {#each plugins as p (p.id)}
              <article class="plugin" class:on={p.enabled && p.consented}>
                <div class="phead">
                  <h3>{p.name}</h3>
                  <span class="dim small">v{p.version}{p.author ? " · " + p.author : ""}</span>
                  <span class="grow"></span>
                  {#if !p.ok}
                    <span class="badge danger">{$t("plugins.invalid")}</span>
                  {:else if p.enabled && p.consented}
                    <span class="pstate on"><span class="dot" aria-hidden="true"></span>{$t("plugins.isOn")}</span>
                    <button class="sbtn btn-sm" disabled={busy === p.id} on:click={() => disable(p)}>{$t("plugins.disable")}</button>
                  {:else}
                    <span class="pstate">{$t("plugins.isOff")}</span>
                    <button class="sbtn btn-sm" disabled={busy === p.id} on:click={() => enable(p)}>{$t("plugins.enable")}…</button>
                  {/if}
                </div>
                <p class="pdesc">{p.description || $t("plugins.noDesc")}</p>
                {#if p.ok}
                  <div class="caps">{#each p.capabilities as c}<span class="cap" class:risky={capRisky(c, $t)}>{capLabel(c, $t)}</span>{/each}</div>
                {:else}
                  <p class="perr">{p.errors.join("; ")}</p>
                {/if}
                <div class="pacts">
                  <button class="linkbtn" on:click={() => savePlugin(p)}>{$t("plugins.save")}</button>
                  <button class="linkbtn" aria-expanded={!!logOpen[p.id]} on:click={() => toggleLog(p)}>{$t("plugins.log")}</button>
                </div>
                {#if logOpen[p.id]}
                  <pre class="plog">{(logs[p.id] || []).join("\n") || $t("plugins.logEmpty")}</pre>
                {/if}
              </article>
            {/each}
          {/if}
        </section>

      {:else}
        <section aria-labelledby="s-ab">
          <h2 id="s-ab">{$t("set.about")}</h2>
          <div class="card">
            <div class="vrow"><span class="display ver">LocaForge {about?.version || ""}</span>{#if about}<span class="dim small" title={about.build}>{buildShown}</span>{/if}</div>
            {#if about?.license}
              <p class="sub">{$t("about.license", { l: about.license === "GPL-3.0-or-later" ? $t("about.lic.gpl3") : about.license })}
                <button class="linkbtn" on:click={() => openExternal(about.source)}>{$t("about.source")}</button></p>
            {/if}
            {#if about}
              <dl>
                <dt>{$t("upd.title")}</dt><dd><UpdateCard /></dd>
                <dt>{$t("about.server")}</dt>
                <dd><span class="mono">127.0.0.1:{about.port || location.port}</span>{#if portNote}<span class="dim small">{portNote}</span>{/if}</dd>
                <dt>Node.js</dt><dd>{about.node} · {about.platform}/{about.arch}</dd>
                <dt>Python</dt>
                <dd><PythonSetup manage on:change={loadAbout} /></dd>
                <dt>Cpp2IL</dt>
                <dd><Cpp2ilSetup manage /></dd>
                <dt>Steam</dt><dd>{steamGames != null ? $t("about.games", { n: $fmtNum(steamGames) }) : "—"}</dd>
                <dt>{$t("about.folders")}</dt>
                <dd class="dirs">
                  {#each [["projects", about.dirs.projects], ["plugins", about.dirs.plugins], ["logs", about.dirs.logs]] as [k, dir]}
                    <button class="linkbtn" on:click={() => openDir(dir)}>{$t("about.dir." + k)}</button>
                  {/each}
                </dd>
              </dl>
            {:else}
              <p class="sub">…</p>
            {/if}
            <div class="row-acts">
              <button class="sbtn btn-sm" on:click={copyDiag} disabled={!about}>{$t("about.copy")}</button>
              <button class="sbtn btn-sm" on:click={() => openDir(about?.dirs?.logs)} disabled={!about}>{$t("about.logs")}</button>
              <button class="gbtn btn-sm" on:click={reanalyze} disabled={reanalyzing}>{$t("about.reanalyze")}</button>
            </div>
            <div class="row-acts">
              <button class="sbtn btn-sm" on:click={() => openReport("")}>{$t("report.button")}</button>
              <button class="gbtn btn-sm" on:click={() => welcomeOpen.set(true)}>{$t("about.welcome")}</button>
            </div>
          </div>
        </section>
      {/if}
    </div>
  </main>
</div>

<style>
  .settings { flex: 1; min-height: 0; display: flex; flex-wrap: wrap; overflow: auto; background: var(--bg); }
  .snav { flex: 1 1 220px; max-width: 100%; padding: 24px 12px; background: var(--panel); border-right: 1px solid var(--border-soft);
    display: flex; flex-direction: column; gap: 2px; }
  .snav h1 { margin: 0 10px 14px; font-size: 20px; font-weight: 600; }
  .snav button { height: 38px; padding: 0 12px; display: flex; align-items: center; border-radius: var(--r-sm); border: 0; background: transparent;
    color: var(--text2); font: 14px var(--font-ui); text-align: left; cursor: pointer; filter: none; }
  .snav button:hover { background: var(--hover); color: var(--text); filter: none; }
  .snav button[aria-current="page"] { background: var(--hover); color: var(--text); font-weight: 500; }
  .smain { flex: 999 1 560px; min-width: 0; min-height: 0; overflow: auto; padding: 28px 36px 48px; }
  .col { max-width: 820px; display: flex; flex-direction: column; gap: 36px; }
  section { display: flex; flex-direction: column; gap: 16px; }
  h2 { margin: 0; font-size: 18px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); }
  h3 { margin: 0; font-size: 15px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); }
  .sub { margin: 4px 0 0; color: var(--text2); font-size: 13.5px; }
  .namein { width: min(360px, 100%); }
  .pair { display: flex; flex-wrap: wrap; gap: 16px 32px; }
  fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  legend { padding: 0; margin-bottom: 8px; font-size: 13px; color: var(--text2); }
  legend.big { font-size: 14px; font-weight: 600; color: var(--text); margin-bottom: 10px; }
  .seg { display: flex; flex-wrap: wrap; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; width: fit-content; }
  .seg label { height: 34px; padding: 0 14px; display: flex; align-items: center; border-radius: 7px; color: var(--text2); cursor: pointer; }
  .seg label.on { background: var(--hover); color: var(--text); }
  .seg label:focus-within { outline: 2px solid var(--info); outline-offset: 1px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: 10px; }
  .opt { display: flex; gap: 12px; align-items: flex-start; padding: 14px 16px; border-radius: var(--r-lg); cursor: pointer;
    border: 1px solid var(--border); background: var(--panel); }
  .opt.on { border-color: var(--brand-line); background: var(--brand-bg); }
  .opt.off { opacity: .7; cursor: default; }
  .opt input { width: 16px; height: 16px; margin: 3px 0 0; accent-color: var(--brand); }
  .opt > span { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .desc { font-size: 13px; color: var(--text2); font-weight: 400; }
  .msel { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 13px; color: var(--text2); margin-top: 4px; }
  /* a cloud engine's key (Gemini, DeepL) */
  .keybox { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--r-md); max-width: 720px; }
  .keyrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .keyrow input { flex: 1 1 260px; min-width: 0; height: 34px; }
  .keyok { font-size: 12px; color: var(--ok); }
  .keybox .note { margin: 0; font-size: 12.5px; color: var(--text3); }
  .keybox .warnline { margin: 0; font-size: 13px; color: var(--warn); }
  .link { background: none; border: 0; padding: 0; color: var(--brand-ink, var(--accent)); text-decoration: underline; cursor: pointer; font: inherit; }
  .msel select { height: 34px; max-width: 100%; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-family: var(--font-mono); }
  #set-ai { font-family: var(--font-ui); }   /* "Auto" / "Local model" are words, not model ids */
  .switches { display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: var(--r-lg); overflow: hidden; }
  .sw { display: flex; gap: 14px; align-items: flex-start; padding: 14px 16px; cursor: pointer; }
  .sw + .sw { border-top: 1px solid var(--border-soft); }
  .swtxt { flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .swtxt b { font-weight: 500; }
  .sw input { margin-top: 2px; }                         /* the switch itself: styles.css input[role=switch] */
  .headrow { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px 16px; }
  .grow { flex: 1 1 320px; }
  .warnbox { padding: 12px 14px; border-radius: var(--r-lg); border: 1px solid var(--warn-line); background: var(--warn-bg); font-size: 13.5px; }
  .warnbox b { font-weight: 600; }
  .warnbox span { color: var(--text2); }
  .newp { display: flex; flex-wrap: wrap; gap: 8px; }
  .newp input:not([type=radio]) { height: 36px; padding: 0 12px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); }
  .plugin { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
  .plugin.on { border-color: var(--ok-line); }
  .phead { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .phead .grow { flex: 1; }
  .pstate { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text3); }
  .pstate.on { color: var(--ok); }
  .pstate .dot { width: 8px; height: 8px; border-radius: 999px; background: currentColor; }
  .pdesc { margin: 0; font-size: 13px; color: var(--text2); }
  .perr { margin: 0; font-size: 13px; color: var(--danger); }
  .caps { display: flex; flex-wrap: wrap; gap: 6px; }
  .cap { font-size: 12px; color: var(--text2); border: 1px solid var(--border); border-radius: 999px; padding: 2px 9px; }
  .cap.risky { color: var(--warn); border-color: var(--warn-line); }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
  .vrow { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 14px; }
  .ver { font-size: 17px; font-weight: 600; }
  dl { margin: 0; display: grid; grid-template-columns: minmax(130px, auto) minmax(0, 1fr); gap: 10px 18px; font-size: 13.5px; }
  dt { color: var(--text3); }
  dd { margin: 0; display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  dd.dirs { flex-direction: row; flex-wrap: wrap; gap: 4px 14px; }
  .linkbtn { background: none; border: 0; padding: 0; color: var(--brand-ink); font: 13.5px var(--font-ui); cursor: pointer; filter: none; }
  .linkbtn:hover { text-decoration: underline; filter: none; }
  .row-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .pacts { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 6px; }
  .plog { margin: 6px 0 0; padding: 10px 12px; max-height: 220px; overflow: auto; border-radius: 8px; background: var(--field);
    border: 1px solid var(--border-soft); font: 12px/1.5 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text2); }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; }
  @media (max-width: 640px) { .smain { padding: 20px 16px 40px; } dl { grid-template-columns: 1fr; } }
</style>
