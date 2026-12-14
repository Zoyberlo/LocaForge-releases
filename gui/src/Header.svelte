<script>
  // Top bar (redesign B1): logo · sections (Games / Video / Settings) · background-job pill · interface language.
  // The logo always goes to the library home; Games returns to the games section, and once there (a game open) to the
  // library home — the way back from a game page.
  import { t, lang, toggleLang } from "./lib/i18n.js";
  import { view, jobs, editorCtx, goHome, updateInfo } from "./stores.js";

  const GAME_VIEWS = new Set(["browse", "editor", "inspector"]);
  $: section = $view === "editor" && $editorCtx?.media ? "video"          // a video's subtitles in the editor
    : GAME_VIEWS.has($view) ? "games" : $view === "video" || $view === "settings" ? $view : "";
  $: running = Object.values($jobs || {});
  $: job = running[0];
  function setLang(code) { if ($lang !== code) toggleLang(); }
  function openGames() { if ($view === "browse") goHome(); else view.set("browse"); }
</script>

<header class="topbar">
  <button class="brand" aria-label={$t("nav.home")} on:click={goHome}>
    <span class="logo" aria-hidden="true">L</span>
    <span class="name">LocaForge</span>
  </button>
  <nav aria-label={$t("nav.sections")}>
    <button class="nav" aria-current={section === "games" ? "page" : undefined} on:click={openGames}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9h12a4 4 0 0 1 4 4v1a3 3 0 0 1-5.4 1.8L15 14H9l-1.6 1.8A3 3 0 0 1 2 14v-1a4 4 0 0 1 4-4z"/><path d="M8 11v3M6.5 12.5h3"/></svg>
      {$t("nav.games")}
    </button>
    <button class="nav" aria-current={section === "video" ? "page" : undefined} on:click={() => view.set("video")}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="15" height="14" rx="2"/><path d="m17.5 10 4-2.5v9l-4-2.5"/><path d="M6 15.5h4M6 12h7"/></svg>
      {$t("nav.video")}
    </button>
    <button class="nav" aria-current={section === "settings" ? "page" : undefined} on:click={() => view.set("settings")}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>
      {$t("nav.settings")}
      {#if $updateInfo?.newer || $updateInfo?.pending}<span class="dot" role="img" aria-label={$t("nav.updateDot")} data-tip={$t("nav.updateDot")}></span>{/if}
    </button>
  </nav>
  <span class="grow"></span>
  {#if job}
    <!-- a background job is visible from every page; leaving the page doesn't stop it -->
    <span class="jobpill" role="status" title={$t("job.background")}>
      <span class="spin" aria-hidden="true"></span>
      <span>{job.label}</span>
      {#if job.total}<span class="mono">{job.done ?? 0} / {job.total}</span>{/if}
      {#if running.length > 1}<span class="more">+{running.length - 1}</span>{/if}
    </span>
  {/if}
  <div class="langseg" role="group" aria-label={$t("nav.uiLang")}>
    <button aria-pressed={$lang === "uk"} on:click={() => setLang("uk")}>УКР</button>
    <button aria-pressed={$lang === "en"} on:click={() => setLang("en")}>ENG</button>
  </div>
</header>

<style>
  .topbar { flex: 0 0 auto; min-height: 52px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px;
    padding: 8px 16px; background: var(--panel); border-bottom: 1px solid var(--border-soft); }
  .brand { display: flex; align-items: center; gap: 10px; background: none; border: 0; padding: 0; color: var(--text); cursor: pointer; filter: none; }
  .brand:hover { filter: none; }
  .logo { width: 26px; height: 26px; border-radius: 7px; background: var(--brand); display: grid; place-items: center;
    font: 700 13px var(--font-display); color: var(--on-brand); }
  .name { font: 600 15px var(--font-display); letter-spacing: .01em; }
  nav { display: flex; gap: 4px; }
  .nav { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px; border-radius: var(--r-sm); border: 0;
    background: transparent; color: var(--text2); font: 500 14px var(--font-ui); cursor: pointer; filter: none; }
  .nav:hover { background: var(--hover); color: var(--text); filter: none; }
  .nav[aria-current="page"] { background: var(--hover); color: var(--text); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--brand); margin-left: -2px; }
  .grow { flex: 1; }
  .jobpill { display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px; border-radius: 999px;
    background: var(--info-bg); border: 1px solid var(--info-line); color: var(--info); font-size: 12.5px; font-weight: 500; }
  .jobpill .mono { font-size: 11.5px; }
  .jobpill .more { color: var(--text3); }
  .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--info-line); border-top-color: var(--info); animation: lf-spin .8s linear infinite; }
  .langseg { display: flex; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 9px; }
  .langseg button { height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; color: var(--text3);
    font: 600 12px var(--font-ui); cursor: pointer; filter: none; }
  .langseg button:hover { color: var(--text); filter: none; }
  .langseg button[aria-pressed="true"] { background: var(--hover); color: var(--text); }
</style>
