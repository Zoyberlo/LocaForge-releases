<script>
  // The work page's «Гра» tab (docs/PLAN-GAME-PAGE-2026-12.md step 2; the game page's Install tab before 2026-12-12):
  // installing the translation into the game, ONE flow for Unity / Unreal / Godot / a game a plugin describes — the slot,
  // the game's fonts (`FontsView`), Unity's separate locale, the pseudo-translation, Restore the original, a described
  // game's plugin check, the look in the game (`LookPane`) and what to do after installing. The choices are KEPT for the
  // game (`lib/installrun.js keepChoices` → game.json `install`): the game page's one-click reinstall and the player
  // package use them. Installing goes through `lib/installrun.js`, the jobs are the game's (`lib/gamejobs.js`).
  import { createEventDispatcher, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { t, langName } from "./lib/i18n.js";
  import { getJson, postJson, postQuiet, pollJob } from "./lib/api.js";
  import { setInstalledMark } from "./stores.js";
  import { toast, notifyError, confirmDialog } from "./lib/notify.js";
  import { icon } from "./lib/icons.js";
  import { askPython } from "./lib/python.js";
  import { fetchInstallStatus, slotOptions, unrealSlotLocales, godotSlotOptions, describedSlotOptions, isNewLanguage, fetchGodotSlots } from "./lib/gameActions.js";
  import { busyAll, busyId, begin, finished, ended, results, following, shown, forGame, busyText } from "./lib/gamejobs.js";
  import { kindOf, slotNameOf, slWhy, monoKey, monoBad, qaSummary, checksOk, keepChoices, askSeparateLocale, installGame, removeGame, fetchOwnFonts } from "./lib/installrun.js";
  import LookPane from "./LookPane.svelte";
  import FontsView from "./FontsView.svelte";

  export let analysis = null;            // the game's analysis (the editor's ctx.analysis)
  export let appid = "";
  export let name = "";
  const dispatch = createEventDispatcher();
  const isAbort = (e) => e?.name === "AbortError";
  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));

  $: a = analysis;
  $: engine = a?.engine?.name || "";
  $: kind = kindOf(a);
  $: unreal = kind === "unreal";
  $: godot = kind === "godot";
  $: described = kind === "described" ? a.described : null;
  $: unityGame = engine === "Unity" && !!a?.unity?.dataDir;    // Unity's fonts are read on demand (Python)
  $: here = String(appid ?? "");
  $: busyMsg = busyText($busyAll[busyId("main", here)], $t);
  $: chkBusy = $busyAll[busyId("main", here)]?.kind === "check";
  $: fontsBusy = !!$busyAll[busyId("fonts", here)];
  const slotName = (c) => slotNameOf(described, c);
  // a described game that can take a language of its own (`newLanguage`): the words follow what is installed, else the choice
  $: newLang = isNewLanguage(described, installed ? installInfo?.slot : slot);
  $: newTaken = described?.newLanguage?.taken || null;       // the game has files of it that aren't ours: only slots left

  let prog = null, installed = false, installInfo = null;
  $: total = prog?.sample ? 0 : (prog?.total || 0);
  $: done = prog?.translated || 0;
  $: extracted = total > 0;
  $: canInstall = done > 0;
  $: pseudoIn = installed && !!installInfo?.check;          // what is installed is the plugin check's pseudo-translation
  $: monoState = installed ? installInfo?.doorstop || null : null;

  async function refreshProgress() {
    const id = String(appid);
    let p = null;
    try { p = await getJson(`/api/progress?appid=${encodeURIComponent(id)}&target=uk`); } catch { p = null; }
    if (id === String(appid)) prog = p;
  }
  async function refreshInstall() {
    const id = String(appid), an = a, eng = an?.engine?.name || "";
    if (!id || !an) return;
    const s = await fetchInstallStatus({ appid: id, unreal: eng === "Unreal", godot: eng === "Godot", described: !!an.described,
      engine: eng, root: an.root, paksDir: an.unreal?.paksDir, dataDir: an.unity?.dataDir });
    if (id !== String(appid)) return;
    installed = s.installed; installInfo = s.info;
    setInstalledMark(id, installed);                        // the library row and Home's card follow (DEF-177)
  }
  let loadedFor = null;
  $: if (appid && a && loadedFor !== appid) load();
  async function load() {
    loadedFor = appid;
    const k = kindOf(a);
    chk = results[`check:${appid}`] || null; chkSlot = a.described?.slots?.[0] || ""; chkKeep = false;
    await refreshProgress(); await refreshInstall();
    loadSlots(); loadQa();
    if (k === "unity") loadSeparateLocale();
    if (k === "unreal" || k === "godot" || (k === "unity" && a.unity?.dataDir) || a.described?.fonts) loadFonts(false);
  }

  // ── the slot (Unreal: a new "uk" culture or a language you don't use; Godot / a described game: a language you don't
  // use) — the kept one when it is still offered ──
  let slot = "uk", slots = [];
  $: if (unreal && prog) slots = slotOptions(unrealSlotLocales(a, prog), $t, langName);   // the cultures may come late (DEF-57)
  async function loadSlots() {
    const id = String(appid), k = kindOf(a);
    let def = "uk";
    if (k === "unreal") slots = slotOptions(unrealSlotLocales(a, prog), $t, langName);
    else if (k === "godot") {
      const s = await fetchGodotSlots(a.godot);
      if (id !== String(appid)) return;                     // a late answer of another game (DEF-183)
      slots = godotSlotOptions(s, $t, langName); def = s[0] || "";
    }
    else if (k === "described") {                           // the plugin lists the best slot first; an install stays where it is
      slots = describedSlotOptions(a.described, $t, langName);
      def = a.described.slots.includes(installInfo?.slot) ? installInfo.slot : a.described.slots[0];
    }
    else slots = [];
    const keptSlot = prog?.installPrefs?.slot;
    slot = keptSlot && slots.some((o) => o.value === keptSlot) ? keptSlot : def;
  }

  // ── the checks (roadmap B3): broken placeholders / tags, shown here and asked about before an install ──
  let qaSum = null;
  async function loadQa() { const id = String(appid), s = await qaSummary(id); if (id === String(appid)) qaSum = s; }

  // ── the separate locale (roadmap U3): `sl` = this PC's game's answer, `slPkg` = the player package's (asked only when
  // the install's is no — DEF-13). ONE tick for the install, the pseudo-translation and the package; kept per game ──
  let sl = null, slPkg = null, sepLocale = false;
  async function loadSeparateLocale() {
    const id = String(appid);
    sl = null; slPkg = null;
    const r = await askSeparateLocale(id, a, false);
    const p = !r || r.eligible ? r : await askSeparateLocale(id, a, true);
    if (id !== String(appid)) return;
    sl = r; slPkg = p;
    sepLocale = prog?.installPrefs?.separateLocale ?? !!(installInfo?.separateLocale || prog?.package?.separateLocale);
  }
  $: slOk = !!sl?.eligible;                                // Install and the pseudo-translation
  $: slPkgOk = !!slPkg?.eligible;                          // the player package
  $: slShown = slOk ? sl : slPkgOk ? slPkg : sl;           // whose counts / IL2CPP note the checkbox shows
  // every system of the game wants no XUnity (Team Cherry's): the separate locale is its only route — ticked and locked (DEF-255)
  $: slReq = !!(sl?.required || slPkg?.required);
  $: if (slReq) sepLocale = true;
  $: useSep = slOk && sepLocale;

  // ── the game's fonts (Unreal stage C2, Godot 4, Unity on demand): scanned once per extracted build (cached server-side).
  // Unreal: the fonts without some of ї є ґ і are checked by default and replaced by Noto Sans; Godot: only listed ──
  let fontScan = null, fontPick = new Set(), fontViewOpen = false;
  let ownFonts = [];                                      // the person's own font files in the place of game fonts (Unreal)
  async function loadFonts(fresh) {
    const id = String(appid), nm = name, an = a, build = prog?.buildid || null, onDemand = engine === "Unity";
    if (!fresh) {
      let cached = null;
      try { cached = (await getJson(`/api/fonts?appid=${encodeURIComponent(id)}&engine=${encodeURIComponent(an?.engine?.name || "")}`)).fonts; } catch { /* none */ }
      if (cached?.old && id === String(appid)) useFonts(cached);   // shown while the packages' own fonts are read too (DEF-282)
      if (cached && !cached.old && (cached.buildid || null) === build) { if (id === String(appid)) useFonts(cached); return; }
      if (onDemand) { if (id === String(appid) && cached) useFonts(cached); return; }   // an older build's scan is shown, a new one asked for
    }
    if (following.has(`fonts:${id}`)) return;               // this game's scan is under way: its end comes through `ended`
    const job = begin({ kind: "fonts", appid: id, name: nm, key: "gp.fonts.scanning", slot: "fonts" });
    let s = null;
    try {
      const r = await postJson("/api/fonts-scan", { appid: id, analysis: an });
      if (r.supported !== false) {
        s = await pollJob(`/api/fonts-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal });
        if (s.error) notifyError(forGame(id, nm, $t("gp.fonts.failed", { error: s.error })));
        else if (s.result?.needKey) notifyError(forGame(id, nm, $t("ed.needKey")));   // an encrypted game with no key (DEF-184)
      }
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, $t("gp.fonts.failed", { error: e.message }))); }
    finally { job.end(); }
    if (s?.result?.needPython) { if (await askPython()) return loadFonts(true); return; }   // Unity's scan is a Python tool
    if (s) finished("fonts", id, s);
  }
  /** A scan's fonts: the kept pick (only paths this scan has), else the scan's defaults. */
  function useFonts(r) {
    fontScan = r;
    const id = String(appid);
    if (r.replace !== false) fetchOwnFonts(id).then((l) => { if (id === String(appid)) ownFonts = l; });
    const kept = prog?.installPrefs?.fonts, has = new Set((r.rows || []).map((x) => x.path));
    fontPick = new Set(Array.isArray(kept) ? kept.filter((p) => has.has(p)) : (r.defaults || []));
  }
  function pickFonts(next) { fontPick = next; keepChoices(String(appid), { fonts: [...next] }); }
  function togglePath(p, on) { const next = new Set(fontPick); on ? next.add(p) : next.delete(p); pickFonts(next); }
  function toggleFamily(f, on) { const next = new Set(fontPick); for (const p of f.paths) on ? next.add(p) : next.delete(p); pickFonts(next); }
  $: fontFamilies = Object.values((fontScan?.rows || []).filter((r) => r.verdict === "missing").reduce((m, r) => {
    const k = r.family || r.path; (m[k] ||= { family: k, paths: [], missingUk: r.missingUk, cjk: r.cjk, added: r.added }).paths.push(r.path); return m;
  }, {}));
  $: fontCounts = Object.fromEntries(["ok", "missing", "none", "unreadable"].map((v) => [v, (fontScan?.rows || []).filter((r) => r.verdict === v).length]));
  $: fontBitmap = fontScan?.kind === "bitmap";             // a described game's bitmap fonts: letters added, nothing replaced
  $: fontReplace = fontScan?.replace !== false;            // Godot: listed, not replaced
  $: fontNamesOf = (() => {                               // Godot: the families by verdict; a subset of a complete family by its file
    const rows = fontScan?.rows || [], okFamily = new Set(rows.filter((r) => r.verdict === "ok").map((r) => r.family));
    const names = (v) => [...new Set(rows.filter((r) => r.verdict === v).map((r) => (r.family && !okFamily.has(r.family) ? r.family : r.path)))];
    return { missing: names("missing"), none: names("none") };
  })();
  $: fontNeedsNode = (fontScan?.rows || []).some((r) => r.why === "zstd");   // Godot 4 fonts need zstd (Node 22.15+)
  // Unreal: the fonts inside the game's packages (DEF-282) — named, never replaced
  $: fontInline = [...new Set((fontScan?.inline || []).filter((r) => r.verdict === "missing").map((r) => r.family || r.path))];
  $: fontNoText = !!fontScan && !fontCounts.ok && !fontCounts.missing && !(fontScan.inline || []).some((r) => r.verdict !== "none");   // no font with Cyrillic found at all

  // ── install / the pseudo-translation / restore: the choices made here are kept for the game first ──
  async function install() {
    if (!canInstall) return;
    const id = String(appid);
    if (!(await checksOk(id, "gp.qa.confirmInstall"))) return;
    const fonts = described && !fontScan ? null : [...fontPick];   // no scan yet = no choice made: the installer's own
    keepChoices(id, { slot, ...(fonts ? { fonts } : {}), separateLocale: sepLocale });
    await installGame({ appid: id, name, analysis: a, slot, fonts, separateLocale: useSep });
  }
  async function installPseudo() {
    if (!extracted) return;
    if (installed && !pseudoIn && !(await confirmDialog($t("gp.pseudo.overConfirm")))) return;
    await installGame({ appid: String(appid), name, analysis: a, slot, separateLocale: useSep, pseudo: true });
  }
  const remove = () => removeGame({ appid: String(appid), analysis: a });
  function launch() { postQuiet("/api/launch-game", { appid }); toast($t("cap.launched"), "info"); }

  // ── the plugin check (a described game, roadmap D1): a pseudo-translation into the real game, read back, taken out,
  // the game's files compared — the server's /api/install-check job; `keep` leaves it in to look at ──
  let chk = null, chkSlot = "", chkKeep = false;
  async function runCheck() {
    const id = String(appid), nm = name;
    chk = null;
    const job = begin({ kind: "check", appid: id, name: nm, key: "gp.chk.running", label: "gp.job.check" });
    let s = null;
    try {
      const r = await postJson("/api/install-check", { appid: id, analysis: a, slot: chkSlot, keep: chkKeep });
      if (r.checking) s = await pollJob(`/api/install-check-progress?appid=${encodeURIComponent(id)}`, job.tick, { signal: job.signal });
    } catch (e) { if (!isAbort(e)) notifyError(forGame(id, nm, e.message)); }
    finally { job.end(); }
    if (s?.error) notifyError(forGame(id, nm, s.error));
    else if (s) {
      results[`check:${id}`] = s.result;
      const c = s.result;
      if (c && !shown(id)) toast(forGame(id, nm, $t(c.ok ? (c.kept ? "gp.chk.okKept" : "gp.chk.ok") : "gp.chk.failed", { slot: c.slot })), c.ok ? "success" : "warning", 9000);
    }
    finished("check", id, s);
  }
  function stepText(s) {
    const v = { ...s, slot: slotName(chk?.slot), files: Array.isArray(s.files) ? s.files.join(", ") : fmt(s.files),
      lines: fmt(s.lines), groups: fmt(s.groups), equal: fmt(s.equal), total: fmt(s.total), bad: fmt((s.total || 0) - (s.equal || 0)),
      restored: fmt(s.restored), removed: fmt(s.removed), changed: (s.changed || []).join(", "), by: s.by || "",
      example: s.wrong?.[0]?.id || "",
      error: s.error ? `: ${s.error}` : s.kept?.length ? `: ${s.kept.join(", ")}` : "" };
    const added = s.ok && (s.id === "install" || s.id === "kept") && isNewLanguage(described, chk?.slot);   // not «over» a language
    return $t(`gp.chk.${s.ok ? "s" : "f"}.${s.id}${added ? "New" : ""}`, v);
  }
  const fontVerdict = (f) => (!f.cyrillic ? $t("gp.chk.font.noCyr") : f.missingUk.length ? $t("gp.chk.font.lacks", { letters: f.missingUk.join(" ") }) : $t("gp.chk.font.ok"));

  // ── a job of this game ended (here, on the game page, or re-attached there): its state again — a subscription, never a
  // `$:` (DEF-247) ──
  let endSeen = get(ended)?.n || 0;
  onDestroy(ended.subscribe((e) => {
    if (!e || e.n === endSeen) return;
    endSeen = e.n;
    if (String(e.appid) !== String(appid)) return;
    const ok = !!e.s && !e.s.error;
    if (e.kind === "fonts") { if (ok && e.s.result?.rows) useFonts(e.s.result); return; }
    if (e.kind === "check" && ok) chk = e.s.result;
    if (e.kind === "extract" || e.kind === "dump") refreshProgress();
    if (e.kind !== "package" && e.kind !== "diagnose") refreshInstall();
  }));
</script>

<div class="gpane">
  {#if busyMsg}<div class="busy" role="status"><span class="spin"></span>{busyMsg}<span class="hint">{$t("job.background")}</span></div>{/if}
  {#if a && described}
    <article class="card">
      <h3>{$t("gp.chk.title")}</h3>
      <p class="sub">{$t("gp.chk.sub", { name: described.name })}</p>
      {#if a.pluginBuild}<p class="warnline">{$t("gp.plugBuild", { name: described.name, tested: a.pluginBuild.tested.join(", "), current: a.pluginBuild.current })}</p>{/if}
      <div class="chkrow">
        <label class="chkslot"><span>{$t(isNewLanguage(described, described.slots[0]) ? "gp.inst.slotUe" : "gp.chk.slot")}</span>
          <select class="field" bind:value={chkSlot} disabled={chkBusy || installed}>
            {#if isNewLanguage(described, described.slots[0])}{#each describedSlotOptions(described, $t, langName) as o}<option value={o.value}>{o.label}</option>{/each}
            {:else}{#each described.slots as c}<option value={c}>{slotName(c)}</option>{/each}{/if}
          </select></label>
        <label class="chk"><input type="checkbox" bind:checked={chkKeep} disabled={chkBusy || installed} /> {$t("gp.chk.keep")}</label>
        <button class="pbtn" on:click={runCheck} disabled={chkBusy || !!busyMsg || installed}>{$t("gp.chk.run")}</button>
      </div>
      {#if pseudoIn}
        <p class="warnline">{$t(newLang ? "gp.chk.pseudoInNew" : "gp.chk.pseudoIn", { slot: slotName(installInfo.slot) })} <button class="gbtn btn-sm" on:click={remove}>{$t("gp.inst.restore")}</button></p>
      {:else if installed}<p class="note">{$t("gp.chk.installedFirst")}</p>{/if}
      {#if chk}
        <ol class="chksteps">
          {#each chk.steps as s}<li class:bad={!s.ok}>{@html icon(s.ok ? "check" : "x", 14)}<span>{stepText(s)}</span></li>{/each}
        </ol>
        <p class={chk.ok ? "okline" : "warnline"}>{$t(chk.ok ? (chk.kept ? "gp.chk.okKept" : "gp.chk.ok") : "gp.chk.failed", { slot: slotName(chk.slot) })}</p>
        <div class="chkfonts">
          <b>{$t("gp.chk.fonts")}</b>
          {#if described.fonts}<p class="note">{$t("gp.chk.bitmapFonts")}</p>
          {:else if chk.fonts?.length}
            <ul>{#each chk.fonts as f}<li class:bad={!f.cyrillic || f.missingUk.length}>{f.family}{f.style && !/^(regular|normal)$/i.test(f.style) ? ` ${f.style}` : ""} — {fontVerdict(f)} <span class="dim mono">{f.rel}</span></li>{/each}</ul>
            <p class="note">{$t("gp.chk.fontsNote", { slot: slotName(chk.slot) })}</p>
          {:else}<p class="note">{$t("gp.chk.noFonts")}</p>{/if}
        </div>
      {/if}
    </article>
  {/if}
  {#if a}
    <article class="card">
      <span class="badge {pseudoIn ? 'warn' : installed ? 'ok' : canInstall ? 'brand' : ''}">{pseudoIn ? $t("gp.chk.badge") : installed ? $t("badge.installed") : canInstall ? $t("gp.inst.ready") : $t("gp.inst.notReady")}</span>
      <h2>{installed && !pseudoIn ? $t("gp.v.installed.title") : total ? $t("gp.inst.title", { done: fmt(done), total: fmt(total) }) : $t("gp.text.none")}</h2>
      <p class="sub">{described ? $t(newLang ? "gp.how.describedNew" : "gp.how.described", { name: described.name }) : $t(unreal ? "gp.how.ue" : godot ? "gp.how.godot" : "gp.how.unity")} {$t("gp.inst.safe")}</p>
      {#if pseudoIn}<p class="warnline">{described ? $t(newLang ? "gp.chk.pseudoInNew" : "gp.chk.pseudoIn", { slot: slotName(installInfo.slot) }) : $t(unreal || godot ? "gp.pseudo.inSlot" : "gp.pseudo.in")}</p>{/if}
      {#if installed && installInfo?.separateLocale}<p class="okline">{$t("gp.sep.installed", { lines: fmt(installInfo.separateLocale.lines), tables: fmt(installInfo.separateLocale.tables) })}</p>{/if}
      {#if described && a.pluginBuild}<p class="warnline">{$t("gp.plugBuild", { name: described.name, tested: a.pluginBuild.tested.join(", "), current: a.pluginBuild.current })}</p>{/if}
      {#if godot && !fontScan}<p class="warnline">{$t("gp.inst.godotFont")}</p>{/if}
      <!-- a Unity game that ships its own MonoMod (Haste): what the install did (or will do) with Doorstop's search path -->
      {#if !unreal && !godot && !described && a.unity?.ownMonoMod?.length}<p class={monoBad(monoState) ? "warnline" : "note"}>{$t(monoKey(monoState))}</p>{/if}
      {#if unreal || godot || unityGame || described?.fonts}
        <div class="fonts">
          <div class="fonts-head"><b>{$t("gp.fonts.title")}</b>
            {#if fontsBusy}<span class="dim">{$t("gp.fonts.scanning")}</span>
            {:else}<button class="gbtn btn-sm" on:click={() => loadFonts(true)} disabled={!!busyMsg}>{$t(fontScan || !unityGame ? "gp.fonts.rescan" : "gp.fonts.read")}</button>{/if}
          </div>
          {#if unityGame && !fontScan && !fontsBusy}<p class="sub">{$t("gp.fonts.unityWhat")}</p>{/if}
          {#if fontScan}
            <p class="sub">{$t(fontBitmap ? "gp.fonts.bitmap" : fontReplace ? "gp.fonts.summary" : "gp.fonts.summaryGodot", fontCounts)}</p>
            {#if fontReplace}
              {#each fontFamilies as f}
                <label class="slot"><input type="checkbox" checked={f.paths.every((p) => fontPick.has(p))} on:change={(e) => toggleFamily(f, e.currentTarget.checked)} />
                  <span>{f.family}{#if f.paths.length > 1}<span class="dim">&nbsp;· {$t("gp.fonts.faces", { n: f.paths.length })}</span>{/if} — {fontBitmap ? $t("gp.fonts.adds", { letters: (f.added || []).join(" ") }) : $t("gp.fonts.lacks", { letters: f.missingUk.join(" ") })}{#if f.cjk && !fontBitmap}<br /><span class="dim">{$t("gp.fonts.cjk")}</span>{/if}</span></label>
              {/each}
              {#if fontBitmap && fontNamesOf.none.length}<p class="fontrow"><b>{$t("gp.fonts.noCyr")}</b> {fontNamesOf.none.join(", ")}</p>{/if}
              {#if fontBitmap && fontCounts.unreadable}<p class="warnline">{$t("gp.fonts.unreadable", { names: fontScan.rows.filter((r) => r.verdict === "unreadable").map((r) => `${r.family} (${r.why})`).join(", ") })}</p>{/if}
            {:else}
              {#if fontNamesOf.missing.length}<p class="fontrow"><b>{$t("gp.fonts.someLetters")}</b> {fontNamesOf.missing.join(", ")}</p>{/if}
              {#if fontNamesOf.none.length}<p class="fontrow"><b>{$t("gp.fonts.noCyr")}</b> {fontNamesOf.none.join(", ")}</p>{/if}
            {/if}
            {#if fontNeedsNode}<p class="warnline">{$t("gp.fonts.needNode")}</p>
            {:else if unityGame}<p class="note">{$t("gp.fonts.unityNote")}</p>
            {:else if !fontReplace}<p class="note">{$t("gp.fonts.godotNote")}</p>
            {:else if fontBitmap && fontFamilies.length}<p class={fontPick.size ? "note" : "warnline"}>{$t(fontPick.size ? "gp.fonts.drawNote" : "gp.fonts.drawOff")}</p>
            {:else if fontPick.size}<p class="note">{$t("gp.fonts.replaceNote")}</p>
            {:else if fontNoText}<p class="note">{$t("gp.fonts.noText")}</p>
            {:else if !fontFamilies.length && fontCounts.ok}<p class="okline">{$t(fontInline.length ? "gp.fonts.filesOk" : "gp.fonts.allOk")}</p>{/if}
            {#if fontInline.length}<p class="fontrow"><b>{$t("gp.fonts.inline")}</b> {fontInline.join(", ")}</p><p class="note">{$t("gp.fonts.inlineNote")}</p>{/if}
            {#if fontScan.unread || fontScan.locked}<p class="warnline">{$t("gp.fonts.inlineUnread", { n: fontScan.unread || 0, m: fontScan.locked || 0 })}</p>{/if}
            {#if ownFonts.length}<p class="fontrow"><b>{$t("gp.fonts.own")}</b> {ownFonts.map((f) => `${f.path.split("/").pop().replace(/\.[^.]+$/, "")} → ${f.name}`).join(", ")}</p>{/if}
            {#if [...(fontScan.rows || []), ...(fontScan.inline || [])].some((r) => r.id)}
              <details class="fontview" bind:open={fontViewOpen}>
                <summary>{$t("gp.fv.open")}</summary>
                {#if fontViewOpen}<FontsView {appid} {engine} scan={fontScan} pick={fontPick} toggle={togglePath} own={ownFonts} onOwn={(l) => (ownFonts = l)} />{/if}
              </details>
            {:else}<p class="note">{$t("gp.fv.rescanFirst")}</p>{/if}
          {/if}
        </div>
      {/if}
      {#if (unreal || godot || described) && slots.length}
        <fieldset class="slots">
          <legend>{$t(godot || (described && (!described.newLanguage || newTaken)) ? "gp.inst.slotGodot" : "gp.inst.slotUe")}</legend>
          <p class="sub">{newTaken ? $t("gp.inst.slotTipTaken", { slot: slotName(described.newLanguage.code), file: newTaken[0] }) : $t(described?.newLanguage ? "gp.inst.slotTipNew" : described ? "gp.inst.slotTipDescribed" : godot ? "ed.godotSlotTip" : "ed.installAsTip")}</p>
          {#each slots as o}
            <label class="slot"><input type="radio" name="gp-slot" value={o.value} bind:group={slot} on:change={(e) => keepChoices(String(appid), { slot: e.currentTarget.value })} /> <span>{o.label}</span></label>
          {/each}
        </fieldset>
      {:else if godot}
        <p class="warnline">{$t("ed.godotNoSlots")}</p>
      {/if}
      {#if sl}
        <!-- the separate locale (roadmap U3): a choice for a Unity game, off by default; a reason when it can't be had -->
        <div class="fonts seploc">
          <label class="chk"><input type="checkbox" bind:checked={sepLocale} on:change={(e) => keepChoices(String(appid), { separateLocale: e.currentTarget.checked })} disabled={!(slOk || slPkgOk) || slReq || !!busyMsg} />
            <span><b>{$t("gp.sep.title")}</b>{#if slOk || slPkgOk}<span class="dim">&nbsp;· {$t("gp.sep.counts", { lines: fmt(slShown.lines), tables: fmt(slShown.tables) })}</span>{/if}</span></label>
          {#if !slOk && slPkgOk}<p class="fontrow">{$t("gp.sep.pkgOnly", { why: slWhy(sl.reason) })}</p>
          {:else if !slOk}<p class="fontrow">{$t("gp.sep.cant", { why: slWhy((slPkg || sl).reason) })}</p>{/if}
          <p class="sub">{$t("gp.sep.what")}</p>
          {#if slReq}<p class="note">{$t("gp.sep.required")}</p>{/if}
          {#if (slOk || slPkgOk) && slShown.il2cpp}<p class="note">{$t("gp.sep.il2cpp")}</p>{/if}
          {#if installed && slOk && useSep && !installInfo?.separateLocale}<p class="note">{$t("gp.sep.addOnUpdate")}</p>
          {:else if installed && installInfo?.separateLocale && !useSep}<p class="warnline">{$t("gp.sep.dropOnUpdate")}</p>{/if}
          <p class="note">{$t("gp.sep.checkedIn")}</p>
        </div>
      {/if}
      <div class="acts">
        <button class="pbtn" on:click={install} disabled={!canInstall || !!busyMsg || (godot && !slot)}>{installed && !pseudoIn ? $t("gp.v.installed.update") : $t("ed.install")}</button>
        {#if !described}<button class="sbtn" on:click={installPseudo} disabled={!extracted || !!busyMsg || (godot && !slot)} title={$t("gp.pseudo.note")}>{$t("gp.pseudo.run")}</button>{/if}
        {#if installed}<button class="sbtn" on:click={launch}>{$t("cap.launch")}</button><button class="dbtn" on:click={remove}>{$t("gp.inst.restore")}</button>{/if}
      </div>
      {#if !described}<p class="note">{$t("gp.pseudo.note")}</p>{/if}
      <p class="note">{$t("gp.inst.kept")}</p>
      {#if qaSum?.errorLines}
        <p class="warnline">{$t("gp.qa.warn", { n: qaSum.errorLines })} <button class="gbtn btn-sm" on:click={() => dispatch("review")}>{$t("gp.qa.review")}</button></p>
      {/if}
      {#if !canInstall}<p class="note">{$t("gp.inst.why")}</p>{:else if done < total}<p class="note">{$t("gp.v.work.partial")}</p>{/if}
    </article>
    <!-- the look in the game (src/install/look.mjs): a separate locale whose plugin sizes its texts — Team Cherry's -->
    {#if !unreal && !godot && !described}
      <LookPane {appid} analysis={a} eligible={!!(sl?.look || slPkg?.look)} installedSep={installed ? installInfo?.separateLocale : null} {installed} busy={!!busyMsg} />
    {/if}
    <article class="card">
      <h3>{$t("gp.inst.after")}</h3>
      <ol class="steps plain">
        <li>{$t("gp.inst.after1")}</li>
        <li>{$t(described && newLang ? "gp.inst.after2new" : unreal || godot || described ? "gp.inst.after2slot" : "gp.inst.after2")}</li>
        <li>{$t("gp.inst.after3")}</li>
      </ol>
      <!-- Steam's file check restores CHANGED files only: it removes a translation written into the game's files (Godot, a
           described game's slot), not one that only adds files (Unity's mod, Unreal's _P.pak, a new language) -->
      <p class="note">{$t("gp.inst.wrong")}{#if godot || (described && !newLang)} {$t("gp.inst.wrongSteam")}{/if}</p>
    </article>
  {/if}
</div>

<style>
  /* the scroll box spans the work area (its scrollbar at the window's edge); the cards keep their width (DEF-263) */
  .gpane { padding: 20px 24px 40px; display: flex; flex-direction: column; gap: 16px; overflow: auto; height: 100%; box-sizing: border-box; }
  .gpane > :global(*) { max-width: 1192px; box-sizing: border-box; }   /* = the 1240 px box less its padding, as before */
  .busy { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--r-md); background: var(--info-bg); color: var(--text); font-size: 13.5px; }
  .busy .hint { color: var(--text3); margin-left: auto; font-size: 12px; }
  .spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--info-line); border-top-color: var(--info); animation: lf-spin .8s linear infinite; }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .card h2 { margin: 0; font-size: 21px; font-weight: 600; }
  .card h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text); display: flex; align-items: center; gap: 8px; }
  .card p { margin: 0; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .card .note { color: var(--text3); font-size: 12.5px; }
  .sub { color: var(--text3) !important; font-size: 13px; }
  .dim { color: var(--text3); }
  .warnline { color: var(--warn) !important; font-size: 13px; }
  .okline { color: var(--ok) !important; font-size: 13.5px; }
  .steps { margin: 4px 0 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; width: 100%; }
  .steps li { color: var(--text2); font-size: 13.5px; }
  .chk { display: flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--text2); }
  .chkrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; margin-top: 4px; }
  .chkslot { display: flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--text2); }
  .chkslot span { white-space: nowrap; }
  .chkslot select { height: 32px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 13.5px var(--font-ui); }
  .chksteps, .chkfonts ul { list-style: none; margin: 4px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13.5px; color: var(--text2); line-height: 1.45; }
  .chksteps li, .chkfonts li { display: flex; align-items: flex-start; gap: 8px; }
  .chksteps li :global(svg) { flex: 0 0 auto; margin-top: 3px; color: var(--ok); }
  .chksteps li.bad { color: var(--danger); }
  .chksteps li.bad :global(svg) { color: var(--danger); }
  .chkfonts { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; font-size: 13.5px; }
  .chkfonts li { display: list-item; margin-left: 18px; list-style: disc; }
  .chkfonts li.bad { color: var(--warn); }
  .fonts { border: 1px solid var(--border); border-radius: var(--r-md); padding: 10px 14px 12px; margin: 6px 0 0; width: min(640px, 100%);
    display: flex; flex-direction: column; gap: 6px; max-height: 340px; overflow: auto; }
  .fonts:has(details[open]) { width: 100%; }
  .fontview summary { cursor: pointer; font-size: 13px; margin-top: 6px; }
  .fonts-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 13.5px; }
  .seploc .chk { align-items: flex-start; color: var(--text); }
  .seploc .chk input { margin-top: 3px; }
  .seploc p { margin: 0; line-height: 1.45; }
  .fontrow { margin: 0; font-size: 13px; color: var(--text2); line-height: 1.5; }
  .fontrow b { color: var(--text); font-weight: 600; margin-right: 4px; }
  .slots { border: 1px solid var(--border); border-radius: var(--r-md); padding: 10px 14px 12px; margin: 6px 0 0; width: min(640px, 100%); display: flex; flex-direction: column; gap: 6px; max-height: 340px; overflow: auto; }
  .slots legend { padding: 0 6px; font-weight: 600; font-size: 13.5px; }
  .slot { display: flex; align-items: center; gap: 8px; font-size: 13.5px; cursor: pointer; }
</style>
