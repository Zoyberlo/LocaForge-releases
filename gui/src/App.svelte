<script>
  import { onMount } from "svelte";
  import { view, editorCtx, selected, welcomeOpen, updateInfo, settingsTab } from "./stores.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { isPluginFile, installPluginFile, isPluginPath, installPluginPath } from "./lib/plugins.js";
  import { onFileDrop, dropFiles } from "./lib/drop.js";
  import { t } from "./lib/i18n.js";
  import { getJson } from "./lib/api.js";
  import { pages } from "./lib/contrib.js";
  import Header from "./Header.svelte";
  import Sidebar from "./Sidebar.svelte";
  import GamePage from "./GamePage.svelte";
  import LibraryHome from "./LibraryHome.svelte";
  import Editor from "./Editor.svelte";
  import InspectorPage from "./InspectorPage.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import VideoPage from "./VideoPage.svelte";
  import ToolPage from "./ToolPage.svelte";
  import Notifications from "./Notifications.svelte";
  import Tooltip from "./Tooltip.svelte";
  import PythonDialog from "./PythonDialog.svelte";
  import ReportDialog from "./ReportDialog.svelte";
  import Welcome from "./Welcome.svelte";

  // Built-in views stay hardcoded (Editor needs its remount key); any other `view` id is looked up in the
  // plugin page registry and rendered by the generic ToolPage interpreter, else we fall back to browse.
  $: plug = $pages[$view];

  // The first-run introduction (roadmap F2): a new user only — never introduced, and no game in progress yet.
  let firstRun = false;
  onMount(checkUpdate);
  // Updates (roadmap F3): asked at start unless switched off; the server goes to GitHub at most once a day. A newer
  // version is announced once (lf.updateSeen), then stays as a dot on Settings.
  async function checkUpdate() {
    if (getPref("lf.updateCheck", "1") === "0") return;
    const u = await getJson("/api/update").catch(() => null);
    if (!u) return;
    updateInfo.set(u);
    if (u.newer && getPref("lf.updateSeen", "") !== u.latest) { setPref("lf.updateSeen", u.latest); toast($t("upd.toast", { v: u.latest }), "info", 8000); }
  }
  // A .lfplugin dropped anywhere on the window (roadmap D2): installed, then Settings → Plugins asks to approve it — the
  // drop handlers' fallback (lib/drop.js), so a page that takes drops (the Video page) is asked first. The desktop app
  // hands the page the file's path; a browser, the file. A file nothing took is never opened by the page (the browser
  // would leave the app for it).
  onMount(() => onFileDrop(async ({ paths, files }) => {
    const p = paths.find(isPluginPath), f = files.find(isPluginFile);
    if (!p && !f) return false;
    try {
      const r = p ? await installPluginPath(p) : await installPluginFile(f);
      settingsTab.set("plugins"); view.set("settings");
      toast($t(r.replaced ? "plugins.updated" : "plugins.installed", { name: r.name, version: r.version }), "success", 6000);
    } catch (err) { notifyError($t("plugins.installFailed", { e: err.message })); }   // DEF-201
    return true;
  }, { fallback: true }));
  function onDragOver(e) { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); }
  function onDrop(e) {
    if (e.defaultPrevented) return;                               // a drop zone of a page took it (a screenshot)
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) dropFiles({ files });
  }
  onMount(async () => {
    if (getPref("lf.welcomed", "")) return;
    const list = await getJson("/api/projects").catch(() => null);
    if (Array.isArray(list) && !list.length) { firstRun = true; welcomeOpen.set(true); }
  });
</script>

<svelte:window on:dragover={onDragOver} on:drop={onDrop} />

<Header />
<main>
  {#if $view === "editor"}
    {#key $editorCtx?.appid}
      <Editor />
    {/key}
  {:else if $view === "inspector"}
    <InspectorPage />
  {:else if $view === "video"}
    <VideoPage />
  {:else if $view === "settings"}
    <SettingsPage />
  {:else if plug?.toolPage}
    {#key $view}
      <ToolPage spec={plug.toolPage} />
    {/key}
  {:else}
    <div id="browseView" class="view">
      <Sidebar />
      {#if $selected}<GamePage />{:else}<LibraryHome />{/if}
    </div>
  {/if}
</main>
<Notifications />
<PythonDialog />
<ReportDialog />
{#if $welcomeOpen}<Welcome {firstRun} />{/if}
<Tooltip />
