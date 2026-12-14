<script>
  // First run (roadmap F2): opened by App.svelte once for a new user — `lf.welcomed` unset and no game in progress yet (a
  // user with projects is never stopped by it) — and from Settings → About ("Show the introduction again"). The interface
  // language first (preset from the system's languages for a new user), the user's name (signs comments and team work —
  // `lf.userName`), the four steps of "How it works" (the library home's own strings), where machine translation and Python
  // come from. Start = `lf.welcomed`, never shown by itself again.
  import { onMount, tick } from "svelte";
  import { t, lang } from "./lib/i18n.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { welcomeOpen } from "./stores.js";

  export let firstRun = false;                      // opened by App for a new user (not from Settings)
  let name = getPref("lf.userName", ""), startBtn;
  onMount(async () => {
    if (firstRun && $lang !== "uk" && (navigator.languages || [navigator.language]).some((l) => /^uk\b/i.test(String(l)))) lang.set("uk");
    await tick(); startBtn?.focus();
  });
  function start() {
    if (name.trim() !== getPref("lf.userName", "")) setPref("lf.userName", name.trim());
    setPref("lf.welcomed", "1");
    welcomeOpen.set(false);
  }
  // Escape = Start: the introduction asks nothing that has to be answered
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); start(); } };
</script>

<svelte:window on:keydown={onKey} />

<div class="modal-back" role="presentation">
  <div class="modal wel" role="dialog" aria-modal="true" aria-labelledby="wel-h">
    <div class="top">
      <span class="logo" aria-hidden="true">L</span>
      <div>
        <h2 id="wel-h">{$t("welcome.title")}</h2>
        <p class="lead">{$t("welcome.lead")}</p>
      </div>
    </div>
    <div class="body">
      <div class="row">
        <span class="lbl">{$t("welcome.lang")}</span>
        <div class="seg" role="group" aria-label={$t("welcome.lang")}>
          <button aria-pressed={$lang === "uk"} on:click={() => lang.set("uk")}>Українська</button>
          <button aria-pressed={$lang === "en"} on:click={() => lang.set("en")}>English</button>
        </div>
      </div>
      <label class="row">
        <span class="lbl">{$t("welcome.name")}</span>
        <input class="field" bind:value={name} maxlength="60" placeholder={$t("welcome.namePh")} />
      </label>
      <p class="hint">{$t("welcome.nameHint")}</p>
      <ol class="steps">
        {#each [1, 2, 3, 4] as i}
          <li><span class="num mono">{i}</span><span><b>{$t(`home.step${i}t`)}</b> {$t(`home.step${i}`)}</span></li>
        {/each}
      </ol>
      <ul class="notes">
        <li>{$t("welcome.engines", { where: `${$t("nav.settings")} → ${$t("set.translation")}` })}</li>
        <li>{$t("welcome.python")}</li>
        <li>{$t("welcome.undo")}</li>
      </ul>
    </div>
    <div class="modal-actions">
      <button class="primary-btn" bind:this={startBtn} on:click={start}>{$t("welcome.start")}</button>
    </div>
  </div>
</div>

<style>
  .wel { width: min(720px, calc(94vw / var(--z))); border-top: 3px solid var(--brand); }
  .top { display: flex; gap: 14px; align-items: flex-start; padding: 20px 22px 4px; }
  .logo { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 10px; background: var(--brand); color: var(--on-brand);
    display: grid; place-items: center; font: 700 19px var(--font-display); }
  h2 { margin: 0; font: 600 20px var(--font-display); }
  .lead { margin: 6px 0 0; color: var(--text2); line-height: 1.5; font-size: 14px; }
  .body { padding: 12px 22px 4px; display: flex; flex-direction: column; gap: 10px; max-height: calc(64vh / var(--z)); overflow: auto; }
  .row { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; }
  .lbl { min-width: 150px; color: var(--text2); font-size: 13px; }
  .row .field { flex: 1 1 220px; min-width: 0; }
  .hint { margin: -4px 0 4px; color: var(--text3); font-size: 12px; }
  .seg { display: flex; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; }
  .seg button { height: 30px; padding: 0 14px; border: 0; border-radius: 7px; background: transparent; color: var(--text2); font: 13px var(--font-ui); cursor: pointer; }
  .seg button[aria-pressed="true"] { background: var(--hover); color: var(--text); font-weight: 600; }
  /* two by two: four columns squeezed each step into a 150 px strip of one-word lines */
  .steps { margin: 6px 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
  .steps li { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border-radius: 10px; background: var(--card); border: 1px solid var(--border-soft);
    font-size: 13px; line-height: 1.45; color: var(--text2); }
  .steps b { color: var(--text); font-weight: 600; }
  .num { flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: var(--brand-bg, var(--hover)); color: var(--brand-ink); font-size: 12px; }
  .notes { margin: 4px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; color: var(--text2); font-size: 13px; line-height: 1.45; }
</style>
