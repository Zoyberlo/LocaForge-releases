<script>
  // Game workspace (redesign B2, boards "2 · Гра — огляд", "5 · Гра — встановлення", "9 · Вердикт"; reworked 2026-10-05):
  // a COVER (the Steam hero art, the game's logo, and the game actions: launch, folder, re-analyze, ⋯ export / import /
  // reset), four stage tabs — Overview (the VERDICT: one answer to "what do I do with this game?" + one main action,
  // with the languages and facts beside it), Text, Translation, Install. Install is ONE flow for Unity / Unreal / Godot
  // and a game a plugin describes (the editor's install button comes here). Everything that matters fits above the fold
  // on Full HD; wider screens add columns.
  import { t, langName, lang } from "./lib/i18n.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { rpc, postJson, postQuiet, pollJob, getJson, tauri } from "./lib/api.js";
  import { get } from "svelte/store";
  import { onDestroy } from "svelte";
  import { selected, demo, view, editorCtx, analysisBump, games, gameTab, projects, autoEditor, refreshGame, gameInfo, setInstalledMark } from "./stores.js";
  import { toast, notifyError, confirmDialog, chooseDialog } from "./lib/notify.js";
  import { icon } from "./lib/icons.js";
  import { askPython, askCpp2il, isNeedPython } from "./lib/python.js";
  import { fetchInstallStatus, clearGame, isNewLanguage } from "./lib/gameActions.js";
  import { busyAll, following, ended, results, busyId, busy, unbusy, begin, finished, shown, forGame, busyText } from "./lib/gamejobs.js";
  import { kindOf, slotNameOf, sepError, jobFail, monoWarn, sayXunity, checksOk, keptChoices, installingKey, installGame, removeGame, askSeparateLocale, ownFontsOk } from "./lib/installrun.js";
  import { fetchGodotSlots } from "./lib/gameActions.js";
  import PackagePublish from "./PackagePublish.svelte";

  const isAbort = (e) => e?.name === "AbortError";
  let a = null, loading = false, error = "", noFolder = false, steamLangs = null, langScan = false;
  let prog = null, installed = false, installInfo = null, loadedKey = null, translateAnyway = false;
  let aesKey = null, manualOpen = false, manualKey = "", manualBusy = false;

  // ── jobs (inventory 6a #3, 2026-12-04): a job of this page — finding the text, installing, the pseudo-translation, the
  // plugin check, a package, diagnose, the fonts scan, the capture install, the dump import, the AES key search — belongs
  // to ITS game, not to the page. A game switch, "Refresh all" or a re-analysis used to abort every poll (one
  // AbortController for the page): the top-bar pill went, the result and the error were never shown, and coming back
  // showed nothing. Now only a lost job (the server restarted: a status with no `total`) stops a poll. The busy lines
  // live per game in `busyAll` (module scope: a page opened again shows them); what a job says at its end is said
  // wherever the user is — the game's name in front when another game is shown (`forGame`); what it changes on the page
  // goes through `ended` and only a page showing THAT game takes it (`onEnded`); a job running on the server that no
  // poll of this window follows (started in the editor, by the agent, before a reload) is re-attached by `analyze()`.
  // The state itself lives in `lib/gamejobs.js`, shared with the work page.
  const pageBusy = busyAll;                               // an instance alias: `$` subscribes to it
  $: here = String($selected?.appid ?? "");
  $: busyMsg = busyText($pageBusy[busyId("main", here)], $t);
  $: aesBusy = !!$pageBusy[busyId("aes", here)];
  $: aesMsg = busyText($pageBusy[busyId("aes", here)], $t);
  let logoOk = true, moreOpen = false;
  let updateLater = false;   // "Later" on the update verdict

  const fmt = (n) => Number(n || 0).toLocaleString($t("num.locale"));
  $: name = $selected?.name || $selected?.path || "";
  $: engine = a?.engine?.name || "";
  $: unreal = engine === "Unreal";
  $: godot = engine === "Godot";
  $: described = a?.described || null;                // a game a plugin describes (roadmap D1): its text files, a slot
  // a described game whose translation is (or, not installed yet, would first be) a language of its own, not one replaced
  $: howNew = isNewLanguage(described, installed ? installInfo?.slot : prog?.installPrefs?.slot || described?.slots?.[0]);
  $: engineLabel = a?.engine?.label || engine;        // its real engine ("GameMaker"), not "plugin:<id>"
  $: pseudoIn = installed && !!installInfo?.check;    // what is installed is the plugin check's pseudo-translation
  $: live = !!(a && $selected?.appid && !tauri && !$demo);
  $: gameDir = a?.unity?.dataDir ? a.unity.dataDir.replace(/[\\/][^\\/]+$/, "") : (a?.root || "");
  $: ukAny = !!a?.localization?.ukrainianPresent || !!steamLangs?.ukrainianPresent;
  $: total = prog?.sample ? 0 : (prog?.total || 0);
  $: done = prog?.translated || 0;
  $: proofed = (prog?.proof || []).length ? Math.min(...prog.proof) : 0;
  $: extracted = total > 0;
  $: canInstall = done > 0;

  // ── load / switch game ──
  $: if ($selected) maybeLoad($selected);
  let lastBump = 0;
  $: if ($analysisBump !== lastBump) { lastBump = $analysisBump; if ($selected) { loadedKey = null; analyze($selected, true); } }
  async function maybeLoad(sel) {
    const key = sel.path + "|" + (sel.appid || "");
    if (key === loadedKey) return;
    if (loadedKey !== null) gameTab.set("overview");      // another game while mounted; a fresh mount keeps the asked tab
    loadedKey = key; translateAnyway = false; logoOk = true; moreOpen = false; updateLater = false; pkgChoices = null; pkgChoicesFor = null;
    await analyze(sel);
  }
  let anGen = 0;
  async function analyze(sel, fresh = false) {
    const gen = ++anGen;                                  // the jobs go on (above); only this game's page state is reset
    loading = true; error = ""; noFolder = false; a = null; prog = null; steamLangs = null; aesKey = null; installed = false; installInfo = null;
    // a project whose game the library has no folder for (uninstalled, a library not scanned): nothing to analyze — the
    // page analyzed the path "null" (inventory 6a #7); its translation opens in the editor (the `nofolder` verdict)
    if (!sel.path) { loading = false; noFolder = true; return; }
    let got = null, err = "";
    try { got = await rpc("analyze", { path: sel.path, appid: sel.appid, fresh }); }
    catch (e) { err = e.message; }
    if (gen !== anGen) return;                            // another game (or a newer analysis) meanwhile: not this page's answer
    a = got; error = err; loading = false;
    if (a && sel.appid && $autoEditor === String(sel.appid)) { autoEditor.set(null); openEditor(); return; }   // the editor rail
    if (a && sel.appid && !tauri && !$demo) {
      refreshProgress(); refreshInstall(); maybeDetectLangs(sel); fetchSteamLangs(sel); reattach(sel);
      if (a.localization?.encrypted) fetchAesKey(sel);
    }
    syncUkFlag(sel);
  }
  function syncUkFlag(sel) {
    if (!sel.appid) return;
    const uk = !!a?.localization?.ukrainianPresent || !!steamLangs?.ukrainianPresent;
    games.update((arr) => arr.map((x) => (x.appid === sel.appid ? { ...x, uk } : x)));
  }
  async function fetchSteamLangs(sel) {
    try { const r = await getJson(`/api/steam-langs?appid=${encodeURIComponent(sel.appid)}`); if ($selected?.appid === sel.appid && r && !r.offline) { steamLangs = r; syncUkFlag(sel); } }
    catch { /* offline */ }
  }
  async function fetchAesKey(sel) {
    try { const r = await getJson(`/api/aes-key?appid=${encodeURIComponent(sel.appid)}`); if ($selected?.appid === sel.appid) aesKey = r?.key || null; } catch { /* none */ }
  }
  async function maybeDetectLangs(sel) {
    const loc = a?.localization;
    if (!loc || (loc.locales || []).length || engine !== "Unity" || !a?.unity?.dataDir) return;
    langScan = true;
    try {
      const r = await postJson("/api/detect-langs", { appid: sel.appid, dataDir: a.unity.dataDir, source: loc.source || "en" });
      if ($selected?.appid === sel.appid && a && r.locales?.length) { a = { ...a, localization: { ...a.localization, locales: r.locales, ukrainianPresent: !!r.ukrainianPresent } }; syncUkFlag(sel); }
    } catch { /* ignore */ }
    finally { langScan = false; }
  }
  async function refreshProgress() {
    const appid = $selected?.appid;                       // the answer lands only on the game it is about
    if (appid == null) return;
    let p = null;
    try { p = await getJson(`/api/progress?appid=${encodeURIComponent(appid)}&target=uk`); } catch { p = null; }
    if (shown(appid)) prog = p;
    try { projects.set(await getJson("/api/projects")); } catch { /* library keeps its list */ }
  }
  async function refreshInstall() {
    // from `a` itself, not the `$:` flags: analyze() calls this right after setting `a`, before they are recomputed (an
    // installed Unreal / Godot / described game read as "not installed" on opening)
    const eng = a?.engine?.name || "", appid = $selected?.appid, mark = String($selected?.appid || $selected?.path);
    if (appid == null) return;
    const s = await fetchInstallStatus({ appid, unreal: eng === "Unreal", godot: eng === "Godot", described: !!a?.described,
      engine: eng, root: a?.root, paksDir: a?.unreal?.paksDir, dataDir: a?.unity?.dataDir });
    if (!shown(appid)) return;                            // another game meanwhile: not its state
    installed = s.installed; installInfo = s.info;
    setInstalledMark(mark, installed);                    // the library row and Home's card follow (DEF-177)
  }

  // ── the verdict: ONE answer + one main action (board "9 · Вердикт гри — усі стани") ──
  $: verdict = loading ? "analyzing" : noFolder ? "nofolder" : error ? "error" : !a ? null
    : a.update && extracted && !updateLater ? "updated"          // Steam updated the game since its text was extracted
    : installed && !pseudoIn ? "installed"
    : done > 0 ? "work"
    : !translateAnyway && ukAny ? "hasUa"
    : !translateAnyway && a.knownLoc?.length ? "fan"
    : a.localization?.encrypted && !aesKey ? "key"
    : a.recommendation && a.recommendation.supported === false ? "unsupported"
    : prog?.sample ? "runtime"
    : extracted ? "found" : "can";
  const VERDICT_KIND = { updated: "warn", hasUa: "ok", fan: "info", can: "brand", found: "brand", work: "brand", installed: "ok", key: "warn",
    runtime: "info", unsupported: "", analyzing: "info", error: "danger", nofolder: "info" };

  // ── actions ──
  function openEditor() { editorCtx.set({ appid: $selected.appid, name: $selected.name, analysis: a }); view.set("editor"); }
  /** The work page (the editor) on one of its tabs: "text" / "textures" (docs/PLAN-GAME-PAGE-2026-12.md step 1). */
  function openWork(tab) { editorCtx.set({ appid: $selected.appid, name: $selected.name, analysis: a, view: tab }); view.set("editor"); }
  async function extractNow(reextract = false, asked = false, noCpp2il = false) {
    const sel = $selected;
    if (!sel?.appid) return;
    if (a?.localization?.encrypted && !aesKey) return notifyError($t("ed.needKeyFirst"));
    if (reextract && !asked && !(await confirmDialog($t("ed.reextractConfirm")))) return;
    if (!shown(sel.appid)) return;
    const appid = String(sel.appid), nm = name;
    const job = begin({ kind: "extract", appid, name: nm, key: "ed.extracting", label: "gp.job.extract" });
    let again = false, without = noCpp2il, s = null;     // Python / Cpp2IL was asked for on the way (roadmap F1, U2): extract now
    try {
      const r = await postJson(reextract ? "/api/refresh" : "/api/project", { appid: sel.appid, name: sel.name, analysis: a, target: "uk", noCpp2il });
      if (r.needKey) notifyError(forGame(appid, nm, $t("ed.needKeyFirst")));
      else if (r.needPython) { job.end(); again = await askPython(); }
      else if (r.needCpp2il) { job.end(); without = !(await askCpp2il()); again = true; }   // closed = without it
      else if (r.extracting || r.refreshing) s = await pollJob(`/api/extract-progress?appid=${encodeURIComponent(appid)}`, job.tick, { signal: job.signal });
    } catch (e) { if (!isAbort(e)) notifyError(forGame(appid, nm, e.message)); }
    finally { job.end(); }
    if (again) return shown(appid) ? extractNow(reextract, true, without) : false;
    if (s) extractSaid(appid, nm, s);
    finished("extract", appid, s);
    return !!s && !s.error && !s.result?.kept && !s.result?.reason;   // the text is the game's current one
  }
  /** What an extraction says at its end, wherever the user is (the page's own state: `onEnded`). */
  function extractSaid(appid, nm, s) {
    if (s.error) notifyError(forGame(appid, nm, s.error));   // a tool that failed (NEED_PYTHON opens the Python dialog)
    const why = s.result?.reason, kept = s.result?.kept;
    if (kept) notifyError(forGame(appid, nm, $t("gp.extractKept") + (why ? ` ${why}` : "")));   // nothing found: the project stays as it was (DEF-30)
    else if (why) notifyError(forGame(appid, nm, why));
    const d = s.result?.diff;
    if (d) toast(forGame(appid, nm, $t("gp.diff.toast", { a: fmt(d.added), c: fmt(d.changed), r: fmt(d.removed) })), "success", 7000);
    // the extraction recorded today's build: the game is current again
    if (!why && !kept && !s.error) gameInfo.update((m) => (m[appid]?.updated ? { ...m, [appid]: { ...m[appid], updated: false } } : m));
  }
  // What the last re-extraction changed (shown for two weeks), and the editor opened on the lines to check.
  $: diff = prog?.diff && (prog.diff.added || prog.diff.changed || prog.diff.removed) && Date.now() - (prog.diff.at || 0) < 14 * 864e5 ? prog.diff : null;
  function reviewChanges() { editorCtx.set({ appid: $selected.appid, name: $selected.name, analysis: a, filter: "attention" }); view.set("editor"); }


  // ── copies of the project (⋯ menu): automatic ones — made before a re-extraction, an import, a merge, a clear, a
  // reset or a restore — and a single file the user saves ──
  async function saveCopy() {
    try {
      const copy = await getJson(`/api/project-copy?appid=${encodeURIComponent($selected.appid)}`);
      const fileName = `${String(name).replace(/[\\/:*?"<>|]+/g, " ").trim() || $selected.appid} ${new Date().toISOString().slice(0, 10)}.lfproject`;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(copy)], { type: "application/json" }));
      link.download = fileName; link.click(); URL.revokeObjectURL(link.href);
      toast($t("gp.copy.saved", { file: fileName }), "success");
    } catch (e) { notifyError(e.message); }
  }
  const copyWhen = (at) => (at ? new Date(at).toLocaleString($t("num.locale"), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "?");
  const copyWhy = (reason) => { const k = "gp.copy.r." + String(reason).replace(/-/g, "_"); const s = $t(k); return s === k ? $t("gp.copy.r.other") : s; };
  async function restoreCopy() {
    let list = [];
    try { list = (await getJson(`/api/snapshots?appid=${encodeURIComponent($selected.appid)}`)).snapshots || []; } catch { /* no copies */ }
    // a copy the server could not read (DEF-137 `damaged`) is said so and goes last: it was the preselected "0 lines" one,
    // and picking it gave the server's English refusal (DEF-178)
    const label = (c) => `${copyWhen(c.at)} · ${copyWhy(c.reason)} · ${c.damaged ? $t("gp.copy.damaged") : `${fmt(c.translated)} ${$t("gp.copy.lines")}`}`;
    const options = [...list.filter((c) => !c.damaged), ...list.filter((c) => c.damaged)].map((c) => ({ value: c.id, label: label(c) }));
    options.push({ value: "__file", label: $t("gp.copy.fromFile") });
    const pick = await chooseDialog({ title: $t("gp.copy.restoreTitle"), msg: $t(list.length ? "gp.copy.restoreMsg" : "gp.copy.none"), options, okLabel: $t("gp.copy.restoreOk") });
    if (!pick) return;
    if (pick === "__file") return restoreFromFile();
    if (list.find((c) => c.id === pick)?.damaged) return notifyError($t("gp.copy.damagedPick"));
    try { await postJson("/api/snapshot-restore", { appid: $selected.appid, id: pick }); } catch (e) { return notifyError(jobRunningMsg(e)); }
    afterRestore();
  }
  function restoreFromFile() {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".lfproject,.json";
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try { await postJson("/api/project-restore", { appid: $selected.appid, copy: JSON.parse(await f.text()) }); }
      catch (e) { return notifyError(jobRunningMsg(e)); }
      afterRestore();
    };
    inp.click();
  }
  async function afterRestore() { toast($t("gp.copy.restored"), "success"); loadedKey = null; await analyze($selected, true); }
  // the routes' reason codes in the interface language (inventory 6a #10: their `error` is English, for logs and agents)
  const AES_REASON = { notFound: "aes.notfound", noStart: "aes.noStart", badFormat: "aes.badFormat", noDecrypt: "aes.badkey" };
  async function findAesKey() {
    const sel = $selected, dir = gameDir;
    if (!sel?.appid || !dir) return;
    const appid = String(sel.appid), nm = name;            // the memory scan takes minutes: the user may open another game
    const found = (key) => { if (shown(appid)) aesKey = key; toast(forGame(appid, nm, $t("aes.found"))); };
    busy("aes", appid, "aes.scanExe");
    try {
      let r = await postJson("/api/find-aes-key", { appid: sel.appid, gameDir: dir, staticOnly: true });
      if (r?.key) return found(r.key);
      if (r?.noExe) return notifyError(forGame(appid, nm, $t("aes.noExe")));   // nothing to scan or launch (DEF-55)
      if (!(await confirmDialog($t("aes.confirm")))) return;
      busy("aes", appid, "aes.working");
      r = await postJson("/api/find-aes-key", { appid: sel.appid, gameDir: dir });
      if (r?.key) found(r.key); else notifyError(forGame(appid, nm, $t(AES_REASON[r?.reason] || "aes.failed")));
    } catch (e) { notifyError(forGame(appid, nm, e.message)); }
    finally { unbusy("aes", appid); }
  }
  async function setManualKey() {
    const k = (manualKey || "").trim();
    if (!k || !$selected?.appid) return;
    const appid = String($selected.appid), nm = name;
    manualBusy = true;
    try {
      const r = await postJson("/api/set-aes-key", { appid: $selected.appid, gameDir, key: k });
      if (r?.key) {
        if (shown(appid)) { aesKey = r.key; manualOpen = false; manualKey = ""; }
        toast(forGame(appid, nm, r.validated ? $t("aes.found") : $t("aes.saved")));
      }
      else notifyError(forGame(appid, nm, $t(AES_REASON[r?.reason] || "aes.badkey")));
    } catch (e) { notifyError(forGame(appid, nm, e.message)); }
    finally { manualBusy = false; }
  }
  async function refresh() { if (!$selected?.appid) return; loadedKey = null; await analyze($selected, true); }
  // The library's "Analyze again" on the game that is open here.
  let lastRefresh = 0;
  $: if ($refreshGame && $refreshGame.n !== lastRefresh && $selected && $refreshGame.key === String($selected.appid || $selected.path)) {
    lastRefresh = $refreshGame.n; refresh();
  }
  // a reset, a restore or an import refused while a job of the game runs (409 `job-running`, DEF-175 / DEF-181)
  const jobRunningMsg = (e) => (e?.code === "job-running" ? $t("gp.jobRunning") : e?.message);
  // ── installing lives on the work page's «Гра» tab (`GamePane.svelte`, docs/PLAN-GAME-PAGE-2026-12.md step 2). The game
  // page keeps a ONE-CLICK reinstall with the choices kept for the game (the author's call, 2026-12-12: a game update can
  // break an installed translation, and the page must not leave "installed" with no way to put it right) ──
  async function reinstall() {
    const sel = $selected, appid = String(sel.appid), nm = name, an = a;
    if (!(await checksOk(appid, "gp.qa.confirmInstall"))) return false;
    const c = await keptChoices({ appid, analysis: an, prog, installInfo });
    if (!shown(appid)) return false;
    // the installed language slot is not known (an install from before the choices were kept): pick it once on «Гра»
    if (installed && c.slotGuessed) { toast($t("gp.v.installed.pickSlot"), "info", 9000); openWork("game"); return false; }
    return installGame({ appid, name: nm, analysis: an, slot: c.slot, fonts: c.fonts, separateLocale: c.separateLocale });
  }
  /** Steam updated an installed game: its text again, then the translation again over the updated game. */
  async function updateAndReinstall() {
    const appid = String($selected?.appid);
    if (await extractNow(true, true) && shown(appid) && installed) await reinstall();
  }
  const remove = () => removeGame({ appid: String($selected.appid), analysis: a });
  /** A re-attached plugin check's end: its steps kept for the work page's «Гра» tab; a toast when another game is shown. */
  function checkSaid(appid, nm, s) {
    if (s.error) return notifyError(forGame(appid, nm, s.error));
    results[`check:${appid}`] = s.result;
    const c = s.result;
    if (c && !shown(appid)) toast(forGame(appid, nm, $t(c.ok ? (c.kept ? "gp.chk.okKept" : "gp.chk.ok") : "gp.chk.failed", { slot: c.slot })), c.ok ? "success" : "warning", 9000);
  }
  // ── blocks of the text (roadmap B10): progress per block on the Translation tab, read when the tab opens ──
  let blockProg = null, blockFor = null;
  $: if (extracted && blockFor !== $selected?.appid) loadBlockProgress();
  async function loadBlockProgress() {
    const appid = $selected?.appid;
    blockFor = appid; blockProg = null;
    try { const r = await getJson(`/api/blocks?appid=${encodeURIComponent(appid)}&locale=uk`); if (blockFor === appid) blockProg = r.progress || []; }
    catch { blockProg = null; }
  }
  // ── the history of changes (docs/PLAN-GAME-PAGE-2026-12.md step 5, `/api/changes`): the line journal per day and
  // origin + the events (the text found, Steam's update, installs, packages, imports, restores); the last 5 days, all on ask ──
  let hist = null, histFor = null, histAll = false;
  $: if (extracted && live && histFor !== `${$selected?.appid}|${histAll}`) loadHistory();
  async function loadHistory() {
    const appid = $selected?.appid, key = `${appid}|${histAll}`;
    histFor = key;
    try { const r = await getJson(`/api/changes?appid=${encodeURIComponent(appid)}&target=uk&days=${histAll ? 0 : 5}`); if (histFor === key) hist = r; }
    catch { if (histFor === key) hist = null; }
  }
  const HIST_GROUPS = ["mt", "tm", "own", "ai", "fix", "copy", "restore", "import", "replace", "clear", "team"];
  const histGroup = (g) => (g.startsWith("agent:") ? $t("gp.hist.g.agent", { name: g.slice(6) }) : HIST_GROUPS.includes(g) ? $t(`gp.hist.g.${g}`) : g);
  function histEvent(e) {
    if (e.k === "extract") return e.first ? $t("gp.hist.e.extractFirst") : $t("gp.hist.e.extract", { a: fmt(e.diff?.added || 0), c: fmt(e.diff?.changed || 0), r: fmt(e.diff?.removed || 0) });
    if (e.k === "install") return $t(e.pseudo ? "gp.hist.e.pseudo" : e.separateLocale ? "gp.hist.e.installSep" : "gp.hist.e.install");
    if (e.k === "package") return $t("gp.hist.e.package", { v: e.version || "" });
    return $t(`gp.hist.e.${e.k}`);
  }
  const histDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString($lang === "uk" ? "uk-UA" : "en-GB", { day: "numeric", month: "long" });
  // the installer's «Що нового для гравців» from what changed since the last package (the person's words are never replaced)
  $: histNote = (() => {
    const sp = hist?.since;
    if (!sp?.package || (!sp.lines && !sp.text?.extracts)) return "";
    return [sp.lines ? $t("gp.pkg.histLines", { v: sp.package.version || "", n: fmt(sp.lines) }) : "",
      sp.text?.extracts ? $t("gp.pkg.histText", { a: fmt(sp.text.added), c: fmt(sp.text.changed) }) : ""].filter(Boolean).join(" ");
  })();
  // ── the player package (Install tab; roadmap stage C): the form is remembered per game (game.json `package`), the
  // authors also across games (lf.pkgAuthors); the slot is the install's ──
  let pkgVersion = "1.0", pkgAuthors = "", pkgNotes = "", pkgMachine = "none", pkgFor = null, pkgResult = null;
  // the package's VARIANTS (docs/PLAN-PUBLISH-VARIANTS-2026-12.md): each a way into the game + which zips it gets.
  // `way`: "follow" = the work page's «Гра» tab's choices (as before variants), "sep" / "overlay" (Unity's separate
  // locale or not), "slot:<code>" (a slot-based game). The first variant follows the tab unless changed here, so the
  // install's choices stay the tab's own; the others keep theirs in game.json `package.variants`.
  let pkgVariants = [], pkgTab = "build", pkgBump = 0;
  const wayOf = (v) => (v.follow ? "follow" : v.slot && kindOf(a) !== "unity" ? `slot:${v.slot}` : v.separateLocale ? "sep" : "overlay");
  $: if (prog && pkgFor !== $selected?.appid) {
    pkgFor = $selected?.appid; pkgResult = results[`package:${pkgFor}`] || null; pkgTab = "build";
    const p = prog.package || {};
    pkgVersion = p.version || "1.0"; pkgAuthors = p.authors ?? getPref("lf.pkgAuthors", ""); pkgNotes = p.notes || "";
    pkgMachine = p.machine || (prog.machine ? "unedited" : "none");
    pkgVariants = (Array.isArray(p.variants) && p.variants.length ? p.variants : [{ name: "", follow: true, archive: true, lbk: !!p.lbk }])
      .map((v) => ({ name: v.name || "", way: wayOf(v), archive: v.archive !== false, lbk: !!v.lbk }));
  }
  $: pkgLbk = pkgVariants.some((v) => v.lbk);
  // the ways a variant can pick: the engine part's own choices, as the «Гра» tab offers them
  let pkgWays = [], pkgWaysFor = null;
  $: if (a && prog && extracted && pkgWaysFor !== $selected?.appid) loadPkgWays();
  async function loadPkgWays() {
    const appid = String($selected?.appid), an = a;
    pkgWaysFor = $selected?.appid;
    const kind = kindOf(an), ways = [];
    if (kind === "unity") {
      const r = await askSeparateLocale(appid, an, true);
      if (r?.eligible) ways.push("sep");
      if (!r?.required) ways.push("overlay");
    } else if (kind === "godot") (await fetchGodotSlots(an.godot).catch(() => [])).forEach((s) => ways.push(`slot:${s}`));
    else if (kind === "described") (an.described?.slots || []).forEach((s) => ways.push(`slot:${s}`));
    if (shown(appid)) pkgWays = ways;
  }
  const wayLabel = (w, $t) => w === "follow" ? $t("gp.pkg.way.follow") : w === "sep" || isNewLanguage(described, w.slice(5)) ? $t("gp.pkg.way.sep") : w === "overlay" ? $t("gp.pkg.way.overlay")
    : $t("gp.pkg.way.slot", { slot: slotNameOf(described, w.slice(5)) });
  function addVariant() {
    // a follower counts as the way the «Гра» tab gives it, so a second variant offers the other one
    const used = new Set(pkgVariants.map((v) => (v.way === "follow" && kindOf(a) === "unity" ? (pkgChoices?.separateLocale ? "sep" : "overlay") : v.way)));
    pkgVariants = [...pkgVariants, { name: "", way: pkgWays.find((w) => !used.has(w)) || "follow", archive: true, lbk: false }];
  }
  function removeVariant(i) { pkgVariants = pkgVariants.filter((_, k) => k !== i); }
  $: pkgNothing = !pkgVariants.some((v) => v.archive || (v.lbk && !godot));
  // Unity before 6 (and an unknown version): TextMeshPro's Cyrillic font is XUnity's arialuni bundle (Arial Unicode MS),
  // which only our installer fetches on the player's PC — the LBK zip goes without it (tools/install_runtime.py
  // tmp_font_for_version decides the same way)
  $: lbkNoTmpFont = engine === "Unity" && (parseInt(a?.unity?.version, 10) || 0) < 6000;
  // how the package puts the translation in: the choices kept on the work page's «Гра» tab, read when the tab opens
  let pkgChoices = null, pkgChoicesFor = null;
  $: if (a && prog && extracted && pkgChoicesFor !== $selected?.appid) loadPkgChoices();
  async function loadPkgChoices() {
    const appid = String($selected?.appid);
    pkgChoicesFor = $selected?.appid;
    const c = await keptChoices({ appid, analysis: a, prog, installInfo, forPackage: true });
    if (shown(appid)) pkgChoices = c;
  }
  $: pkgHow = !pkgChoices ? "" : $t("gp.pkg.how", { how: (kindOf(a) === "unity" ? $t(pkgChoices.separateLocale ? "gp.pkg.how.sep" : "gp.pkg.how.overlay")
    : $t(isNewLanguage(described, pkgChoices.slot) ? "gp.pkg.how.sep" : unreal ? "gp.pkg.how.culture" : "gp.pkg.how.slot", { slot: slotNameOf(described, pkgChoices.slot) }))
    + (pkgFonts ? $t("gp.pkg.how.fonts", { n: pkgFonts }) : "") });
  // the fonts a package replaces: the ticked ones and the person's own files (one font may be in both)
  // (a described game's bitmap fonts aren't in a package yet: said apart, `gp.pkg.noLetters`)
  $: pkgFonts = described ? 0 : new Set([...(pkgChoices?.fonts || []), ...(pkgChoices?.ownFonts || []).map((f) => f.path)]).size;
  // the tech card's system in the interface language: the detector's "(encrypted)" tag is English
  $: systemShown = a?.localization?.encrypted && / \(encrypted\)$/.test(a.localization.system || "")
    ? `${a.localization.system.replace(/ \(encrypted\)$/, "")} (${$t("lib.meta.encrypted")})` : a?.localization?.system;
  const baseName = (p) => String(p || "").split(/[\\/]/).pop();
  const dirOf = (p) => String(p || "").replace(/[\\/][^\\/]*$/, "");
  async function makePackage() {
    const appid = $selected?.appid;
    if (!(await checksOk(String(appid), "gp.qa.confirmPackage")) || !(await ownFontsOk(String($selected?.appid)))) return;
    let dir;
    try { dir = (await getJson(`/api/pick-folder?title=${encodeURIComponent($t("gp.pkg.pickTitle"))}`)).path; } catch (e) { return notifyError(e.message); }
    if (!dir || !shown(appid)) return;
    setPref("lf.pkgAuthors", pkgAuthors);
    packInto(dir);
  }
  async function packInto(dir) {
    const sel = $selected, appid = String(sel.appid), nm = name, an = a;
    // how it goes into the game = the choices kept on the work page's «Гра» tab (docs/PLAN-GAME-PAGE-2026-12.md step 2)
    const c = await keptChoices({ appid, analysis: an, prog, installInfo, forPackage: true });
    if (!shown(appid)) return;
    // each variant: its way resolved against the tab's choices (the fonts are always the tab's)
    const variants = pkgVariants.map((v) => ({ name: v.name.trim(), follow: v.way === "follow", fonts: c.fonts, archive: v.archive, lbk: v.lbk && !godot,
      ...(v.way === "follow" ? { slot: c.slot, separateLocale: c.separateLocale } : v.way === "sep" ? { slot: c.slot, separateLocale: true }
        : v.way === "overlay" ? { slot: c.slot, separateLocale: false } : { slot: v.way.slice(5), separateLocale: false }) }));
    const body = { appid: sel.appid, name, analysis: an, target: "uk", slot: c.slot, version: pkgVersion, authors: pkgAuthors,
      notes: pkgNotes, machine: pkgMachine, lbk: variants[0].lbk, outDir: dir, fonts: c.fonts, ...(variants[0].separateLocale ? { separateLocale: true } : {}), variants };
    const job = begin({ kind: "package", appid, name: nm, key: "gp.pkg.building", label: "gp.job.package" });
    let again = false, s = null;                          // Python was installed on the way (a Unity game): build it now
    try {
      await postJson("/api/package", body);
      s = await pollJob(`/api/package-progress?appid=${encodeURIComponent(appid)}`, job.tick, { signal: job.signal });
      if (isNeedPython(s.error)) { job.end(); again = await askPython(); s = null; }
    } catch (e) { if (!isAbort(e)) notifyError(forGame(appid, nm, e.message)); }
    finally { job.end(); }
    if (again) return shown(appid) ? packInto(dir) : undefined;
    if (s) packageSaid(appid, nm, s);
    finished("package", appid, s);
  }
  /** A package's end: the toast wherever the user is; the result kept for the game's page (`results`). */
  function packageSaid(appid, nm, s) {
    if (s.error) return notifyError(forGame(appid, nm, sepError(s.error)));
    results[`package:${appid}`] = s.result;
    if (shown(appid)) { pkgResult = s.result; pkgBump++; }
    const okN = (s.result?.variants || []).filter((v) => !v.error).length;
    toast(forGame(appid, nm, okN > 1 ? $t("gp.pkg.doneMany", { n: okN }) : $t("gp.pkg.done", { file: baseName(s.result?.zip || s.result?.lbkZip) })), "success", 7000);
    for (const v of (s.result?.variants || []).filter((x) => x.error)) notifyError(forGame(appid, nm, $t("gp.pkg.variantFailed", { name: v.name, why: sepError(v.error) })));
  }
  function launch() { postQuiet("/api/launch-game", { appid: $selected.appid }); toast($t("cap.launched"), "info"); }
  function play() { postQuiet("/api/launch-game", { appid: $selected.appid }); toast($t("lib.launched", { name }), "info"); }
  async function reset() {
    if (!(await confirmDialog($t("ed.resetConfirm")))) return;
    try { await clearGame($selected.appid); } catch (e) { return notifyError(jobRunningMsg(e)); }
    loadedKey = null; await analyze($selected);
  }
  async function exportFile() {
    try {
      const d = await postJson("/api/locale-export", { appid: $selected.appid, locale: "uk" });
      const blob = new Blob([JSON.stringify(d.data, null, 2)], { type: "application/json" });
      const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${$selected.appid}_uk.json`; link.click(); URL.revokeObjectURL(link.href);
    } catch (e) { notifyError(e.message); }
  }
  function importFile() {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".json";
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try { const data = JSON.parse(await f.text()); const r = await postJson("/api/locale-import", { appid: $selected.appid, locale: "uk", data, mode: "overlay" }); toast(r.skipped ? $t("act.importedSkipped", { n: r.files ?? 0, skipped: r.skipped }) : $t("act.imported", { n: r.files ?? 0 }), r.skipped ? "warning" : "success"); refreshProgress(); }   // empty / non-text values left out (DEF-45)
      catch (e) { notifyError(e.code === "no-entries" || e instanceof SyntaxError ? $t("act.importNotOurs") : jobRunningMsg(e)); }   // not JSON, or not ours
    };
    inp.click();
  }
  function openFolder() { postQuiet("/api/open-folder", { dir: gameDir }); }
  function openExternal(u) { if (u) postQuiet("/api/open-external", { url: u }); }
  function copyDetails() { navigator.clipboard?.writeText(`${name}\n${$selected?.path || ""}\n${error}`); toast($t("gp.copied"), "info"); }

  // runtime capture, the dump hook, the Inspector and diagnose: the work page's Текст tab (`TextPane.svelte`)

  // ── a job of the shown game that runs on the server and no poll of this window follows (started in the editor, by the
  // agent, before the window was reloaded): its busy line, its pill and its end come back (inventory 6a #3). Running =
  // the server has the job (`total`) and it isn't over. A re-attached install says its error, or a success worded for any
  // install (the translation, the pseudo-translation and runtime capture share `install:<appid>`, which one isn't known
  // here) with the warnings its result carries; the page's install state follows ──
  const REATTACH = [["extract", "/api/extract-progress", "ed.extracting", "gp.job.extract"], ["install", "/api/install-progress", "ed.installing", "gp.job.install"],
    ["check", "/api/install-check-progress", "gp.chk.running", "gp.job.check"], ["package", "/api/package-progress", "gp.pkg.building", "gp.job.package"],
    ["diagnose", "/api/diagnose-progress", "ed.diagnosing", "gp.job.diagnose"]];
  function reattach(sel) {
    const appid = String(sel.appid), nm = sel.name || name;
    for (const [kind, url, key, label] of REATTACH) {
      if (following.has(`${kind}:${appid}`)) continue;
      const u = `${url}?appid=${encodeURIComponent(appid)}`;
      getJson(u).then(async (s0) => {
        if (s0.total == null || s0.finished || following.has(`${kind}:${appid}`)) return;   // another poll took it meanwhile
        const job = begin({ kind, appid, name: nm, key: kind === "install" ? installingKey(a) : key, label });
        let s = null;
        try { s = await pollJob(u, job.tick, { signal: job.signal }); } catch (e) { if (!isAbort(e)) notifyError(forGame(appid, nm, e.message)); }
        finally { job.end(); }
        if (s && kind === "extract") extractSaid(appid, nm, s);
        else if (s && kind === "check") checkSaid(appid, nm, s);
        else if (s && kind === "package") packageSaid(appid, nm, s);
        else if (s?.error) notifyError(forGame(appid, nm, jobFail(s)));
        else if (s?.finished && kind === "install") {
          const r = s.result || {}, warns = [...(r.errors || []), ...(monoWarn(r) ? [monoWarn(r)] : [])];
          toast(forGame(appid, nm, $t("gp.job.installDone")), "success", 7000);
          if (warns.length) notifyError(forGame(appid, nm, "⚠ " + warns.join("\n")));
          sayXunity(appid, nm, r);
        }
        finished(kind, appid, s);
      }, () => { /* the server is away: nothing to follow */ });
    }
  }
  // ── a job ended (started on this page, on an earlier mount of it, or re-attached): the page takes what it changed —
  // only while it shows that game ──
  // A subscription, never a `$:` (DEF-247): a `$:` runs onEnded INSIDE the page's update, after `$: verdict` was worked
  // out, so the `a.update = null` below reached the template with the verdict still "updated" — `a.update.from` threw,
  // and Svelte 4 never draws again after a throw in an update (the whole window froze after every re-extraction).
  let endSeen = get(ended)?.n || 0;
  onDestroy(ended.subscribe((e) => { if (e && e.n !== endSeen) { endSeen = e.n; onEnded(e); } }));
  async function onEnded({ kind, appid, s }) {
    if (!shown(appid) || !a) return;                      // another game, or its analysis still under way (it reads all anew)
    histFor = null;                                       // a job's end is in the history: read it again
    const ok = !!s && !s.error;
    if (kind === "diagnose") { loadedKey = null; return analyze($selected); }
    if (kind === "package") { if (ok) pkgResult = s.result; return; }
    if (kind === "fonts") return;
    if (kind === "dump") return refreshProgress();
    if (kind === "extract") {
      if (ok && !s.result?.reason && !s.result?.kept && a.update) a = { ...a, update: null };   // the game is current again
      await refreshProgress(); await refreshInstall();
      return;
    }
    refreshInstall();
  }

  // ── presentation helpers ──
  $: meta = [engine && (a?.unity?.version ? `${engine} ${a.unity.version.replace(/\.\d+[abfp]\d+$/, "")}` : engineLabel),
    a?.unity?.scriptingBackend, a?.godot?.godotVersion && `${a.godot.godotVersion}`, $selected?.appid ? "Steam" : ""].filter(Boolean).join(" · ");
  $: langs = mergeLangs(steamLangs?.locales, a?.localization?.locales);
  // Languages: Steam's list first (official, with the regional variants); one from the game files is added only when
  // Steam names no variant of it — a "Portuguese" menu label is Steam's "Portuguese (Brazil)", not one more language.
  // Without Steam, a bare language is dropped next to its own variant (pt + pt-BR → pt-BR). Names → codes first.
  const CODES = ["en", "fr", "de", "es", "es-419", "it", "pt", "pt-BR", "pl", "ru", "uk", "ja", "ko", "zh", "zh-Hans", "zh-Hant",
    "tr", "nl", "th", "vi", "cs", "hu", "el", "ro", "da", "fi", "sv", "no", "nb", "id", "ar", "he", "bg", "sk", "hr", "sr", "be"];
  let enNames = null;
  function toCode(c) {
    const s = String(c || "").trim();
    if (/^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/i.test(s)) return s.replace("_", "-");
    try { enNames ??= new Map(CODES.map((x) => [new Intl.DisplayNames(["en"], { type: "language" }).of(x).toLowerCase(), x])); } catch { enNames = new Map(); }
    return enNames.get(s.toLowerCase()) || s;
  }
  const base = (c) => String(c).toLowerCase().split("-")[0];
  function mergeLangs(steam, files) {
    const out = [...new Set((steam || []).map(toCode))];
    const seen = new Set(out.map(base));
    const fromFiles = [...new Set((files || []).map(toCode))].filter((c) => !seen.has(base(c)));
    for (const c of fromFiles) if (c.includes("-") || !fromFiles.some((x) => x !== c && base(x) === base(c))) out.push(c);
    return out;
  }
  const isUk = (c) => /^uk(\b|[-_])|ukrain|українськ/i.test(String(c));
  const isSource = (c) => /^en(\b|[-_])|^english/i.test(String(c));
  // No tabs since step 4 of docs/PLAN-GAME-PAGE-2026-12.md (2026-12-12): the game page is ONE view — the verdict with the
  // progress per block, how it gets into the game, the installer for players. Text, Textures and installing are the work
  // page's tabs; a `gameTab` an older caller asks for opens the page as it is, "install" the work page's «Гра»
  $: if ($gameTab !== "overview" && $gameTab !== "install") gameTab.set("overview");
  $: if ($gameTab === "install" && a && live) { gameTab.set("overview"); openWork("game"); }
  $: art = live ? `background-image:url('/api/banner?appid=${encodeURIComponent($selected.appid)}')` : "";
  $: logo = live ? `/api/logo?appid=${encodeURIComponent($selected.appid)}` : "";
  function closeOnOutside(node, close) {      // the ⋯ menu closes on a click elsewhere (its own button toggles it)
    const h = (e) => { if (!node.parentElement.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener("mousedown", h), 0);
    return { destroy() { document.removeEventListener("mousedown", h); } };
  }
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape" && moreOpen) moreOpen = false; }} />

<section class="gp">
  <header class="hero">
    <div class="bg" aria-hidden="true"><div class="art" style={art}></div><div class="scrim"></div></div>
    <div class="hero-in">
      <div class="title">
        <h1 class="display">{#if logo && logoOk}<img class="logo" src={logo} alt={name} on:error={() => (logoOk = false)} />{:else}{name}{/if}</h1>
        <div class="meta">{meta || (loading ? $t("gp.analyzingShort") : "")}</div>
      </div>
      {#if live}
        <div class="hero-acts">
          <button class="hbtn play" on:click={play}>{@html icon("play", 14)}<span>{$t("gp.launchBtn")}</span></button>
          <button class="hbtn" on:click={openFolder}>{@html icon("folder", 15)}<span>{$t("gp.folderBtn")}</span></button>
          <button class="hbtn ic" on:click={refresh} aria-label={$t("gp.reanalyze")} data-tip={$t("gp.reanalyze")}>{@html icon("refresh", 15)}</button>
          <div class="pop-wrap">
            <button class="hbtn ic" aria-haspopup="menu" aria-expanded={moreOpen} aria-label={$t("ed.more")} data-tip={$t("ed.more")} on:click={() => (moreOpen = !moreOpen)}>
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
            </button>
            {#if moreOpen}
              <div class="menu" role="menu" use:closeOnOutside={() => (moreOpen = false)}>
                <button role="menuitem" on:click={() => { moreOpen = false; exportFile(); }} disabled={!done}>{$t("act.export")}</button>
                <button role="menuitem" on:click={() => { moreOpen = false; importFile(); }} disabled={!extracted}>{$t("act.import")}</button>
                <hr />
                <button role="menuitem" on:click={() => { moreOpen = false; saveCopy(); }} disabled={!extracted}>{$t("gp.copy.save")}</button>
                <button role="menuitem" on:click={() => { moreOpen = false; restoreCopy(); }}>{$t("gp.copy.restore")}</button>
                <hr />
                <button role="menuitem" class="danger" on:click={() => { moreOpen = false; reset(); }} disabled={!extracted && !done}>{$t("gp.resetBtn")}</button>
                <p class="mnote">{$t("gp.dangerText")}</p>
              </div>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </header>

  <div class="gp-body wide">
    {#if busyMsg}<div class="busy" role="status"><span class="spin"></span>{busyMsg}<span class="hint">{$t("job.background")}</span></div>{/if}

     <div class="ov">
      <div class="col-main">
      <!-- ── verdict ── -->
      <article class="verdict v-{verdict}">
        <span class="badge {VERDICT_KIND[verdict] || ''}">{$t(`gp.v.${verdict}.badge`)}</span>
        {#if verdict === "analyzing"}
          <h2>{$t("gp.v.analyzing.title")}</h2><p>{$t("gp.v.analyzing.text")}</p>
        {:else if verdict === "updated"}
          <h2>{$t("gp.v.updated.title")}</h2><p>{$t("gp.v.updated.text", { from: a.update?.from, to: a.update?.to })}</p>
          {#if installed}<p class="warnline">{$t("gp.v.updated.reinstall")}</p>{/if}
          <div class="acts">{#if installed}<button class="pbtn btn-lg" on:click={updateAndReinstall} disabled={!live || !!busyMsg}>{$t("gp.v.updated.goReinstall")}</button>
            {:else}<button class="pbtn btn-lg" on:click={() => extractNow(true, true)} disabled={!live || !!busyMsg}>{$t("gp.v.updated.go")}</button>{/if}
            <button class="gbtn" on:click={() => (updateLater = true)}>{$t("gp.v.updated.later")}</button></div>
          <p class="note">{$t("gp.v.updated.note")}</p>
        {:else if verdict === "nofolder"}
          <h2>{$t("gp.v.nofolder.title")}</h2><p>{$t("gp.v.nofolder.text")}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={openEditor} disabled={!$selected?.appid}>{$t("gp.v.nofolder.open")}</button></div>
        {:else if verdict === "error"}
          <h2>{$t("gp.v.error.title")}</h2><p>{$t("gp.v.error.text")}</p><p class="mono small">{error}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={refresh}>{$t("gp.v.error.retry")}</button><button class="sbtn" on:click={copyDetails}>{$t("gp.v.error.copy")}</button></div>
        {:else if verdict === "hasUa"}
          <h2>{$t("gp.v.hasUa.title", { name })}</h2><p>{$t("gp.v.hasUa.text")}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={() => toast($t("gp.v.hasUa.how"), "info")}>{$t("gp.v.hasUa.howBtn")}</button>
            <button class="sbtn" on:click={() => (translateAnyway = true)}>{$t("gp.translateAnyway")}</button></div>
        {:else if verdict === "fan"}
          {@const k = a.knownLoc[0]}
          <h2>{$t("gp.v.fan.title", { name })}</h2>
          <p>{k.team} · {$t("known.status." + k.status)}{#if k.progress != null} · {k.progress}%{/if}{#if k.kind} · {k.kind}{/if}</p>
          <div class="acts">{#if k.url}<button class="pbtn btn-lg" on:click={() => openExternal(k.url)}>{$t("gp.v.fan.catalog")}</button>{/if}
            {#if k.source}<button class="sbtn" on:click={() => openExternal(k.source)}>{$t("gp.v.fan.site")}</button>{/if}
            <button class="gbtn" on:click={() => (translateAnyway = true)}>{$t("gp.translateAnyway")}</button></div>
          <p class="note">{$t("gp.v.fan.note")}</p>
        {:else if verdict === "can"}
          <h2>{$t("gp.v.can.title")}</h2><p>{$t("gp.v.can.text")}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={() => extractNow(false)} disabled={!live || !!busyMsg}>{$t("ed.findText")}</button></div>
        {:else if verdict === "found"}
          <h2>{$t("gp.v.found.title", { n: fmt(total) })}</h2><p>{$t("gp.v.found.text")}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={openEditor}>{$t("ed.start")}</button>
            <button class="gbtn" on:click={() => openWork("text")}>{$t("gp.v.found.sources")}</button></div>
        {:else if verdict === "work"}
          <h2>{$t("gp.v.work.title", { done: fmt(done), total: fmt(total) })}</h2>
          <p>{$t("gp.v.work.text", { left: fmt(total - done) })}</p>
          <div class="seg" role="img" aria-label={$t("gp.v.work.title", { done: fmt(done), total: fmt(total) })}>
            <span class="s-proof" style:width={`${(proofed / Math.max(total, 1)) * 100}%`}></span>
            <span class="s-done" style:width={`${((done - proofed) / Math.max(total, 1)) * 100}%`}></span>
          </div>
          <div class="legend"><span><i class="s-proof"></i>{$t("gp.proofed")} {fmt(proofed)}</span><span><i class="s-done"></i>{$t("gp.translated")} {fmt(done - proofed)}</span><span><i></i>{$t("gp.untranslated")} {fmt(total - done)}</span></div>
          {#if blockProg?.length > 1}
            <div class="blocks" aria-label={$t("gp.blocks")}>
              {#each blockProg as b (b.block)}
                <div class="brow">
                  <span class="bname">{$t("blk." + b.block)}</span>
                  <span class="bbar" aria-hidden="true"><span style:width={`${(b.translated / Math.max(b.total, 1)) * 100}%`}></span></span>
                  <span class="bnum">{fmt(b.translated)} / {fmt(b.total)}</span>
                  <span class="dim bguess" data-tip={b.guessed ? $t("gp.blocks.guessTip") : undefined}>{b.guessed ? $t("gp.blocks.guessed", { n: fmt(b.guessed) }) : ""}</span>
                </div>
              {/each}
            </div>
          {/if}
          <div class="acts"><button class="pbtn btn-lg" on:click={openEditor}>{$t("gp.v.work.continue")}</button>
            <button class="sbtn" on:click={() => openWork("game")}>{$t("ed.install")}</button></div>
          {#if done < total}<p class="note">{$t("gp.v.work.partial")}</p>{/if}
        {:else if verdict === "installed"}
          <h2>{$t("gp.v.installed.title")}</h2><p>{$t("gp.v.installed.text", { n: fmt(done) })}</p>
          {#if blockProg?.length > 1}
            <div class="blocks" aria-label={$t("gp.blocks")}>
              {#each blockProg as b (b.block)}
                <div class="brow">
                  <span class="bname">{$t("blk." + b.block)}</span>
                  <span class="bbar" aria-hidden="true"><span style:width={`${(b.translated / Math.max(b.total, 1)) * 100}%`}></span></span>
                  <span class="bnum">{fmt(b.translated)} / {fmt(b.total)}</span>
                  <span class="dim bguess" data-tip={b.guessed ? $t("gp.blocks.guessTip") : undefined}>{b.guessed ? $t("gp.blocks.guessed", { n: fmt(b.guessed) }) : ""}</span>
                </div>
              {/each}
            </div>
          {/if}
          <div class="acts"><button class="pbtn btn-lg" on:click={launch}>{$t("cap.launch")}</button>
            <button class="sbtn" on:click={openEditor}>{$t("gp.toWork")}</button>
            <button class="sbtn" on:click={reinstall} disabled={!!busyMsg} data-tip={$t("gp.v.installed.reinstallTip")}>{$t("gp.v.installed.reinstall")}</button>
            <button class="dbtn" on:click={remove}>{$t("gp.v.installed.remove")}</button></div>
        {:else if verdict === "key"}
          <h2>{$t("gp.v.key.title")}</h2><p>{$t("gp.v.key.text")}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={findAesKey} disabled={aesBusy}>{aesBusy ? aesMsg : $t("gp.v.key.find")}</button>
            <button class="sbtn" on:click={() => (manualOpen = !manualOpen)} disabled={aesBusy}>{$t("gp.v.key.manual")}</button></div>
          {#if manualOpen}
            <div class="keyrow"><input class="field mono" bind:value={manualKey} placeholder={$t("aes.keyPlaceholder")} spellcheck="false" autocomplete="off" />
              <button class="sbtn" on:click={setManualKey} disabled={manualBusy || !manualKey.trim()}>{manualBusy ? $t("aes.checking") : $t("aes.apply")}</button></div>
            <p class="note">{$t("aes.manualHint")}</p>
          {/if}
        {:else if verdict === "runtime"}
          <h2>{$t("gp.v.runtime.title")}</h2><p>{$t("gp.v.runtime.text", { name })}</p>
          <div class="acts"><button class="pbtn btn-lg" on:click={() => openWork("text")}>{$t("gp.v.runtime.start")}</button></div>
        {:else if verdict === "unsupported"}
          <!-- `reason` = why, when the detector knows (ue3: Unreal Engine 3; messiah: NetEase Messiah) -->
          <h2>{$t("gp.v.unsupported.title")}</h2><p>{$t(a.recommendation?.reason ? "gp.v.unsupported.why." + a.recommendation.reason : "gp.v.unsupported.text")}</p>
          <div class="acts"><button class="sbtn" on:click={() => openExternal("https://kuli.com.ua")}>{$t("gp.v.unsupported.search")}</button></div>
        {/if}
        {#if diff && (verdict === "work" || verdict === "found" || verdict === "installed")}
          <div class="diffline"><span>{$t("gp.diff.line", { a: fmt(diff.added), c: fmt(diff.changed), r: fmt(diff.removed) })}</span>
            {#if diff.changed && done}<button class="gbtn btn-sm" on:click={reviewChanges}>{$t("gp.diff.review")}</button>{/if}</div>
        {/if}
      </article>

      {#if a && verdict !== "unsupported"}            <!-- nothing gets into a game LocaForge can't read -->
          <article class="card">
            <h3>{$t("gp.how")}</h3>
            {#if described}
              <p>{$t(howNew ? "gp.how.describedNew" : "gp.how.described", { name: described.name })}</p>
              <ul class="checks">
                {#each [howNew ? "gp.how.adds" : "gp.how.backup", "gp.how.oneClick", "gp.how.describedFont"] as k}<li>{@html icon("check", 14)}<span>{$t(k)}</span></li>{/each}
              </ul>
            {:else}
              <p>{$t(unreal ? "gp.how.ue" : godot ? "gp.how.godot" : "gp.how.unity")}</p>
              <ul class="checks">
                {#each [godot ? "gp.how.godot1" : "gp.how.adds", "gp.how.oneClick", unreal ? "gp.how.ue3" : godot ? "gp.how.godot3" : "gp.how.font"] as k}
                  <li>{@html icon("check", 14)}<span>{$t(k)}</span></li>
                {/each}
              </ul>
              {#if !unreal && !godot}<p class="note">{$t(installInfo?.separateLocale ? "gp.how.unityNoteSep" : "gp.how.unityNote")}</p>{/if}
            {/if}
          </article>
      {/if}
      {#if a && extracted && canInstall}            <!-- the installer for players (step 3): the kept choices, the form -->
        <article class="card pkgcard">
          <h3>{$t("gp.pkg.title")}</h3>
          <p class="sub">{$t("gp.pkg.sub")}</p>
          <!-- three tabs (the author, 2026-12-17): building the zips, then what each place they are published in needs -->
          <div class="ptabs" role="tablist" aria-label={$t("gp.pkg.title")}>
            <button role="tab" aria-selected={pkgTab === "build"} on:click={() => (pkgTab = "build")} data-tip={$t("gp.pkg.tab.buildTip")}>{$t("gp.pkg.tab.build")}</button>
            <button role="tab" aria-selected={pkgTab === "lbk"} on:click={() => (pkgTab = "lbk")} data-tip={$t("gp.pkg.tab.lbkTip")}>{$t("gp.pkg.tab.lbk")}</button>
            <button role="tab" aria-selected={pkgTab === "guide"} on:click={() => (pkgTab = "guide")} data-tip={$t("gp.pkg.tab.guideTip")}>{$t("gp.pkg.tab.guide")}</button>
          </div>
          {#if pkgTab === "build"}
          {#if pkgHow}<p class="note">{pkgHow} <button class="gbtn btn-sm" on:click={() => openWork("game")}>{$t("gp.pkg.change")}</button></p>{/if}
          {#if described?.fonts}<p class="warnline">{$t("gp.pkg.noLetters")}</p>{/if}
          <div class="pkg">
            <label><span>{$t("gp.pkg.version")}</span><input class="field" bind:value={pkgVersion} maxlength="32" /></label>
            <label><span>{$t("gp.pkg.authors")}</span><input class="field" bind:value={pkgAuthors} maxlength="200" placeholder={$t("gp.pkg.authorsPh")} /></label>
            <label><span>{$t("gp.pkg.machine")}</span>
              <select class="field" bind:value={pkgMachine}>
                <option value="none">{$t("gp.pkg.m.none")}</option>
                <option value="edited">{$t("gp.pkg.m.edited")}</option>
                <option value="unedited">{$t("gp.pkg.m.unedited")}</option>
              </select></label>
            <label class="full"><span>{$t("gp.pkg.notes")}{#if histNote && !pkgNotes.includes(histNote)}<button type="button" class="gbtn btn-sm fromhist" on:click={() => (pkgNotes = pkgNotes.trim() ? `${pkgNotes.trim()}\n${histNote}` : histNote)} data-tip={histNote}>{$t("gp.pkg.fromHist")}</button>{/if}</span><textarea class="field" rows="2" bind:value={pkgNotes} maxlength="2000" placeholder={$t("gp.pkg.notesPh")}></textarea></label>
          </div>
          {#if prog?.machine}<p class="note">{$t("gp.pkg.machineHint", { n: fmt(prog.machine) })}</p>{/if}
          <div class="vars">
            <h4>{$t("gp.pkg.v.title")}</h4>
            <p class="note">{$t("gp.pkg.v.what")}</p>
            {#each pkgVariants as v, i}
              <div class="vrow">
                <input class="field" bind:value={v.name} maxlength="60" aria-label={$t("gp.pkg.v.name")}
                  placeholder={pkgVariants.length > 1 ? $t("gp.pkg.v.namePh", { n: i + 1 }) : $t("gp.pkg.v.nameOne")} />
                <select class="field" bind:value={v.way} aria-label={$t("gp.pkg.v.way")}>
                  {#each ["follow", ...pkgWays] as w}<option value={w}>{wayLabel(w, $t)}</option>{/each}
                  {#if v.way !== "follow" && !pkgWays.includes(v.way)}<option value={v.way}>{wayLabel(v.way, $t)}</option>{/if}
                </select>
                <label class="chk" data-tip={$t("gp.pkg.v.archiveTip")}><input type="checkbox" bind:checked={v.archive} /> {$t("gp.pkg.v.archive")}</label>
                <label class="chk" data-tip={$t(godot ? "gp.pkg.lbkGodot" : "gp.pkg.v.lbkTip")}><input type="checkbox" bind:checked={v.lbk} disabled={godot} /> LBK</label>
                {#if pkgVariants.length > 1}<button class="gbtn btn-sm" on:click={() => removeVariant(i)} aria-label={$t("gp.pkg.v.remove")} data-tip={$t("gp.pkg.v.remove")}>✕</button>{/if}
              </div>
            {/each}
            {#if pkgVariants.length < 6}<div><button class="gbtn btn-sm" on:click={addVariant}>{$t("gp.pkg.v.add")}</button></div>{/if}
          </div>
          {#if pkgLbk && lbkNoTmpFont}<p class="note">{$t("gp.pkg.lbkTmpFont")}</p>{/if}
          {#if pkgChoices?.separateLocale || pkgVariants.some((v) => v.way === "sep")}<p class="note">{$t(pkgChoices?.il2cpp ? "gp.pkg.sepLocaleIl2cpp" : "gp.pkg.sepLocale")}</p>{/if}
          <div class="acts">
            <button class="sbtn" on:click={makePackage} disabled={!canInstall || !!busyMsg || pkgNothing || (godot && pkgChoices && !pkgChoices.slot)}>{$t(pkgVariants.length > 1 ? "gp.pkg.buildMany" : "gp.pkg.build")}</button>
            {#if pkgResult}<button class="gbtn" on:click={() => postQuiet("/api/open-folder", { dir: dirOf(pkgResult.zip || pkgResult.lbkZip) })}>{$t("gp.pkg.open")}</button>{/if}
          </div>
          {#if pkgNothing}<p class="note">{$t("gp.pkg.v.nothing")}</p>{/if}
          {#if pkgResult}
            {#each (pkgResult.variants?.length ? pkgResult.variants : [pkgResult]) as r}
              {#if r.error}<p class="errline">{$t("gp.pkg.variantFailed", { name: r.name, why: sepError(r.error) })}</p>
              {:else}<p class="okline">{$t("gp.pkg.made", { file: baseName(r.zip || r.lbkZip), n: fmt(r.count) })}{#if r.separateLocale} {$t("gp.pkg.madeSep")}{/if}{#if r.zip && r.lbkZip} {$t("gp.pkg.madeLbk")}{/if}</p>{/if}
            {/each}
            <p class="note">{$t("gp.pkg.next")}</p>
          {/if}
          {:else}
            <PackagePublish appid={String($selected?.appid)} mode={pkgTab} bump={pkgBump} busy={!!busyMsg}
              on:rebuild={async (e) => { if (await checksOk(String($selected?.appid), "gp.qa.confirmPackage") && await ownFontsOk(String($selected?.appid))) packInto(e.detail.dir); }} />
          {/if}
          {#if !canInstall}<p class="note">{$t("gp.inst.why")}</p>{/if}
        </article>
      {/if}
      {#if hist && extracted}
        <article class="card histcard">
          <h3>{$t("gp.hist.title")}</h3>
          {#each hist.days as d (d.day)}
            <div class="hday">
              <b>{histDay(d.day)}</b>
              <ul>
                {#each d.events as e}<li class="ev">{histEvent(e)}</li>{/each}
                {#each Object.entries(d.lines).sort((x, y) => y[1] - x[1]) as [g, n]}<li>{$t("gp.hist.lines", { what: histGroup(g), n: fmt(n) })}</li>{/each}
              </ul>
            </div>
          {:else}
            <p class="note">{$t("gp.hist.none")}</p>
          {/each}
          {#if hist.total > 5}<button class="gbtn btn-sm" on:click={() => (histAll = !histAll)}>{histAll ? $t("gp.hist.less") : $t("gp.hist.all", { n: fmt(hist.total) })}</button>{/if}
        </article>
      {/if}
      </div>

      {#if a}
        <div class="col-side">
          <article class="card">
            <h3>{$t("gp.langs")}{#if langs.length}<span class="count mono">{langs.length}</span>{/if}</h3>
            {#if !ukAny}<p class="sub">{$t("gp.langsNoUa")}</p>{/if}
            <ul class="chips">
              {#each langs as c}
                <li class="langc" class:ua={isUk(c)}>{#if isUk(c)}{@html icon("check", 13)}{/if}{langName(c)}{#if isSource(c)}<span class="tag">{$t("gp.source")}</span>{/if}</li>
              {:else}
                <li class="dim">{langScan ? $t("f.detectingLangs") : $t("gp.langsUnknown")}</li>
              {/each}
              {#if !ukAny}<li class="langc yours">{$t("gp.ukrainian")}<span class="tag">{$t("gp.yours")}</span></li>{/if}
            </ul>
          </article>

          {#if a.knownLoc?.length && verdict !== "fan"}
            <article class="card">
              <h3>{$t("gp.ready")}</h3>
              {#each a.knownLoc as k}
                <div class="kl"><span><b>{k.team}</b> · {$t("known.status." + k.status)}{#if k.progress != null} · {k.progress}%{/if}</span>
                  {#if k.url}<button class="sbtn btn-sm" on:click={() => openExternal(k.url)}>{$t("known.openCatalog")}</button>{/if}</div>
              {/each}
            </article>
          {/if}

          <article class="card">
            <h3>{$t("gp.tech")}</h3>
            <dl class="kv">
              <dt>{$t("f.engine")}</dt><dd>{engineLabel}{a.unity?.version ? " " + a.unity.version : ""}{a.godot?.godotVersion ? " " + a.godot.godotVersion : ""}</dd>
              {#if described}<dt>{$t("gp.plugin")}</dt><dd>{described.pluginName || described.plugin}{described.pluginVersion ? " v" + described.pluginVersion : ""}</dd>{/if}
              {#if a.unity?.scriptingBackend}<dt>{$t("gp.scripting")}</dt><dd>{a.unity.scriptingBackend}</dd>{/if}
              {#if a.localization?.system}<dt>{$t("f.system")}</dt><dd>{systemShown}</dd>{/if}
              {#if a.localization?.storage}<dt>{$t("f.storage")}</dt><dd>{a.localization.storage}</dd>{/if}
              {#if extracted && canInstall}<dt>{$t("gp.inGame")}</dt><dd>{pseudoIn ? $t("gp.chk.badge") : installed ? $t(installInfo?.separateLocale ? "gp.inGame.sep" : "gp.inGame.yes") : $t("gp.inGame.no")}
                <button class="gbtn btn-sm" on:click={() => openWork("game")}>{$t("gp.inGame.open")}</button></dd>{/if}
              <dt>{$t("gp.folder")}</dt><dd class="mono small">{a.root || $selected?.path}</dd>
            </dl>
          </article>
        </div>
      {/if}
     </div>

  </div>
</section>

<style>
  .gp { flex: 1; min-width: 0; min-height: 0; overflow: auto; display: flex; flex-direction: column; }
  /* cover: a dark media block in both themes (the art is a picture); ~a third of the window, never all of it */
  .hero { position: relative; flex: 0 0 auto; height: clamp(200px, calc(34vh / var(--z)), 460px); display: flex; align-items: flex-end;
    background: #14161b; border-bottom: 1px solid var(--border-soft); }
  .bg { position: absolute; inset: 0; overflow: hidden; }
  .art { position: absolute; inset: 0; background-size: cover; background-position: center 28%; }
  .scrim { position: absolute; inset: 0; background: linear-gradient(to top, rgba(10, 11, 14, .9) 0%, rgba(10, 11, 14, .45) 40%, rgba(10, 11, 14, 0) 72%),
    linear-gradient(to right, rgba(10, 11, 14, .5) 0%, rgba(10, 11, 14, 0) 50%); }
  .hero-in { position: relative; width: 100%; display: flex; align-items: flex-end; gap: 16px; padding: 0 32px 20px; color: #fff; }
  .title { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
  h1 { margin: 0; font-weight: 700; font-size: 34px; line-height: 1.1; letter-spacing: -.01em; color: #fff; text-shadow: 0 2px 18px rgba(0, 0, 0, .6); }
  .logo { display: block; width: auto; height: auto; max-width: min(460px, 100%); max-height: clamp(64px, calc(14vh / var(--z)), 160px);
    object-fit: contain; object-position: left bottom; filter: drop-shadow(0 2px 14px rgba(0, 0, 0, .55)); }
  .meta { color: rgba(255, 255, 255, .8); font-size: 13.5px; text-shadow: 0 1px 8px rgba(0, 0, 0, .6); }
  .hero-acts { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
  .hbtn { height: 36px; padding: 0 13px; display: inline-flex; align-items: center; gap: 7px; border-radius: var(--r-sm); cursor: pointer;
    border: 1px solid rgba(255, 255, 255, .22); background: rgba(14, 15, 19, .55); color: #fff; font: 500 13.5px var(--font-ui);
    backdrop-filter: blur(8px); filter: none; }
  .hbtn:hover { background: rgba(14, 15, 19, .78); border-color: rgba(255, 255, 255, .4); filter: none; }
  .hbtn.ic { width: 36px; padding: 0; justify-content: center; }
  .hbtn.play :global(svg) { color: var(--brand); }
  .pop-wrap { position: relative; }
  .menu { position: absolute; right: 0; top: calc(100% + 8px); z-index: 30; width: 290px; padding: 6px; display: flex; flex-direction: column;
    background: var(--card); border: 1px solid var(--border-strong); border-radius: var(--r-lg); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); color: var(--text); }
  .menu button { text-align: left; height: 34px; padding: 0 10px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text);
    font: 14px var(--font-ui); cursor: pointer; filter: none; }
  .menu button:hover:not(:disabled) { background: var(--hover); filter: none; }
  .menu button:disabled { opacity: .45; cursor: not-allowed; }
  .menu button.danger { color: var(--danger); }
  .menu hr { border: 0; border-top: 1px solid var(--border-soft); margin: 4px 2px; }
  .mnote { margin: 2px 10px 6px; font-size: 12px; line-height: 1.45; color: var(--text3); }
  .gp-body { padding: 24px 32px 40px; display: flex; flex-direction: column; gap: 16px; width: 100%; max-width: 1240px; container-type: inline-size; }
  .gp-body.wide { max-width: 2000px; }
  /* overview: one column → verdict | languages + facts (≥ 1000 px) → verdict | languages | facts (≥ 1750 px) */
  .ov { display: flex; flex-direction: column; gap: 16px; }
  .col-main, .col-side { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  @container (min-width: 1000px) {
    .ov { flex-direction: row; align-items: flex-start; }
    .col-main { flex: 1.7 1 0; }
    .col-side { flex: 1 1 0; min-width: 320px; }
  }
  @container (min-width: 1750px) {
    .col-side { flex: 2 1 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  }
  .busy { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--r-md); background: var(--info-bg);
    border: 1px solid var(--info-line); color: var(--info); font-size: 13.5px; }
  .busy .hint { color: var(--text3); margin-left: auto; font-size: 12px; }
  .spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--info-line); border-top-color: var(--info); animation: lf-spin .8s linear infinite; }
  .verdict { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 20px 22px; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
  .verdict h2, .card h2 { margin: 0; font-size: 21px; font-weight: 600; }
  .verdict p { margin: 0; color: var(--text2); line-height: 1.5; max-width: 760px; }
  .verdict .note, .card .note { color: var(--text3); font-size: 12.5px; }
  .acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
  /* the verdict's row holds page actions only: every button gets the main one's 40 px (styles.css), not 36 */
  .verdict .acts > button { height: 40px; padding: 0 18px; }
  .pkg { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px 14px; width: min(760px, 100%); }
  .pkg label { display: flex; flex-direction: column; gap: 5px; font-size: 13px; color: var(--text2); }
  .pkg label.full { grid-column: 1 / -1; }
  .pkg .field { height: 34px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 14px var(--font-ui); }
  .chk { display: flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--text2); }   /* the package's LBK tick */
  /* the package's tabs (as the editor's side tabs) and its variants' rows */
  .ptabs { display: flex; flex-wrap: wrap; border-bottom: 1px solid var(--border-soft); margin: 2px 0 4px; }
  .ptabs button { height: 40px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent;
    color: var(--text2); font: 500 13.5px var(--font-ui); cursor: pointer; filter: none; }
  .ptabs button:hover { color: var(--text); filter: none; }
  .ptabs button[aria-selected="true"] { color: var(--text); border-bottom-color: var(--brand); }
  .vars { display: flex; flex-direction: column; gap: 8px; width: min(1000px, 100%); }
  .vars h4 { margin: 4px 0 0; font-size: 14px; color: var(--text); }
  .vrow { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(280px, 2fr) auto auto auto; gap: 8px 12px; align-items: center; }
  .vrow .field { height: 34px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 14px var(--font-ui); min-width: 0; }
  .errline { color: var(--danger) !important; font-size: 13.5px; }
  .fromhist { margin-left: 8px; }
  .hday { display: grid; grid-template-columns: 140px 1fr; gap: 4px 14px; padding: 8px 0; border-top: 1px solid var(--border-soft); font-size: 13.5px; }
  .hday:first-of-type { border-top: 0; }
  .hday b { font-weight: 600; color: var(--text); }
  .hday ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; color: var(--text2); }
  .hday li.ev { color: var(--text); }
  .okline { color: var(--ok) !important; font-size: 13.5px; }
  .keyrow { display: flex; gap: 8px; width: min(640px, 100%); }
  .seg { width: 100%; height: 8px; border-radius: 999px; background: var(--hover); overflow: hidden; display: flex; }
  .seg span { height: 100%; }
  .s-proof { background: var(--ok); }
  .s-done { background: var(--brand); }
  /* progress per block of the text (roadmap B10) */
  /* width: 100% — in the card's column a grid shrinks to its content, and the bars' 1fr to its 80 px minimum */
  .blocks { display: grid; grid-template-columns: max-content minmax(80px, 1fr) max-content max-content; align-items: center; gap: 6px 12px;
    width: 100%; max-width: 760px; }
  .brow { display: contents; }
  .bname { font-size: 13px; color: var(--text); }
  .bbar { height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .bbar span { display: block; height: 100%; background: var(--brand); }
  .bnum { font: 12.5px var(--font-mono); color: var(--text2); font-variant-numeric: tabular-nums; text-align: right; }
  .bguess { font-size: 12px; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12.5px; color: var(--text2); }
  .legend i { display: inline-block; width: 9px; height: 9px; border-radius: 3px; margin-right: 6px; background: var(--hover); }
  .legend i.s-proof { background: var(--ok); } .legend i.s-done { background: var(--brand); }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--r-lg); padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .card.wide { width: 100%; }
  .card.muted { opacity: .75; }
  .card h3 { margin: 0; font-size: 15px; font-weight: 600; text-transform: none; letter-spacing: 0; color: var(--text); display: flex; align-items: center; gap: 8px; }
  .count { font-size: 12px; font-weight: 500; color: var(--text3); }
  .card p { margin: 0; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .sub { color: var(--text3) !important; font-size: 13px; }
  .chips { list-style: none; margin: 2px 0 0; padding: 0; width: 100%; display: flex; flex-wrap: wrap; gap: 6px; }
  .langc { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px; border-radius: 999px; font-size: 13px;
    white-space: nowrap; border: 1px solid var(--border); background: var(--field); color: var(--text); }
  .langc .tag { font-size: 11.5px; color: var(--text3); }
  .langc.ua { border-color: var(--ok-line); background: var(--ok-bg); color: var(--ok); }
  .langc.yours { border-color: var(--brand-line); background: var(--brand-bg); color: var(--brand-ink); }
  .langc.yours .tag { color: var(--brand-ink); opacity: .8; }
  .dim { color: var(--text3); }
  .small { font-size: 12px; }
  .checks { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 20px; color: var(--text2); font-size: 13.5px; line-height: 1.5; }
  .checks li { display: flex; align-items: flex-start; gap: 7px; }
  .checks li :global(svg) { flex: 0 0 auto; margin-top: 3px; color: var(--ok); }
  .kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; font-size: 13px; }
  .kv dt { color: var(--text3); }
  .kv dd { margin: 0; overflow-wrap: anywhere; }   /* a long path breaks where it must; words stay whole ("raw ex|tras") */
  .kl { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; font-size: 13.5px; }
  .actlist { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; margin-left: -10px; }
  .warnline { color: var(--warn) !important; font-size: 13px; }
  .diffline { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; width: 100%; padding: 8px 12px; margin-top: 4px; border-radius: var(--r-md);
    background: var(--info-bg); border: 1px solid var(--info-line); color: var(--text); font-size: 13.5px; }
</style>
