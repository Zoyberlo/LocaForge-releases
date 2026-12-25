<script>
  // Translation editor = the game workspace's "Translation" stage (redesign B4, board "4 · Переклад — редактор"): the
  // library collapses to a rail; one list of lines with a STATE each (untranslated / machine / translated / proofread /
  // needs attention / not for translation), filters with counts, one search with a scope, auto-translate behind a
  // popover with explicit options, a side panel for the selected line (key, where it lives, glossary terms, a machine
  // suggestion, proofreading) and for the AI review, keyboard flow (Ctrl+Enter, Ctrl+M, Alt+↓).
  // Media mode (ctx.media — a video's subtitles, src/media/): no game stages, rail or game actions; the way back is the
  // Video page (export lives there) and a line's context is its time.
  import { onMount, onDestroy, tick } from "svelte";
  import { get } from "svelte/store";
  import { t, langName, fmtNum } from "./lib/i18n.js";
  import { rpc, postJson, pollJob, getJson, postQuiet } from "./lib/api.js";
  import { editorCtx, view, inspectCurrent, selected, gameTab, games, projects, jobSet, jobEnd, autoEditor, mediaSel, settingsTab, setInstalledMark } from "./stores.js";
  import { isTranslatable } from "./lib/text.js";
  import { toast, notifyError, confirmDialog } from "./lib/notify.js";
  import { askPython, askCpp2il } from "./lib/python.js";
  import { fetchInstalled, runUninstall, changedText, runDiagnose, clearGame } from "./lib/gameActions.js";
  import { removalMessage } from "./lib/removal.js";
  import { followJob, unfollowJob } from "./lib/jobs.js";
  import { beginRun, runOf, runProgress, runLines, endRun, watchRun } from "./lib/autorun.js";
  import OllamaPanel from "./OllamaPanel.svelte";
  import GlossaryPane from "./GlossaryPane.svelte";
  import TextPane from "./TextPane.svelte";
  import TexturesPane from "./TexturesPane.svelte";
  import GamePane from "./GamePane.svelte";
  import { ended as gameJobEnded } from "./lib/gamejobs.js";
  import GameAvatar from "./GameAvatar.svelte";
  import { GLOSS_TYPES } from "./lib/gloss.js";
  import { getPref, setPref } from "./lib/prefs.js";
  import { resizer } from "./lib/resize.js";
  import { spell, spellGen, spellSupported, spellStart, spellDownload, spellWords, spellCheck, spellSuggest, spellLists as fetchSpellLists,
    spellAddWord, spellRemoveWord, spellIgnore } from "./lib/spell.js";
  import { spellmark } from "./lib/spellmark.js";
  import { withApostrophe } from "./lib/spelltext.js";
  import { checkProject, fixLine, defaultPolicy, POLICY_CHOICES, KINDS, SEVERITY, termPattern } from "@core/qa/checks.mjs";
  import ContextMenu from "./ContextMenu.svelte";
  import SpellAddDialog from "./SpellAddDialog.svelte";
  import SpellTermsDialog from "./SpellTermsDialog.svelte";
  import { stemOf, glossStemMap, groupSpelling, termOnlyLines, hasStem } from "./lib/spellgroups.js";
  import { modelsFor } from "./lib/spellmodels.js";
  import SpellWordsDialog from "./SpellWordsDialog.svelte";
  import ExchangeDialog from "./ExchangeDialog.svelte";
  import TmSearchDialog from "./TmSearchDialog.svelte";
  import ShotDialog from "./ShotDialog.svelte";
  import TeamPane from "./TeamPane.svelte";
  import ReplaceDialog from "./ReplaceDialog.svelte";
  import LineComments from "./LineComments.svelte";
  import { diffWords } from "./lib/tmdiff.js";
  import { groupName } from "./lib/groups.js";
  import { notRussian } from "@core/translate/russian.mjs";
  import { BLOCKS, classify, containerOf, effectiveRules, patternOf } from "@core/translate/blocks.mjs";
  import { isElementId } from "@core/translate/keys.mjs";
  import { markupParts, markupRe, marksTally } from "@core/translate/mask.mjs";
  import { formsIn } from "@core/qa/plural.mjs";
  import { swapRussianism } from "@core/qa/russianisms.mjs";
  import { parseHints, suggestionWords } from "@core/qa/ruhints.mjs";
  import { mergeReview } from "@core/translate/reviewmerge.mjs";
  import { findRegex, lineHasMatch, findMatches, nearestMatch, stepMatch, rangesIn, hitParts, snippet, matchesByGroup, tickMarks } from "./lib/find.js";

  const ctx = get(editorCtx) || {};
  const engineName = ctx?.analysis?.engine?.name || "";
  const isUnreal = engineName === "Unreal";
  const isUnity = engineName === "Unity";
  const isGodot = engineName === "Godot";
  const isDescribed = !!ctx?.analysis?.described;          // a game a plugin describes (roadmap D1)
  const isMedia = !!ctx.media;
  const REVIEW_JOB = "review:" + ctx.appid, TR_JOB = "translate:" + ctx.appid;

  let project = null, file = null, target = "uk";
  let busy = "", busyPct = 0, busyBar = false, failMsg = "", installed = false;   // busyBar: a job with a percent is running
  let trRun = null;                         // { done, total } while the game's auto-translate runs (lib/autorun.js — maybe another editor's)
  let save = { state: "", ok: true };
  let glossary = [], useGlossary = true;     // loaded here; edited in the Glossary tab (GlossaryPane, two-way bind)
  let glossOk = false;                       // the glossary was read from disk (loadGlossary) — a write waits for it
  // The editor's own Glossary tab (2026-12-12, the author: «глосарій треба винести з правого меню на окремий таб або і так
  // і так»): `mainView` "gloss" puts GlossaryPane in place of the lines, the whole width, with how many lines use each
  // term (`glossUses`); the side panel keeps its own Glossary tab. "lines" = the list as always.
  // the main area: the lines, or a tab in their place — Текст (`TextPane`), Глосарій, Текстури (`TexturesPane`), Гра
  // (`GamePane`: installing into the game); a page may open the editor on one (`ctx.view`, docs/PLAN-GAME-PAGE-2026-12.md
  // steps 1–2)
  const PANES = ["text", "textures", "game"];
  let mainView = PANES.includes(ctx.view) ? ctx.view : "lines", glossUses = null, glossUsesKey = "", glossUsesTimer = null;
  let showOllama = false;
  let skipTech = getPref("lf.skipTech", "1") !== "0";          // technical rows ({0}, HP, codes) → copy the source
  $: setPref("lf.skipTech", skipTech ? "1" : "0");
  // ctx.filter: open on a line state (the game page's "Review the changed lines" after a game update → "attention")
  let q = "", qScope = "all", filter = ctx.filter || "all", selId = null, panel = "row";
  // the search's options (lib/find.js): letter case, whole words, a regular expression, and «only matching lines» — the
  // list filtered as before 2026-12-13; off by default, the search marks the matches in a list that keeps every line
  let qCase = false, qWord = false, qRe = false, qOnly = false, findAt = -1, findFold = new Set(), findInput;
  let autoOpen = false, moreOpen = false, trScope = "all";
  let sugg = {}, suggBusy = null;           // machine suggestions for the side panel: "file\0key" → text
  // translation memory (roadmap B5): matches per line (file \0 key → [match]); the search across games and find & replace
  // dialogs (their opening text; null = closed); repeats filled on save (Settings)
  let tmSeen = {}, tmSearchQ = null, replaceQ = null;
  const repeatsOn = getPref("lf.repeats", "1") !== "0";
  // blocks of the text (roadmap B10): the translator's rules and a description's defaults come from the server; the lines
  // are classified here with the same module (@core/translate/blocks.mjs), once per project / rules (blockData memo)
  let blockOwn = { containers: {}, lines: {}, patterns: {} }, blockDefaults = {}, blockSel = "all", trBlockOnly = true;
  let blockMemo = null;
  // roadmap B6: comments and questions per line ("file\0key" → thread), a line's history (fetched per selected line),
  // the shortcuts list (F1); the name comments are signed with (Settings → General)
  let userName = getPref("lf.userName", "");                  // the Team tab may set it (B9)
  let comments = {}, cmDraft = "", histSeen = {}, histGen = 0, histTimer, showKeys = false, stageEdit = null;
  let sticky = new Set();                   // lines edited under a filter stay visible until the filter changes
  let rowsEl;

  // Summary of what's currently extracted → the Inspector page's "① what we have now" block.
  $: inspectorCurrent = project ? {
    total: project.files.reduce((n, f) => n + f.entries.length, 0),
    system: project.system || "",
    sample: (project.files.find((f) => f.entries.length)?.entries || []).slice(0, 5).map((e) => e.source),
  } : null;
  const targets = ["uk", "pl", "de", "fr", "es", "it", "pt", "cs", "ja", "ko", "zh-Hans"];

  // ── translation engine: "google", "deepl", an AI engine with the user's key — "gemini:<model>" · "claude:<model>" ·
  // "openai:<model>" (keys and models: Settings) — or "ollama:<model>" ──
  const LLM = ["gemini", "claude", "openai"];
  const LLM_NAME = { gemini: "Gemini", claude: "Claude", openai: "GPT" };
  let trEngine = getPref("lf.trEngine", "google");
  let ollamaList = [], mtKeys = { gemini: { set: false }, deepl: { set: false }, claude: { set: false }, openai: { set: false } };
  const cloudModel = { gemini: getPref("lf.geminiModel", "gemini-3.5-flash-lite"), claude: getPref("lf.claudeModel", "claude-opus-5-5"), openai: getPref("lf.openaiModel", "gpt-6.1-sol") };
  $: setPref("lf.trEngine", trEngine);
  $: isOllama = trEngine.startsWith("ollama:");
  $: llmKind = LLM.find((k) => trEngine.startsWith(k + ":")) || "";   // an AI engine: it reads the context and the glossary itself
  $: isCloud = !!llmKind || trEngine === "deepl";      // a quota and a key: a refusal stops the run (see translateFile)
  $: mtName = isOllama ? trEngine.slice(7) : llmKind ? `${LLM_NAME[llmKind]} · ${trEngine.slice(llmKind.length + 1)}` : trEngine === "deepl" ? "DeepL" : "Google";
  // The model that fixes gender after Google (the hybrid: Google words the text, a local model fixes the endings around
  // named characters) — unless Settings turned that off.
  const genderFix = getPref("lf.genderFix", "1") !== "0";
  $: fixModel = isOllama ? trEngine.slice(7) : (genderFix ? ollamaList[0] || "" : "");
  // ── the AI helper (roadmap B8): who finds the glossary's terms and does the AI review — Settings' pick `lf.aiEngine`:
  // "" = auto, "ollama", or an AI engine with its key. Auto = a local model when one is installed (the glossary: the
  // translation model, else the first; the review: the STRONGEST, by parameter size — small models rubber-stamp
  // everything), else the translation engine when it's an AI one, else the first AI engine with a key ──
  const aiPref = getPref("lf.aiEngine", "");
  const paramSize = (name) => { const m = /(\d+(?:\.\d+)?)\s*b/i.exec(name || ""); return m ? parseFloat(m[1]) : 0; };
  $: biggestModel = [...ollamaList].sort((a, b) => paramSize(b) - paramSize(a))[0] || "";
  $: cloudAi = aiCloud(aiPref, mtKeys, llmKind, trEngine, ollamaList.length);
  $: glossAi = cloudAi || (isOllama ? trEngine : ollamaList[0] ? "ollama:" + ollamaList[0] : "");
  $: reviewAi = cloudAi || (biggestModel ? "ollama:" + biggestModel : "");
  $: reviewTier = !reviewAi.startsWith("ollama:") ? "cloud" : paramSize(biggestModel) >= 20 ? "strong" : paramSize(biggestModel) >= 8 ? "medium" : "weak";
  /** The AI engine the helper uses ("claude:<model>"), or "" = a local model / none. */
  function aiCloud(pref, keys, kind, engine, local) {
    if (pref === "ollama") return "";
    const spec = (k) => k + ":" + (k === kind ? engine.slice(k.length + 1) : cloudModel[k]);
    if (LLM.includes(pref)) return keys[pref]?.set ? spec(pref) : "";
    if (local) return "";
    if (kind && keys[kind]?.set) return spec(kind);
    const k = LLM.find((x) => keys[x]?.set);
    return k ? spec(k) : "";
  }
  const aiName = (spec) => { const k = LLM.find((x) => spec.startsWith(x + ":")); return k ? `${LLM_NAME[k]} · ${spec.slice(k.length + 1)}` : spec.slice(7); };
  // the glossary goes into an AI engine's own prompt; DeepL takes the terms that have a translation (a DeepL glossary);
  // Google gets it through the local model's gender fix
  $: glossTerms = trEngine === "deepl" ? glossary.filter((g) => g.translation).length : glossary.length;
  $: glossUsable = glossTerms > 0 && (!!llmKind || trEngine === "deepl" || !!fixModel);
  function trParams() {
    if (llmKind) return { provider: llmKind, model: trEngine.slice(llmKind.length + 1), appid: ctx.appid, useGlossary: useGlossary && glossUsable };
    if (trEngine === "deepl") return { provider: "deepl", model: "", appid: ctx.appid, useGlossary: useGlossary && glossUsable };
    return { provider: isOllama ? "ollama" : "google", model: fixModel, appid: ctx.appid, useGlossary: useGlossary && glossUsable };
  }
  async function loadKeys() {
    try { mtKeys = await getJson("/api/mt-keys"); } catch { /* the server is away */ }
    if ((llmKind && !mtKeys[llmKind]?.set) || (trEngine === "deepl" && !mtKeys.deepl?.set)) trEngine = "google";   // the key was removed
  }
  async function loadBlocks() {
    try {
      const r = await getJson(`/api/blocks?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(target)}`);
      blockOwn = { containers: {}, lines: {}, patterns: {}, ...(r.own || {}) }; blockDefaults = r.defaults || {};
    } catch { /* no rules yet: the lines are classified from the game alone */ }
  }
  // the translator moves one line, a whole container (table / namespace / category / group), or every container named like
  // it with any number in place of its numbers (`pattern`, "STBL_e#"), into a block; "" = auto
  async function setBlock(kind, id, block) {
    try { blockOwn = (await postJson("/api/blocks", { appid: ctx.appid, [kind]: id, block: block || null })).own; }
    catch (e) { notifyError(e.message); }
  }
  // `glossOk`: the list on disk was read. Until then nothing writes the glossary: a save posts the WHOLE list and the
  // server replaces the file with it, so a failed read taken for an empty glossary wiped every term on the next "+
  // glossary" or Glossary-tab edit (inventory 7, code-only; DEF-109). → true when read
  async function loadGlossary() {
    try { glossary = (await getJson(`/api/glossary?appid=${encodeURIComponent(ctx.appid)}`)).terms || []; glossOk = true; return true; }
    catch { return false; }
  }
  async function loadOllama() {
    try {
      const d = await getJson("/api/ollama-models");
      ollamaList = d.models || [];
      if (trEngine.startsWith("ollama:") && !ollamaList.includes(trEngine.slice(7))) trEngine = "google";
    } catch { ollamaList = []; }
  }

  // ── lines: group, search, filters ──
  // ONE list over the game (docs/EDITOR-AUDIT-2026-12.md, phase 1): `file` = a picked group, or ALL = every group (the
  // default when there are several); `cur` = the picked group or null; `scope` = the groups listed. A line is
  // `lk(file, key)` everywhere — the same key can live in two groups — and an action on a line uses ITS group
  // (`fileOf(entry)`), never the picked one.
  const ALL = "\u0000all";
  $: cur = file && file !== ALL ? project?.files.find((f) => f.file === file) || null : null;
  $: scope = project ? (cur ? [cur] : project.files) : [];
  // entry → its group and "file\0key" → { f, e, i }, built once per loaded project (a save mutates entries in place)
  let lineMemo = { files: null, owner: new WeakMap(), byId: new Map() };
  $: lineIx = lineIndex(project?.files);
  function lineIndex(files) {
    if (lineMemo.files === files) return lineMemo;
    // `n` = the line's number across the WHOLE game, in the order shown (the author, 2026-12-13: a number that started at 1
    // in every group «тільки з толку збивало») — it stays with the line whatever the filter, the search or the group
    const owner = new WeakMap(), byId = new Map();
    let n = 0;
    for (const f of files || []) f.entries.forEach((e, i) => { owner.set(e, f.file); byId.set(`${f.file}\u0000${e.key}`, { f, e, i, n: ++n }); });
    lineMemo = { files, owner, byId, count: n };
    return lineMemo;
  }
  const fileOf = (e) => (e ? lineIx.owner.get(e) ?? null : null);
  // Twins: lines of one group with the same source (Until Then's "May" — MONTH_MAY and MONTH_SHORT_MAY, which the game's
  // own translators wrote differently). Such a row shows its key, the one thing that tells it from its twin — only a
  // key that says something: not a text key, an element id (a name the game's files never spell out), a long hex id /
  // GUID or the text itself. group → the sources it has more than once, once per loaded project.
  $: twins = twinsOf(project?.files);
  function twinsOf(files) {
    const out = new Map();
    for (const f of files || []) {
      const n = new Map();
      for (const e of f.entries) n.set(e.source, (n.get(e.source) || 0) + 1);
      const many = new Set();
      for (const [s, c] of n) if (c > 1) many.add(s);
      if (many.size) out.set(f.file, many);
    }
    return out;
  }
  const sayingKey = (key, source) => {
    const k = String(key ?? "");
    return !!k && k.length <= 80 && !k.startsWith("txt_") && !isElementId(k) && !/^[0-9a-f-]{16,}$/i.test(k)
      && k.trim().toLowerCase() !== String(source ?? "").trim().toLowerCase();
  };
  const twinKey = (tw, fl, e) => (tw.get(fl)?.has(e.source) && sayingKey(e.key, e.source) ? e.key : "");
  // the AI review's flags per group (`flagOf`): the group a review runs on keeps them in `reviews`, the others in the
  // saved `allReviews` — so a flag shows on its own group's rows wherever they are listed
  $: savedFlags = flagMaps(allReviews);
  function flagMaps(all) {
    const out = {};
    for (const [f, d] of Object.entries(all || {})) out[f] = issueMap(d?.issues);
    return out;
  }
  // a flag = { issue, fix?, code?, p? } — `code` + `p` = an instant check's finding, worded here (`rev.code.<code>`); the
  // model's own `issue` is its words (English: the cloud prompt asks for it — inventory 7 #14)
  function issueMap(list) { const m = {}; for (const it of list || []) if (it?.key != null) { const { key, ...v } = it; m[key] = v; } return m; }
  function flagText(tr, f) {
    const k = "rev.code." + f?.code, s = f?.code ? tr(k, f.p || {}) : "";
    return s && s !== k ? s : f?.issue || "";
  }
  const flagOf = (rv, rvFile, saved, f, key) => (f === rvFile ? rv[key] : saved[f]?.[key]) || null;
  // REACTIVE closures that name their inputs (q, qScope / filter, the flags): Svelte only re-runs `rows` when a
  // dependency it can SEE changes — a plain const closing over them made the search filter nothing (decisions.md).
  // The search = the query as a RegExp with its options (lib/find.js; "everywhere" ⊇ "key and context" — inventory 7 #14).
  $: finder = findRegex(q, { caseSensitive: qCase, word: qWord, regex: qRe });
  $: matchRow = ((re, scope) => (re ? (e) => lineHasMatch(e, re, scope) : () => true))(finder.re, qScope);
  const anyRow = () => true;
  $: pass = ((fl, rv, rvFile, saved, sp, q, cm, tm, ig) => (e, file) => fl === "empty" ? !hasTr(e) && !e.skip
    : fl === "mt" ? !!(e.mt && hasTr(e) && !e.skip)
    : fl === "proof" ? !!(hasTr(e) && !e.skip && (e.proof || []).some(Boolean))
    : fl === "attention" ? !e.skip && !!(flagOf(rv, rvFile, saved, file, e.key) || ((e.stale || e.changed) && hasTr(e)))
    : fl === "blank" ? !!e.blank && !e.skip
    : fl === "questions" ? hasOpenQ(cm, file, e.key)
    : fl === "problems" ? !e.skip && (qaOf(q, file, e.key).length > 0 || !!sp[lk(file, e.key)])
    : fl.startsWith("qa:") ? hasKind(q, sp, file, e, fl.slice(3), ig)
    : fl.startsWith("sp:") ? !e.skip && hasStem(sp[lk(file, e.key)], fl.slice(3))
    : fl === "mine" ? !!tm.me && tm.assign?.[lk(file, e.key)] === tm.me.id
    : fl === "mystage" ? myStage(tm, e)
    : fl === "mentions" ? mentionsMe(cm, file, e.key, tm)
    : fl === "skip" ? !!e.skip : true)(filter, reviews, reviewedFile, savedFlags, spellShown, qa, comments, team, qaIgnore);
  // the team's filters (roadmap B9): my lines; the lines waiting for a stage I do (the stage before it ticked — or, for the
  // first stage, a translation); the open comments that name me (@my name)
  const myRounds = (tm) => Object.entries(tm.stageOwners || {}).filter(([, id]) => id && id === tm.me?.id).map(([r]) => Number(r));
  const myStage = (tm, e, rounds = myRounds(tm)) => hasTr(e) && !e.skip && rounds.some((r) => !(e.proof || [])[r] && (r === 0 || !!(e.proof || [])[r - 1]));
  const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionsMe = (cm, fl, key, tm) => !!tm.me?.name && (cm[`${fl}\u0000${key}`] || []).some((x) => !x.resolved && new RegExp(`@${reEsc(tm.me.name)}(?![\\p{L}\\p{N}])`, "iu").test(x.text));
  /** A comment's text with the team's @names marked: [{ t, m }]. */
  function mentionParts(text, members) {
    const names = (members || []).map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!names.length) return [{ t: text }];
    const re = new RegExp(`(@(?:${names.map(reEsc).join("|")}))(?![\\p{L}\\p{N}])`, "iu");
    return String(text).split(re).map((t, i) => ({ t, m: i % 2 === 1 })).filter((p) => p.t !== "");   // the names at the odd places
  }
  $: blockRules = effectiveRules(blockDefaults, blockOwn);
  $: blk = blockData(project?.files, blockRules);
  // → { ix: Map("file\0key" → {block, by}), counts: {block: n}, sizes: {container: n}, likes: {pattern: {tables, lines, ex}} }
  function blockData(files, rules) {
    if (!files) return { ix: new Map(), counts: {}, sizes: {}, likes: {} };
    if (blockMemo && blockMemo.files === files && blockMemo.rules === rules) return blockMemo.data;
    const ix = classify(files, rules), counts = {}, sizes = {}, likes = {};
    for (const v of ix.values()) counts[v.block] = (counts[v.block] || 0) + 1;
    for (const f of files) for (const e of f.entries) { const c = containerOf(f.file, e); sizes[c] = (sizes[c] || 0) + 1; }
    for (const [c, n] of Object.entries(sizes)) {
      const p = patternOf(c);
      if (!p) continue;
      const l = (likes[p] ||= { tables: 0, lines: 0, ex: [] });
      l.tables++; l.lines += n;
      if (l.ex.length < 3) l.ex.push(c);
    }
    blockMemo = { files, rules, data: { ix, counts, sizes, likes } };
    return blockMemo.data;
  }
  $: inBlock = ((sel, ix) => (sel === "all" ? () => true : (fl, e) => ix.get(`${fl}\u0000${e.key}`)?.block === sel))(blockSel, blk.ix);
  $: trBlock = trBlockOnly && blockSel !== "all" ? blockSel : null;
  // the rows listed: { f, e, i (its place in its group), id } — every group of the scope, in order
  $: rows = listRows(scope, pass, qOnly ? matchRow : anyRow, inBlock, sticky);   // the search filters only with «only matching lines»
  function listRows(files, ok, match, inBlk, keep) {
    const out = [];
    for (const f of files) f.entries.forEach((e, i) => {
      const id = `${f.file}\u0000${e.key}`;
      if ((ok(e, f.file) || keep.has(id)) && match(e) && inBlk(f.file, e)) out.push({ f, e, i, id });
    });
    return out;
  }
  // the chips count the scope; a chip shows when the GAME has such lines (a group without questions used to hide the
  // Questions chip though the game had 66 — the audit's finding #2)
  $: counts = countAll(scope, reviews, reviewedFile, savedFlags, comments, team, qa, spellShown);
  $: gameCounts = cur && project ? countAll(project.files, reviews, reviewedFile, savedFlags, comments, team, qa, spellShown) : counts;
  function countAll(files, rv, rvFile, saved, cm, tm, q, sp) {
    const c = { all: 0, empty: 0, mt: 0, proof: 0, attention: 0, questions: 0, skip: 0, blank: 0, mine: 0, mystage: 0, mentions: 0, problems: 0 };
    const rounds = tm?.linked ? myRounds(tm) : [];
    for (const f of files) for (const e of f.entries) {
      c.all++;
      const id = lk(f.file, e.key);
      if (hasOpenQ(cm, f.file, e.key)) c.questions++;
      if (tm?.linked) {
        if (tm.me && tm.assign?.[id] === tm.me.id) c.mine++;
        if (rounds.length && myStage(tm, e, rounds)) c.mystage++;
        if (cm[id] && mentionsMe(cm, f.file, e.key, tm)) c.mentions++;
      }
      if (e.skip) { c.skip++; continue; }
      if (qaOf(q, f.file, e.key).length || sp[id]) c.problems++;
      if (!hasTr(e)) c.empty++;
      else { if (e.mt) c.mt++; if ((e.proof || []).some(Boolean)) c.proof++; if (e.blank) c.blank++; }
      if (flagOf(rv, rvFile, saved, f.file, e.key) || ((e.stale || e.changed) && hasTr(e))) c.attention++;
    }
    return c;
  }
  const hasOpenQ = (cm, fl, key) => (cm[`${fl}\u0000${key}`] || []).some((x) => x.kind === "question" && !x.resolved);
  $: FILTERS = [["all", $t("ed.f.all")], ["empty", $t("ed.f.empty")], ["mt", $t("ed.f.mt")], ["proof", $t("ed.f.proof")],
    ["attention", $t("ed.f.attention")], ["questions", $t("ed.f.questions")], ["problems", $t("ed.f.problems")], ["skip", $t("ed.f.skip")], ["blank", $t("ed.f.blank")],
    ...(team.linked ? [["mine", $t("ed.f.mine")], ...(myRounds(team).length ? [["mystage", $t("ed.f.mystage")]] : []), ["mentions", $t("ed.f.mentions")]] : [])];
  const STRIPED = ["empty", "mt", "proof", "attention", "skip"];   // the state chips: a dot in the colour of the rows' stripe
  // Render a window of rows: thousands of textareas at once froze the page (decisions.md → "Editor rows are paginated").
  let pageLimit = 200;
  // a search that doesn't filter keeps the page: `$:` re-runs on every name it mentions, so the query goes through a key
  // that stays "" (a string equal to the last one invalidates nothing) while «only matching lines» is off
  $: pageKey = qOnly ? [q, qScope, qCase, qWord, qRe].join("\u0001") : "";
  $: resetPage(file, pageKey, filter);
  function resetPage() { pageLimit = 200; sticky = new Set(); }
  $: visible = rows.slice(0, pageLimit);
  function infiniteScroll(node) {
    const onScroll = () => { if (node.scrollTop + node.clientHeight >= node.scrollHeight - 800 && visible.length < rows.length) pageLimit += 200; };
    node.addEventListener("scroll", onScroll, { passive: true });
    return { destroy() { node.removeEventListener("scroll", onScroll); } };
  }
  // A query or a block with no line in this group jumps to the first group that has one. Called after a tick: the
  // matchers (matchRow, inBlock) are reactive and only follow the new query once Svelte has flushed — called at once,
  // the jump used the previous query (a pasted query never jumped).
  // A picked group with nothing for the filter jumps too (all groups listed: nothing to jump to).
  function jumpToMatch() {
    if ((!q.trim() && blockSel === "all" && filter === "all") || !project || !cur) return;
    const has = (f) => f.entries.some((e) => pass(e, f.file) && matchRow(e) && inBlock(f.file, e));
    if (has(cur)) return;
    const hit = project.files.find(has);
    if (hit) file = hit.file;
  }
  function pickFilter(id) { filter = id; tick().then(jumpToMatch); }
  // the group list counts what the search, the block AND the filter leave in each group
  $: groupHits = (q.trim() || blockSel !== "all" || filter !== "all") && project
    ? Object.fromEntries(project.files.map((f) => [f.file, f.entries.filter((e) => pass(e, f.file) && matchRow(e) && inBlock(f.file, e)).length])) : null;
  $: allHits = groupHits ? Object.values(groupHits).reduce((a, b) => a + b, 0) : 0;
  // what a group's header counts: the lines LISTED (the block, the filter, and the search only with «only matching lines»)
  $: listedHits = !groupHits ? null : qOnly || !q.trim() ? groupHits
    : blockSel === "all" && filter === "all" ? null
      : Object.fromEntries(project.files.map((f) => [f.file, f.entries.filter((e) => pass(e, f.file) && inBlock(f.file, e)).length]));
  // ── the search as Ctrl+F (the author, 2026-12-13 — variants B + C on the design canvas): every match in the listed rows,
  // the current one (`findAt`), Enter / F3 to the next, the marks beside the scrollbar, the side panel's «Знайдено» ──
  $: matches = findMatches(rows, finder.re, qScope);
  let findKey = "", findId = null;    // findId = the current match's line, kept apart from the reactive `curMatch`
  // findAt as the statement's own result (not set inside onMatches): Svelte then orders `curMatch` after it — an
  // assignment inside a called function is invisible to the order, and `curMatch` kept the previous query's match
  $: findAt = onMatches(matches, [q, qScope, qCase, qWord, qRe, qOnly].join("\u0001"));
  $: curMatch = findAt >= 0 ? matches[findAt] || null : null;
  // a new query (or option) starts at the first match from the current one's line — else the selected line's — on, as a
  // browser's find does while you type; an edit that changes the matches keeps the place
  function onMatches(list, key) {
    if (key === findKey) return Math.min(findAt, list.length - 1);
    findKey = key;
    const anchor = findId ?? selId, from = anchor != null ? rows.findIndex((r) => r.id === anchor) : -1;
    const at = nearestMatch(list, Math.max(0, from));
    let lines = 0, last = null;
    for (const m of list) if (m.id !== last) { lines++; last = m.id; }
    const curFile = at >= 0 ? rows[list[at].ri]?.f.file : null;   // a long list: only the current match's group open
    findFold = lines > 300 ? new Set(rows.map((r) => r.f.file).filter((f) => f !== curFile)) : new Set();
    // revealed after this flush: `pageLimit` set while the reactive statements run isn't seen by `visible`, run already
    if (at >= 0) tick().then(() => { if (findAt === at && findKey === key) revealMatch(at); });
    else if (!q.trim() && panel === "find") panel = "row";
    return at;
  }
  async function revealMatch(i) {
    const m = matches[i];
    if (!m) return;
    findId = m.id;
    if (m.ri >= pageLimit) pageLimit = m.ri + 50;
    const g = rows[m.ri]?.f.file;
    if (findFold.has(g)) { findFold.delete(g); findFold = findFold; }
    await tick();
    const el = rowsEl?.querySelector(`[data-rid="${domId(m.id)}"]`);
    if (el && rowsEl) {
      const a = el.getBoundingClientRect(), b = rowsEl.getBoundingClientRect();
      if (a.top < b.top + 40 || a.bottom > b.bottom) el.scrollIntoView({ block: "center" });
    }
    sideEl?.querySelector(".fline.cur")?.scrollIntoView({ block: "nearest" });
  }
  function findStep(d) { if (matches.length) { findAt = stepMatch(matches.length, findAt, d); revealMatch(findAt); } }
  function findGo(i) { findAt = i; revealMatch(i); }
  // Esc in the search: into the current match's line — selected, its field focused, the match selected in it
  async function findEnter() {
    const m = curMatch;
    if (!m) return;
    await focusId(m.id);
    const ta = rowsEl?.querySelector(`textarea.tgt[data-id="${domId(m.id)}"]`);
    if (ta && document.activeElement === ta && m.field === "target") ta.setSelectionRange(m.s, m.e);
  }
  function onFindKey(ev) {
    if (ev.key === "Enter") { ev.preventDefault(); findStep(ev.shiftKey ? -1 : 1); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); findEnter(); }
    else if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ["KeyC", "KeyW", "KeyR"].includes(ev.code)) {   // as VS Code
      ev.preventDefault();
      if (ev.code === "KeyC") qCase = !qCase; else if (ev.code === "KeyW") qWord = !qWord; else qRe = !qRe;
    }
  }
  $: findCounts = countFound(matches, rows);
  function countFound(list, rws) {
    let lines = 0, last = null;
    const groups = new Set();
    for (const m of list) if (m.id !== last) { lines++; last = m.id; groups.add(rws[m.ri]?.f.file); }
    return { lines, groups: groups.size };
  }
  $: findGroups = panel === "find" ? matchesByGroup(matches, rows) : [];
  $: findLines = findGroups.reduce((a, g) => a + g.lines.length, 0);
  const FIND_LIST_MAX = 200;          // lines listed per group in the side panel (the rest: the arrows, the marks)
  const FIND_FIELD = { key: "find.f.key", ctx: "find.f.ctx", speaker: "find.f.speaker", listener: "find.f.listener", scene: "find.f.scene", note: "find.f.note" };
  const snippetOf = (m) => snippet(String(rows[m.ri]?.e?.[m.field] ?? ""), m.s, m.e);
  // a row's source with the matches: its markup parts (the chips), each text piece cut around them — null without a match;
  // kept per query (every row asks again when the current match moves; the same answer = nothing redrawn)
  let foundMemo = { re: null, map: new Map() };
  function srcFound(s, re, cur) {
    if (foundMemo.re !== re) foundMemo = { re, map: new Map() };
    const k = `${cur}\u0001${s}`;
    if (!foundMemo.map.has(k)) foundMemo.map.set(k, cutFound(String(s ?? ""), re, cur));
    return foundMemo.map.get(k);
  }
  function cutFound(s, re, cur) {
    const ranges = re ? rangesIn(s, re) : [];
    if (!ranges.length) return null;
    let base = 0;
    return srcParts(s).map((p) => {
      const b = base;
      base += p.t.length;
      if (p.mk) return { ...p, hit: ranges.some((x) => x.s < base && x.e > b), cur: ranges.some((x) => x.s === cur && x.s < base && x.e > b) };
      return { ...p, segs: hitParts(p.t, ranges, cur, b) };
    });
  }
  $: gameDone = project ? project.files.reduce((n, f) => n + f.entries.filter(hasTr).length, 0) : 0;

  $: totals = projectTotals(project);
  function projectTotals(p) {
    let total = 0, done = 0;
    for (const f of p?.files || []) for (const e of f.entries) { if (e.skip && !hasTr(e)) continue; total++; if (hasTr(e)) done++; }
    return { total, done, pct: total ? Math.round((done / total) * 100) : 0 };
  }
  // lines auto-translate would take; `block` (B10) = only that block's
  // (`ix` = blk.ix named in a template / $: line, so the count is read again when the blocks change)
  const wanted = (f, e, block, ix) => !hasTr(e) && !e.skip && (!block || ix.get(`${f.file}\u0000${e.key}`)?.block === block);
  const todo = (f, block = null, ix = blk.ix) => f.entries.filter((e) => wanted(f, e, block, ix)).length;
  $: autoCount = project ? (trScope === "file" && cur ? todo(cur, trBlock, blk.ix) : project.files.reduce((n, f) => n + todo(f, trBlock, blk.ix), 0)) : 0;
  $: rounds = project?.proofRounds || 0;
  // the languages the text could be translated from — never Russian (@core/translate/russian.mjs)
  $: sources = project ? notRussian(project.locales?.length ? project.locales : (ctx.analysis?.localization?.locales?.length ? ctx.analysis.localization.locales : [project.source || "en"])) : [];

  // ── the selected line ──
  // `selId` = "file\0key". A line outside the scope (another group picked) shows the first line listed, else the scope's
  // first (derived, not assigned: assigning selId here is a cycle).
  $: selAt = selLine(lineIx, selId, scope, rows);
  function selLine(ix, id, files, list) {
    const hit = id != null ? ix.byId.get(id) : null;
    if (hit && files.includes(hit.f)) return hit;
    if (list[0]) return list[0];
    const f = files.find((x) => x.entries.length);
    return f ? { f, e: f.entries[0], i: 0 } : null;
  }
  $: sel = selAt?.e || null;
  $: selFile = selAt?.f.file ?? null;
  $: selNow = selAt ? lk(selAt.f.file, selAt.e.key) : null;
  // a row's id in the DOM (focus, insertMark, the team's "being typed" guard): CSS.escape turns \0 into U+FFFD
  const domId = (id) => encodeURIComponent(id);

  // ── translation memory (roadmap B5): matches for the selected line from every game, fetched once per line; a save
  // clears them and bumps `tmGen` (the memory changed) — the reactive line names tmGen, never tmSeen, which loadTm fills ──
  let tmTimer, tmGen = 0;
  $: tmWant = panel === "row" && sel && !sel.skip ? sel : null;
  $: if (tmWant) loadTm(selFile, tmWant, tmGen);
  function loadTm(f, entry) {
    const id = `${f}\u0000${entry.key}`;
    if (id in tmSeen) return;
    clearTimeout(tmTimer);
    tmTimer = setTimeout(async () => {
      let list = [];
      try {
        list = (await postJson("/api/tm/match", { appid: ctx.appid, locale: target, text: entry.source, file: f, key: entry.key, limit: 5,
          context: { speaker: entry.speaker || "", listener: entry.listener || "" } })).matches || [];
      } catch { /* no memory → "no similar lines" */ }
      tmSeen = { ...tmSeen, [id]: list };
    }, 150);
  }
  function tmChanged() { tmSeen = {}; tmGen++; histSeen = {}; histGen++; }   // a save also adds to the line's history

  // ── a line's history (roadmap B6): its versions with time and origin, fetched once per selected line (as tmSeen) ──
  $: histWant = panel === "row" && sel && !isMedia ? sel : null;
  $: if (histWant) loadHist(selFile, histWant, histGen);
  function loadHist(f, entry) {
    const id = `${f}\u0000${entry.key}`;
    if (id in histSeen) return;
    clearTimeout(histTimer);
    histTimer = setTimeout(async () => {
      let list = [];
      try {
        list = (await getJson(`/api/history?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(target)}&file=${encodeURIComponent(f)}&key=${encodeURIComponent(entry.key)}`)).versions || [];
      } catch { /* no history → "not known" */ }
      histSeen = { ...histSeen, [id]: list };
    }, 200);
  }
  $: histNow = sel ? histSeen[`${selFile}\u0000${sel.key}`] || null : null;
  const ENGINES = { google: "Google", gemini: "Gemini", deepl: "DeepL", claude: "Claude", openai: "GPT" };
  const originLabel = (tr, o) => (String(o).startsWith("mt:") ? tr("or.mt", { e: ENGINES[o.slice(3)] || tr("or.local") })
    : o === "mt" ? tr("or.mtAny")                                    // no engine named (another client) — no raw "{e}"
    : String(o).startsWith("team:") ? tr("or.team", { name: teamName(o.slice(5)) })
    : String(o).startsWith("agent:") ? tr("or.agent", { name: o.slice(6) })      // an outside AI agent's line (roadmap G)
    : tr("or." + (o || "unknown")));
  const when = (ms) => new Date(ms).toLocaleString($t("num.locale"), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  // a machine's version comes back as Machine: an engine's (`mt:<engine>`, a bare `mt` from another client), the memory's
  // insert (`tm` — always Machine, insertTm) and an outside agent's. A `copy` or a `repeat` can be either: the history
  // doesn't say, so it comes back as the translator's own (inventory 7 #14)
  const machineOrigin = (o) => /^(mt|agent):/.test(String(o)) || o === "mt" || o === "tm";
  function restoreVersion(entry, v) { saveTarget(entry, v.v, { mt: machineOrigin(v.o), origin: "restore", blank: !!v.b && !v.v }); }

  // ── comments and questions on a line (roadmap B6), signed with the name from Settings ──
  async function loadComments() {
    try { comments = (await getJson(`/api/comments?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(target)}`)).lines || {}; }
    catch { comments = {}; }
  }
  async function commentOp(entry, op) {
    try {
      const fl = fileOf(entry);
      const r = await postJson("/api/comments", { appid: ctx.appid, locale: target, file: fl, key: entry.key, ...op });
      const id = lk(fl, entry.key), next = { ...comments };
      if (r.thread?.length) next[id] = r.thread; else delete next[id];
      comments = next;
      if (filter !== "all") sticky = new Set(sticky).add(id);   // answered under "Questions": stays listed until the filter changes
      return true;
    } catch (e) { notifyError(e.message); return false; }
  }
  async function addComment(entry, kind) {
    const text = cmDraft.trim();
    if (text && (await commentOp(entry, { add: { text, kind, author: userName } }))) cmDraft = "";
  }
  async function removeComment(entry, c) { if (await confirmDialog($t("cm.removeConfirm"))) commentOp(entry, { remove: c.id }); }
  const openQs = (thread) => (thread || []).filter((c) => c.kind === "question" && !c.resolved);
  // "Reply…" under a question in the list: the line's thread (first in the Line tab) with the box focused
  async function replyTo(id) {
    selId = id; panel = "row";
    await tick();
    const box = document.querySelector(".side .cmnew");
    if (box) { box.focus(); box.scrollIntoView({ block: "nearest" }); }
  }
  $: tmNow = sel ? tmSeen[`${selFile}\u0000${sel.key}`] || null : null;
  // A repeat (this game, 100 %, the same speaker and listener) goes in in the state of the line it came from; anything else
  // — another game, another speaker, a near match — as "Machine": it wants a look (the author's call, 2026-10-09).
  // roadmap B12 from the window: the AI helper (the review's, the strongest) gives up to 3 variants of the line — a
  // question on it with buttons under the line, as an agent's; the line itself is not touched
  let varBusy = null;
  async function aiVariants(entry) {
    if (!reviewAi || entry.skip) return;
    const fl = fileOf(entry), id = lk(fl, entry.key);
    varBusy = id;
    try {
      const r = await postJson("/api/variants", { appid: ctx.appid, locale: target, file: fl, key: entry.key, engine: reviewAi });
      if (r.thread?.length) comments = { ...comments, [id]: r.thread };
    } catch (e) { notifyError(e.code === "no-variants" ? $t("ed.aiVarNone") : e.message); }
    finally { if (varBusy === id) varBusy = null; }
  }
  // roadmap B12: a question's variant put into the line — the person's choice, so the line is theirs (not Machine) —,
  // then the question answered; a save the server didn't take leaves the question open
  async function pickVariant(entry, c, v) {
    if (entry.skip) return;
    if (await saveTarget(entry, v)) commentOp(entry, { resolve: c.id, value: true });
  }
  function insertTm(entry, m) { if (m && !entry.skip) saveTarget(entry, m.target, { mt: m.repeat ? m.state === "mt" : true, origin: m.repeat ? "repeat" : "tm" }); }
  const tmState = (tr, m) => (m.state === "proof" ? tr("ed.s.proof", { n: m.proof }) : tr("ed.s." + m.state));

  // ── glossary terms in a line ──
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  $: glossRe = glossary.filter((g) => g.term && g.term.trim().length > 1)
    .map((g) => ({ g, re: new RegExp(`(?<![\\p{L}\\p{N}])${escRe(g.term.trim())}(?![\\p{L}\\p{N}])`, "iu") }));
  let termCache = new Map(), termFor = null;
  function termsIn(text, index) {           // `index` is glossRe: naming it in the template re-renders on a new glossary
    if (!index.length || !text) return [];
    if (termFor !== index) { termCache = new Map(); termFor = index; }
    let v = termCache.get(text);
    if (!v) { v = index.filter((x) => x.re.test(text)).map((x) => x.g); termCache.set(text, v); }
    return v;
  }
  // Label helpers take `tr` = $t from the template: the template then re-renders them on a language switch (a helper
  // that calls $t itself hides that dependency; `$: fn = …` is what svelte/no-reactive-functions forbids).
  // The source split around glossary terms, for the Glossary tab's highlighting: [{ t, hl }].
  function marked(text, index) {
    const terms = termsIn(text, index);
    if (!terms.length) return [{ t: text, hl: false }];
    const alt = [...new Set(terms.map((g) => g.term.trim()))].sort((a, b) => b.length - a.length).map(escRe).join("|");
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?![\\p{L}\\p{N}])`, "giu");
    const out = []; let at = 0;
    for (const m of text.matchAll(re)) {
      if (m.index > at) out.push({ t: text.slice(at, m.index), hl: false });
      out.push({ t: m[0], hl: true }); at = m.index + m[0].length;
    }
    if (at < text.length) out.push({ t: text.slice(at), hl: false });
    return out;
  }
  const kindLabel = (tr, type) => { const k = GLOSS_TYPES.find(([v]) => v === type); return k ? tr("gloss.kind." + k[1]) : ""; };
  const genderLabel = (tr, g) => (g && g !== "?" ? tr("gloss.g." + g) : "");
  // context from the game (roadmap B1): a speaker / listener named in the glossary shows its gender — what a Ukrainian
  // past tense ("я зробив / зробила") and a "you" agree with
  $: glossByName = new Map(glossary.filter((g) => g.term && g.gender && g.gender !== "?").map((g) => [g.term.trim().toLowerCase(), g.gender]));
  const who = (name, tr, byName) => { const g = name && byName.get(String(name).trim().toLowerCase()); return g ? `${name} (${tr("gloss.g." + g)})` : name; };
  const overBy = (e) => (e.max && e.target ? e.target.length - e.max : 0);

  // ── spelling (roadmap B2): Hunspell in a worker (lib/spell.js) with dict_uk, downloaded on demand; the game's own
  // dictionary and every game's words on the server; underlines laid over the field (lib/spellmark.js) ──
  let spellOn = getPref("lf.spell", "1") !== "0";
  $: setPref("lf.spell", spellOn ? "1" : "0");
  let spellData = { game: [], user: [], ignore: {} };     // the game's words, every game's, words ignored per line
  // a line across the game's groups: "file\0key" (a text key can repeat in two groups; = src/qa/checks.mjs ids)
  const lk = (file, key) => `${file}\u0000${key}`;
  // a line has a translation: a text, or "left blank on purpose" (`e.blank`, target "" — Silksong's lone "The"): it counts
  // as translated everywhere (the filters, the counts, auto-translate, Alt+↓) and shows as such in its field
  function hasTr(e) { return !!e?.target || !!e?.blank; }
  let spellErr = {};                                      // lk → the line's flagged words, the whole game (ignores applied)
  let live = {};                                          // lk → a field's text while it is typed (not saved yet)
  let spellMenu = null, spellAdd = null, showSpellWords = false, spSugg = {};
  $: spellActive = spellOn && $spell.state === "ready" && $spell.lang === target;
  $: spellShown = spellActive ? spellErr : {};
  $: projectReady = !!project;
  $: if (projectReady && spellOn && spellSupported(target)) startSpelling(target);
  async function startSpelling(lang) {
    await spellStart(lang);
    if (get(spell).state !== "ready" || lang !== target) return;
    try { spellData = await fetchSpellLists(ctx.appid, lang); } catch { /* keep the lists we have */ }
  }
  // the extra words follow the glossary (its names) and the lists
  $: if (spellActive) spellWords(target, { user: spellData.user, game: spellData.game, glossary }).catch(() => {});
  // every line of the game is checked — the Checks tab counts them all (results are cached per text: a re-check is cheap)
  $: if (spellActive && project) checkAll(project, $spellGen, spellData.ignore);
  let checkRun = 0;
  async function checkAll(p, _gen, ignore) {
    const run = ++checkRun, lines = p.files.flatMap((f) => f.entries.filter((e) => !e.skip).map((e) => [f.file, e]));
    let res;
    try { res = await spellCheck(lines.map(([f, e]) => live[lk(f, e.key)] ?? e.target ?? "")); } catch { return; }
    if (run !== checkRun) return;
    const next = {};
    lines.forEach(([f, e], i) => { const x = withoutIgnored(ignore, f, e.key, res[i]); if (x.length) next[lk(f, e.key)] = x; });
    spellErr = next;
  }
  function withoutIgnored(ignore, file, key, errs) {
    const ign = ignore?.[`${file}|${key}`];
    return ign?.length ? errs.filter((x) => !ign.includes(x.w)) : errs;
  }
  const typing = new Map();                               // lk → timer: a field is checked 250 ms after the last key
  function onTyping(ev, e) {
    if (!spellActive) return;
    const v = ev.currentTarget.value, fl = fileOf(e), id = lk(fl, e.key);
    live[id] = v;
    clearTimeout(typing.get(id));
    typing.set(id, setTimeout(async () => {
      typing.delete(id);
      let errs;
      try { [errs] = await spellCheck([v]); } catch { return; }
      if (live[id] !== v) return;
      const x = withoutIgnored(spellData.ignore, fl, e.key, errs), next = { ...spellErr };
      if (x.length) next[id] = x; else delete next[id];
      spellErr = next; live = live;
    }, 250));
  }
  // Right click (or the Menu key) on an underlined word: suggestions, add to a dictionary, ignore. Elsewhere → the
  // field's own menu.
  async function onFieldMenu(ev, e) {
    if (!spellActive) return;
    const node = ev.currentTarget, at = node.selectionStart, id = lk(fileOf(e), e.key);
    if (node.value !== (live[id] ?? e.target ?? "")) return;         // typed, not checked yet
    const hit = (spellErr[id] || []).find((x) => at >= x.s && at <= x.e);
    if (!hit) return;
    ev.preventDefault();
    const r = node.getBoundingClientRect();
    const x = ev.clientX || r.left + 16, y = ev.clientY || r.bottom;  // the Menu key / Shift+F10 come without a pointer
    let list = [];
    if (!hit.mixed) try { list = (await spellSuggest(hit.w)).map((s) => withApostrophe(s, hit.w, qaPolicy?.apostrophe)); } catch { /* none */ }
    spellMenu = { x, y, e, hit, node, list };
  }
  $: spellItems = spellMenu ? spellMenuItems(spellMenu, $t) : [];
  function spellMenuItems(m, tr) {
    const head = m.hit.mixed ? [{ id: "-", label: tr("sp.mixed"), disabled: true }]
      : m.list.length ? m.list.map((s, i) => ({ id: "s" + i, label: s })) : [{ id: "-", label: tr("sp.none"), disabled: true }];
    return [...head, { sep: true }, ...(m.hit.mixed ? [] : [{ id: "add", label: tr("sp.add") }]), { id: "ignore", label: tr("sp.ignore") }];
  }
  function onSpellPick({ detail: id }) {
    const m = spellMenu;
    if (!m) return;
    if (id.startsWith("s")) replaceWord(m.e, m.hit, m.list[Number(id.slice(1))], m.node);
    else if (id === "add") spellAdd = { w: m.hit.w };
    else if (id === "ignore") ignoreWord(m.e, m.hit.w);
  }
  function closeSpellMenu() { const n = spellMenu?.node; spellMenu = null; n?.focus(); }
  function replaceWord(e, hit, word, node) {
    const v = live[lk(fileOf(e), e.key)] ?? e.target ?? "";
    if (v.slice(hit.s, hit.e) !== hit.w) return;              // the line changed meanwhile
    saveTarget(e, v.slice(0, hit.s) + word + v.slice(hit.e));
    if (node) tick().then(() => { node.focus(); node.setSelectionRange(hit.s + word.length, hit.s + word.length); });
  }
  async function ignoreWord(e, w) {
    try { spellData = { ...spellData, ignore: (await spellIgnore(ctx.appid, target, fileOf(e), e.key, w)).ignore }; }
    catch (err) { notifyError(err.message); }
  }
  async function addSpellWord({ detail: { w, like, scope } }) {
    spellAdd = null;
    try { spellData = await spellAddWord(ctx.appid, target, scope, w, like); toast($t("sp.added", { w }), "success"); }
    catch (err) { notifyError(err.message); }
  }
  async function removeSpellWord({ detail: { w, scope } }) {
    try { spellData = await spellRemoveWord(ctx.appid, target, scope, w); } catch (err) { notifyError(err.message); }
  }
  // the selected line's flagged words in the side panel, with their suggestions (kept as the dictionary gives them;
  // `spSuggFor` writes them with the game's apostrophe — the policy can change while they are shown)
  $: selErrs = sel && spellActive ? spellErr[lk(selFile, sel.key)] || [] : [];
  $: if (selErrs.length) loadSuggestions(selErrs);
  async function loadSuggestions(errs) {
    for (const x of errs.slice(0, 6)) {
      if (x.mixed || spSugg[x.w]) continue;
      try { spSugg = { ...spSugg, [x.w]: await spellSuggest(x.w) }; } catch { return; }
    }
  }
  const spSuggFor = (list, w, policy) => (list || []).map((s) => withApostrophe(s, w, policy?.apostrophe));

  // ── checks (roadmap B3): the rules of src/qa/checks.mjs (the server runs the same before an install) over the whole
  // game, the game's typography policy and the issues dismissed per line (/api/qa); spelling is one more kind ──
  let qaPolicy = null, qaIgnore = {};
  let qa = { issues: new Map(), counts: {}, errorLines: 0, warnLines: 0 };
  $: if (projectReady) loadQa(target);
  async function loadQa(lang) {
    let r = null;
    try { r = await getJson(`/api/qa?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(lang)}`); } catch { /* the defaults */ }
    if (lang !== target) return;
    qaPolicy = r?.policy || defaultPolicy(lang); qaIgnore = r?.ignore || {};
    qaHints = r?.hints === true; ruList = r?.ru || { add: [], never: [] };
  }
  // ── the Russianism check's second level (src/qa/ruhints.mjs; the author, 2026-12-14): the dictionaries' hints, shown
  // for this game only when switched on (`qaHints`, /api/qa `hints`), and the person's own list for every game
  // (`ruList` = { add, never } lemmas). The table (0.8 MB gzip, ~160 000 forms) is fetched only when either asks. ──
  let qaHints = false, ruList = { add: [], never: [] }, hintTable = null, hintLoad = null, hintFailed = false;
  $: if (qaHints || ruList.add.length) loadHints();
  function loadHints() {
    if (hintTable || hintLoad) return;
    hintLoad = fetch("/api/qa/ru-hints").then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
      .then((x) => { hintTable = parseHints(x); hintFailed = false; })
      .catch(() => { hintFailed = true; })
      .finally(() => { hintLoad = null; });
  }
  $: ruHints = hintTable && (qaHints || ruList.add.length) ? { table: hintTable, on: qaHints, add: new Set(ruList.add), never: new Set(ruList.never) } : null;
  async function setHints(on) {
    try { qaHints = (await postJson("/api/qa", { appid: ctx.appid, locale: target, hints: on })).hints === true; }
    catch (err) { notifyError(err.message); }
  }
  // a lemma's decision for every game: add (a Russianism) · never (not one) · remove (undecided again)
  async function ruDecide(how, lemma) {
    try { ruList = (await postJson("/api/qa", { appid: ctx.appid, locale: target, ru: { [how]: lemma } })).ru || ruList; }
    catch (err) { notifyError(err.message); }
  }
  // СУМ-11 decides (decisions.md → "Russianisms: a short list"): a word it gives without a label is no Russianism
  const openSum = (lemma) => postQuiet("/api/open-external", { url: "https://slovnyk.ua/index.php?swrd=" + encodeURIComponent(lemma) });
  const hintWhy = (tr, h) => [...h.src].map((c) => tr("qa.hint.src." + c)).join(" · ")
    + (suggestionWords(h.sugg).length ? " · " + tr("qa.hint.sugg", { s: suggestionWords(h.sugg).join(", ") }) : "");
  // a whole-game pass takes ~0.1 s on 6 500 lines — after the edits settle, not on every keystroke or save
  let qaTimer = null;
  $: scheduleQa(project, glossary, qaPolicy, qaIgnore, ruHints);
  function scheduleQa(p, g, policy, ignore, rh) {
    clearTimeout(qaTimer);
    if (!p || !policy) return;
    qaTimer = setTimeout(() => { qa = checkProject(p.files, { lang: target, policy, glossary: g, ignore, ruHints: rh }); }, qa.issues.size ? 250 : 0);
  }
  onDestroy(() => clearTimeout(qaTimer));
  const qaOf = (q, file, key) => q.issues.get(lk(file, key)) || [];
  // the Checks tab: every kind with its lines in the whole game, errors first; spelling at the end
  $: qaKinds = [...KINDS.filter((k) => qa.counts[k]).map((k) => ({ kind: k, sev: SEVERITY[k] || "warn", n: qa.counts[k] })),
    ...(Object.keys(spellShown).length ? [{ kind: "spelling", sev: "warn", n: Object.keys(spellShown).length }] : [])];
  function hasKind(q, sp, file, e, kind, ig) {
    if (e.skip) return false;
    if (kind === "spelling") return !!sp[lk(file, e.key)];
    if (kind === "dismissed") return !!ig?.[`${file}|${e.key}`]?.length;
    if (kind === "ruhint") return !!q.hints?.get(lk(file, e.key))?.length;
    const found = qaOf(q, file, e.key);
    return kind === "errors" ? found.some((i) => i.sev === "error") : found.some((i) => i.kind === kind);
  }
  // a kind from the Checks tab: its lines in this group, else the first group that has some
  function showKind(kind) {
    filter = "qa:" + kind;
    const has = (f) => f.entries.some((e) => hasKind(qa, spellShown, f.file, e, kind, qaIgnore));
    if (cur && !has(cur)) { const f = project.files.find(has); if (f) file = f.file; }
  }
  // ── the Checks tab (reworked 2026-12-12 on the author's OK of the canvas "LocaForge — права панель редактора";
  // decisions.md → "The Checks tab: one number, three groups, spelling by words"). ONE number = the lines to review, the
  // same as the tab's badge and the Problems chip: a line with a rule's issue or a spelling flag counts once (the badge
  // added the two and counted a line with both twice; the summary said "0 errors · 0 warnings" beside 816). The kinds in
  // three groups by what they risk; spelling by WORDS; the dismissals ("Not an error") shown and undone.
  const QA_GROUPS = [["break", ["placeholders", "tags"]],
    ["content", ["untranslated", "russian", "russianism", "glossary", "plural", "consistency", "length", "newlines", "numbers"]],
    ["typo", ["punct", "spaces", "doubled", "apostrophe", "quotes", "dash"]]];
  let qaView = "all", policyOpen = false, spWordLabel = "", spellTerms = false;
  let stagesOpen = false;                     // the Line tab's Stages: folded; once opened it stays open from line to line
  // another tab or view starts at its top (the panel is one scroll box: the Checks tab opened half-way down the Line tab's)
  $: sideTop(panel, qaView);
  function sideTop() { if (sideEl) sideEl.scrollTop = 0; }
  $: qaLinesN = gameCounts.problems || 0;
  $: hintLinesN = qa.hints?.size || 0;
  $: spellLinesN = Object.keys(spellShown).length;
  $: qaGroupN = groupLines(qa);
  function groupLines(q) {
    const n = { break: 0, content: 0, typo: 0 };
    for (const list of q.issues.values()) for (const [g, kinds] of QA_GROUPS) if (list.some((i) => kinds.includes(i.kind))) n[g]++;
    return n;
  }
  // the dismissals: the server keys them "file|key" (src/qa/checks.mjs reads them the same way) → kinds
  $: qaDismissed = dismissedOf(project, qaIgnore);
  function dismissedOf(p, ig) {
    const by = {}; let lines = 0;
    for (const f of p?.files || []) for (const e of f.entries) {
      const k = ig[`${f.file}|${e.key}`];
      if (!k?.length) continue;
      lines++;
      for (const kind of k) by[kind] = (by[kind] || 0) + 1;
    }
    return { lines, by: Object.entries(by).sort((a, b) => b[1] - a[1]) };
  }
  $: selDismissed = sel ? qaIgnore[`${selFile}|${sel.key}`] || [] : [];
  async function undismiss(e, kind) {
    try { qaIgnore = (await postJson("/api/qa", { appid: ctx.appid, locale: target, dismiss: { file: fileOf(e), key: e.key, kind, on: false } })).ignore; }
    catch (err) { notifyError(err.message); }
  }
  // spelling by words (lib/spellgroups.js): grouped only while that view is open
  $: glossStems = glossStemMap(glossary);
  $: spellGroups = panel === "qa" && qaView === "spell" ? groupSpelling(spellShown, glossStems) : [];
  $: spellTermLines = panel === "qa" ? termOnlyLines(spellShown, glossStems) : 0;
  function showSpellWord(g) {
    filter = "sp:" + g.k; spWordLabel = g.w;
    const has = (f) => f.entries.some((e) => !e.skip && hasStem(spellShown[lk(f.file, e.key)], g.k));
    if (cur && !has(cur)) { const f = project.files.find(has); if (f) file = f.file; }
  }
  // "Skip" a sound (БзЗз, Пф-ф): each of its forms into this game's dictionary as it is, no declension
  async function skipForms(g) {
    try { for (const [w] of g.forms) spellData = await spellAddWord(ctx.appid, target, "game", w); toast($t("sp.skipped", { w: g.w }), "success"); }
    catch (err) { notifyError(err.message); }
  }
  // the Line tab's "Teach the dictionary: like «автомат»" on a glossary term's form: the term's word with that model
  async function teachTerm(gl, like) {
    try { spellData = await spellAddWord(ctx.appid, target, "game", gl.w, like); toast($t("sp.added", { w: gl.w }), "success"); }
    catch (err) { notifyError(err.message); }
  }
  function termsTaught({ detail: { data, n, failed } }) {
    spellTerms = false;
    if (data) spellData = data;
    if (n) toast($t("spt.done", { n: $fmtNum(n) }), "success");
    if (failed) notifyError(failed);
  }
  // the game page's "Review" (errors before an install): once the first pass is in
  let qaJumped = !String(ctx.filter || "").startsWith("qa:");
  $: if (!qaJumped && qa.issues.size) { qaJumped = true; showKind(ctx.filter.slice(3)); }
  async function setPolicy(k, v) {
    try { qaPolicy = (await postJson("/api/qa", { appid: ctx.appid, locale: target, policy: { ...qaPolicy, [k]: v } })).policy; }
    catch (err) { notifyError(err.message); }
  }
  async function dismissIssue(e, kind) {
    try { qaIgnore = (await postJson("/api/qa", { appid: ctx.appid, locale: target, dismiss: { file: fileOf(e), key: e.key, kind } })).ignore; }
    catch (err) { notifyError(err.message); }
  }
  const fixed = (e, kind, policy) => { const v = fixLine(kind, e.source, e.target, policy, target); return v != null && v !== e.target ? v : null; };
  function fixIssue(e, kind) { const v = fixed(e, kind, qaPolicy); if (v != null) saveTarget(e, v, { mt: !!e.mt, origin: "fix" }); }
  // a Russianism's replacement picked by the person (the short list, @core/qa/russianisms.mjs): only where the line still
  // holds the words the check found
  function useRussianism(e, hit, to) { const v = swapRussianism(e.target, hit, to); if (v != null) saveTarget(e, v, { mt: !!e.mt, origin: "fix" }); }
  // the same source translated differently: every variant in the game, with how many lines use it
  function variantsOf(p, e) {
    const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase(), want = norm(e.source), seen = new Map();
    if (!want) return [];                                          // an empty source (an optional piece) has no "same text"
    for (const f of p?.files || []) for (const x of f.entries) if (x.target && !x.skip && norm(x.source) === want) seen.set(x.target, (seen.get(x.target) || 0) + 1);
    return [...seen].map(([text, n]) => ({ text, n })).sort((a, b) => b.n - a.n);
  }
  // an issue in words, for the row's chip and the side panel (`tr` = $t: re-renders on a language switch)
  function issueText(tr, i) {
    const j = (a) => a.join(" ");
    switch (i.kind) {
      case "placeholders": case "tags":
        return [i.missing.length ? tr("qa.d.missing", { x: j(i.missing) }) : "", i.extra.length ? tr("qa.d.extra", { x: j(i.extra) }) : ""].filter(Boolean).join("; ");
      case "length": return tr("qa.d.length", { len: i.len, max: i.max });
      case "newlines": return tr("qa.d.newlines", { src: i.src, tgt: i.tgt });
      case "numbers": return tr("qa.d.missing", { x: j(i.missing) });
      case "untranslated": return tr(i.same ? "qa.d.same" : "qa.d.latin");
      case "russian": return tr("qa.d.russian", { found: j(i.found) });
      case "russianism": return tr("qa.d.russianism", { x: i.found.map((f) => `«${f.word}»`).join(", ") });
      case "glossary": return tr("qa.d.glossary", { x: i.terms.map((g) => `${g.term} → ${g.translation}`).join(", ") });
      case "consistency": return tr("qa.d.consistency", { n: i.variants });
      case "punct": return tr("qa.d.punct", { src: i.src || tr("qa.d.nothing"), tgt: i.tgt || tr("qa.d.nothing") });
      case "spaces": return i.what.map((w) => tr("qa.sp." + w)).join("; ");
      case "doubled": return [i.words.length ? tr("qa.d.doubledWords", { x: i.words.join(", ") }) : "", i.marks.length ? tr("qa.d.doubledMarks", { x: j(i.marks) }) : ""].filter(Boolean).join("; ");
      case "apostrophe": return tr("qa.d.apostrophe", { found: j(i.found), want: i.want });
      case "quotes": return tr("qa.d.quotes", { want: i.want });
      case "dash": return tr("qa.d.dash", { want: i.want });
      case "plural": return i.forms.map((f) => (f.lost ? tr(f.kind === "gender" ? "qa.d.genderLost" : "qa.d.pluralLost", { a: `{${f.arg}}` })
        : f.missing ? tr("qa.d.pluralMissing", { a: `{${f.arg}}`, x: j(f.missing) }) : tr("qa.d.pluralCount", { a: `{${f.arg}}`, n: f.count, want: f.want }))).join("; ");
      default: return "";
    }
  }
  $: selQa = sel ? qaOf(qa, selFile, sel.key) : [];
  $: selHints = sel && !sel.skip ? qa.hints?.get(lk(selFile, sel.key)) || [] : [];

  // ── exchange (roadmap B4): tables and translation tools (ExchangeDialog; the server writes and reads the files) ──
  let exchange = null, exScopes = null;                    // "export" | "import"; the line sets the export offers
  function openExchange(mode) {
    moreOpen = false;
    const all = [], empty = [], problems = [];
    for (const f of project.files) for (const e of f.entries) {
      const id = lk(f.file, e.key);
      all.push(id);
      if (!hasTr(e) && !e.skip) empty.push(id);
      if (!e.skip && (qaOf(qa, f.file, e.key).length || spellShown[id])) problems.push(id);
    }
    const g = groupNow, group = g ? g.entries.map((e) => lk(g.file, e.key)) : [];   // the picked group, else the selected line's
    exScopes = { all: { n: all.length, ids: null }, empty: { n: empty.length, ids: empty }, problems: { n: problems.length, ids: problems },
      group: { n: group.length, ids: group, g: g?.file || "" } };
    exchange = mode;
  }
  $: exLabels = Object.fromEntries(KINDS.map((k) => [k, $t("qa.kind." + k)]));

  // ── state chip of a line ──
  function stateOf(e, flag) {                 // flag = the line's AI review flag (flagOf)
    if (e.skip) return "skip";
    if (flag || ((e.stale || e.changed) && hasTr(e))) return "attention";   // changed: after a stage was ticked (B6)
    if (!hasTr(e)) return "empty";                                        // blank on purpose: translated (its field says so)
    if ((e.proof || []).some(Boolean)) return "proof";
    return e.mt ? "mt" : "done";
  }
  // a proofread line shows its furthest ticked stage by name (roadmap B6: named stages, "Editing" / "Proofreading")
  const stateLabel = (tr, e, st) => st === "proof" ? tr("ed.s.proof", { s: stageName(tr, (e.proof || []).lastIndexOf(true), project?.stageNames) }) : tr("ed.s." + st);
  const stageName = (tr, i, names) => (names?.[i] || (i === 0 ? tr("st.edit") : i === 1 ? tr("st.proof") : tr("st.n", { n: i + 1 })));

  // Abort job polls when the editor unmounts (they used to outlive it, mutating a dead component). A running AI
  // review is handed to lib/jobs.js so its top-bar pill keeps going.
  const poll = new AbortController();
  const isAbort = (e) => e?.name === "AbortError";
  onDestroy(() => {
    poll.abort();
    clearTimeout(tmTimer); clearTimeout(histTimer); clearInterval(teamTimer);
    if (reviewing) followJob(REVIEW_JOB, `/api/review-progress?appid=${encodeURIComponent(ctx.appid)}`, $t("ed.ai.job"));
  });
  onMount(async () => { loadGlossary(); loadKeys(); if (!isMedia) { loadBlocks(); loadShots(); } loadComments(); await open(); loadTeam(); loadOllama(); await loadReviews(); reattachReview(); });

  // "Opening…" until the server says it is extracting: an already extracted game (every switch from the rail) used to
  // flash "Extracting game text… (one-time, ~30–60s) 0%".
  async function open(noCpp2il = false) {
    failMsg = ""; busy = $t("ed.opening"); busyPct = 0; busyBar = false;
    try {
      let resp = await postJson("/api/project", { appid: ctx.appid, name: ctx.name, analysis: ctx.analysis, target, noCpp2il });
      if (resp.needCpp2il) { busy = ""; return open(!(await askCpp2il())); }   // a Unity 6000.3+ IL2CPP game (U2): with it or without
      let guard = 0;
      while (resp.extracting && guard++ < 4) {
        busy = $t("ed.extracting"); busyBar = true;
        await pollJob(`/api/extract-progress?appid=${encodeURIComponent(ctx.appid)}`, (s) => busyPct = s.percent || 0, { signal: poll.signal });
        resp = await postJson("/api/project", { appid: ctx.appid, name: ctx.name, analysis: ctx.analysis, target, noCpp2il });
      }
      busy = "";
      if (resp.needPython) {                                   // a Unity game and no Python yet (roadmap F1): install, open again
        if (await askPython()) return open();
        if (!resp.project) { failMsg = $t("py.needed"); return; }
      }
      if (resp.needKey) { failMsg = $t("ed.needKey"); return; }   // Unreal: recover the AES key on the game page first
      project = resp.project || (resp.files ? resp : null);
      if (!project) { failMsg = $t("ed.noProject"); return; }
      keepGroup();
      if (!isMedia) refreshInstall();
    } catch (e) { busy = ""; if (isAbort(e)) return; failMsg = e.message; }
  }

  // the picked group stays across a reload (team sync, an import, another language); none yet or gone → all groups
  // (one group → that group: its own tools, auto-translate's "this group", Reset group, stay offered)
  function keepGroup() {
    const files = project?.files || [];
    if (file === ALL ? files.length > 1 : files.some((f) => f.file === file)) return;
    file = files.length > 1 ? ALL : files[0]?.file || null;
  }

  function setSave(ok, msg) {
    const time = new Date().toLocaleTimeString($t("num.locale"), { hour: "2-digit", minute: "2-digit" });
    save = { ok, state: ok ? $t("ed.savedAt", { time }) : ($t("ed.saveFailed") + (msg ? ": " + msg : "")) };
  }
  // Why a write failed, in the interface's words where it can be told (DEF-113): fetch's own failure = the server is
  // away (its message is the browser's English "Failed to fetch"); 404 = the project or the line is no longer there.
  // Anything else is the server's own message (a disk error names itself).
  // A body over the route's limit (413, DEF-202) is worded too.
  const failWhy = (e) => (e?.name === "TypeError" ? $t("ed.saveOffline") : e?.status === 404 ? $t("ed.saveGone")
    : e?.code === "too-large" ? $t("req.tooLarge", { mb: e.limitMb }) : e?.message || "");
  async function post(url, body) {           // → the answer on a persisted write, else false; the footer shows the outcome
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      const ok = r.ok && d.ok !== false && !d.error;
      setSave(ok, ok ? "" : failWhy({ status: r.status, code: d.code, limitMb: d.limitMb, message: d.error || (!r.ok ? "HTTP " + r.status : "") }));
      return ok ? d : false;
    } catch (e) { setSave(false, failWhy(e)); return false; }
  }

  // `mt`: the text came from machine translation (the "Machine" state) — the user's own edits clear it.
  // Repeats (roadmap B5, Settings → lf.repeats): the server gives the game's untranslated lines with the same source text
  // this translation too, in this line's state, and says which — they are filled here as well.
  // `origin` (roadmap B6): where the text came from, for the line's history — own (the default), mt:<engine>, tm,
  // repeat, ai, fix, copy, restore; a proofread line whose text changes is flagged "changed" (Needs attention).
  // `repeats: false` = a save of a line still being written (a tag put in — insertMark): its repeats wait for the finished
  // text — sent when the field is left or Ctrl+Enter pressed, also when that tag was the last edit (`noRepeats`,
  // `flushRepeats`: the field then equals the saved text, so nothing else saves again — inventory 7 #12).
  // A save that FAILS (the server restarted, a locked disk) puts the line back as the server has it — the counts, the
  // stripe, the chips — while the field keeps the text (`unsaved`, shown "not saved"); it is sent again after the next
  // save that works, or with the footer's Retry (inventory 7 #7). It used to look saved, and was gone on reopening.
  let unsaved = {};                            // "file\0key" → { value, mt, origin, repeats, locale, blank }
  const baseOf = new Map();                    // id → the line as the server has it, while a save of it is on its way
  const saveSeq = new Map();                   // id → the number of its latest save (an earlier answer doesn't decide)
  const inflight = new Set();                  // saves on their way (a reload waits for them: it must read what they wrote)
  const noRepeats = new Set();                 // ids saved without filling their repeats (insertMark)
  $: unsavedNow = Object.fromEntries(Object.entries(unsaved).filter(([, u]) => u.locale === target));
  $: nUnsaved = Object.keys(unsavedNow).length;
  const lineState = (e) => ({ target: e.target, mt: e.mt, skip: e.skip, changed: e.changed, stale: e.stale, blank: e.blank });
  function track(p) { inflight.add(p); p.finally(() => inflight.delete(p)); return p; }
  // the server changed a line while a save of it is on its way (a teammate's change, a run's line): a save that fails
  // puts THAT back, not the line from before it (the GUI review: the view lost the teammate's change until a reload)
  function rebase(id, fields) {
    const b = baseOf.get(id);
    if (b) for (const k of Object.keys(b)) if (k in fields) b[k] = fields[k];
  }
  // → true when the server took it (a caller that goes on only after a save — "not for translation" — asks)
  // `blank`: the line is translated as nothing on purpose (value ""; the server's `blank` mark) — any other save takes it off
  async function saveTarget(entry, value, { mt = false, origin = null, repeats = true, blank = false } = {}) {
    const fl = fileOf(entry), id = lk(fl, entry.key);   // the line's own group — under "All groups" it is not a picked one
    if (fl == null) return false;
    if (blank) value = "";
    const tr = !!(value || blank);
    if (id in live) { delete live[id]; live = live; }   // the field shows the saved text now
    const seq = (saveSeq.get(id) || 0) + 1; saveSeq.set(id, seq);
    if (!baseOf.has(id)) baseOf.set(id, lineState(entry));
    const was = entry.target || "", wasBlank = !!entry.blank;
    entry.target = value; entry.blank = blank; entry.mt = !!(tr && mt); if (tr) entry.skip = false;
    if (tr && (value !== was || blank !== wasBlank) && (entry.proof || []).some(Boolean)) entry.changed = true;
    if (!tr) entry.changed = false;
    const after = lineState(entry);
    if (repeats || !tr) noRepeats.delete(id); else noRepeats.add(id);
    if (filter !== "all") sticky = new Set(sticky).add(id);
    project = project;
    invalidateReview(entry);                   // the text changed → its ✓ AI / ⚠ verdict is stale
    const body = { appid: ctx.appid, locale: target, file: fl, key: entry.key, value, mt: !!(tr && mt),
      repeats: repeats && repeatsOn && tr, ...(origin ? { origin } : {}), ...(blank ? { blank: true } : {}) };
    const r = await track(post("/api/save", body));
    tmChanged();                               // the memory changed (after the write, so a refetch sees it)
    if (saveSeq.get(id) !== seq) { if (r && baseOf.has(id)) baseOf.set(id, after); return !!r; }   // a later save of the line decides
    if (!r) {
      Object.assign(entry, baseOf.get(id)); baseOf.delete(id);
      if (!repeats && tr) noRepeats.delete(id);
      unsaved = { ...unsaved, [id]: { value, mt: body.mt, origin, repeats, locale: body.locale, blank } };
      project = project;
      return false;
    }
    baseOf.delete(id);
    if (unsaved[id]?.locale === body.locale) { const n = { ...unsaved }; delete n[id]; unsaved = n; }   // that language's only (GUI review #4)
    liveTouch();                               // the game's translation follows (B7)
    if (entry.stale) { entry.stale = false; project = project; }   // saved against the CURRENT source
    if (r.repeats?.length) fillRepeats(r.repeats, value, !!(tr && mt), blank);
    retryUnsaved();
    return true;
  }
  // the field was left with other text: saved — or, back at the line's saved text, its failed save is forgotten (a retry
  // would write the text the translator took back)
  function fieldChanged(v, e, id) {
    if (v !== (e.target ?? "")) saveTarget(e, v);
    else if (unsaved[id]?.locale === target) { const n = { ...unsaved }; delete n[id]; unsaved = n; }
  }
  // the failed saves of this language, sent again one by one (a field being typed in saves itself when it is left);
  // the first that fails again ends the round — the server is away again
  let retrying = false;
  async function retryUnsaved() {
    if (retrying) return;
    const typed = typedField()?.id;
    const ids = Object.keys(unsaved).filter((id) => unsaved[id].locale === target && id !== typed && !baseOf.has(id));
    if (!ids.length) return;
    retrying = true;
    try {
      for (const id of ids) {
        const u = unsaved[id], hit = lineIx.byId.get(id);
        if (!u || u.locale !== target) continue;
        if (!hit) { const n = { ...unsaved }; delete n[id]; unsaved = n; continue; }   // the line is gone (a re-extraction)
        await saveTarget(hit.e, u.value, { mt: u.mt, origin: u.origin, repeats: u.repeats, blank: !!u.blank });
        if (unsaved[id]?.locale === target) break;
      }
    } finally { retrying = false; }
  }
  // a line saved without its repeats (a tag put in last) fills them once the field is left / Ctrl+Enter: the same text
  // saved again with `repeats` (no history entry — the text didn't change)
  async function flushRepeats(e) {
    const fl = fileOf(e), id = lk(fl, e?.key);
    if (fl == null || !noRepeats.has(id) || unsaved[id]?.locale === target) return;
    noRepeats.delete(id);
    if (!repeatsOn || !hasTr(e)) return;
    const value = e.target || "", mt = !!e.mt, blank = !!e.blank && !value;
    const r = await track(post("/api/save", { appid: ctx.appid, locale: target, file: fl, key: e.key, value, mt, repeats: true, ...(blank ? { blank: true } : {}) }));
    if (r?.repeats?.length) fillRepeats(r.repeats, value, mt, blank);
  }
  const mtOrigin = () => "mt:" + trParams().provider;
  function fillRepeats(list, value, mt, blank = false) {
    const byFile = new Map(project.files.map((f) => [f.file, f]));
    let n = 0;
    for (const { file: f, key } of list) {
      const e = byFile.get(f)?.entries.find((x) => x.key === key);
      if (e && !hasTr(e)) { e.target = value; e.blank = blank; e.mt = mt; e.skip = false; n++; }
    }
    if (n) { project = project; toast($t("ed.repeats", { n: $fmtNum(n) }), "info", 2500); }
  }
  // The source changed (a game update) but the translation still fits: re-save it unchanged, which re-snapshots the
  // current source server-side. Unlike an edit, this keeps the line's AI markers and its machine/own origin.
  async function keepTranslation(entry) {
    const fl = fileOf(entry); if (fl == null) return;
    if (await post("/api/save", { appid: ctx.appid, locale: target, file: fl, key: entry.key, value: entry.target || "", mt: !!entry.mt, ...(entry.blank && !entry.target ? { blank: true } : {}) })) { entry.stale = false; project = project; }
  }
  function copySource(entry) { saveTarget(entry, entry.source, { origin: "copy" }); }
  function clearRow(entry) { saveTarget(entry, ""); forgetReview(entry); }
  // "Leave blank on purpose": the line is translated as nothing (a piece Ukrainian has no word for — an article alone);
  // Clear takes it back to untranslated, typing a text replaces it
  function blankRow(entry) { saveTarget(entry, "", { blank: true }); forgetReview(entry); }
  async function setSkip(entry, value) {
    const fl = fileOf(entry); if (fl == null) return;
    if (value && hasTr(entry)) {
      const id = lk(fl, entry.key);
      if (!(await confirmDialog($t("ed.skipConfirm")))) return;
      // the project may have been reloaded in place while the dialog was open (a teammate, a run): the line as it is
      // now — the old entry is no line of it, so its save went nowhere and the line was marked with its text (DEF-123)
      entry = lineIndex(project?.files).byId.get(id)?.e;
      if (!entry) { toast($t("ed.saveFailed") + ": " + $t("ed.saveGone"), "warning", 6000); return; }
      if (hasTr(entry) && !(await saveTarget(entry, ""))) return;   // not cleared → not marked either
      forgetReview(entry);
    }
    if (await post("/api/skip", { appid: ctx.appid, locale: target, file: fl, key: entry.key, value })) {
      entry.skip = value; if (filter !== "all") sticky = new Set(sticky).add(lk(fl, entry.key)); project = project;
    }
  }
  async function resetFileTranslations() {
    if (!cur) return;
    if (!(await confirmDialog($t("ed.resetTrConfirm", { file: $groupName(cur.file) })))) return;
    try { await postJson("/api/clear-translations", { appid: ctx.appid, locale: target, file: cur.file }); }
    catch (e) { return notifyError(e.message); }
    // as the server left them (store.clearLocale: no text, mark, tick or "changed"); the memory's and the history's
    // cache go too — the side panel offered the group's just-cleared translations as "this game" matches — and the
    // live game follows, as after any save (DEF-113)
    cur.entries.forEach((e) => { e.target = ""; e.blank = false; e.mt = false; e.proof = []; e.stale = false; e.changed = false; }); project = project;
    tmChanged(); liveTouch();
    if (reviewedFile === cur.file) { reviews = {}; reviewedSet = new Set(); resolvedKeys = new Set(); reviewReason = ""; persistReview(); }
    toast($t("ed.resetTrDone"), "success");
  }

  // ── machine translation ──
  // the line's context from the game (speaker → listener, the scene, the developer's note, the length limit) for a local model
  const lineCtx = (e) => (e.speaker || e.scene || e.note || e.max ? { speaker: e.speaker, listener: e.listener, scene: e.scene, note: e.note, max: e.max } : null);
  async function machineText(entry) {
    const p = trParams();
    const r = await postJson("/api/translate", { text: entry.source, context: lineCtx(entry), from: project.source, to: target,
      provider: p.provider, model: p.model, appid: ctx.appid, glossary: p.useGlossary ? 1 : 0 });   // model on google = the gender fix
    if (r.text != null) return r.text;
    throw new Error(r.error || $t("ed.mtFailed"));
  }
  // Ctrl+M on an empty line. The engine may take seconds (a local model): when the translator typed meanwhile — in the
  // field, or already saved with Ctrl+Enter — the answer becomes the line's suggestion beside it, never their text's
  // replacement. It replaced the typing in the field, and a line saved meanwhile was saved over as Machine (DEF-110).
  async function translateRow(entry) {
    if (skipTech && !isTranslatable(entry.source)) return saveTarget(entry, entry.source, { mt: true, origin: "copy" });   // technical → as is
    const id = lk(fileOf(entry), entry.key);
    const typed = () => (rowsEl?.querySelector(`textarea.tgt[data-id="${domId(id)}"]`)?.value ?? unsavedNow[id]?.value ?? "").trim();
    const savedAt = entry.target ?? "", typedAt = typed();   // as they were at Ctrl+M: a field cleared over a saved line is
    let text;                                                // filled, as before (GUI review #3) — only a change meanwhile counts
    try { text = await machineText(entry); } catch (e) { return notifyError(e.message); }
    // the project may have been reloaded meanwhile (a team's batch, another editor's run ending): the line is looked up
    // again by its id — the old entry is no project's now, and its save was dropped without a word (the GUI review)
    const now = lineIndex(project?.files).byId.get(id)?.e;
    if (!now) { toast($t("ed.saveFailed") + ": " + $t("ed.saveGone"), "warning", 6000); return; }
    if ((now.target ?? "") !== savedAt || typed() !== typedAt) {
      sugg = { ...sugg, [id]: text };
      if (selNow === id) panel = "row";
      toast($t("ed.mtTyped"), "info", 5000);
      return;
    }
    await saveTarget(now, text, { mt: true, origin: mtOrigin() });
  }
  async function suggest(entry) {           // a suggestion beside the line — the user decides whether to insert it
    const id = lk(fileOf(entry), entry.key);
    suggBusy = id;
    try { const text = await machineText(entry); sugg = { ...sugg, [id]: text }; }
    catch (e) { notifyError(e.message); }
    finally { suggBusy = null; }
  }
  // Auto-translate's save: only while the line is still empty (`ifEmpty`) — a teammate's or the translator's text that
  // came during the run stays, and the line shows it (`kept`, DEF-51). → the line as the server holds it now, or null
  // (not saved: counted). A line takes its text only once the server has it: a failed save looked translated (#7).
  async function saveRunLine(run, f, e, value, origin) {
    try {
      const r = await postJson("/api/save", { appid: ctx.appid, locale: run.locale, file: f.file, key: e.key, value, mt: true, origin, ifEmpty: true });
      const k = r?.kept;                                   // a line left blank meanwhile is kept too (`blank`)
      return { file: f.file, key: e.key, value: k ? k.value : value, mt: k ? !!k.mt : true, ...(k?.blank ? { blank: true } : {}) };
    } catch { return null; }
  }
  // Translate every untranslated row of a group (lines marked "not for translation" excluded). `run` = what the run was
  // started with, read ONCE (inventory 7 #5: the language, the block, the engine and its options were read live — a
  // target switched mid-run sent the rest into that language and its file, the Block select set to "All" translated
  // whole groups). The lines saved go to every editor of the game through lib/autorun.js (`runLines` → `applyRunLines`).
  // Returns how many rows failed to translate or save, so the caller can surface them instead of losing them quietly.
  async function translateFile(f, run, onProgress) {
    let idxs = f.entries.map((_, i) => i).filter((i) => wanted(f, f.entries[i], run.block, run.ix));
    const total = idxs.length; let done = 0, failed = 0;
    const emit = (lines) => runLines(run.reg, lines.filter(Boolean));
    if (run.skipTech) {                      // technical rows ({0}, B2F, HP, codes) → the source verbatim, never the AI
      const tech = idxs.filter((i) => !isTranslatable(f.entries[i].source)), got = [];
      for (const i of tech) { const l = await saveRunLine(run, f, f.entries[i], f.entries[i].source, "copy"); if (l) got.push(l); else failed++; done++; }
      idxs = idxs.filter((i) => isTranslatable(f.entries[i].source));
      if (tech.length) { emit(got); onProgress?.(done, total); }
    }
    // The translation memory first (roadmap B5): a line it knows exactly is not sent to an engine. A repeat (this game,
    // the same speaker and listener) in the state of the line it came from, anything else as "Machine"; one write.
    if (idxs.length) {
      let hits = [];
      try {
        hits = (await postJson("/api/tm/exact", { appid: ctx.appid, locale: run.locale, texts: idxs.map((i) => f.entries[i].source),
          contexts: idxs.map((i) => ({ speaker: f.entries[i].speaker || "", listener: f.entries[i].listener || "" })) })).hits || [];
      } catch { /* no memory → the engine translates everything */ }
      const items = [];
      idxs.forEach((i, j) => { const h = hits[j]; if (h?.target && !hasTr(f.entries[i])) items.push({ i, value: h.target, mt: h.same ? h.mt : true, origin: h.same ? "repeat" : "tm" }); });
      if (items.length) {
        try {
          const r = await postJson("/api/save-many", { appid: ctx.appid, locale: run.locale, ifEmpty: true, items: items.map((x) => ({ file: f.file, key: f.entries[x.i].key, value: x.value, mt: x.mt, origin: x.origin })) });
          const held = new Map((r?.kept || []).map((k) => [k.key, k]));     // translated meanwhile: left as it is (DEF-51)
          emit(items.map((x) => { const e = f.entries[x.i], k = held.get(e.key); return { file: f.file, key: e.key, value: k ? k.value : x.value, mt: k ? !!k.mt : !!x.mt, ...(k?.blank ? { blank: true } : {}) }; }));
          const got = new Set(items.map((x) => x.i));
          idxs = idxs.filter((i) => !got.has(i));
          run.tmFilled += items.length - held.size; done += items.length; onProgress?.(done, total);
        } catch { /* not saved → the engine translates them */ }
      }
    }
    // One request per distinct line: a text that repeats with the same context (speaker, listener, scene, note, limit)
    // is translated once and given to all its lines — fewer requests to Google / Gemini / DeepL.
    const filledMeanwhile = idxs.filter((i) => hasTr(f.entries[i]));       // typed, left blank or a team's line by now: not sent
    if (filledMeanwhile.length) { idxs = idxs.filter((i) => !hasTr(f.entries[i])); done += filledMeanwhile.length; onProgress?.(done, total); }
    const groups = new Map();
    for (const i of idxs) {
      const k = f.entries[i].source + "\u0000" + JSON.stringify(lineCtx(f.entries[i]));
      const g = groups.get(k);
      if (g) g.push(i); else groups.set(k, [i]);
    }
    const uniq = [...groups.values()];
    for (let c = 0; c < uniq.length; c += run.chunk) {
      if (run.stopped) break;
      const slice = uniq.slice(c, c + run.chunk);  // groups of lines; the first of each speaks for it
      const lines = slice.flat();
      let tr = [];
      const contexts = slice.map((g) => lineCtx(f.entries[g[0]]));
      try { tr = (await postJson("/api/translate-batch", { texts: slice.map((g) => f.entries[g[0]].source), contexts, from: run.from, to: run.locale, ...run.params })).translations || []; }
      catch (e) {                                   // counted, not swallowed; a cloud refusal ends the run
        // what the engine gave before it refused (a quota part-way through the call) is saved, the rest counted below
        tr = Array.isArray(e.data?.translations) ? e.data.translations : null;
        if (!tr) failed += lines.length;
        if (run.cloud) run.stopped = e.message;
      }
      // a line the engine didn't give back (an AI model declined it, missed it) is counted too; only the lines still
      // empty take the answer: one a teammate or the translator filled while the engine worked keeps its text (DEF-51)
      const got = [];
      if (tr) for (const [j, g] of slice.entries()) {
        if (tr[j] == null || tr[j] === "") { failed += g.length; continue; }
        for (const i of g) {
          if (hasTr(f.entries[i])) continue;
          const l = await saveRunLine(run, f, f.entries[i], tr[j], run.origin);
          if (l) got.push(l); else failed++;
        }
      }
      emit(got);
      done += lines.length; onProgress?.(done, total);
    }
    return failed;
  }
  $: if (!cur && trScope === "file") trScope = "all";   // "this group" needs a picked group
  // The game's run (lib/autorun.js): ONE per game, and it outlives the editor that started it — a reopened editor shows
  // its progress, keeps the button off, and takes the lines it saves (inventory 7 #9). Whether a run should stop when the
  // editor closes is the author's call: it doesn't.
  let ownRun = 0;
  { const r0 = runOf(ctx.appid); if (r0) trRun = { done: r0.done, total: r0.total }; }
  const unwatchRun = watchRun(ctx.appid, (ev) => {
    if (ev.kind === "begin" || ev.kind === "progress") trRun = { done: ev.run.done, total: ev.run.total };
    else if (ev.kind === "lines") { if (ev.locale === target) applyRunLines(ev.lines); }
    else if (ev.kind === "end") {
      trRun = null; tmChanged(); liveTouch();
      if (ev.run.id !== ownRun && project) reloadInPlace();   // started by an editor closed since: what it saved before this one opened
    }
  });
  onDestroy(unwatchRun);
  // the run's lines in this editor's project (its own, or one loaded after the run began); the field being typed in takes
  // its line when it is left
  function applyRunLines(lines) {
    if (!project) return;
    const changed = new Map();                   // group → the keys whose text changed here
    for (const l of lines) {
      const id = lk(l.file, l.key), hit = lineIx.byId.get(id);
      if (!hit || (hit.e.target === l.value && !!hit.e.mt === !!l.mt && !!hit.e.blank === !!l.blank)) continue;
      const fields = { target: l.value, mt: l.mt, blank: !!l.blank };
      if (deferLine(id, fields)) continue;
      Object.assign(hit.e, fields); rebase(id, fields);
      (changed.get(l.file) || changed.set(l.file, []).get(l.file)).push(l.key);
    }
    if (!changed.size) return;
    project = project;
    for (const [fl, keys] of changed) dropVerdicts(fl, keys);   // a verdict on a line that was empty means nothing now
  }
  async function runAuto() {
    autoOpen = false;
    const block = trBlock, ix = blk.ix;
    const list = trScope === "file" && cur ? [cur] : project.files;
    const grand = list.reduce((n, f) => n + todo(f, block, ix), 0);
    if (!grand) return;
    const reg = beginRun(ctx.appid, target, grand);
    if (!reg) { toast($t("ed.auto.already"), "info", 6000); return; }   // the game's run is going on (another editor's)
    ownRun = reg.id;
    const run = { reg, locale: target, block, ix, params: trParams(), skipTech, from: project.source, cloud: isCloud,
      chunk: isOllama ? 20 : 40, origin: mtOrigin(), stopped: "", tmFilled: 0 };   // Google, Gemini and DeepL take a chunk in one request
    jobSet(TR_JOB, { label: $t("ed.job.translate"), done: 0, total: grand });
    let base = 0, failed = 0;
    try {
      for (const f of list) {
        if (run.stopped) break;
        const before = todo(f, block, ix);
        failed += await translateFile(f, run, (d) => { runProgress(reg, base + d); jobSet(TR_JOB, { done: base + d }); });
        base += before;
      }
    } catch (e) { run.stopped ||= e?.message || String(e); }   // never left "Translating…" for good
    finally { endRun(reg); jobEnd(TR_JOB); }
    if (run.stopped) notifyError($t("ed.mtStopped", { error: run.stopped }));
    else if (failed) notifyError($t("ed.translateFailed", { n: failed }));
    if (run.tmFilled) toast($t("ed.tmFilled", { n: $fmtNum(run.tmFilled) }), "info", 6000);
  }

  // ── keyboard flow ──
  // a line = its id "file\0key" (lk): the next / previous line may be in the next group under "All groups"
  async function focusId(id) {
    selId = id;
    const at = rows.findIndex((r) => r.id === id);
    if (at >= pageLimit) { pageLimit = at + 50; }
    await tick();
    const el = rowsEl?.querySelector(`[data-id="${domId(id)}"]`);
    if (el) { el.focus(); el.scrollIntoView({ block: "nearest" }); }
  }
  function commit(ta, e) { if (ta.value !== (e.target ?? "")) saveTarget(e, ta.value); else flushRepeats(e); }
  function nextId(fromId, want) {
    const at = rows.findIndex((r) => r.id === fromId);
    for (let j = at + 1; j < rows.length; j++) if (want(rows[j].e)) return rows[j].id;
    return null;
  }
  function prevId(fromId) { const at = rows.findIndex((r) => r.id === fromId); return at > 0 ? rows[at - 1].id : null; }
  const marksOf = (s) => [...new Set(String(s ?? "").match(markupRe(qaPolicy?.markup)) || [])];   // the source's tags / placeholders, in order
  // The game's markup on screen (the author's call, 2026-10-11 — "A": shown, never a rich editor): the source's marks as
  // chips (`srcParts`, memoized — the rows re-render often), the field tinted under its own (lib/spellmark.js `tags`), the
  // selected line's marks as buttons that put one at the caret (`insertMark`, also Alt+1–9) — dashed while the translation
  // has it fewer times than the source (`marksTally`; `selDraft` = the selected field's text as it is typed).
  // The game's own marks (`qaPolicy.markup`, a description's) come with its rules, after the first rows are drawn: the
  // function is made anew then, so the rows draw again.
  const partsMemo = new Map();
  let srcParts = partsWith(null);
  $: srcParts = partsWith(qaPolicy?.markup || null);
  function partsWith(markup) {
    partsMemo.clear();
    return (s) => {
      let p = partsMemo.get(s);
      if (!p) { if (partsMemo.size > 20000) partsMemo.clear(); p = markupParts(s, markup); partsMemo.set(s, p); }
      return p;
    };
  }
  // Phase 4 of the editor rework — a reading VIEW of the translation's markup (B11 holds: editing stays the plain field).
  // A row not being edited shows its translation with the tags as chips, like the source; selecting the row brings the
  // field back. Off by default (`lf.markupView`, the ⋯ menu): the author decides whether it stays.
  let markupView = getPref("lf.markupView", "0") === "1";
  $: setPref("lf.markupView", markupView ? "1" : "0");
  async function editRow(id) {
    selId = id; panel = "row";
    await tick();
    rowsEl?.querySelector(`textarea.tgt[data-id="${domId(id)}"]`)?.focus();
  }
  // The side panel's width, dragged by its left edge (the author, 2026-12-04, "like Steam"): 0 = the default
  // clamp(360, 24vw, 420); at most half of the lines + panel, never under 320 (the tab strip wraps below that).
  const SIDE_MIN = 320;
  let sideEl, sideW = Number(getPref("lf.sideW", "0")) || 0;
  // A click anywhere on a row — its source, the space around — picks the line and shows it on the Line tab, as its
  // number does (the author, 2026-12-04). The field is NOT focused: the source stays selectable to copy, and typing
  // starts with a click in the field or Tab, as before. A control inside the row keeps its own click.
  function pickRow(ev, id) {
    if (ev.target.closest?.("button, a, input, select, textarea, label, [role=button], [role=menuitem]")) return;
    selId = id; panel = "row";
  }
  let selDraft = null;
  const resetDraft = () => { selDraft = null; };
  $: resetDraft(selNow);
  function insertMark(e, piece, ta = rowsEl?.querySelector(`textarea.tgt[data-id="${domId(lk(fileOf(e), e.key))}"]`)) {
    if (!ta || !piece) return;
    ta.focus();
    ta.setRangeText(piece, ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));             // the tint, the spelling, the draft, the height follow
    // saved now — a script's change fires no "change" on blur — but not into the line's repeats: the text is half
    // written (a tag clicked into an empty field filled every repeat with that tag alone)
    saveTarget(e, ta.value, { repeats: false });
  }
  // The list F1 shows (roadmap B6): [keys, what] — "·" separates two combinations, "+" the keys of one
  const KEYS = [["Ctrl+Enter", "keys.next"], ["Ctrl+↓ · Ctrl+↑", "keys.move"], ["Alt+↓", "keys.empty"], ["Ctrl+M", "keys.mt"],
    ["Ctrl+1–3", "keys.tm"], ["Alt+1–9", "keys.mark"], ["Ctrl+Shift+Enter", "keys.stage"], ["Ctrl+K", "keys.search"],
    ["Ctrl+H", "keys.replace"], ["Ctrl+F", "keys.find"], ["Enter · F3", "keys.findNext"], ["Shift+Enter · Shift+F3", "keys.findPrev"],
    ["Esc", "keys.findGo"], ["Alt+C · Alt+W · Alt+R", "keys.findOpts"], ["F1", "keys.help"]];
  function onKey(ev, e, id) {                 // id = the row's "file\0key"
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.shiftKey && ev.key === "Enter") {            // tick the line's next stage, then the next line (B6)
      ev.preventDefault();
      const ta = ev.currentTarget;                             // the save first: a tick that lands before it would be
      (async () => { if (ta.value !== (e.target ?? "")) await saveTarget(e, ta.value); advanceStage(e); })();   // undone by "changed"
      const k = nextId(id, () => true); if (k) focusId(k);
    } else if (mod && ev.key === "Enter") {                    // save & next
      ev.preventDefault(); commit(ev.currentTarget, e);
      const k = nextId(id, () => true); if (k) focusId(k);
    } else if (mod && !ev.altKey && !ev.shiftKey && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {   // next / previous line
      ev.preventDefault(); commit(ev.currentTarget, e);
      const k = ev.key === "ArrowDown" ? nextId(id, () => true) : prevId(id); if (k) focusId(k);
    } else if (mod && ev.code === "KeyM") {                    // machine translation: fill an empty line, else suggest
      ev.preventDefault();
      if (!ev.currentTarget.value.trim() && !e.blank) translateRow(e); else { panel = "row"; suggest(e); }   // a blank line: a suggestion
    } else if (ev.altKey && ev.key === "ArrowDown") {          // next untranslated
      ev.preventDefault(); commit(ev.currentTarget, e);
      const k = nextId(id, (x) => !hasTr(x) && !x.skip); if (k) focusId(k);
    } else if (mod && !ev.altKey && !ev.shiftKey && /^Digit[1-3]$/.test(ev.code)) {   // the memory's match 1–3 (side panel)
      const m = selNow === id ? tmNow?.[Number(ev.code.slice(5)) - 1] : null;
      if (m) { ev.preventDefault(); insertTm(e, m); }
    } else if (ev.altKey && !mod && !ev.shiftKey && /^Digit[1-9]$/.test(ev.code)) {   // the source's n-th tag / placeholder (B6)
      const piece = marksOf(e.source)[Number(ev.code.slice(5)) - 1];
      if (piece) { ev.preventDefault(); insertMark(e, piece, ev.currentTarget); }
    }
  }
  // Escape closes the innermost popover; Ctrl+K = search all games, Ctrl+H = find & replace — with the selected words;
  // F1 = the shortcuts, Ctrl+F = the search field (roadmap B6)
  function onWinKey(e) {
    if (e.key === "Escape") { if (shotBig) shotBig = null; else if (showKeys) showKeys = false; else if (showAddTerm) showAddTerm = false; else if (showBudget) showBudget = false; else if (autoOpen) autoOpen = false; else if (moreOpen) moreOpen = false; return; }
    if (e.key === "F1" && project) { e.preventDefault(); showKeys = !showKeys; return; }
    if (e.key === "F3" && project && mainView === "lines" && matches.length && !e.ctrlKey && !e.altKey) { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !project) return;
    if (e.code === "KeyF" && !showKeys) {   // the selected words become the query (as VS Code), then the field, its text selected
      e.preventDefault();
      const s = document.activeElement !== findInput ? selectedText() : "";
      if (s) q = s;
      findInput?.focus(); findInput?.select();
      return;
    }
    if (tmSearchQ != null || replaceQ != null || exchange || spellAdd || showSpellWords || showOllama || showBudget || showAddTerm || shotDlg || shotBig) return;
    if (e.code === "KeyK") { e.preventDefault(); tmSearchQ = selectedText(); }
    else if (e.code === "KeyH") { e.preventDefault(); replaceQ = selectedText(); }
  }
  function selectedText() {                 // the words selected in a field, else on the page — one line
    const a = document.activeElement;
    const s = a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT") ? a.value.slice(a.selectionStart ?? 0, a.selectionEnd ?? 0) : String(window.getSelection?.() || "");
    return s.split("\n")[0].trim().slice(0, 200);
  }
  // Find & replace saved: the lines show their new text (the server skipped lines changed meanwhile → reload instead)
  async function onReplaced({ detail: { items, skipped } }) {
    replaceQ = null; tmChanged(); liveTouch();
    if (skipped) { await reloadInPlace(); return; }   // keeps the picked group and the list where it is
    const byFile = new Map(project.files.map((f) => [f.file, f]));
    for (const it of items) {
      const e = byFile.get(it.file)?.entries.find((x) => x.key === it.key);
      if (!e) continue;
      e.target = it.value;
      if ((e.proof || []).some(Boolean)) e.changed = true;   // the server flags a proofread line it rewrote (inventory 7 #13)
      if (lk(it.file, it.key) in live) delete live[lk(it.file, it.key)];
      invalidateReview(e);
    }
    live = live; project = project;
  }

  // ── AI review (QA over existing translations) ──
  let reviews = {}, reviewedFile = "", reviewBusy = "";
  let reviewedSet = new Set();   // keys the AI actually checked (✓ AI)
  let resolvedKeys = new Set();  // flags the user Applied/Dismissed → a live poll must not re-add them; a new run keeps them
  let reviewing = false, reviewRun = null, reviewReason = "";   // reviewReason: done / budget / cancelled / error (an older save: worded)
  // A run ADDS to the group's earlier review (inventory 7 #6, @core/translate/reviewmerge.mjs): `runBase` = the group's
  // saved review when the run began, `runDrop` = lines edited while it runs (its verdict on their old text is none)
  let runBase = null, runDrop = new Set(), runTargets = null;   // runTargets = { file, map: key → text } at the run's start
  const groupTargets = (f) => new Map((project?.files.find((x) => x.file === f)?.entries || []).map((e) => [e.key, e.target || ""]));
  let allReviews = {};           // { file → {reviewed,issues,resolved,reason} } persisted per locale
  let showAddTerm = false, newTerm = "", newTr = "", newType = "term", addHint = "";
  // The review works on ONE group: the picked one, else the selected line's (under "All groups"), else the one running.
  // Its live state (reviews / reviewedSet / resolvedKeys) is that group's; every other group's flags come from the saved
  // `allReviews` (flagOf / aiOkOf), so a flag shows on its rows wherever they are listed.
  $: groupNow = cur || selAt?.f || null;
  $: aiGroup = reviewing ? reviewedFile : groupNow?.file || "";
  $: if (aiGroup && aiGroup !== reviewedFile && !reviewing) loadReviewForFile(aiGroup);   // that group's saved markers/flags
  $: savedOk = okSets(allReviews);
  function okSets(all) { const out = {}; for (const [f, d] of Object.entries(all || {})) out[f] = new Set(d?.reviewed || []); return out; }
  const aiOkOf = (set, rvFile, saved, f, key) => (f === rvFile ? set.has(key) : !!saved[f]?.has(key));
  $: revCur = project?.files.find((f) => f.file === reviewedFile) || null;
  $: keyIndex = new Map((revCur?.entries || []).map((e, i) => [e.key, lineIx.byId.get(lk(revCur.file, e.key))?.n ?? i + 1]));   // the game-wide number
  $: issueList = Object.entries(reviews).map(([key, v]) => ({ key, ...v, n: keyIndex.get(key) || 0 }))
    .filter((x) => x.n > 0).sort((a, b) => a.n - b.n);
  const translatedIn = (f) => (f ? f.entries.filter((e) => e.target && String(e.target).trim()).length : 0);
  // the run so far (a poll's `partial`, or its result) over what the group had: the lines it checked get its verdict,
  // the others keep theirs; the flags applied / ignored stay away
  function applyReviewPartial(p) {
    if (!p || !Array.isArray(p.reviewed)) return;
    // a line whose text differs from the run's start gets no verdict — whoever changed it (Reset group, a teammate, an
    // import: only the editor's own saves go through runDrop), as the server's save does (GUI review #2)
    const now = runTargets ? groupTargets(runTargets.file) : null;
    const moved = now ? [...runTargets.map].filter(([k, v]) => now.get(k) !== v).map(([k]) => k) : [];
    const m = mergeReview({ ...(runBase || {}), resolved: [...resolvedKeys] }, p, { drop: [...runDrop, ...moved] });
    reviewedSet = new Set(m.reviewed);
    reviews = issueMap(m.issues);
  }
  const reasonText = (tr, r) => (["done", "budget", "cancelled"].includes(r) ? tr("rev.reason." + r) : r === "error" ? tr("rev.reason.failed") : r || "");
  async function loadReviews() {
    try { allReviews = (await getJson(`/api/reviews?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(target)}`)).reviews || {}; }
    catch { allReviews = {}; }
    if (aiGroup && !reviewing) loadReviewForFile(aiGroup);
  }
  function loadReviewForFile(f) {
    const d = allReviews[f];
    reviewedSet = new Set(d?.reviewed || []);
    resolvedKeys = new Set(d?.resolved || []);
    reviews = issueMap(d?.issues);
    reviewReason = d?.reason || ""; reviewedFile = f;
  }
  // The markers belong to `reviewedFile` (the group a review ran on), which may no longer be the open group.
  function persistReview() {
    const f = reviewedFile; if (!f) return;
    const data = { reviewed: [...reviewedSet], issues: Object.entries(reviews).map(([key, v]) => ({ key, ...v })), resolved: [...resolvedKeys], reason: reviewReason };
    allReviews = { ...allReviews, [f]: data };
    postJson("/api/reviews-save", { appid: ctx.appid, locale: target, file: f, data }).catch(() => {});
  }
  // Budget picker (custom minutes + presets + no limit) → startReview().
  let showBudget = false, budgetMin = 15, budgetNoLimit = false, reviewLineCount = 0;
  // a local model: ~12 s a line on CPU; a cloud one: 25 lines a request, ~150 lines a minute
  $: linesPerMin = reviewTier === "cloud" ? 150 : 5;
  $: fullMins = Math.max(1, Math.round(reviewLineCount / linesPerMin));
  let reviewGroup = null;                     // the group the budget dialog asks about (named in it)
  function reviewFile() {
    moreOpen = false;
    if (!groupNow) return;
    if (!reviewAi) { panel = "ai"; return; }
    reviewGroup = groupNow;
    reviewLineCount = translatedIn(reviewGroup);
    if (!reviewLineCount) { toast($t("rev.none"), "info"); return; }
    showBudget = true;
  }
  function openAiSettings() { settingsTab.set("translation"); view.set("settings"); }
  // A new review of a group ADDS to the last one (inventory 7 #6): the lines it checks get its verdict, the others keep
  // theirs, and the flags the translator applied or ignored stay away. It used to start from nothing — a 5-minute check
  // after a night's review dropped the night's results, and every "Ignore" came back. (Where a budgeted run starts —
  // always at the group's first line — is the author's call: unchanged.)
  async function startReview() {
    showBudget = false;
    const engine = reviewAi, g = reviewGroup || groupNow; if (!engine || !g) return;
    const budget = budgetNoLimit ? 0 : Math.max(1, Math.round(Number(budgetMin) || 1));
    loadReviewForFile(g.file);
    runBase = allReviews[g.file] || {}; runDrop = new Set(); runTargets = { file: g.file, map: groupTargets(g.file) }; reviewReason = "";
    reviewing = true; reviewBusy = ""; panel = "ai";
    try {
      const resp = await postJson("/api/review-build", { appid: ctx.appid, engine, target, file: g.file, budgetMin: budget });
      if (resp.error) { reviewing = false; runBase = null; return notifyError(resp.error); }
      reviewRun = { done: 0, total: resp.total || 0 };
      await followReview(resp.total || 0);
    } catch (e) { reviewing = false; reviewRun = null; runBase = null; jobEnd(REVIEW_JOB); if (isAbort(e)) return; notifyError(e.message); }
  }
  async function followReview(total0) {
    jobSet(REVIEW_JOB, { label: $t("ed.ai.job"), done: reviewRun?.done || 0, total: total0 });
    try {
      const s = await pollJob(`/api/review-progress?appid=${encodeURIComponent(ctx.appid)}`, (x) => {
        reviewRun = { done: x.done || 0, total: x.total || total0 };
        jobSet(REVIEW_JOB, { done: reviewRun.done, total: reviewRun.total });
        applyReviewPartial(x.partial);                  // live flags + checked marks as it goes
      }, { signal: poll.signal });
      reviewing = false; reviewRun = null; reviewBusy = ""; jobEnd(REVIEW_JOB);
      if (s.error) { runBase = null; return notifyError(s.error); }
      const r = s.result || {};
      applyReviewPartial(r);
      runBase = null; runDrop = new Set(); runTargets = null;
      reviewReason = r.reason || "done";
      persistReview();                                  // after the server's own save of the result: this one knows the flags handled meanwhile
      const why = r.reason === "error" ? $t("rev.reason.error", { error: r.error || "" }) : reasonText($t, reviewReason);
      toast($t("rev.summary", { n: (r.reviewed || []).length, total: r.total || 0, issues: (r.issues || []).filter((it) => reviews[it.key]).length, reason: why }), "success");
    } catch (e) {
      if (isAbort(e)) return;                         // the editor closed: lib/jobs.js keeps the pill (the server saves the result)
      reviewing = false; reviewRun = null; runBase = null; jobEnd(REVIEW_JOB); notifyError(e.message);
    }
  }
  // A review still running from an earlier visit: take its pill back and show its progress again. (One that ended while
  // the editor was closed is already saved by the server — inventory 7 #1 — and comes with loadReviews.)
  async function reattachReview() {
    try {
      const s = await getJson(`/api/review-progress?appid=${encodeURIComponent(ctx.appid)}`);
      if (s.total == null || s.finished || (s.meta?.target && s.meta.target !== target)) return;
      unfollowJob(REVIEW_JOB);
      const f = s.meta?.file && project?.files.some((x) => x.file === s.meta.file) ? s.meta.file : aiGroup;
      loadReviewForFile(f);
      runBase = allReviews[f] || {}; runDrop = new Set(); runTargets = { file: f, map: groupTargets(f) };
      reviewing = true; reviewRun = { done: s.done || 0, total: s.total || 0 };
      applyReviewPartial(s.partial);
      await followReview(s.total || 0);
    } catch { /* no review */ }
  }
  async function stopReview() {
    reviewBusy = $t("rev.stopping");
    try { await postJson("/api/review-stop", { appid: ctx.appid }); } catch { /* ignore */ }
  }
  // A flag of a group whose review state isn't the live one (under "All groups" a row of any group shows its flag):
  // its saved verdicts are edited directly. resolve = the user Applied / Dismissed it (the line stays checked);
  // forget = the text changed or was cleared: no mark, no flag, and an Ignore given to the old text no longer stands.
  function editSavedReview(f, keys, mode) {
    const d = allReviews[f]; if (!d) return;
    const ks = new Set(Array.isArray(keys) ? keys : [keys]);
    const issues = (d.issues || []).filter((it) => !ks.has(it.key));
    const reviewed = mode === "resolve" ? d.reviewed || [] : (d.reviewed || []).filter((k) => !ks.has(k));
    const resolved = mode === "resolve" ? [...new Set([...(d.resolved || []), ...ks])] : (d.resolved || []).filter((k) => !ks.has(k));
    if (issues.length === (d.issues || []).length && reviewed.length === (d.reviewed || []).length && resolved.length === (d.resolved || []).length) return;
    const data = { ...d, issues, reviewed, resolved };
    allReviews = { ...allReviews, [f]: data };
    postJson("/api/reviews-save", { appid: ctx.appid, locale: target, file: f, data }).catch(() => {});
  }
  function resolveReview(entry) {   // drop the flag now AND remember it, so a live poll won't re-add it mid-review
    const f = fileOf(entry), key = entry.key;
    if (f !== reviewedFile) return editSavedReview(f, key, "resolve");
    resolvedKeys = new Set(resolvedKeys).add(key);
    const m = { ...reviews }; delete m[key]; reviews = m;
    persistReview();
  }
  const flagFor = (entry) => flagOf(reviews, reviewedFile, savedFlags, fileOf(entry), entry.key);
  function applyFix(entry) {
    const r = flagFor(entry); if (!r || !r.fix) return;
    saveTarget(entry, r.fix, { origin: "ai" });   // an edit: its verdict goes (dropVerdicts) — NOT resolved, or every later
  }                                               // run's flag on the new text stayed hidden under "✓ AI" (GUI review #1)
  const sameTerm = (a, b) => !!String(a || "").trim() && String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  async function openAddTerm(entry) {   // grow the glossary straight from a flag → fewer future mistakes
    if (!glossOk) await loadGlossary();  // the kind comes from the stored term: the list is read first (DEF-109)
    const fl = flagFor(entry);
    const m = fl?.code === "term" ? [null, fl.p?.term || "", fl.p?.tr || ""] : /term "(.+?)" → "(.+?)"/.exec(fl?.issue || "");   // an older save: the English text
    newTerm = m ? m[1] : ""; newTr = m ? m[2] : ""; addHint = entry.source || "";
    newType = glossary.find((g) => sameTerm(g.term, newTerm))?.type || "term";
    showAddTerm = true;
  }
  $: addHad = showAddTerm ? glossary.find((g) => sameTerm(g.term, newTerm)) || null : null;
  // A term the glossary has is UPDATED in place: the translation and the kind as the dialog says, its gender and note kept
  // (the dialog has no fields for them). It was replaced by a new entry with gender "?" and no note — the review's
  // glossary flag is raised only for a term already there, so "+ glossary" on it always wiped them (inventory 7 #4).
  async function saveAddTerm() {
    const tm = newTerm.trim(); if (!tm) { showAddTerm = false; return; }
    // the glossary was never read (the server away at the editor's start): read it now, or save nothing — the dialog
    // stays open with what was typed (DEF-109). A term it turns out to hold is shown first (its kind, "Update"): the
    // dialog's kind was guessed without the list, and saving it would change the stored one
    if (!glossOk) {
      if (!(await loadGlossary())) return notifyError($t("gloss.loadFailed"));
      const had = glossary.find((g) => sameTerm(g.term, tm));
      if (had) { newType = had.type || newType; return; }
    }
    const at = glossary.findIndex((g) => sameTerm(g.term, tm));
    glossary = at >= 0 ? glossary.map((g, i) => (i === at ? { ...g, translation: newTr.trim(), type: newType } : g))
      : [{ term: tm, type: newType, gender: "?", translation: newTr.trim(), note: "" }, ...glossary];
    showAddTerm = false;
    try { await postJson("/api/glossary-save", { appid: ctx.appid, terms: glossary.filter((g) => g.term && g.term.trim()) }); toast($t(at >= 0 ? "gloss.updated" : "gloss.added", { term: tm }), "success"); }
    catch (e) { notifyError(e.message); }
  }
  // Lines whose text changed or was cleared → their verdicts go: no ✓ AI, no flag, and an Ignore given to the old text no
  // longer stands (a new run keeps the Ignores now). During a run they are kept out of its result too (`runDrop`) —
  // that used to be done by marking them "resolved", which would now outlive the run.
  function dropVerdicts(f, keys) {
    if (f == null || !keys.length) return;
    if (f !== reviewedFile) return editSavedReview(f, keys, "forget");
    if (reviewing) for (const k of keys) runDrop.add(k);
    const hit = keys.filter((k) => reviews[k] || reviewedSet.has(k) || resolvedKeys.has(k));
    if (!hit.length) return;
    const m = { ...reviews }, rs = new Set(reviewedSet), rk = new Set(resolvedKeys);
    for (const k of hit) { delete m[k]; rs.delete(k); rk.delete(k); }
    reviews = m; reviewedSet = rs; resolvedKeys = rk;
    persistReview();
  }
  function invalidateReview(entry) { dropVerdicts(fileOf(entry), [entry.key]); }   // a translation CHANGED
  function forgetReview(entry) { dropVerdicts(fileOf(entry), [entry.key]); }       // a translation was cleared
  function clearReview() {
    reviews = {}; reviewedSet = new Set(); resolvedKeys = new Set(); reviewReason = "";
    persistReview();
  }
  function goIssue(key) { goLine(reviewedFile, key); }
  // ── team work (roadmap B9): the project shared through a folder (the Team tab links it); every 4 s the others'
  // changes come in — the lines are updated in place (the field being typed in keeps the typing), comments and the
  // stages reloaded — and the team view (members, assignments, owners) refreshed when something came ──
  let team = { linked: false }, teamTimer = null, teamBusy = false;
  const teamName = (id) => team.members?.find((m) => m.id === id)?.name || id;
  async function loadTeam() {
    if (isMedia) return;
    try { team = await getJson(`/api/team?appid=${encodeURIComponent(ctx.appid)}`); } catch { /* the server is away */ }
    startTeamSync();
  }
  function startTeamSync() { clearInterval(teamTimer); teamTimer = team.linked ? setInterval(syncTeamNow, 4000) : null; }
  async function syncTeamNow() {
    if (teamBusy || !team.linked || !project || target !== team.locale) return;
    teamBusy = true;
    try {
      const r = await postJson("/api/team/sync", { appid: ctx.appid, name: userName });
      if (r.linked === false) { team = r; startTeamSync(); return; }
      if (r.reload || r.stages) await reloadInPlace();
      else if (r.lines?.length) patchTeamLines(r.lines);
      if (r.comments) loadComments();
      if (r.applied || (r.error || "") !== (team.error || "")) team = await getJson(`/api/team?appid=${encodeURIComponent(ctx.appid)}`);
      else team = { ...team, lastSync: Date.now() };
      if (r.applied) { tmChanged(); liveTouch(); }
    } catch { /* the server is away: next time */ }
    finally { teamBusy = false; }
  }
  // the changed lines updated in place; the field being typed in takes its line when it is left (`deferLine`)
  function patchTeamLines(lines) {
    const byFile = new Map(project.files.map((f) => [f.file, f]));
    let n = 0;
    for (const l of lines) {
      const e = byFile.get(l.file)?.entries.find((x) => x.key === l.key);
      if (!e) continue;
      const fields = { target: l.target, mt: l.mt, proof: l.proof, skip: l.skip, changed: l.changed, blank: !!l.blank }, id = lk(l.file, l.key);
      if (deferLine(id, fields, l.by)) continue;
      Object.assign(e, fields); rebase(id, fields); n++;
    }
    if (n) project = project;
  }

  // ── the field being typed in (inventory 7 #10 / #11): a teammate's change to its line or a line an auto-translate run
  // saved waits until the field is left, and so does a reload of the whole project ──
  // A team change to the focused line used to be DROPPED (a sync sends only what is new, so it never came again: the
  // translator then saved over a text they never saw); a reload (a stage change, a big batch) blanked the editor with
  // "Opening…" and destroyed the field mid-typing.
  const deferred = new Map();                  // id → { fields, by, seq, proofAt } waiting for that field's blur
  let reloadWanted = false;
  function focusedId() {
    const a = document.activeElement;
    if (!a?.matches?.("textarea.tgt[data-id]")) return null;
    try { return decodeURIComponent(a.dataset.id); } catch { return null; }
  }
  /** The target field holding text its line hasn't saved (being typed): { id, el }, else null. */
  function typedField() {
    const id = focusedId(), hit = id != null ? lineIx.byId.get(id) : null;
    const el = document.activeElement;
    return hit && el.value !== (unsavedNow[id]?.value ?? hit.e.target ?? "") ? { id, el } : null;
  }
  /** The line `id`'s new state waits for its field's blur when that field has the focus → true (deferred). Kept with it
   *  from when it first waited: the line's save count (a save on its way then may land after the change — counted as
   *  later) and its ticks here — what this editor does after that is newer than the change (the GUI review). */
  function deferLine(id, fields, by = "") {
    if (focusedId() !== id) return false;
    const had = deferred.get(id);
    deferred.set(id, { fields: { ...(had?.fields || {}), ...fields }, by: by || had?.by || "",
      seq: had ? had.seq : (saveSeq.get(id) || 0) - (baseOf.has(id) ? 1 : 0),
      proofAt: had ? had.proofAt : [...(lineIx.byId.get(id)?.e.proof || [])] });
    rebase(id, fields);                          // that save failing puts back the server's line (the field keeps its text)
    return true;
  }
  function onFieldFocus(id) { selId = id; }
  // Leaving a field (Chromium also fires this when the field is removed): its change, if any, was saved just before
  // (`change` fires first). Then: the repeats a tag inserted last held back (#12), what waited for the field (#11), a
  // reload that waited (#10).
  function onFieldBlur(e, id) {
    flushRepeats(e);
    const d = deferred.get(id);
    if (d) {
      deferred.delete(id);
      const hit = lineIx.byId.get(id);
      // "typed" = this editor saved the line after the change came (the change event's save just now, Ctrl+Enter, a tag, a
      // retry). Not "the field differs from its text at the focus": a repeat filled into the field, or a retry, rewrote it
      // with no typing, and the teammate's line was then taken as overwritten (a false toast; the GUI review)
      const typed = (saveSeq.get(id) || 0) !== d.seq;
      if (hit) {
        const f = { ...d.fields };
        if (f.proof) {                           // a stage ticked / unticked here meanwhile (Ctrl+Shift+Enter) keeps that tick
          const cur = hit.e.proof || [], at = d.proofAt;
          const mine = Array.from({ length: Math.max(f.proof.length, cur.length, at.length) }, (_, r) => !!cur[r] !== !!at[r]);
          if (mine.some(Boolean)) { f.proof = mine.map((m, r) => (m ? !!cur[r] : !!f.proof[r])); delete f.changed; }
        }
        rebase(id, f);                           // the change event's save fails → the line as the server holds it
        if (!typed) Object.assign(hit.e, f);
        else {
          // the translator's text was saved after the teammate's, so it is the team's now; their wording stays in the
          // line's history. The rest of what came (a stage tick, "not for translation") still applies.
          const theirs = f.target;
          delete f.target; delete f.mt; delete f.changed; delete f.blank;
          Object.assign(hit.e, f);
          if (theirs !== hit.e.target && (hit.e.proof || []).some(Boolean)) hit.e.changed = true;
          if (d.by && theirs !== undefined && theirs !== hit.e.target) toast($t("team.overwrote", { name: teamName(d.by) }), "warning", 9000);
        }
        project = project;
      }
    }
    if (reloadWanted) tick().then(reloadInPlace);
  }
  // A reload of the lines without "Opening…" (a team's stage change or big batch, a resync, a replace that skipped lines):
  // the list stays where it was, the keyed rows keep their fields; one being typed in waits — the reload happens when
  // it is left, after its save.
  async function reloadInPlace() {
    if (typedField()) { reloadWanted = true; return; }
    reloadWanted = false;
    await Promise.allSettled([...inflight]);   // a save on its way first: the reload must read what it wrote
    let resp;
    try { resp = await postJson("/api/project", { appid: ctx.appid, name: ctx.name, analysis: ctx.analysis, target }); }
    catch { return; }                          // the server is away: the next sync asks again
    if (!resp?.project) return open();         // extracting, a tool missing: the full open says so
    if (typedField()) { reloadWanted = true; return; }   // typing started meanwhile: when it is left
    project = resp.project; keepGroup();
  }
  // the Team tab's scopes for giving lines to someone: this group, the lines shown, the block, the selected line
  // "this group" = the picked group, else the selected line's (under "All groups")
  $: teamScopes = !groupNow ? [] : [{ id: "group", label: $t("team.s.group", { g: $groupName(groupNow.file), n: $fmtNum(groupNow.entries.length) }) },
    { id: "shown", label: $t("team.s.shown", { n: $fmtNum(rows.length) }) },
    ...(blockSel !== "all" ? [{ id: "block", label: $t("team.s.block", { b: $t("blk." + blockSel), n: $fmtNum(blk.counts[blockSel] || 0) }) }] : []),
    ...(sel ? [{ id: "line", label: $t("team.s.line") }] : [])];
  function teamLines(scope) {
    if (scope === "line") return sel ? [{ file: selFile, key: sel.key }] : [];
    if (scope === "shown") return rows.map((r) => ({ file: r.f.file, key: r.e.key }));
    if (scope === "block") return project.files.flatMap((f) => f.entries.filter((e) => blk.ix.get(lk(f.file, e.key))?.block === blockSel).map((e) => ({ file: f.file, key: e.key })));
    return groupNow ? groupNow.entries.map((e) => ({ file: groupNow.file, key: e.key })) : [];
  }
  $: teamStages = Array.from({ length: project?.proofRounds || 0 }, (_, i) => stageName($t, i, project?.stageNames));

  /** A line of any group (screenshot → lines): its group, no filter, no block in the way. */
  function goLine(f, key) {                  // "All groups" stays: the line is listed there too
    if (cur && cur.file !== f) file = f;
    blockSel = "all"; filter = "all"; q = ""; panel = "row"; tick().then(() => focusId(lk(f, key)));
  }

  // ── screenshots (roadmap B7): Windows' text recognition finds the game's lines on a screenshot (ShotDialog); the
  // screenshots attached to a line are its context in the side panel. A picture pasted outside a text field opens it ──
  let shotIdx = { shots: {}, lines: {} }, ocrOk = false, shotDlg = null, shotBig = null;
  async function loadShots() {
    try { const r = await getJson(`/api/shots?appid=${encodeURIComponent(ctx.appid)}`); shotIdx = { shots: r.shots || {}, lines: r.lines || {} }; ocrOk = !!r.ocr; }
    catch { /* none */ }
  }
  $: selShots = sel ? (shotIdx.lines[`${selFile}\u0000${sel.key}`] || []).filter((id) => shotIdx.shots[id]) : [];
  const shotUrl = (id) => `/api/shots/image?appid=${encodeURIComponent(ctx.appid)}&id=${id}`;
  async function detachShot(id) {
    try { const r = await postJson("/api/shots/detach", { appid: ctx.appid, id, file: selFile, key: sel.key }); shotIdx = { shots: r.shots || {}, lines: r.lines || {} }; shotBig = null; }
    catch (e) { notifyError(e.message); }
  }
  function onPaste(e) {
    if (isMedia || shotDlg || !ocrOk) return;
    const img = [...(e.clipboardData?.files || [])].find((f) => /^image\/(png|jpe?g)$/.test(f.type));
    if (!img || e.clipboardData.getData("text")) return;          // text pastes as usual
    e.preventDefault();
    shotDlg = { image: img };
  }

  // ── proofreading, languages, game actions ──
  const proofSeq = new Map();   // line#round → its latest tick: a failed earlier one doesn't undo a later one that worked
  async function setProof(entry, round, value) {
    const was = !!(entry.proof || [])[round], wasChanged = entry.changed, pid = `${lk(fileOf(entry), entry.key)}#${round}`;
    const seq = (proofSeq.get(pid) || 0) + 1; proofSeq.set(pid, seq);
    entry.proof = entry.proof || []; while (entry.proof.length <= round) entry.proof.push(false);
    entry.proof[round] = value; if (value) entry.changed = false; project = project;   // ticked again: looked at (B6)
    const ok = await track(post("/api/proof", { appid: ctx.appid, locale: target, file: fileOf(entry), key: entry.key, round, value }));
    // not saved: that stage's tick as it was (inventory 7 #7) — only while no later tick of it was made, and only that
    // stage (the whole array put back undid a later tick, the GUI review of the fixes)
    if (!ok && proofSeq.get(pid) === seq) { entry.proof[round] = was; entry.changed = wasChanged; project = project; }
  }
  async function changeProofRounds(remove) {
    moreOpen = false;
    try {
      const r = await postJson("/api/proof-round", { appid: ctx.appid, locale: target, remove });
      project.proofRounds = r.rounds; project.stageNames = r.names || [];
      // the server cut every line's ticks to the stages left, and a line left without a tick is no longer "changed
      // after a tick" (store.mjs cutStages) — the lines here follow, or a removed stage still showed "✓2" (inventory 7 #13)
      if (remove) for (const f of project.files) for (const e of f.entries) {
        if (e.proof?.length > r.rounds) e.proof = e.proof.slice(0, r.rounds);
        if (e.changed && !(e.proof || []).some(Boolean)) e.changed = false;
      }
      project = project;
    } catch (e) { setSave(false, failWhy(e)); }
  }
  // ✎ → the field; Enter or leaving it renames, Escape cancels. Removing the field fires its blur (Chromium), and Svelte's
  // listener is still there then: Escape renamed with the typed text, and Enter renamed twice — only the edit still open
  // renames (inventory 7 #8). An unchanged name isn't stored: ✎ shows an unnamed stage's default name, which then became
  // its own (in the interface's language of that moment) and announced a stage change to the team.
  // ✎ puts the focus in the box, its name selected: the button it replaced was removed, the focus went to the page — a
  // second click was needed before typing, Escape didn't reach the box, and leaving it never renamed (DEF-113)
  function focusSelect(node) { node.focus(); node.select(); }
  async function renameStage(i, name) {        // a stage's own name ("" = the default: Editing, Proofreading, Stage N)
    const ed = stageEdit;
    if (!ed || ed.i !== i) return;
    stageEdit = null;
    if (String(name ?? "").trim() === String(ed.name ?? "").trim()) return;
    try { project.stageNames = (await postJson("/api/proof-round", { appid: ctx.appid, locale: target, rename: { round: i, name } })).names || []; project = project; }
    catch (e) { notifyError(e.message); }
  }
  // Ctrl+Shift+Enter: tick the line's first unticked stage (a translated line only)
  // A game without stages: the first tick adds the first one ("Editing") and ticks it — it used to toast "add a stage
  // first", and a proofreader had to find the ⋯ menu (the audit's finding #5). Removing a stage is in the same menu.
  async function advanceStage(entry) {
    if (!hasTr(entry)) return;
    if (!project?.proofRounds) {
      await changeProofRounds(false);
      if (!project?.proofRounds) return;                 // the server refused: the footer says why
      toast($t("st.firstAdded", { s: stageName($t, 0, project.stageNames) }), "info", 6000);
    }
    const n = project.proofRounds;
    for (let k = 0; k < n; k++) if (!(entry.proof || [])[k]) { setProof(entry, k, true); return; }
  }
  async function switchTarget(newt) {
    if (!newt || newt === target || reviewing || trRun) return;
    const prev = target; target = newt;
    live = {}; spellErr = {};                      // another locale's text
    try {
      const resp = await postJson("/api/project", { appid: ctx.appid, name: ctx.name, analysis: ctx.analysis, target });
      if (resp.project) { project = resp.project; keepGroup(); }
      sugg = {}; tmChanged();
      loadReviews();                               // review markers are per locale
      loadComments();                              // so are the comments and the history (B6)
    } catch (e) { target = prev; setSave(false, failWhy(e)); }
  }
  async function refreshInstall() {
    installed = await fetchInstalled({ appid: ctx.appid, unreal: isUnreal, godot: isGodot, described: isDescribed, engine: engineName, root: ctx.analysis?.root,
      paksDir: ctx.analysis?.unreal?.paksDir, dataDir: ctx.analysis?.unity?.dataDir });
    setInstalledMark(ctx.appid, installed);              // the library row and Home's card follow (DEF-177)
  }
  // an install / removal of this game ended (the «Гра» tab, the game page, the agent): the live switch follows — a
  // subscription, never a `$:` (DEF-247)
  let gameEndSeen = get(gameJobEnded)?.n || 0;
  onDestroy(gameJobEnded.subscribe((e) => {
    if (!e || e.n === gameEndSeen) return;
    gameEndSeen = e.n;
    if (!isMedia && String(e.appid) === String(ctx.appid) && (e.kind === "install" || e.kind === "remove")) refreshInstall();
  }));
  // ── the live update (roadmap B7, Unity): with LocaForge's own install of this language in the game, each save
  // rewrites the game's translation file (1.2 s after the last one) — XUnity reads it again on Alt+R; "Show in the game"
  // presses Alt+R in the running game. Off until the translator turns it on (`lf.liveGame`): it writes into the game ──
  let liveCan = false, liveOn = getPref("lf.liveGame", "0") === "1", liveAt = 0, liveErr = "", liveTimer = null, liveBusy = null;
  $: setPref("lf.liveGame", liveOn ? "1" : "0");
  $: liveFor = isUnity && installed && !isMedia ? target : "";
  $: probeLive(liveFor);
  async function probeLive(lang) {
    liveCan = false;
    if (!lang) return;
    try { liveCan = !!(await postJson("/api/install-live", { appid: ctx.appid, analysis: ctx.analysis, target: lang, probe: true })).live; } catch { /* not ours */ }
  }
  function liveTouch() {
    if (!liveOn || !liveCan) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(liveWrite, 1200);
  }
  function liveWrite() {
    clearTimeout(liveTimer); liveTimer = null;
    liveBusy = (async () => {
      try {
        const r = await postJson("/api/install-live", { appid: ctx.appid, analysis: ctx.analysis, target });
        if (r.live) { liveAt = Date.now(); liveErr = ""; } else liveErr = r.error || r.reason || "";
      } catch (e) { liveErr = e.message; }
    })();
    return liveBusy;
  }
  // ── the look in the game (src/install/look.mjs): a line's own size in the game (the Line tab's `Size in the game`) for a
  // group of a system whose plugin sizes its texts (/api/look `systems` — Team Cherry's sheets): an override by line,
  // saved and written into an installed game at once (the installer's live update, `look: true`) ──
  let lookInfo = null, lookFor = "", lookNote = null;              // lookNote = {id: the line, text}: what the last save did
  $: lookWant = !isMedia && ctx?.appid ? `${ctx.appid}\u0000${target}` : "";
  $: if (lookWant !== lookFor) loadLook(lookWant);
  async function loadLook(want) {
    lookFor = want; lookInfo = null; lookNote = null;
    if (!want) return;
    try { const r = await getJson(`/api/look?appid=${encodeURIComponent(ctx.appid)}&locale=${encodeURIComponent(target)}`); if (lookFor === want) lookInfo = r; } catch { /* no look here */ }
  }
  $: lookSys = new Set(lookInfo?.systems || []);
  $: lookCan = !!lookInfo && !!selFile && lookSys.has(project?.files?.find((x) => x.file === selFile)?.system);
  const lookOf = (info, f, key) => info?.look?.overrides?.find((o) => !o.path && o.group === f && o.key === key) || null;
  async function setLineLook(f, key, value) {
    const v = String(value ?? "").trim(), n = Number(v);
    if (v && !(n > 0)) return;
    const [lo, hi] = lookInfo?.limits?.override || [0.3, 2];
    const change = v ? { add: [{ group: f, key, scale: Math.min(hi, Math.max(lo, Math.round(n) / 100)) }] } : { remove: [{ group: f, key }] };
    const want = lookFor;
    try {
      const r = await postJson("/api/look", { appid: ctx.appid, locale: target, ...change, ...(ctx.analysis ? { analysis: ctx.analysis } : {}) });
      if (lookFor !== want) return;
      lookInfo = { ...lookInfo, look: r.look };
      lookNote = { id: lk(f, key), text: $t(r.game?.live ? "look.ed.live" : r.game?.reason === "no-look" ? "look.ed.reinstall" : "look.ed.later") };
    } catch (e) { notifyError($t("look.saveFailed", { msg: e.message })); }
  }
  async function showInGame() {
    if (liveTimer) await liveWrite(); else if (liveBusy) await liveBusy;
    try {
      const r = await postJson("/api/install-reload", { appid: ctx.appid, analysis: ctx.analysis });
      toast($t(r.sent ? "live.sent" : r.reason === "not-running" ? "live.notRunning" : "live.manual"), r.sent ? "success" : "info", 6000);
    } catch (e) { notifyError(e.message); }
  }
  // Another stage of this game (Install is ONE flow, on the game page — bugs #2/#6), or the library.
  // The Glossary tab: the side panel's glossary closes (one editor of the list at a time), the lines that use each term
  // are counted once the tab is open and again when the terms change (a pause first: typing a term recounts once)
  function openGlossTab() {
    mainView = "gloss";
    if (panel === "gloss") panel = "row";
    if (!glossOk) loadGlossary();
  }
  $: if ((mainView === "gloss" || panel === "gloss") && project) recountUses(glossary.map((g) => g.term).join("\u0001"));
  function recountUses(key) {
    if (key === glossUsesKey && glossUses) return;
    clearTimeout(glossUsesTimer);
    glossUsesTimer = setTimeout(() => {
      const lines = project.files.flatMap((f) => f.entries.map((e) => e.source || "")), out = new Map();
      for (const g of glossary) {
        const term = String(g.term || "").trim(), k = term.toLowerCase();
        if (!term || out.has(k)) continue;
        let re;
        try { re = termPattern(term); } catch { continue; }
        let n = 0;
        for (const l of lines) if (re.test(l)) n++;
        out.set(k, n);
      }
      glossUses = out; glossUsesKey = key;
    }, glossUses ? 600 : 0);
  }
  // a click on a term's count: the lines whose source has it, the whole game, every state
  function showTermLines(term) {
    // the term's lines ONLY (the glossary's «Lines» column says so): the search as a filter, whole words, any case
    mainView = "lines"; blockSel = "all"; filter = "all"; file = ALL; qScope = "source"; qOnly = true; qWord = true; qCase = false; qRe = false; q = term; panel = "row";
    tick().then(jumpToMatch);
  }
  function toStage(tab) {
    if (isMedia) { mediaSel.set(ctx.appid); view.set("video"); return; }
    selected.set($games.find((g) => String(g.appid) === String(ctx.appid)) || { appid: ctx.appid, name: ctx.name, path: ctx.analysis?.root || $selected?.path });
    gameTab.set(tab);
    view.set("browse");
  }
  // Another game from the rail, switched IN the editor: analyzed here, then `editorCtx` swapped — App keys <Editor> on
  // its appid, so the editor opens anew in the same place. It used to go through the game's page (view "browse" +
  // `autoEditor`): the library's game list and "Analyzing the game" flashed between the two editors (the author's
  // video, 2026-12-04). A failed analysis → that game page after all: it shows why.
  let railTo = null, gone = false;
  onDestroy(() => { gone = true; });
  async function openGame(p) {
    if (railTo) return;
    const g = $games.find((x) => String(x.appid) === String(p.appid)) || { appid: p.appid, name: p.name };
    const viaPage = () => { autoEditor.set(String(p.appid)); selected.set(g); gameTab.set("translation"); view.set("browse"); };
    // A game the library has no folder for (uninstalled, or in a library not scanned — the author's "Echoes"): the
    // rail lists only games with translated lines, so its project is stored and opens without an analysis. The game
    // page route still flickered for it — and only "analyzed" the path "undefined", which gives nothing either.
    if (!g.path) { selected.set(g); gameTab.set("translation"); editorCtx.set({ appid: g.appid, name: g.name, analysis: null }); return; }
    // "Opening…" at once, as the new editor will say too; "Analyzing <game>…" only when that takes long — a game not
    // analyzed since the server started can take seconds (VOIN: > 6 s), a cached one ~50 ms (two texts in 50 ms flicker)
    railTo = String(p.appid); busy = $t("ed.opening"); busyBar = false;
    const slow = setTimeout(() => { if (!gone) busy = $t("ed.railAnalyzing", { name: g.name || p.name }); }, 400);
    let analysis = null;
    try { analysis = await rpc("analyze", { path: g.path, appid: g.appid }); } catch { /* → its page */ }
    clearTimeout(slow);
    if (gone) return;                         // left meanwhile (a stage tab, the library): don't pull the user back
    if (!analysis) { railTo = null; busy = ""; return viaPage(); }
    selected.set(g); gameTab.set("translation");
    editorCtx.set({ appid: g.appid, name: g.name, analysis });
  }
  async function remove() {
    moreOpen = false;
    if (!(await confirmDialog(isUnreal ? $t("ed.restoreConfirmUE") : isGodot ? $t("ed.restoreConfirmGodot") : isDescribed ? $t("ed.restoreConfirmSlot") : $t("ed.restoreConfirm")))) return;
    try {
      const r = await runUninstall({ appid: ctx.appid, analysis: ctx.analysis, unreal: isUnreal }); installed = false; setInstalledMark(ctx.appid, false);
      // the engine's own words; nothing there to remove, a missing backup — said, not "removed" (inventory 6a #8); what
      // the game changed since stays: said (DEF-44)
      const m = removalMessage(r, isUnreal ? "unreal" : isGodot ? "godot" : isDescribed ? "described" : "unity", changedText(r, ctx.analysis));
      if (m.type === "error") notifyError($t(m.key, m.vars));
      else toast($t(m.key, m.vars), m.type, m.type === "success" ? 4000 : 9000);
    }
    catch (e) { notifyError(e.code === "in-use" ? $t("ed.restoreInUse") : e.code === "install-running" ? $t("gp.inst.running") : e.message); }   // the game running (DEF-39), an install running
  }
  async function diagnose() {
    moreOpen = false;
    if (!(await confirmDialog($t("ed.diagnoseConfirm")))) return;
    busy = $t("ed.diagnosing");
    try { await runDiagnose({ appid: ctx.appid, analysis: ctx.analysis, signal: poll.signal }); }
    catch (e) { busy = ""; if (isAbort(e)) return; return notifyError(e.message); }
    open();
  }
  async function reset() {
    moreOpen = false;
    if (!(await confirmDialog($t("ed.resetConfirm")))) return;
    try { await clearGame(ctx.appid); } catch (e) { return notifyError(e.code === "job-running" ? $t("gp.jobRunning") : e.message); }   // DEF-175
    open();
  }
  function inspect() { moreOpen = false; inspectCurrent.set(inspectorCurrent); view.set("inspector"); }

  // Grow on input only: fitting every textarea on mount forces a reflow per row (field-sizing handles the first size).
  function autogrow(node) {
    const fit = () => { node.style.height = "auto"; node.style.height = Math.max(node.scrollHeight, 40) + "px"; };
    node.addEventListener("input", fit);
    return { destroy() { node.removeEventListener("input", fit); } };
  }
  function closeOnOutside(node, close) {      // popovers close on a click elsewhere
    const h = (e) => { if (!node.parentElement.contains(e.target)) close(); };   // its own toggle button toggles
    setTimeout(() => document.addEventListener("mousedown", h), 0);
    return { destroy() { document.removeEventListener("mousedown", h); } };
  }

  // The games in progress in a STABLE order — by name, this one in its place (lit), even at 0 %. The order used to follow
  // the last change: the game you clicked jumped to the top and the one you left went down the list (the author: "buggy").
  $: rail = isMedia ? [] : [{ appid: ctx.appid, name: ctx.name, current: true },
    ...($projects || []).filter((p) => p.translated > 0 && String(p.appid) !== String(ctx.appid))]
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))).slice(0, 24);
  $: tabPct = totals.total ? `${totals.pct}%` : "";
  let texShown = false;
  if (!isMedia && ctx.analysis?.engine?.name) getJson(`/api/textures?engine=${encodeURIComponent(ctx.analysis.engine.name)}`).then((r) => { texShown = !!r.supported; }).catch(() => {});
</script>

<svelte:window on:keydown={onWinKey} on:paste={onPaste} />

<div class="ed">
  <nav class="rail" aria-label={$t("ed.rail")}>
    <button class="rbtn" aria-label={$t(isMedia ? "ed.backVideo" : "ed.railExpand")} title={$t(isMedia ? "ed.backVideo" : "ed.railExpand")} on:click={() => toStage("translation")}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 10l2 2-2 2"/></svg>
    </button>
    <span class="rsep" aria-hidden="true"></span>
    {#each rail as p (p.appid)}
      <!-- the game being opened is lit at once, so the click shows before its analysis and lines arrive -->
      {@const lit = railTo ? railTo === String(p.appid) : !!p.current}
      <button class="rbtn" class:on={lit} aria-current={p.current ? "page" : undefined} aria-label={p.name} title={p.name}
        on:click={() => { if (!p.current) openGame(p); }}><GameAvatar appid={p.appid} name={p.name} size={30} /></button>
    {/each}
  </nav>

  <div class="main">
    <div class="ghead">
      <div class="gname">
        {#if isMedia}<span class="film" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="15" height="14" rx="2"/><path d="m17.5 10 4-2.5v9l-4-2.5"/><path d="M6 15.5h4M6 12h7"/></svg></span>
        {:else}<button class="gamebtn" on:click={() => toStage("overview")} aria-label={`${ctx.name || ""} — ${$t("ed.toGamePage")}`} data-tip={$t("ed.toGamePage")}><GameAvatar appid={ctx.appid} name={ctx.name} size={28} /><span>{ctx.name || ""}</span></button>{/if}{#if isMedia}<span>{ctx.name || ""}</span>{/if}
        {#if project?.sample}<span class="badge warn">{$t("ed.sample")}</span>{/if}</div>
      {#if isMedia}
        <nav class="stages" aria-label={$t("gp.stages")}>
          <button class="stage" on:click={() => toStage()}>← {$t("ed.backVideo")}</button>
          <button class="stage" aria-current="page">{$t("ed.subtitles")}{#if tabPct}<span class="mono pct">{tabPct}</span>{/if}</button>
        </nav>
      {:else}
        <nav class="stages" aria-label={$t("gp.stages")}>
          <button class="stage" aria-current={mainView === "text" ? "page" : undefined} on:click={() => (mainView = "text")}>{$t("gp.tab.text")}</button>
          <button class="stage" aria-current={mainView === "lines" ? "page" : undefined} on:click={() => (mainView = "lines")}>{$t("gp.tab.translation")}{#if tabPct}<span class="mono pct">{tabPct}</span>{/if}</button>
          <button class="stage" aria-current={mainView === "gloss" ? "page" : undefined} on:click={openGlossTab}>{$t("ed.stage.gloss")}{#if glossary.length}<span class="mono pct">{$fmtNum(glossary.length)}</span>{/if}</button>
          {#if texShown}<button class="stage" aria-current={mainView === "textures" ? "page" : undefined} on:click={() => (mainView = "textures")}>{$t("gp.tab.textures")}</button>{/if}
          <button class="stage" aria-current={mainView === "game" ? "page" : undefined} on:click={() => (mainView = "game")}>{$t("gp.tab.game")}</button>
        </nav>
      {/if}
      <span class="grow"></span>
      <div class="langs" role="group" aria-label={$t("ed.langs")}>
        <label><span class="sr">{$t("ed.srcLang")}</span>
          <select value={project?.source} on:change={(e) => { if (project) project.source = e.currentTarget.value; }} disabled={!project || sources.length < 2}>
            {#each sources as l}<option value={l}>{l}</option>{/each}
          </select></label>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        <label><span class="sr">{$t("ed.tgtLang")}</span>
          <!-- locked while a review or the game's auto-translate runs: both write into this language (inventory 7 #5) -->
          <select class="tgtsel" value={target} on:change={(e) => switchTarget(e.currentTarget.value)} disabled={!project || reviewing || !!trRun}>
            {#each targets as l}<option value={l}>{l}</option>{/each}
          </select></label>
      </div>
    </div>

    {#if busy}
      <div class="state" role="status">
        <div class="slabel">{busy}</div>
        {#if busyBar}
          <div class="sbar"><span style:width="{busyPct}%"></span></div>
          <div class="mono dim">{busyPct}%</div>
        {/if}
      </div>
    {:else if failMsg}
      <div class="state"><p class="fail">{failMsg}</p>
        <div class="acts"><button class="sbtn" on:click={() => toStage("overview")}>{$t("gp.tab.overview")}</button></div></div>
    {:else if project}
      <div class="tools" class:offview={mainView !== "lines"}>
        <!-- the search as Ctrl+F (lib/find.js): the counter, ↑ ↓ (Enter / Shift+Enter, F3), the options; Esc = into the line -->
        <div class="search" class:bad={!!finder.error} role="search" aria-label={$t("find.region")}>
          <label class="q"><span class="sr">{$t("ed.findLabel")}</span>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input type="text" bind:this={findInput} placeholder={$t("ed.find")} value={q} aria-invalid={finder.error ? "true" : undefined}
              on:input={(e) => { q = e.currentTarget.value; tick().then(jumpToMatch); }} on:keydown={onFindKey} /></label>
          {#if q.trim()}
            <span class="fcount mono" aria-live="polite" data-tip={finder.error ? $t("find.badRe", { e: finder.error }) : undefined}>{finder.error ? $t("find.bad")
              : matches.length ? $t("find.count", { n: $fmtNum(findAt + 1), total: $fmtNum(matches.length) }) : $t("find.none")}</span>
            <button class="inbtn" aria-label={$t("find.prev")} data-tip={$t("find.prevTip")} disabled={!matches.length} on:click={() => findStep(-1)}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6"/></svg></button>
            <button class="inbtn" aria-label={$t("find.next")} data-tip={$t("find.nextTip")} disabled={!matches.length} on:click={() => findStep(1)}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
            <button class="inbtn" aria-label={$t("find.clear")} data-tip={$t("find.clear")} on:click={() => { q = ""; findInput?.focus(); }}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
          {/if}
          <div class="fopts" role="group" aria-label={$t("find.opts")}>
            <button class="inbtn" aria-pressed={qCase} aria-label={$t("find.case")} data-tip={$t("find.caseTip")} on:click={() => (qCase = !qCase)}>Aa</button>
            <button class="inbtn" aria-pressed={qWord} aria-label={$t("find.word")} data-tip={$t("find.wordTip")} on:click={() => (qWord = !qWord)}><span class="uw">ab</span></button>
            <button class="inbtn" aria-pressed={qRe} aria-label={$t("find.regex")} data-tip={$t("find.regexTip")} on:click={() => (qRe = !qRe)}>.*</button>
          </div>
          <label class="scope"><span class="sr">{$t("ed.scope")}</span>
            <select bind:value={qScope} on:change={() => tick().then(jumpToMatch)}>
              {#each ["all", "source", "target", "key"] as s}<option value={s}>{$t("ed.scope." + s)}</option>{/each}
            </select></label>
        </div>
        {#if project.files.length > 1}
          <label class="group"><span class="glabel">{$t("ed.group")}</span>
            <select bind:value={file}>
              <option value={ALL}>{$t("ed.allGroups")} · {groupHits ? $t("ed.hits", { n: $fmtNum(allHits) }) : `${$fmtNum(gameDone)}/${$fmtNum(gameCounts.all)}`}</option>
              {#each project.files as f (f.file)}
                <option value={f.file}>{$groupName(f.file)} · {groupHits ? $t("ed.hits", { n: $fmtNum(groupHits[f.file]) }) : `${$fmtNum(f.entries.filter(hasTr).length)}/${$fmtNum(f.entries.length)}`}</option>
              {/each}
            </select></label>
        {/if}
        {#if !isMedia}
          <label class="group"><span class="glabel">{$t("ed.block")}</span>
            <select bind:value={blockSel} on:change={() => tick().then(jumpToMatch)}>
              <option value="all">{$t("blk.all")}</option>
              {#each BLOCKS as b (b)}{#if blk.counts[b] || blockSel === b}<option value={b}>{$t("blk." + b)} · {$fmtNum(blk.counts[b] || 0)}</option>{/if}{/each}
            </select></label>
        {/if}
        <div class="chips" role="group" aria-label={$t("ed.show")}>
          {#each FILTERS as [id, label] (id)}
            <!-- shown when the GAME has such lines; a picked group without any jumps to the first group with some -->
            {#if id === "all" || gameCounts[id] || filter === id}
              <button class="chipbtn" class:warnchip={(id === "attention" && counts.attention) || (id === "problems" && counts.problems)} aria-pressed={filter === id} on:click={() => pickFilter(id)}
                data-tip={cur && gameCounts[id] !== counts[id] ? $t("ed.f.inGame", { n: $fmtNum(gameCounts[id]) }) : undefined}>
                {#if STRIPED.includes(id)}<span class="sdot d-{id}" aria-hidden="true"></span>{/if}{label} <span class="mono">{$fmtNum(counts[id])}</span></button>
            {/if}
          {/each}
          {#if filter.startsWith("qa:") || filter.startsWith("sp:")}
            <button class="chipbtn" aria-pressed="true" data-tip={$t("qa.kindOff")} on:click={() => (filter = "problems")}>
              {filter.startsWith("sp:") ? $t("qa.wordChip", { w: spWordLabel }) : $t("qa.kind." + filter.slice(3))} <span aria-hidden="true">✕</span></button>
          {/if}
        </div>
        <div class="tacts">
        <div class="pop-wrap">
          <button class="pbtn" aria-expanded={autoOpen} on:click={() => { autoOpen = !autoOpen; moreOpen = false; }} disabled={!!trRun}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>
            {trRun ? $t("ed.auto.running", { done: $fmtNum(trRun.done), total: $fmtNum(trRun.total) }) : $t("ed.auto")}
            {#if !trRun}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>{/if}
          </button>
          {#if autoOpen}
            <div class="pop" role="dialog" aria-label={$t("ed.auto")} use:closeOnOutside={() => (autoOpen = false)}>
              <div class="ptitle">{autoCount ? $t("ed.auto.title", { n: $fmtNum(autoCount) }) : $t("ed.auto.none")}</div>
              {#if project.files.length > 1 && cur}
                <div class="radios" role="radiogroup" aria-label={$t("ed.auto.scope")}>
                  <label><input type="radio" bind:group={trScope} value="all" /> {$t("ed.auto.scopeAll", { n: $fmtNum(project.files.reduce((n, f) => n + todo(f, trBlock, blk.ix), 0)) })}</label>
                  <label><input type="radio" bind:group={trScope} value="file" /> {$t("ed.auto.scopeFile", { g: $groupName(cur.file), n: $fmtNum(todo(cur, trBlock, blk.ix)) })}</label>
                </div>
              {:else if project.files.length > 1}
                <p class="pnote">{$t("ed.auto.allGroups")}</p>
              {/if}
              <label class="pfield">{$t("ed.auto.engine")}
                <select bind:value={trEngine}>
                  <option value="google">{$t("tr.google")}</option>
                  {#each LLM as k}
                    {#if mtKeys[k]?.set}<option value={llmKind === k ? trEngine : k + ":" + cloudModel[k]}>{LLM_NAME[k]} · {llmKind === k ? trEngine.slice(k.length + 1) : cloudModel[k]}</option>{/if}
                  {/each}
                  {#if mtKeys.deepl?.set}<option value="deepl">DeepL</option>{/if}
                  {#each ollamaList as m}<option value={"ollama:" + m}>{$t("tr.ollama", { m })}</option>{/each}
                </select></label>
              <label class="pchk"><input type="checkbox" bind:checked={useGlossary} disabled={!glossUsable} />
                <span>{glossUsable ? $t("ed.auto.gloss", { n: glossTerms }) : $t(!glossary.length ? "ed.auto.glossNone" : trEngine === "deepl" ? "ed.auto.glossDeepl" : "ed.auto.glossOff")}</span></label>
              {#if blockSel !== "all"}
                <label class="pchk"><input type="checkbox" bind:checked={trBlockOnly} /> <span>{$t("ed.auto.onlyBlock", { b: $t("blk." + blockSel) })}</span></label>
              {/if}
              <label class="pchk"><input type="checkbox" bind:checked={skipTech} /> <span>{$t("ed.auto.tech")}</span></label>
              <p class="pnote">{$t("ed.auto.keep")}</p>
              <div class="pacts">
                <button class="gbtn" on:click={() => (autoOpen = false)}>{$t("modal.cancel")}</button>
                <button class="pbtn" on:click={runAuto} disabled={!autoCount}>{$t("ed.auto.start")}</button>
              </div>
            </div>
          {/if}
        </div>
        <div class="pop-wrap">
          <button class="sbtn btn-icon" aria-label={$t("ed.more")} title={$t("ed.more")} aria-expanded={moreOpen} on:click={() => { moreOpen = !moreOpen; autoOpen = false; }}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
          </button>
          {#if moreOpen}
            <div class="pop menu" role="menu" use:closeOnOutside={() => (moreOpen = false)}>
              <button role="menuitem" on:click={reviewFile} disabled={reviewing}>{$t("ed.m.review")}</button>
              <button role="menuitem" on:click={() => { moreOpen = false; panel = "gloss"; }}>{$t("ed.m.gloss")}</button>
              <button role="menuitem" on:click={() => { moreOpen = false; showOllama = true; }}>{$t("ed.m.ollama")}</button>
              {#if spellSupported(target)}
                <button role="menuitemcheckbox" aria-checked={spellOn} on:click={() => { moreOpen = false; spellOn = !spellOn; }}>
                  <span class="mcheck" aria-hidden="true">{spellOn ? "✓" : ""}</span>{$t("ed.m.spell")}</button>
                {#if spellActive}<button role="menuitem" on:click={() => { moreOpen = false; showSpellWords = true; }}>{$t("ed.m.spellWords")}</button>{/if}
              {/if}
              {#if !isMedia}
                <button role="menuitemcheckbox" aria-checked={markupView} aria-label={$t("ed.m.markupView")} data-tip={$t("ed.m.markupViewTip")} on:click={() => { moreOpen = false; markupView = !markupView; }}>
                  <span class="mcheck" aria-hidden="true">{markupView ? "✓" : ""}</span>{$t("ed.m.markupView")}</button>
              {/if}
              <hr />
              <button role="menuitem" on:click={() => { moreOpen = false; replaceQ = ""; }}>{$t("ed.m.replace")}<span class="mkey">Ctrl+H</span></button>
              <button role="menuitem" on:click={() => { moreOpen = false; tmSearchQ = ""; }}>{$t("ed.m.tmSearch")}<span class="mkey">Ctrl+K</span></button>
              {#if !isMedia}<button role="menuitem" on:click={() => { moreOpen = false; shotDlg = { image: null }; }} disabled={!ocrOk} title={ocrOk ? "" : $t("shot.noOcr")}>{$t("ed.m.shots")}</button>{/if}
              <hr />
              <button role="menuitem" on:click={() => openExchange("export")}>{$t("ed.m.export")}</button>
              <button role="menuitem" on:click={() => openExchange("import")}>{$t("ed.m.import")}</button>
              <hr />
              <button role="menuitem" on:click={() => changeProofRounds(false)}>{$t("ed.addProof")}</button>
              {#if rounds}<button role="menuitem" on:click={() => changeProofRounds(true)}>{$t("ed.delProof")}</button>{/if}
              <button role="menuitem" class="danger" on:click={() => { moreOpen = false; resetFileTranslations(); }} disabled={!cur}
                title={cur ? $groupName(cur.file) : $t("ed.m.resetPick")}>{$t("ed.m.resetGroup")}</button>
              {#if isUnity}
                <hr />
                <button role="menuitem" on:click={inspect}>{$t("ed.inspect")}</button>
                <button role="menuitem" on:click={diagnose}>{$t("ed.diagnose")}</button>
              {/if}
              {#if installed || !isMedia}
                <hr />
                {#if installed}<button role="menuitem" class="danger" on:click={remove}>{$t("ed.restore")}</button>{/if}
                {#if !isMedia}<button role="menuitem" class="danger" on:click={reset}>{$t("ed.reset")}</button>{/if}
              {/if}
            </div>
          {/if}
        </div>
        </div>
      </div>

      {#if q.trim() && mainView === "lines"}
        <!-- the search's summary (variant B): how much it found and where, the list of every match (the side panel's
             «Знайдено» — variant C) and «only matching lines», the old filter — off by default -->
        <div class="findbar" role="status">
          {#if finder.error}<span class="ferr">{$t("find.badRe", { e: finder.error })}</span>
          {:else if matches.length}<span>{$t("find.summary", { n: $fmtNum(matches.length), lines: $fmtNum(findCounts.lines), groups: $fmtNum(findCounts.groups) })}</span>
            {#if panel !== "find"}<button class="sbtn btn-sm" on:click={() => (panel = "find")}>{$t("find.list")}</button>{/if}
          {:else}<span>{$t("find.nothing")}</span>{/if}
          <span class="grow"></span>
          <label class="fonly" data-tip={$t("find.onlyTip")}><input type="checkbox" role="switch" bind:checked={qOnly} />{$t("find.only")}</label>
          <span class="fkeys">{$t("find.keys")}</span>
        </div>
      {/if}
      {#if spellOn && $spell.lang === target && ["missing", "downloading", "error"].includes($spell.state)}
        <div class="spbar" role="status">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18 8.5 6 13 18M5.7 14h5.6"/><path d="m14 15 2.5 2.5L21 12"/></svg>
          {#if $spell.state === "downloading"}
            <span class="sptext">{$t("sp.downloading", { pct: $spell.pct || 0 })}</span>
          {:else if $spell.state === "error"}
            <span class="sptext">{$t("sp.failed", { err: $spell.error || "" })}</span>
            {#if $spell.info}<button class="sbtn btn-sm" on:click={() => spellDownload(target, poll.signal)}>{$t("sp.retry")}</button>{/if}
            <button class="gbtn btn-sm" on:click={() => (spellOn = false)}>{$t("sp.turnOff")}</button>
          {:else}
            <span class="sptext">{$t("sp.need", { name: $spell.info?.name || "", size: $fmtNum(Math.round(($spell.info?.size || 0) / 104857.6) / 10), license: $spell.info?.license || "" })}</span>
            <button class="sbtn btn-sm" on:click={() => spellDownload(target, poll.signal)}>{$t("sp.download")}</button>
            <button class="gbtn btn-sm" on:click={() => (spellOn = false)}>{$t("sp.turnOff")}</button>
          {/if}
        </div>
      {/if}

      <div class="body">
        {#if mainView === "gloss"}
          <section class="glosswide" aria-label={$t("ed.stage.gloss")}>
            <GlossaryPane wide uses={glossUses} bind:glossary bind:useGlossary appid={ctx.appid} {target} engine={glossAi} engineName={glossAi ? aiName(glossAi) : ""}
              ok={glossOk} reload={loadGlossary} on:show={(ev) => showTermLines(ev.detail)} />
          </section>
        {:else if mainView === "text"}
          <section class="glosswide" aria-label={$t("gp.tab.text")}><TextPane analysis={ctx.analysis} appid={String(ctx.appid)} name={ctx.name} on:extracted={reloadInPlace} /></section>
        {:else if mainView === "textures"}
          <section class="glosswide texwide" aria-label={$t("gp.tab.textures")}><TexturesPane analysis={ctx.analysis} appid={String(ctx.appid)} live={!!ctx.analysis} /></section>
        {:else if mainView === "game"}
          <section class="glosswide" aria-label={$t("gp.tab.game")}><GamePane analysis={ctx.analysis} appid={String(ctx.appid)} name={ctx.name}
            on:review={() => { mainView = "lines"; showKind("errors"); }} /></section>
        {/if}
        <div class="list" class:offview={mainView !== "lines"} role="list" aria-label={$t("ed.rows")} bind:this={rowsEl} use:infiniteScroll>
          <div class="lhead" aria-hidden="true">
            <span>#</span><span>{$t("ed.colSrc", { lang: langName(project.source) || project.source })}</span><span>{$t("ed.colTgt", { lang: langName(target) || target })}</span>
          </div>
          {#each visible as r, n (r.id)}
            {@const e = r.e}
            {@const no = lineIx.byId.get(r.id)?.n ?? r.i + 1}
            {@const fl = r.f.file}
            {@const flag = flagOf(reviews, reviewedFile, savedFlags, fl, e.key)}
            {@const st = stateOf(e, flag)}
            {@const terms = termsIn(e.source, glossRe)}
            {@const qi = qaOf(qa, fl, e.key)}
            {@const rh = e.skip ? null : qa.hints?.get(r.id)}
            {@const qs = openQs(comments[r.id])}
            {@const fc = curMatch?.id === r.id ? curMatch : null}
            {@const sf = finder.re && (qScope === "all" || qScope === "source") ? srcFound(e.source, finder.re, fc?.field === "source" ? fc.s : -1) : null}
            <!-- the 💬 chip only when the thread holds more than the open questions shown under the line -->
            {@const cmMore = (comments[r.id]?.length || 0) > qs.length}
            {#if !cur && (n === 0 || visible[n - 1].f !== r.f)}
              <!-- "All groups": each group's rows start with its name; the number is the line's place in its group -->
              <div class="ghdr" role="listitem"><b>{$groupName(fl)}</b>
                <span class="mono dim">{listedHits ? $t("ed.hits", { n: $fmtNum(listedHits[fl] || 0) }) : $fmtNum(r.f.entries.length)}{#if !qOnly && finder.re && groupHits?.[fl]}{` · ${$t("find.inGroup", { n: $fmtNum(groupHits[fl]) })}`}{/if}</span></div>
            {/if}
            {@const aiOk = !flag && aiOkOf(reviewedSet, reviewedFile, savedOk, fl, e.key)}
            {@const guess = blockSel !== "all" && blk.ix.get(r.id)?.by === "guess"}
            {@const who2 = team.linked ? team.assign?.[r.id] : null}
            {@const tk = twinKey(twins, fl, e)}
            <!-- the state is the stripe on the row's left edge (its name: the number's tooltip, the side panel) and the
                 chips line shows only when it has something (the editor rework, phase 3: a one-word row went 102 → ~57 px) -->
            <!-- a click anywhere on the row picks its line (pickRow); keyboard users have its number and its field -->
            <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
            <div class="row st-{st}" class:sel={r.id === selNow} class:findcur={curMatch?.id === r.id} data-rid={domId(r.id)} role="listitem" on:click={(ev) => pickRow(ev, r.id)}>
              <div class="ncol"><button class="num mono" data-id={e.skip ? domId(r.id) : undefined} aria-label={`${$t(r.id === selNow ? "ed.rowSel" : "ed.rowN", { n: no })} · ${stateLabel($t, e, st)}`}
                data-tip={stateLabel($t, e, st)} on:click={() => { selId = r.id; panel = "row"; }}>{no}</button>
                {#if st === "proof"}<span class="nst" aria-hidden="true">✓{(e.proof || []).lastIndexOf(true) + 1}</span>{/if}</div>
              <div class="src" class:dimsrc={e.skip}>{#if e.speaker || e.note || tk}<div class="rctx">{#if e.speaker}<span class="who">{who(e.speaker, $t, glossByName)}{#if e.listener}&nbsp;→ {who(e.listener, $t, glossByName)}{/if}</span>{/if}{#if e.note}<span class="dnote" data-tip={e.note}>{$t("ed.noteShort")}</span>{/if}{#if tk}<span class="tkey mono" data-tip={$t("ed.twinTip")}>{tk}</span>{/if}</div>{/if}{#if e.optional && !String(e.source || "").trim()}<span class="dimsrc">{$t("ed.optSrc")}</span>{/if}{#if sf}{#each sf as p}{#if p.mk}<span class="mk {p.mk}" class:fhit={p.hit} class:cur={p.cur} data-tip={$t("mk." + p.mk)}>{p.t}</span>{:else}{#each p.segs as g}{#if g.hit}<mark class="fhit" class:cur={g.cur}>{g.t}</mark>{:else}{g.t}{/if}{/each}{/if}{/each}{:else}{#each srcParts(e.source) as p}{#if p.mk}<span class="mk {p.mk}" data-tip={$t("mk." + p.mk)}>{p.t}</span>{:else if panel === "gloss" && terms.length}{#each marked(p.t, glossRe) as g}{#if g.hl}<mark class="gterm">{g.t}</mark>{:else}{g.t}{/if}{/each}{:else}{p.t}{/if}{/each}{/if}{#if terms.length}
                  <!-- the glossary terms found in the SOURCE sit under it: the source column has room the field doesn't -->
                  <span class="terms" title={terms.map((g) => `${g.term} → ${g.translation || "?"}`).join("\n")}>
                    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/></svg>
                    {terms.map((g) => g.term).join(" · ")}</span>{/if}</div>
              <div class="tcol">
                {#if e.skip}
                  <div class="skipbox">
                    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h8M8 3v2M5.5 5c.5 3 2.5 5.5 5.5 7M11 5c-.8 3.5-3.5 6.5-7 8"/><path d="M13 21l4-10 4 10M14.5 17.5h5"/></svg>
                    <!-- an optional piece (a title card's half the English leaves empty — store.mjs optionalLine): «Fill» opens
                         the field; nothing is stored until a text is saved, and a clear makes it optional again -->
                    <span class="sbtxt">{$t(e.optional ? "ed.optBox" : "ed.skipBox")}</span>
                    <button class="sbtn btn-sm" on:click={() => setSkip(e, false)}>{$t(e.optional ? "ed.optFill" : "ed.unskip")}</button>
                  </div>
                {:else}
                  {#if markupView && r.id !== selNow && e.target && srcParts(e.target).some((p) => p.mk)}
                  <!-- phase 4, a VIEW (B11 holds: editing is the plain field): a row not being edited reads its translation
                       with the game's markup as chips, like the source; a click or focus selects it, and the field comes back -->
                  <div class="tview" class:warnbox={st === "attention"} role="button" tabindex="0"
                    aria-label={$t("ed.tgtLabel", { n: no })} on:click={() => editRow(r.id)} on:focus={() => editRow(r.id)}
                    on:keydown={(ev) => { if (ev.key === "Enter") editRow(r.id); }}>{#each srcParts(e.target) as p}{#if p.mk}<span class="mk {p.mk}">{p.t}</span>{:else}{p.t}{/if}{/each}</div>
                  {:else}
                  <label class="tlabel"><span class="sr">{$t("ed.tgtLabel", { n: no })}</span>
                    <!-- a save that failed: the line is as the server has it, the field keeps the text (`unsavedNow`, #7) -->
                    <!-- a line left blank on purpose: an empty field that says so (dashed, its own placeholder); typing a
                         text replaces the mark, Clear (the Line tab) takes it back to untranslated -->
                    <textarea class="tgt" class:warnbox={st === "attention"} class:unsavedbox={!!unsavedNow[r.id]} class:blankbox={e.blank && !e.target && !unsavedNow[r.id]} rows="1" data-id={domId(r.id)} use:autogrow value={unsavedNow[r.id]?.value ?? e.target ?? ""}
                      spellcheck={spellActive ? "false" : undefined} use:spellmark={{ text: live[r.id] ?? e.target ?? "", errs: spellShown[r.id], tags: true, markup: qaPolicy?.markup,
                        find: finder.re && (qScope === "all" || qScope === "target") ? { re: finder.re, cur: fc?.field === "target" ? fc.s : -1 } : null }}
                      placeholder={e.blank && !e.target ? $t("ed.blankField") : $t("ed.placeholder")} on:focus={() => onFieldFocus(r.id)} on:blur={() => onFieldBlur(e, r.id)} on:keydown={(ev) => onKey(ev, e, r.id)}
                      on:input={(ev) => { onTyping(ev, e); if (r.id === selNow) selDraft = ev.currentTarget.value; }} on:contextmenu={(ev) => onFieldMenu(ev, e)}
                      on:change={(ev) => fieldChanged(ev.currentTarget.value, e, r.id)}></textarea></label>
                  {/if}
                  {#if r.id === selNow && srcParts(e.source).some((p) => p.mk)}
                    <!-- the selected line's markup: what the source has, dashed = not (or not as often) in the translation yet;
                         a click puts it at the field's caret (mousedown keeps the field focused) -->
                    <div class="mkrow">
                      <span class="mklbl">{$t("mk.title")}</span>
                      {#each marksTally(e.source, selDraft ?? e.target ?? "", qaPolicy?.markup) as m, n (m.m)}
                        <button class="mkchip" class:miss={m.have < m.n} on:mousedown|preventDefault on:click={() => insertMark(e, m.m)}
                          data-tip={$t(m.have < m.n ? "mk.miss" : "mk.have") + (n < 9 ? ` · Alt+${n + 1}` : "")}
                          aria-label={`${$t(m.have < m.n ? "mk.miss" : "mk.have")}: ${m.m}`}>
                          {#if n < 9}<span class="mkn">{n + 1}</span>{/if}<span class="mkt">{m.m}</span></button>
                      {/each}
                    </div>
                  {/if}
                  {#if guess || cmMore || who2 || e.max || qi.length || rh || aiOk || unsavedNow[r.id] || e.blank}<div class="tmeta">
                    {#if unsavedNow[r.id]}<span class="qachip error" role="status" data-tip={$t("ed.unsavedTip")}>{$t("ed.unsavedChip")}</span>{/if}
                    {#if e.blank && !e.target}<span class="blankchip" data-tip={$t("ed.blankTip")}>{$t("ed.blankChip")}</span>{/if}
                    {#if guess}<span class="gchip" data-tip={$t("blk.guessTip")}>{$t("blk.guess")}</span>{/if}
                    {#if cmMore}
                      <button class="cmchip" class:open={hasOpenQ(comments, fl, e.key)} data-tip={$t(hasOpenQ(comments, fl, e.key) ? "cm.openTip" : "cm.tip")}
                        on:click={() => { selId = r.id; panel = "row"; }}>
                        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>
                        {comments[r.id].length}</button>
                    {/if}
                    {#if who2}<span class="achip" class:me={who2 === team.me?.id} data-tip={$t("team.assignedTo", { name: teamName(who2) })}>→ {who2 === team.me?.id ? $t("team.you") : teamName(who2)}</span>{/if}
                    {#if e.max}<span class="lim" class:over={overBy(e) > 0} title={$t("ed.maxTip", { n: e.max })}>{(e.target || "").length}/{e.max}</span>{/if}
                    {#each qi.slice(0, 3) as i (i.kind)}<button class="qachip {i.sev}" data-tip={issueText($t, i)} on:click={() => { selId = r.id; panel = "row"; }}>{$t("qa.kind." + i.kind)}</button>{/each}
                    {#if qi.length > 3}<span class="qachip warn" data-tip={qi.slice(3).map((i) => $t("qa.kind." + i.kind)).join(", ")}>+{qi.length - 3}</span>{/if}
                    {#if rh}<button class="qachip hint" data-tip={$t("qa.hint.rowTip", { x: rh.map((h) => `«${h.word}»`).join(", ") })} on:click={() => { selId = r.id; panel = "row"; }}>{$t("qa.kind.ruhint")}</button>{/if}
                    {#if aiOk}<span class="aiok" title={$t("rev.aiOk")}>✓ AI</span>{/if}
                  </div>{/if}
                  {#if e.stale && hasTr(e)}
                    <div class="flag">
                      <div class="fline"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 2.8 19.5h18.4L12 4z"/><path d="M12 10v4.5M12 17.3v.2"/></svg>
                        <span>{$t("ed.stale")}</span></div>
                      <div class="facts"><button class="sbtn btn-sm" title={$t("ed.staleKeepTip")} on:click={() => keepTranslation(e)}>{$t("ed.staleKeep")}</button></div>
                    </div>
                  {/if}
                  {#if flag}
                    <div class="flag">
                      <div class="fline"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 2.8 19.5h18.4L12 4z"/><path d="M12 10v4.5M12 17.3v.2"/></svg>
                        <span><b>{$t("ed.aiLabel")}</b> {flagText($t, flag)}</span></div>
                      {#if flag.fix}<div class="ffix">→ {flag.fix}</div>{/if}
                      <div class="facts">
                        {#if flag.fix}<button class="pbtn btn-sm" on:click={() => applyFix(e)}>{$t("rev.apply")}</button>{/if}
                        <button class="gbtn btn-sm" on:click={() => resolveReview(e)}>{$t("ed.ignore")}</button>
                        <button class="gbtn btn-sm" on:click={() => openAddTerm(e)}>{$t("ed.toGloss")}</button>
                      </div>
                    </div>
                  {/if}
                {/if}
                <!-- an open question shows under its line (the editor rework, phase 2): readable while scanning the list,
                     answered from here; "Reply…" opens the line's thread with the box focused -->
                {#each qs as c (c.id)}
                  <div class="qbox">
                    <div class="fline"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M10 9.5a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5M12 15.5v.1"/></svg>
                      <span><b>{c.author || $t("cm.noName")}</b> {#each mentionParts(c.text, team.members) as p}{#if p.m}<b class="mention">{p.t}</b>{:else}{p.t}{/if}{/each}</span></div>
                    {#if c.variants?.length}
                      <div class="vars" role="group" aria-label={$t("ed.variants")}>
                        <span class="vlab">{$t("ed.variants")}</span>
                        {#each c.variants as v}<button class="chipbtn vbtn" data-tip={$t("ed.variantTip")} disabled={e.skip} on:click={() => pickVariant(e, c, v)}>{v}</button>{/each}
                      </div>
                    {/if}
                    <div class="facts">
                      <button class="sbtn btn-sm" on:click={() => commentOp(e, { resolve: c.id, value: true })}>{$t("cm.resolve")}</button>
                      <button class="gbtn btn-sm" on:click={() => replyTo(r.id)}>{$t("cm.reply")}</button>
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {:else}
            <p class="empty">{$t("ed.noRows")}</p>
          {/each}
          {#if rows.length > visible.length}<p class="more">{$t("ed.shown", { n: $fmtNum(visible.length), total: $fmtNum(rows.length) })}</p>{/if}
        </div>
        {#if mainView === "lines" && matches.length}
          <!-- where the matches are in the whole list (variant B), the current one bright; a click goes there — a mouse's
               way, the keyboard has Enter / F3 (so the marks are no tab stops) -->
          <div class="fticks" aria-hidden="true">
            {#each tickMarks(matches, rows.length, findAt) as tk (tk.at)}
              {@const m = matches[tk.at]}
              <button class="ftick" class:cur={tk.cur} tabindex="-1" style:top="calc({(tk.pos * 100).toFixed(3)}% - 2px)"
                data-tip={$t("find.tick", { n: lineIx.byId.get(m.id)?.n ?? m.ri + 1, g: $groupName(rows[m.ri]?.f.file ?? "") })} on:click={() => findGo(tk.at)}></button>
            {/each}
          </div>
        {/if}

        <!-- the side panel's width is the user's to drag (lib/resize.js, `lf.sideW`; double-click = the default) -->
        <!-- a focusable separator with aria-valuenow is the ARIA splitter widget; Svelte counts it non-interactive -->
        <!-- svelte-ignore a11y-no-noninteractive-tabindex -->
        <div class="resizer" class:offview={PANES.includes(mainView)} role="separator" aria-orientation="vertical" tabindex="0" aria-valuenow={sideW || 0}
          aria-label={$t("ed.resizeSide")} data-tip={$t("pane.resizeTip")}
          use:resizer={{ pane: () => sideEl, edge: "left", min: SIDE_MIN, max: () => Math.max(SIDE_MIN, Math.round((sideEl?.parentElement?.offsetWidth || 0) / 2)),
            set: (w) => (sideW = w), save: (w) => setPref("lf.sideW", String(w)), reset: () => { sideW = 0; setPref("lf.sideW", null); } }}></div>
        <aside class="side" class:fixed={panel === "gloss"} class:offview={PANES.includes(mainView)} aria-label={$t("ed.side")} bind:this={sideEl} style:--side-w={sideW ? `${sideW}px` : null}>
          <div class="stabs" role="tablist" aria-label={$t("ed.side")}>
            <!-- five tabs in a narrow panel (Ukrainian is wide): short labels, counts only where something needs doing (the
                 glossary pane and the team pane show their own sizes), and the strip wraps rather than scrolling the panel -->
            <!-- every tab says what it is for (the author, 2026-12-12: «тултіпи додати») -->
            <button role="tab" aria-selected={panel === "row"} on:click={() => (panel = "row")} data-tip={$t("ed.tab.rowTip")}>{$t("ed.tab.row")}</button>
            <button role="tab" aria-selected={panel === "gloss"} on:click={() => (panel = "gloss")} data-tip={$t("ed.tab.glossTip")}>{$t("ed.tab.gloss")}</button>
            <button role="tab" aria-selected={panel === "qa"} on:click={() => (panel = "qa")}
              data-tip={qa.errorLines ? $t("ed.tab.qaTipErr", { n: $fmtNum(qa.errorLines), all: $fmtNum(qaLinesN) }) : $t("ed.tab.qaTip", { n: $fmtNum(qaLinesN) })}>{$t("ed.tab.qa")}
              {#if qa.errorLines}<span class="mono errc">{$fmtNum(qa.errorLines)}</span>{:else if qaLinesN}<span class="mono warnc">{$fmtNum(qaLinesN)}</span>{/if}</button>
            <button role="tab" aria-selected={panel === "ai"} on:click={() => (panel = "ai")} aria-label={$t("ed.tab.aiFull")} data-tip={$t("ed.tab.aiTip")}>{$t("ed.tab.ai")}
              {#if issueList.length}<span class="mono warnc">{issueList.length}</span>{/if}</button>
            {#if !isMedia}<button role="tab" aria-selected={panel === "team"} on:click={() => (panel = "team")} data-tip={$t("ed.tab.teamTip")}>{$t("ed.tab.team")}</button>{/if}
            {#if q.trim() && !finder.error}<button role="tab" aria-selected={panel === "find"} on:click={() => (panel = "find")} data-tip={$t("find.tabTip")}>{$t("find.tab")}
              <span class="mono">{$fmtNum(matches.length)}</span></button>{/if}
          </div>

          {#if panel === "row" && sel}
            {@const st = stateOf(sel, flagOf(reviews, reviewedFile, savedFlags, selFile, sel.key))}
            {@const terms = termsIn(sel.source, glossRe)}
            {@const issuesN = selQa.length + selErrs.length}
            {@const ticked = (sel.proof || []).map((v, r) => (v && r < rounds ? stageName($t, r, project.stageNames) : "")).filter(Boolean)}
            <!-- the Line tab in six blocks (2026-12-12, the author's OK of the canvas "LocaForge — права панель редактора";
                 decisions.md → "The Line tab: what's wrong first, hints together, actions last"): the line's data · what is
                 wrong with it · its glossary terms · hints for translating it · comments · stages, history and actions -->
            <div class="pane">
              <div class="sec">
                <div class="lnhead"><b>{$t("ed.rowN", { n: lineIx.byId.get(lk(selAt.f.file, selAt.e.key))?.n ?? selAt.i + 1 })}</b><span class="dim">{$t("ed.of", { n: $fmtNum(lineIx.count || selAt.f.entries.length) })}</span>
                  <span class="lchip s-{st}">{stateLabel($t, sel, st)}</span><span class="grow"></span>
                  <span class="mono small dim" data-tip={$t("ed.len", { s: sel.source.length, t: sel.target ? `${sel.target.length} (${sel.target.length >= sel.source.length ? "+" : ""}${Math.round(((sel.target.length - sel.source.length) / Math.max(sel.source.length, 1)) * 100)}%)` : "—" })}>{$t("ed.lenShort", { s: sel.source.length, t: sel.target ? sel.target.length : "—" })}</span></div>
                {#if project.files.length > 1}<div class="kv">{$t("ed.group")} <b>{$groupName(selFile)}</b></div>{/if}
                <div class="kv">{$t("ed.key")} {#if isElementId(sel.key)}<span class="unnamed" data-tip={$t("ed.keyUnnamedTip", { id: sel.key })}>{$t("ed.keyUnnamed")}</span>{:else}<code class="mono">{sel.key}</code>{/if}</div>
                {#if sel.ctx}<div class="kv">{$t(isMedia ? "ed.when" : "ed.where")} <code class="mono">{sel.ctx}</code></div>{/if}
                {#if sel.speaker}<div class="kv">{$t("ed.speaker")} <b>{who(sel.speaker, $t, glossByName)}</b>{#if sel.listener}&nbsp;→ <b>{who(sel.listener, $t, glossByName)}</b>{/if}</div>{/if}
                {#if sel.scene}<div class="kv">{$t("ed.scene")} <span>{sel.scene}</span></div>{/if}
                {#if sel.note}<div class="kv dnotebox"><span>{$t("ed.note")}</span> <span class="ntext">{sel.note}</span></div>{/if}
                {#if sel.max}<div class="kv" class:overtxt={overBy(sel) > 0}>{$t("ed.max", { n: sel.max })}{#if overBy(sel) > 0}&nbsp;· {$t("ed.maxOver", { n: overBy(sel) })}{/if}</div>{/if}
                {#if hasTr(sel) && histNow?.[0] && (sel.target ? histNow[0].v === sel.target && !histNow[0].b : !!histNow[0].b)}<div class="kv">{$t("ed.origin")} <span>{originLabel($t, histNow[0].o)} · {when(histNow[0].t)}</span></div>{/if}
                {#if sel.blank && !sel.target}<div class="kv blanktxt">{$t("ed.blankOn")}</div>{/if}
                {#if sel.changed && hasTr(sel)}<div class="kv warntxt">{$t("st.changed")}</div>{/if}
                {#if lookCan && !sel.skip}
                  {@const ov = lookOf(lookInfo, selFile, sel.key)}
                  <div class="kv lookfld"><label for="look-line" data-tip={$t("look.ed.tip")}>{$t("look.ed.title")}</label>
                    <input id="look-line" class="pctin" type="number" min={(lookInfo.limits?.override?.[0] ?? 0.3) * 100} max={(lookInfo.limits?.override?.[1] ?? 2) * 100} step="1"
                      value={ov ? Math.round(ov.scale * 100) : ""} placeholder={$t("look.ed.ph", { pct: Math.round((lookInfo.look?.scale ?? 1) * 100) })}
                      on:change={(ev) => setLineLook(selFile, sel.key, ev.currentTarget.value)} /> %
                    {#if ov}<button class="gbtn btn-sm" on:click={() => setLineLook(selFile, sel.key, "")}>{$t("look.ed.clear")}</button>{/if}
                    {#if lookNote?.id === selNow}<span class="small">{lookNote.text}</span>{/if}</div>
                {/if}
                {#if !isMedia && blk.ix.get(selNow)}
                  {@const bk = blk.ix.get(selNow)}
                  {@const cont = containerOf(selFile, sel)}
                  {@const pat = patternOf(cont)}
                  {@const like = pat && blk.likes[pat]?.tables > 1 ? blk.likes[pat] : null}
                  <div class="kv">{$t("ed.block")} <b>{$t("blk." + bk.block)}</b> <span class="dim small">· {$t("blk.by." + bk.by, { c: bk.by === "pattern" ? pat : $groupName(cont) })}</span></div>
                  <details class="blkset">
                    <summary>{$t("blk.change")}</summary>
                    <label>{$t("blk.thisLine")}
                      <select value={blockOwn.lines[selNow] || ""} on:change={(ev) => setBlock("line", selNow, ev.currentTarget.value)}>
                        <option value="">{$t("blk.auto")}</option>
                        {#each BLOCKS as b (b)}<option value={b}>{$t("blk." + b)}</option>{/each}
                      </select></label>
                    <label>{$t("blk.whole", { c: $groupName(cont), n: $fmtNum(blk.sizes[cont] || 0) })}
                      <select value={blockOwn.containers[cont] || ""} on:change={(ev) => setBlock("container", cont, ev.currentTarget.value)}>
                        <option value="">{$t("blk.auto")}</option>
                        {#each BLOCKS as b (b)}<option value={b}>{$t("blk." + b)}</option>{/each}
                      </select></label>
                    {#if like}
                      <label data-tip={$t("blk.likeTip", { ex: like.ex.join(", ") })}>{$t("blk.like", { c: pat, t: $fmtNum(like.tables), n: $fmtNum(like.lines) })}
                        <select value={blockOwn.patterns?.[pat] || ""} on:change={(ev) => setBlock("pattern", pat, ev.currentTarget.value)}>
                          <option value="">{$t("blk.auto")}</option>
                          {#each BLOCKS as b (b)}<option value={b}>{$t("blk." + b)}</option>{/each}
                        </select></label>
                    {/if}
                  </details>
                {/if}
              </div>

              <!-- a line with a thread shows it first (the editor rework, phase 2): a question is what the proofreader
                   came for; a line without one keeps the comment box lower down, after the memory and machine translation -->
              {#if comments[selNow]?.length}
                <LineComments thread={comments[selNow]} members={team.members} me={team.me?.id} linked={team.linked} bind:draft={cmDraft} {when} {mentionParts}
                  on:resolve={(ev) => commentOp(sel, { resolve: ev.detail.id, value: !ev.detail.resolved })}
                  on:remove={(ev) => removeComment(sel, ev.detail)} on:add={(ev) => addComment(sel, ev.detail)} />
              {/if}

              {#if issuesN || selDismissed.length}
                <section class="sec" aria-label={$t("ed.issuesTitle")}>
                  <div class="h3row"><h3>{$t("ed.issuesTitle")}</h3>{#if issuesN}<span class="mono small warnc">{issuesN}</span>{/if}</div>
                  {#each selQa as i (i.kind)}
                    <div class="qaw">
                      <div class="spwhead"><span class="qadot {i.sev}" aria-hidden="true"></span><b>{$t("qa.kind." + i.kind)}</b>
                        <span class="dim small">{$t("qa.sev." + i.sev)}</span></div>
                      <div class="small">{issueText($t, i)}</div>
                      {#if i.kind === "consistency"}
                        {#each variantsOf(project, sel) as v (v.text)}
                          <div class="variant"><span class="vtext">{v.text}</span><span class="dim small">{$t("qa.lines", { n: v.n })}</span>
                            {#if v.text !== sel.target}<button class="sbtn btn-sm" on:click={() => saveTarget(sel, v.text)}>{$t("qa.use")}</button>{/if}</div>
                        {/each}
                      {/if}
                      {#if i.kind === "russianism"}
                        {#each i.found as f (f.s + ":" + f.word)}
                          <div class="variant"><span class="vtext">«{f.word}» →</span>
                            {#each f.to as v}<button class="sbtn btn-sm" data-tip={$t("qa.ru.useTip", { a: f.word, b: v })} on:click={() => useRussianism(sel, f, v)}>{v}</button>
                            {:else}<span class="dim small">{f.id === "list" ? $t("qa.ru.list", { s: suggestionWords(f.sugg).join(", ") || "—" }) : $t("qa.ru." + f.id)}</span>{/each}
                            {#if f.id === "list"}<button class="gbtn btn-sm" data-tip={$t("qa.ru.unlistTip", { w: f.lemma })} on:click={() => ruDecide("remove", f.lemma)}>{$t("qa.ru.unlist")}</button>{/if}</div>
                        {/each}
                      {/if}
                      <div class="row-acts">
                        {#if fixed(sel, i.kind, qaPolicy) != null}<button class="sbtn btn-sm" data-tip={$t("qa.fixTip", { v: fixed(sel, i.kind, qaPolicy) })} on:click={() => fixIssue(sel, i.kind)}>{$t("qa.fix")}</button>{/if}
                        <button class="gbtn btn-sm" data-tip={$t("qa.dismissTip")} on:click={() => dismissIssue(sel, i.kind)}>{$t("qa.dismiss")}</button>
                      </div>
                    </div>
                  {/each}
                  {#each selErrs as x (x.s + ":" + x.w)}
                    {@const gl = x.mixed ? null : glossStems.get(stemOf(x.w))}
                    {@const like = gl ? modelsFor(gl.w)[0] || "" : ""}
                    <div class="spw">
                      <div class="spwhead"><span class="qadot" aria-hidden="true"></span><b>{$t("qa.kind.spelling")}</b>
                        <span class="spword" class:mixed={x.mixed}>{x.w}</span>{#if x.mixed}<span class="dim small">{$t("sp.mixed")}</span>{/if}</div>
                      {#if gl}<div class="small">{$t("ed.spTermForm", { term: gl.g.translation })}</div>
                      {:else if !x.mixed}
                        <div class="row-acts">
                          {#each spSuggFor(spSugg[x.w], x.w, qaPolicy) as s}<button class="sbtn btn-sm" data-tip={$t("ed.spReplaceTip", { w: s })} on:click={() => replaceWord(sel, x, s, null)}>{s}</button>
                          {:else}{#if spSugg[x.w]}<span class="dim small">{$t("sp.none")}</span>{/if}{/each}
                        </div>
                      {/if}
                      <div class="row-acts">
                        {#if gl && like}<button class="sbtn btn-sm" data-tip={$t("ed.spTeachTip", { w: gl.w, like })} on:click={() => teachTerm(gl, like)}>{$t("ed.spTeach", { like })}</button>{/if}
                        {#if !x.mixed}<button class="gbtn btn-sm" data-tip={$t("ed.spAddTip")} on:click={() => (spellAdd = { w: x.w })}>{$t("sp.addShort")}</button>{/if}
                        <button class="gbtn btn-sm" data-tip={$t("ed.spIgnoreTip")} on:click={() => ignoreWord(sel, x.w)}>{$t("sp.ignoreShort")}</button>
                      </div>
                    </div>
                  {/each}
                  {#each selDismissed as kind (kind)}
                    <div class="qdisrow"><span class="small dim">{$t("ed.dismissedOne", { kind: $t("qa.kind." + kind) })}</span><span class="grow"></span>
                      <button class="gbtn btn-sm" data-tip={$t("ed.undismissTip")} on:click={() => undismiss(sel, kind)}>{$t("ed.undismiss")}</button></div>
                  {/each}
                </section>
              {/if}
              {#if selHints.length}
                <section class="sec" aria-label={$t("qa.hint.title")}>
                  <div class="h3row"><h3>{$t("qa.hint.title")}</h3><span class="mono small">{selHints.length}</span></div>
                  <p class="small dim">{$t("qa.hint.what")}</p>
                  {#each selHints as h (h.s + ":" + h.word)}
                    <div class="qaw">
                      <div class="spwhead"><span class="qadot hint" aria-hidden="true"></span><b>«{h.word}»</b>
                        {#if h.lemma !== h.word.toLowerCase()}<span class="dim small">{h.lemma}</span>{/if}</div>
                      <div class="small">{hintWhy($t, h)}</div>
                      <div class="row-acts">
                        <button class="sbtn btn-sm" data-tip={$t("qa.hint.addTip", { w: h.lemma })} on:click={() => ruDecide("add", h.lemma)}>{$t("qa.hint.add")}</button>
                        <button class="gbtn btn-sm" data-tip={$t("qa.hint.neverTip", { w: h.lemma })} on:click={() => ruDecide("never", h.lemma)}>{$t("qa.hint.never")}</button>
                        <button class="gbtn btn-sm" data-tip={$t("qa.hint.sumTip", { w: h.lemma })} on:click={() => openSum(h.lemma)}>{$t("qa.hint.sum")}</button>
                      </div>
                    </div>
                  {/each}
                </section>
              {/if}

              {#if terms.length}
                <section class="sec" aria-label={$t("ed.terms")}>
                  <h3>{$t("ed.terms")}</h3>
                  {#each terms as g}
                    <div class="term"><div><span class="dim">{g.term}</span> → <b>{g.translation || "?"}</b></div>
                      <span class="tkind">{[kindLabel($t, g.type), genderLabel($t, g.gender)].filter(Boolean).join(" · ")}</span></div>
                  {/each}
                </section>
              {/if}

              {#if !sel.skip}
                <section class="sec" aria-label={$t("ed.hintsTitle")}>
                  <h3>{$t("ed.hintsTitle")}</h3>
                  <div class="hcard">
                    {#if formsIn(sel.source).length}
                      <div class="hrow">
                        <div class="hhd"><b>{$t("pl.title")}</b></div>
                        <p class="small">{$t(String(target).startsWith("uk") ? "pl.uk" : "pl.other")}</p>
                      </div>
                    {/if}
                    <div class="hrow" aria-label={$t("ed.tm.title")} role="group">
                      <div class="hhd"><b>{$t("ed.tm.title")}</b><span class="grow"></span>
                        <button class="gbtn btn-sm" data-tip={$t("ed.tm.searchTip")} on:click={() => (tmSearchQ = "")}>{$t("ed.tm.search")}</button></div>
                  {#if tmNow == null}
                    <p class="dim small">{$t("ed.tm.loading")}</p>
                  {:else if !tmNow.length}
                    <p class="dim small">{$t("ed.tm.none")}</p>
                  {:else}
                    {#each tmNow.slice(0, 3) as m, i (i + "\u0000" + m.source + "\u0000" + m.target)}
                      <div class="tmm">
                        <div class="tmhead">
                          <span class="pct" class:p100={m.pct === 100} class:p99={m.pct === 99}>{m.pct}%</span>
                          <span class="tmgame">{m.same ? $t("ed.tm.thisGame") : m.game}</span>
                          <span class="lchip sm s-{m.state}">{tmState($t, m)}</span>
                          {#if m.count > 1}<span class="dim small">{$t("ed.tm.times", { n: $fmtNum(m.count) })}</span>{/if}
                        </div>
                        <div class="tmsrc">{#each diffWords(sel.source, m.source) as p}{#if p.d}<mark class="tmd">{p.t}</mark>{:else}{p.t}{/if}{/each}</div>
                        <div class="tmtgt">{m.target}</div>
                        <div class="row-acts">
                          <button class="sbtn btn-sm" on:click={() => insertTm(sel, m)}>{$t("ed.tm.insert", { n: i + 1 })}</button>
                          {#if m.adapted}<span class="dim small">{$t("ed.tm.adapted")}</span>{/if}
                        </div>
                      </div>
                    {/each}
                  {/if}
                    </div>
                    <div class="hrow" aria-label={$t("ed.mtTitle")} role="group">
                      <div class="hhd"><b>{$t("ed.mtTitle")}</b><span class="dim small">{mtName}</span></div>
                  {#if sugg[selNow] != null}
                    <div class="sugg">{sugg[selNow]}</div>
                    <div class="row-acts">
                      <button class="sbtn btn-sm" on:click={() => saveTarget(sel, sugg[selNow], { mt: true, origin: mtOrigin() })}>{$t("ed.mtInsert")}</button>
                      <button class="gbtn btn-sm" on:click={() => copySource(sel)}>{$t("ed.copySrc")}</button>
                    </div>
                  {:else}
                    <div class="row-acts">
                      <button class="sbtn btn-sm" on:click={() => suggest(sel)} disabled={suggBusy === selNow}>{suggBusy === selNow ? $t("ed.translating") : $t("ed.mtShow")}</button>
                      <button class="gbtn btn-sm" on:click={() => copySource(sel)}>{$t("ed.copySrc")}</button>
                    </div>
                  {/if}
                    </div>
                    <div class="hrow" aria-label={$t("ed.aiVarTitle")} role="group">
                      <div class="hhd"><b>{$t("ed.aiVarTitle")}</b><span class="dim small">{reviewAi ? aiName(reviewAi) : ""}</span></div>
                  <div class="row-acts">
                    <button class="gbtn btn-sm" disabled={!reviewAi || sel.skip || varBusy === selNow} data-tip={reviewAi ? $t("ed.aiVarTip") : $t("gloss.needAi")}
                      on:click={() => aiVariants(sel)}>{varBusy === selNow ? $t("ed.aiVarBusy") : $t("ed.aiVarAsk")}</button>
                  </div>
                    </div>
                  </div>
                </section>

                {#if !comments[selNow]?.length}
                  <LineComments thread={[]} members={team.members} me={team.me?.id} linked={team.linked} bind:draft={cmDraft} {when} {mentionParts}
                    on:add={(ev) => addComment(sel, ev.detail)} />
                {/if}

                {#if selShots.length}
                  <section class="sec" aria-label={$t("shot.lineTitle")}>
                    <h3>{$t("shot.lineTitle")} <span class="dim small">{selShots.length}</span></h3>
                    <div class="shots">
                      {#each selShots as id (id)}
                        <button class="shotthumb" on:click={() => (shotBig = id)} title={$t("shot.big")}><img src={shotUrl(id)} alt={$t("shot.big")} loading="lazy" /></button>
                      {/each}
                    </div>
                  </section>
                {/if}

                <details class="sec fold" bind:open={stagesOpen}>
                  <summary><b>{$t("ed.proofTitle")}</b> <span class="dim small">· {rounds ? (ticked.length ? ticked.join(", ") : $t("ed.stagesNoTick")) : $t("ed.stagesNone")}</span></summary>
                  {#each Array.from({ length: rounds }) as _, r}
                    <div class="stage">
                      {#if stageEdit?.i === r}
                        <input class="field stagein" value={stageEdit.name} aria-label={$t("st.rename")} use:focusSelect
                          on:keydown={(ev) => { if (ev.key === "Enter") renameStage(r, ev.currentTarget.value); else if (ev.key === "Escape") { ev.stopPropagation(); stageEdit = null; } }}
                          on:blur={(ev) => renameStage(r, ev.currentTarget.value)} />
                      {:else}
                        <label class="pchk"><input type="checkbox" checked={!!(sel.proof && sel.proof[r])} disabled={!hasTr(sel)}
                          on:change={(ev) => setProof(sel, r, ev.currentTarget.checked)} /> {stageName($t, r, project.stageNames)}</label>
                        <button class="gbtn btn-icon btn-sm stagebtn" aria-label={$t("st.rename")} title={$t("st.rename")}
                          on:click={() => (stageEdit = { i: r, name: project.stageNames?.[r] || stageName($t, r, []) })}>✎</button>
                      {/if}
                    </div>
                  {:else}
                    <p class="dim small">{$t("ed.noRounds")}</p>
                  {/each}
                  <div class="row-acts"><button class="gbtn btn-sm" on:click={() => changeProofRounds(false)}>{$t("ed.addRound")}</button></div>
                </details>

                {#if histNow?.length}
                  <details class="sec hist">
                    <summary><b>{$t("hist.title")}</b> <span class="dim small">{histNow.length}</span></summary>
                    {#each histNow as v, vi (vi)}
                      <div class="hver">
                        <div class="hhead"><span class="dim small">{when(v.t)} · {originLabel($t, v.o)}</span>
                          {#if v.v !== (sel.target || "") || !!v.b !== (!!sel.blank && !sel.target)}<button class="gbtn btn-sm" on:click={() => restoreVersion(sel, v)}>{$t("hist.restore")}</button>{/if}</div>
                        <div class="htext" class:hempty={!v.v}>{v.v || $t(v.b ? "hist.blank" : "hist.empty")}</div>
                      </div>
                    {/each}
                  </details>
                {/if}
              {/if}

              <!-- a line "not for translation" can be asked about too ("why is this skipped?"): it showed a thread it
                   had, but offered no box to start one -->
              {#if sel.skip && !comments[selNow]?.length}
                <LineComments thread={[]} members={team.members} me={team.me?.id} linked={team.linked} bind:draft={cmDraft} {when} {mentionParts}
                  on:add={(ev) => addComment(sel, ev.detail)} />
              {/if}

              <section class="sec" aria-label={$t("ed.actsTitle")}>
                <h3>{$t("ed.actsTitle")}</h3>
                <div class="row-acts">
                  {#if sel.skip}
                    <button class="sbtn btn-sm" on:click={() => setSkip(sel, false)}>{$t(sel.optional ? "ed.optFill" : "ed.unskip")}</button>
                  {:else}
                    <button class="gbtn btn-sm" data-tip={$t("ed.skipHint")} on:click={() => setSkip(sel, true)}>{$t("ed.skipBtnShort")}</button>
                    <!-- left blank on purpose: an empty translation that counts as one (the game shows nothing there) -->
                    {#if !(sel.blank && !sel.target) && !sel.optional}
                      <button class="gbtn btn-sm" data-tip={$t("ed.blankHint")} on:click={() => blankRow(sel)}>{$t("ed.blankBtnShort")}</button>
                    {/if}
                    {#if hasTr(sel)}<button class="gbtn btn-sm dangerTxt" on:click={() => clearRow(sel)}>{$t(sel.target ? "ed.clearTr" : "ed.unblank")}</button>{/if}
                  {/if}
                </div>
              </section>
            </div>
          {:else if panel === "qa" && qaView === "spell"}
            <!-- spelling by words: each unknown word once, with its forms and lines; a click = its lines in the list -->
            <div class="pane">
              <div class="qback"><button class="gbtn btn-sm" on:click={() => (qaView = "all")}>← {$t("qa.back")}</button></div>
              <div><h3 class="qh">{$t("qa.kind.spelling")}</h3>
                <p class="small dim">{$t("qa.spWords", { w: $fmtNum(spellGroups.length), n: $fmtNum(spellLinesN) })}</p></div>
              {#if spellTermLines}
                <div class="qcall">
                  <p class="small">{$t("qa.termsCall", { n: $fmtNum(spellTermLines) })}</p>
                  <button class="sbtn btn-sm" on:click={() => (spellTerms = true)} data-tip={$t("qa.termsTip")}>{$t("qa.termsBtn")}</button>
                </div>
              {/if}
              <div class="spg" role="list">
                {#each spellGroups.slice(0, 300) as g (g.k)}
                  {@const like = g.gl ? modelsFor(g.gl.w)[0] : ""}
                  <div class="spgrow" role="listitem">
                    <div class="spg1">
                      <button class="spgw" aria-pressed={filter === "sp:" + g.k} on:click={() => showSpellWord(g)} data-tip={$t("qa.wordTip", { w: g.w })}>
                        <span class="spword" class:mixed={g.mixed}>{g.w}</span></button>
                      {#if g.gl}<span class="qtag brand" data-tip={$t("qa.tagTermTip", { term: g.gl.g.term })}>{like ? $t("qa.tagTermLike", { like }) : $t("qa.tagTerm")}</span>
                      {:else if g.sound}<span class="qtag">{$t("qa.tagSound")}</span>
                      {:else if g.mixed}<span class="qtag warn">{$t("sp.mixed")}</span>{/if}
                      <span class="grow"></span><span class="mono small dim">{$t("qa.linesN", { n: $fmtNum(g.lines) })}</span>
                    </div>
                    {#if g.forms.length > 1 || g.forms[0][0] !== g.w}<div class="spforms small dim">{g.forms.slice(0, 6).map(([f]) => f).join(" · ")}{g.forms.length > 6 ? " …" : ""}</div>{/if}
                    {#if !g.mixed}
                      <div class="row-acts">
                        {#if g.sound}<button class="gbtn btn-sm" on:click={() => skipForms(g)} data-tip={$t("qa.skipTip")}>{$t("qa.skip")}</button>
                        {:else}<button class="gbtn btn-sm" on:click={() => (spellAdd = { w: g.w })} data-tip={$t("qa.addTip")}>+ {$t("qa.add")}</button>{/if}
                      </div>
                    {/if}
                  </div>
                {/each}
                {#if spellGroups.length > 300}<p class="small dim">{$t("qa.more", { n: $fmtNum(spellGroups.length - 300) })}</p>{/if}
              </div>
            </div>
          {:else if panel === "qa"}
            <div class="pane">
              <p class="small dim">{$t("qa.purpose")}</p>
              <!-- the one number: the same as the tab's badge and the Problems chip -->
              <section class="qsum" aria-label={$t("qa.title")}>
                {#if qaLinesN}
                  <div class="qbig"><b class="mono">{$fmtNum(qaLinesN)}</b> <span>{$t("qa.toReview", { n: qaLinesN })}</span></div>
                  <p class="small dim">{$t("qa.split", { r: $fmtNum(qa.errorLines + qa.warnLines), s: $fmtNum(spellLinesN) })}</p>
                  <button class="gbtn btn-sm" aria-pressed={filter === "problems"} on:click={() => pickFilter("problems")}>{$t("qa.showAll")}</button>
                {:else}
                  <div class="qbig ok"><span aria-hidden="true">✓</span> <span>{$t("qa.clean")}</span></div>
                {/if}
              </section>

              {#each QA_GROUPS as [gid, kinds] (gid)}
                {@const here = qaKinds.filter((k) => kinds.includes(k.kind))}
                <section class="qgrp" aria-label={$t("qa.g." + gid)}>
                  <div class="qghead"><h3>{$t("qa.g." + gid)}</h3>
                    <span class="grow"></span>
                    {#if qaGroupN[gid]}<span class="mono" class:errc={gid === "break"} class:warnc={gid !== "break"}>{$fmtNum(qaGroupN[gid])}</span>
                    {:else}<span class="okc" aria-label={$t("qa.none")}>✓ 0</span>{/if}</div>
                  <p class="small dim">{$t("qa.g." + gid + "Hint")}</p>
                  {#each here as k (k.kind)}
                    <button class="qarow" aria-pressed={filter === "qa:" + k.kind} on:click={() => showKind(k.kind)}>
                      <span class="qadot {k.sev}" aria-hidden="true"></span><span class="grow">{$t("qa.kind." + k.kind)}</span>
                      <span class="mono">{$fmtNum(k.n)}</span></button>
                  {/each}
                  {#if gid === "typo" && qaPolicy}
                    <div class="qpol">
                      <span class="small dim qsigns">{$t("qa.signs")}
                        {#each Object.keys(POLICY_CHOICES) as k (k)}<span class="sign" data-tip={$t("qa.p." + k)}>{qaPolicy[k] === "any" ? $t("qa.p.any") : qaPolicy[k]}</span>{/each}</span>
                      <button class="gbtn btn-sm" aria-expanded={policyOpen} on:click={() => (policyOpen = !policyOpen)}>{$t("qa.changeSigns")}</button>
                    </div>
                    {#if policyOpen}
                      <div class="qpolset" aria-label={$t("qa.policy")} role="group">
                        {#each Object.entries(POLICY_CHOICES) as [k, choices] (k)}
                          <label class="pfield">{$t("qa.p." + k)}
                            <select value={qaPolicy[k]} on:change={(ev) => setPolicy(k, ev.currentTarget.value)}>
                              {#each choices as o}<option value={o}>{o === "any" ? $t("qa.p.any") : o}</option>{/each}
                            </select></label>
                        {/each}
                      </div>
                    {/if}
                  {/if}
                </section>
              {/each}

              <section class="qgrp" aria-label={$t("qa.hint.title")}>
                <div class="qghead"><h3>{$t("qa.hint.title")}</h3><span class="grow"></span>
                  {#if qaHints && hintLinesN}<span class="mono">{$fmtNum(hintLinesN)}</span>{/if}</div>
                <p class="small dim">{$t("qa.hint.hint")}</p>
                <label class="fonly"><input type="checkbox" role="switch" checked={qaHints} on:change={(ev) => setHints(ev.currentTarget.checked)} />{$t("qa.hint.on")}</label>
                {#if (qaHints || ruList.add.length) && hintFailed}<p class="small warnc">{$t("qa.hint.failed")}</p>
                {:else if qaHints && !hintTable}<p class="small dim">{$t("qa.hint.loading")}</p>
                {:else if qaHints && hintLinesN}
                  <button class="qarow" aria-pressed={filter === "qa:ruhint"} on:click={() => showKind("ruhint")}>
                    <span class="qadot hint" aria-hidden="true"></span><span class="grow">{$t("qa.kind.ruhint")}</span>
                    <span class="mono">{$fmtNum(hintLinesN)}</span></button>
                {:else if qaHints}<span class="okc">✓ 0</span>{/if}
                {#if ruList.add.length || ruList.never.length}
                  <details class="small">
                    <summary>{$t("qa.hint.lists", { a: $fmtNum(ruList.add.length), n: $fmtNum(ruList.never.length) })}</summary>
                    {#each [["add", ruList.add], ["never", ruList.never]] as [how, words] (how)}
                      {#if words.length}
                        <div class="rulist"><span class="dim">{$t("qa.hint.list." + how)}</span>
                          {#each words as w (w)}<button class="chipbtn" data-tip={$t("qa.hint.undoTip", { w })} on:click={() => ruDecide("remove", w)}>{w} ✕</button>{/each}</div>
                      {/if}
                    {/each}
                  </details>
                {/if}
              </section>

              <section class="qgrp" aria-label={$t("qa.kind.spelling")}>
                <div class="qghead"><h3>{$t("qa.kind.spelling")}</h3><span class="grow"></span>
                  {#if spellLinesN}<span class="mono warnc">{$fmtNum(spellLinesN)}</span>
                  {:else if spellActive}<span class="okc">✓ 0</span>{/if}</div>
                {#if spellActive}
                  <p class="small dim">{$t("qa.spHint")}</p>
                  {#if spellLinesN}
                    <div class="row-acts">
                      <button class="sbtn btn-sm" on:click={() => (qaView = "spell")}>{$t("qa.byWords")}</button>
                      <button class="gbtn btn-sm" aria-pressed={filter === "qa:spelling"} on:click={() => showKind("spelling")}>{$t("qa.spLines")}</button>
                    </div>
                  {/if}
                {:else}
                  <p class="small dim">{spellSupported(target) ? $t("qa.spOff") : $t("qa.spNone")}</p>
                {/if}
              </section>

              {#if qaDismissed.lines}
                <section class="qgrp qdis" aria-label={$t("qa.dismissedTitle")}>
                  <div class="qghead"><h3>{$t("qa.dismissedTitle")}</h3><span class="grow"></span><span class="mono dim">{$fmtNum(qaDismissed.lines)}</span></div>
                  <p class="small dim">{$t("qa.dismissedHint")}</p>
                  <div class="qchips">{#each qaDismissed.by as [kind, n] (kind)}<span class="qtag">{$t("qa.kind." + kind)} {$fmtNum(n)}</span>{/each}</div>
                  <div class="row-acts"><button class="gbtn btn-sm" aria-pressed={filter === "qa:dismissed"} on:click={() => showKind("dismissed")}>{$t("qa.dismissedShow")}</button></div>
                </section>
              {/if}

              <button class="linkbtn small" on:click={() => (panel = "ai")}>{$t("qa.aiNote")}</button>
            </div>
          {:else if panel === "gloss"}
            <GlossaryPane bind:glossary bind:useGlossary appid={ctx.appid} {target} engine={glossAi} engineName={glossAi ? aiName(glossAi) : ""}
              ok={glossOk} reload={loadGlossary} uses={glossUses} lineTerms={sel ? termsIn(sel.source, glossRe) : []} on:wide={openGlossTab} />
          {:else if panel === "find"}
            <!-- every match, by group and line (variant C): the line's number across the game, the match in its words; a
                 click = the current match, as Enter would make it -->
            <section class="sec findlist" aria-label={$t("find.tab")}>
              <h3>{matches.length ? $t("find.summary", { n: $fmtNum(matches.length), lines: $fmtNum(findLines), groups: $fmtNum(findGroups.length) }) : $t("find.nothing")}</h3>
              <p class="dim small">«{q}» · {$t("ed.scope." + qScope)}{qCase ? " · Aa" : ""}{qWord ? ` · ${$t("find.word")}` : ""}{qRe ? " · .*" : ""}</p>
              {#each findGroups as g}
                {@const open = !findFold.has(g.file)}
                <button class="fgrp" aria-expanded={open} on:click={() => { if (open) findFold.add(g.file); else findFold.delete(g.file); findFold = findFold; }}>
                  <span class="fcar" aria-hidden="true">{open ? "▾" : "▸"}</span><span class="fgname">{$groupName(g.file)}</span><span class="mono fgn">{$fmtNum(g.n)}</span></button>
                {#if open}
                  {#each g.lines.slice(0, FIND_LIST_MAX) as l (l.id)}
                    {@const sn = snippetOf(l.first)}
                    <button class="fline" class:cur={curMatch?.id === l.id} on:click={() => findGo(curMatch?.id === l.id ? findAt : l.at)}>
                      <span class="mono fno">{lineIx.byId.get(l.id)?.n ?? l.ri + 1}</span>
                      <span class="ftxt">{#if FIND_FIELD[l.first.field]}<span class="dim">{$t(FIND_FIELD[l.first.field])}: </span>{/if}{sn.cutL ? "…" : ""}{sn.pre}<mark class="fhit" class:cur={curMatch?.id === l.id && curMatch.s === l.first.s && curMatch.field === l.first.field}>{sn.hit}</mark>{sn.post}{sn.cutR ? "…" : ""}{#if l.n > 1}<span class="dim mono"> ×{l.n}</span>{/if}</span></button>
                  {/each}
                  {#if g.lines.length > FIND_LIST_MAX}<p class="dim small fmore">{$t("find.more", { n: $fmtNum(g.lines.length - FIND_LIST_MAX) })}</p>{/if}
                {/if}
              {/each}
            </section>
          {:else if panel === "team"}
            <TeamPane appid={ctx.appid} {target} bind:team bind:userName stages={teamStages} scopes={teamScopes} linesOf={teamLines}
              on:changed={() => { startTeamSync(); syncTeamNow(); }} on:synced={async () => { await reloadInPlace(); team = await getJson(`/api/team?appid=${encodeURIComponent(ctx.appid)}`); }}
              on:locale={async (ev) => { await switchTarget(ev.detail); syncTeamNow(); }} />
          {:else if panel === "ai"}
            <div class="pane">
              {#if !reviewAi}
                <p>{$t("ed.ai.need")}</p>
                <div class="row-acts"><button class="sbtn" on:click={() => (showOllama = true)}>{$t("ed.ai.setup")}</button>
                  <button class="sbtn" on:click={openAiSettings}>{$t("ed.ai.keys")}</button></div>
              {:else}
                {#if reviewing}
                  <div class="sec">
                    <b>{reviewRun?.total ? $t("ed.ai.progress", { done: $fmtNum(reviewRun.done), total: $fmtNum(reviewRun.total) }) : $t("rev.running")}</b>
                    <span class="dim small">{$t("ed.ai.other", { g: $groupName(reviewedFile) })}</span>
                    <div class="sbar"><span style:width="{reviewRun?.total ? (reviewRun.done / reviewRun.total) * 100 : 0}%"></span></div>
                    <div class="row-acts"><button class="gbtn btn-sm dangerTxt" on:click={stopReview} disabled={!!reviewBusy}>{reviewBusy || $t("rev.stop")}</button></div>
                  </div>
                {:else}
                  <!-- the review's group: the picked one, else the selected line's (named — under "All groups" it follows the selection) -->
                  {#if groupNow}<div class="kv">{$t("ed.group")} <b>{$groupName(groupNow.file)}</b></div>{/if}
                  <div class="row-acts"><button class="sbtn" on:click={reviewFile} disabled={!translatedIn(groupNow)}>{$t("ed.ai.run")}</button></div>
                {/if}
                <div class="note">{$t("rev.tier." + reviewTier, { model: aiName(reviewAi) })}</div>
                {#if reviewedSet.size || issueList.length}
                  <div class="dim small">{$t("ed.ai.stats", { n: $fmtNum(reviewedSet.size), total: $fmtNum(translatedIn(revCur)), issues: issueList.length })}{reviewReason && !reviewing ? " · " + reasonText($t, reviewReason) : ""}</div>
                {/if}
                <section class="sec" aria-label={$t("ed.ai.found", { n: issueList.length })}>
                  <h3>{$t("ed.ai.found", { n: issueList.length })}</h3>
                  {#each issueList as it (it.key)}
                    <button class="issue" on:click={() => goIssue(it.key)}><span class="dim small">{$t("ed.rowN", { n: it.n })}</span><span>{flagText($t, it)}</span></button>
                  {:else}
                    <p class="dim small">{$t("ed.ai.noIssues")}</p>
                  {/each}
                </section>
                {#if reviewedSet.size && !reviewing}
                  <button class="gbtn btn-sm" on:click={clearReview}>{$t("rev.clear")}</button>
                {/if}
              {/if}
            </div>
          {/if}
        </aside>
      </div>

      <footer class="foot">
        {#if save.state}<span class="saved" class:err={!save.ok}>{#if save.ok}✓ {/if}{save.state}</span>{/if}
        {#if nUnsaved}<span class="saved err">{$t("ed.unsavedN", { n: $fmtNum(nUnsaved) })}</span>
          <button class="gbtn btn-sm" on:click={retryUnsaved}>{$t("ed.unsavedRetry")}</button>{/if}
        <span class="mono">{$t("ed.progress", { done: $fmtNum(totals.done), total: $fmtNum(totals.total), pct: totals.pct })}</span>
        {#if liveCan}
          <span class="live">
            <label class="pchk" title={$t("live.tip")}><input type="checkbox" bind:checked={liveOn} /> {$t("live.on")}</label>
            {#if liveOn}
              <span class="dim small">{liveErr ? $t("live.err", { error: liveErr }) : liveAt ? $t("live.at", { time: new Date(liveAt).toLocaleTimeString() }) : $t("live.wait")}</span>
              <button class="gbtn btn-sm" on:click={showInGame} title={$t("live.showTip")}>{$t("live.show")}</button>
            {/if}
          </span>
        {/if}
        <span class="grow"></span>
        <span><kbd>Ctrl</kbd> + <kbd>Enter</kbd> {$t("ed.k.next")}</span>
        <span><kbd>Ctrl</kbd> + <kbd>M</kbd> {$t("ed.k.mt")}</span>
        <span><kbd>Alt</kbd> + <kbd>↓</kbd> {$t("ed.k.empty")}</span>
        <button class="keyshelp" on:click={() => (showKeys = true)}><kbd>F1</kbd> {$t("ed.k.all")}</button>
      </footer>
    {/if}
  </div>

  {#if showBudget}
    <div class="gloss-back" on:click|self={() => (showBudget = false)} role="presentation">
      <div class="budget-modal" role="dialog" aria-modal="true" aria-label={$t("rev.pickTitle")}>
        <div class="gloss-head"><span><b>{$t("rev.pickTitle")}</b></span><button class="icon-btn" aria-label={$t("modal.close")} on:click={() => (showBudget = false)}>✕</button></div>
        {#if reviewGroup && project?.files.length > 1}<div class="gloss-hint">{$t("ed.group")} <b>{$groupName(reviewGroup.file)}</b></div>{/if}
        <div class="gloss-hint">{$t(reviewTier === "cloud" ? "rev.pickMsgCloud" : "rev.pickMsg", { n: reviewLineCount, model: aiName(reviewAi) })}</div>
        <div class="rev-tier tier-{reviewTier}">{$t("rev.tier." + reviewTier, { model: aiName(reviewAi) })}</div>
        <div class="budget-presets">
          {#each [5, 15, 30, 60, 120] as m}
            <button class="chip" class:on={!budgetNoLimit && Number(budgetMin) === m} on:click={() => { budgetMin = m; budgetNoLimit = false; }}>{m} {$t("rev.min")}</button>
          {/each}
        </div>
        <div class="budget-row">
          <label class="lbl">{$t("rev.customMin")}
            <input type="number" min="1" max="1440" bind:value={budgetMin} on:input={() => (budgetNoLimit = false)} disabled={budgetNoLimit} />
          </label>
          <label class="chk"><input type="checkbox" bind:checked={budgetNoLimit} /> {$t("rev.noLimit")}</label>
        </div>
        <div class="budget-est dim">
          {#if budgetNoLimit}{$t("rev.estAll", { n: reviewLineCount, mins: fullMins })}{:else}{$t("rev.estN", { mins: Math.max(1, Math.round(Number(budgetMin) || 1)), lines: Math.max(1, Math.round((Number(budgetMin) || 1) * linesPerMin)) })}{/if}
        </div>
        <div class="gloss-actions">
          <button class="btn-ghost" on:click={() => (showBudget = false)}>{$t("modal.cancel")}</button>
          <span class="spacer"></span>
          <button class="primary-btn" on:click={startReview}>{$t("rev.start")}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if showAddTerm}
    <div class="gloss-back" on:click|self={() => (showAddTerm = false)} role="presentation">
      <div class="budget-modal" role="dialog" aria-modal="true" aria-label={$t("rev.addTitle")}>
        <div class="gloss-head"><span><b>{$t("rev.addTitle")}</b></span><button class="icon-btn" aria-label={$t("modal.close")} on:click={() => (showAddTerm = false)}>✕</button></div>
        {#if addHint}<div class="gloss-hint">{$t("rev.addFrom")}: <i>{addHint.slice(0, 160)}</i></div>{/if}
        {#if addHad}<div class="gloss-hint">{$t("rev.addExists")}</div>{/if}
        <div class="addterm-grid">
          <label class="lbl">{$t("gloss.col.term")}<input bind:value={newTerm} placeholder={$t("gloss.egTerm")} /></label>
          <label class="lbl">{$t("gloss.col.trans")}<input bind:value={newTr} placeholder={$t("gloss.egTrans")} /></label>
          <label class="lbl">{$t("gloss.col.type")}
            <select bind:value={newType}>{#each GLOSS_TYPES as [val, key]}<option value={val}>{$t("gloss.kind." + key)}</option>{/each}</select>
          </label>
        </div>
        <div class="gloss-actions">
          <button class="btn-ghost" on:click={() => (showAddTerm = false)}>{$t("modal.cancel")}</button>
          <span class="spacer"></span>
          <!-- a term already in the glossary is updated, not added (DEF-98): the button says so -->
          <button class="primary-btn" on:click={saveAddTerm} disabled={!newTerm.trim()}>{addHad ? $t("gloss.update") : "＋ " + $t("gloss.add")}</button>
        </div>
      </div>
    </div>
  {/if}

  {#if spellMenu}
    <ContextMenu x={spellMenu.x} y={spellMenu.y} items={spellItems} label={$t("sp.title")} on:pick={onSpellPick} on:close={closeSpellMenu} />
  {/if}
  {#if spellAdd}
    <SpellAddDialog word={spellAdd.w} on:add={addSpellWord} on:close={() => (spellAdd = null)} />
  {/if}
  {#if spellTerms}
    <SpellTermsDialog appid={ctx.appid} {target} {glossary} lines={new Map(spellGroups.map((g) => [g.k, g.lines]))}
      on:done={termsTaught} on:close={() => (spellTerms = false)} />
  {/if}
  {#if showSpellWords}
    <SpellWordsDialog game={spellData.game} user={spellData.user} on:remove={removeSpellWord} on:close={() => (showSpellWords = false)} />
  {/if}
  {#if exchange}
    <ExchangeDialog mode={exchange} appid={ctx.appid} {target} scopes={exScopes} labels={exLabels}
      on:close={() => (exchange = null)} on:imported={() => { exchange = null; open(); }} />
  {/if}
  {#if showKeys}
    <div class="gloss-back" on:click|self={() => (showKeys = false)} role="presentation">
      <div class="keysdlg" role="dialog" aria-modal="true" aria-label={$t("keys.title")}>
        <div class="kdhead"><b>{$t("keys.title")}</b>
          <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={() => (showKeys = false)}>✕</button></div>
        <dl class="keylist">
          {#each KEYS as [k, d] (k)}
            <dt>{#each k.split(" · ") as combo, ci}{#if ci}<span class="dim"> · </span>{/if}{#each combo.split("+") as part, pi}{#if pi}+{/if}<kbd>{part}</kbd>{/each}{/each}</dt>
            <dd>{$t(d)}</dd>
          {/each}
        </dl>
      </div>
    </div>
  {/if}
  {#if tmSearchQ != null}
    <TmSearchDialog appid={ctx.appid} {target} query={tmSearchQ} on:close={() => (tmSearchQ = null)} />
  {/if}
  {#if shotDlg && project}
    <ShotDialog appid={ctx.appid} {target} files={project.files} image={shotDlg.image} on:close={() => (shotDlg = null)}
      on:jump={(e) => { shotDlg = null; goLine(e.detail.file, e.detail.key); }}
      on:attached={(e) => (shotIdx = { shots: e.detail.shots || {}, lines: e.detail.lines || {} })} />
  {/if}
  {#if shotBig}
    <div class="gloss-back" on:click|self={() => (shotBig = null)} role="presentation">
      <div class="shotbig" role="dialog" aria-modal="true" aria-label={$t("shot.big")}>
        <img src={shotUrl(shotBig)} alt={$t("shot.big")} />
        <div class="row-acts"><button class="gbtn btn-sm dangerTxt" on:click={() => detachShot(shotBig)}>{$t("shot.detach")}</button>
          <span class="grow"></span><button class="sbtn btn-sm" on:click={() => (shotBig = null)}>{$t("modal.close")}</button></div>
      </div>
    </div>
  {/if}
  {#if replaceQ != null && project}
    <ReplaceDialog appid={ctx.appid} {target} files={project.files} group={groupNow?.file || ""} start={cur || project.files.length < 2 ? "group" : "all"} shown={rows.map((r) => r.id)} query={replaceQ}
      on:close={() => (replaceQ = null)} on:replaced={onReplaced} />
  {/if}
  <OllamaPanel bind:open={showOllama} bind:trEngine onChanged={loadOllama} />
</div>

<style>
  .ed { flex: 1; min-height: 0; display: flex; background: var(--bg); }
  .rail { flex: 0 0 60px; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px 0;
    background: var(--panel); border-right: 1px solid var(--border-soft); overflow-y: auto; }
  .rbtn { width: 40px; height: 40px; display: grid; place-items: center; border-radius: 10px; border: 0; background: transparent;
    color: var(--text2); cursor: pointer; padding: 0; filter: none; }
  .rbtn:hover { background: var(--hover); filter: none; }
  .rbtn.on { background: var(--hover); box-shadow: inset 0 0 0 1px var(--brand-line); }
  .rsep { width: 28px; height: 1px; background: var(--border-soft); margin: 2px 0; }

  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .ghead { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding: 0 16px 0 20px;
    border-bottom: 1px solid var(--border-soft); background: var(--panel); }
  .gname { display: flex; align-items: center; gap: 10px; padding: 10px 0; font-weight: 600; font-size: 15px; }
  .film { width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--r-sm); background: var(--hover); color: var(--text2); }
  .stages { display: flex; flex-wrap: wrap; gap: 2px; align-self: stretch; }
  .stage { display: flex; align-items: center; gap: 7px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent;
    background: transparent; color: var(--text2); font: 500 14px var(--font-ui); cursor: pointer; border-radius: 0; filter: none; }
  .stage:hover { color: var(--text); filter: none; }
  .stage[aria-current="page"] { color: var(--text); font-weight: 600; border-bottom-color: var(--brand); cursor: default; }
  .pct { font-size: 12px; color: var(--brand-ink); }
  .langs { display: flex; align-items: center; gap: 6px; color: var(--text3); font-size: 12.5px; padding: 8px 0; }
  .langs select { height: 28px; padding: 0 6px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text2); font-size: 12.5px; }
  .langs .tgtsel { color: var(--text); font-weight: 600; }

  .state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 32px; }
  .slabel { font-weight: 500; }
  .sbar { width: min(420px, 100%); height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; }
  .sbar span { display: block; height: 100%; background: var(--info); transition: width .3s; }
  .fail { color: var(--warn); max-width: 640px; text-align: center; }

  .tools { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; padding: 12px 16px 12px 20px;
    border-bottom: 1px solid var(--border-soft); }
  .search { flex: 0 1 600px; min-width: 320px; display: flex; align-items: center; height: 36px; border: 1px solid var(--border); border-radius: var(--r-sm);
    background: var(--field); overflow: hidden; }
  .search .q { flex: 1; min-width: 0; position: relative; display: block; color: var(--text3); }
  .search .q svg { position: absolute; left: 10px; top: 10px; }
  .search input { width: 100%; height: 34px; padding: 0 8px 0 32px; border: 0; background: transparent; color: var(--text); outline: none; font: 14px var(--font-ui); }
  .search .scope { display: flex; align-items: center; border-left: 1px solid var(--border); }
  .search select { height: 34px; padding: 0 8px; border: 0; background: transparent; color: var(--text2); font-size: 13px; cursor: pointer; }
  .search.bad { border-color: var(--danger); }
  .search .fcount { flex: 0 0 auto; padding: 0 6px; color: var(--text3); font-size: 12px; white-space: nowrap; }
  .search > .inbtn { margin-right: 2px; }
  .search .fopts { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; height: 100%; padding: 0 4px; border-left: 1px solid var(--border); }
  .findbar { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 6px 20px; border-bottom: 1px solid var(--border-soft);
    background: var(--panel); color: var(--text2); font-size: 13px; }
  .findbar .ferr { color: var(--danger); }
  .fonly { display: inline-flex; align-items: center; gap: 8px; color: var(--text); cursor: pointer; }
  .fkeys { color: var(--text3); font-size: 12px; }
  .fticks { position: relative; flex: 0 0 12px; margin: 6px 0; border-left: 1px solid var(--border-soft); }
  .group { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text3); }
  .group select { height: 36px; max-width: 260px; padding: 0 8px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 13px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chipbtn .mono { font-size: 11px; opacity: .8; }
  .warnchip:not([aria-pressed="true"]) { color: var(--warn); border-color: var(--warn-line); }
  .grow { flex: 1; }
  .tacts { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .pop-wrap { position: relative; }
  .pbtn svg, .sbtn svg { flex: 0 0 auto; }
  .pop { position: absolute; right: 0; top: calc(100% + 8px); z-index: 20; width: 340px; background: var(--card); border: 1px solid var(--border-strong);
    border-radius: var(--r-lg); padding: 16px; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .ptitle { font-weight: 600; }
  .radios { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
  .radios label, .pchk { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; cursor: pointer; }
  .pchk input, .radios input { margin-top: 3px; accent-color: var(--brand); }
  .pfield { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--text2); }
  .pfield select { height: 36px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--border-strong); background: var(--field); color: var(--text); }
  .pnote { margin: 0; font-size: 12.5px; color: var(--text3); }
  .pacts { display: flex; gap: 8px; justify-content: flex-end; }
  .menu { width: 290px; padding: 6px; gap: 0; }
  .menu button { display: flex; align-items: center; text-align: left; min-height: 34px; padding: 6px 10px; border: 0; border-radius: var(--r-sm);
    background: transparent; color: var(--text); font: 13.5px/1.3 var(--font-ui); cursor: pointer; filter: none; }
  .menu button:hover:not(:disabled) { background: var(--hover); filter: none; }
  .menu button.danger { color: var(--danger); }
  .menu hr { border: 0; border-top: 1px solid var(--border-soft); margin: 4px 2px; }
  .menu .mkey { flex: 0 0 auto; margin-left: auto; padding-left: 12px; color: var(--text3); font: 11.5px var(--font-mono); }
  /* roadmap B6: comments, stages, a line's history, the shortcuts list */
  .cmchip { height: 22px; padding: 0 7px; display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; border: 1px solid var(--border);
    background: transparent; color: var(--text2); font: 600 11.5px var(--font-ui); cursor: pointer; filter: none; }
  .cmchip.open { color: var(--warn); border-color: var(--warn-line); background: var(--warn-bg); }
  /* an open question under its line in the list (phase 2): the thread itself lives in LineComments */
  .qbox { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; padding: 6px 10px;
    border-radius: var(--r-sm); background: var(--card); border: 1px solid var(--warn-line); }
  .qbox .fline { flex: 1 1 260px; }
  .qbox .vars { flex: 1 1 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; order: 1; }
  .qbox .vlab { color: var(--text3); font-size: 12px; }
  .qbox .vbtn { white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; max-width: 100%; }
  .qbox .facts { padding-left: 0; }
  .qbox .fline span { white-space: pre-wrap; overflow-wrap: anywhere; }
  .qbox .fline b:first-child { color: var(--text); }
  .qbox .fline .mention { color: var(--brand-ink); }
  .stage { display: flex; align-items: center; gap: 6px; }
  .stage .pchk { flex: 1; min-width: 0; }
  .stagebtn { opacity: .55; }
  .stage:hover .stagebtn, .stagebtn:focus-visible { opacity: 1; }
  .stagein { flex: 1; min-width: 0; height: 28px; font-size: 13px; }
  .hist summary { cursor: pointer; display: flex; align-items: baseline; gap: 6px; font-size: 13px; }
  .hver { display: flex; flex-direction: column; gap: 2px; padding: 6px 0; border-top: 1px solid var(--border-soft); }
  .hhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .htext { font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .htext.hempty { color: var(--text3); font-style: italic; }
  .shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 6px; }
  .shotthumb { padding: 0; border: 1px solid var(--border); border-radius: var(--r-sm); overflow: hidden; background: var(--card); cursor: zoom-in; aspect-ratio: 16 / 10; }
  .shotthumb:hover { border-color: var(--brand-line); }
  .shotthumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .shotbig { width: min(1400px, calc(94vw / var(--z))); max-height: calc(92vh / var(--z)); display: flex; flex-direction: column; gap: 10px; padding: 14px;
    background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .shotbig img { min-height: 0; max-width: 100%; max-height: calc(80vh / var(--z)); object-fit: contain; border-radius: var(--r-md); }
  .achip { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
    border: 1px solid var(--border); color: var(--text2); max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .achip.me { color: var(--brand-ink); border-color: var(--brand-line); background: var(--brand-bg); }
  .mention { color: var(--brand-ink); font-weight: 600; }
  .live { display: inline-flex; align-items: center; gap: 8px; }
  .live .pchk { display: inline-flex; align-items: center; gap: 6px; color: var(--text2); cursor: pointer; }
  .warntxt { color: var(--warn); }
  .keyshelp { border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; padding: 0; filter: none; }
  .keysdlg { width: min(560px, calc(94vw / var(--z))); max-height: calc(86vh / var(--z)); overflow: auto; display: flex; flex-direction: column; gap: 12px;
    padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg); box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .kdhead { display: flex; align-items: center; justify-content: space-between; font-size: 15px; }
  .keylist { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; margin: 0; font-size: 13.5px; }
  .keylist dt { white-space: nowrap; }
  .keylist dd { margin: 0; color: var(--text2); }
  /* blocks (roadmap B10): a guessed block on a row, the side panel's "change the block" */
  .gchip { height: 20px; padding: 0 7px; display: inline-flex; align-items: center; border-radius: 999px; border: 1px dashed var(--border-strong);
    color: var(--text3); font: 600 11px var(--font-ui); }
  .blkset summary { cursor: pointer; width: fit-content; color: var(--text2); font-size: 12.5px; }
  .blkset label { display: flex; flex-direction: column; gap: 3px; margin-top: 8px; font-size: 12.5px; color: var(--text2); }
  .blkset select { width: 100%; }
  /* translation memory matches (roadmap B5) */
  .tmm { display: flex; flex-direction: column; gap: 4px; padding: 8px 0 2px; border-top: 1px solid var(--border-soft); }
  .tmm:first-of-type { border-top: 0; padding-top: 2px; }
  .tmhead { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .pct { font: 600 12px var(--font-mono); padding: 1px 6px; border-radius: 6px; border: 1px solid var(--border); color: var(--text2); flex: 0 0 auto; }
  .pct.p100 { color: var(--ok); border-color: var(--ok-line); background: var(--ok-bg); }
  .pct.p99 { color: var(--info); border-color: var(--info-line); background: var(--info-bg); }
  .tmgame { font-size: 12px; color: var(--text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 0 1 auto; }
  .lchip.sm { height: 20px; padding: 0 7px; font-size: 11px; flex: 0 0 auto; }
  .tmsrc { font-size: 12.5px; color: var(--text3); white-space: pre-wrap; overflow-wrap: anywhere; }
  .tmtgt { font-size: 13px; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
  mark.tmd { background: var(--warn-bg); color: var(--text2); box-shadow: 0 0 0 1px var(--warn-line); border-radius: 3px; }

  .body { flex: 1; min-height: 0; display: flex; }
  .list { flex: 1; min-width: 0; overflow: auto; }
  .list.offview, .tools.offview, .side.offview, .resizer.offview { display: none; }   /* a tab in the lines' place: the list keeps its scroll; Текст / Текстури take the side panel's width too */
  .texwide { overflow: auto; padding: 16px 24px; }
  .gamebtn { display: inline-flex; align-items: center; gap: 9px; border: 0; background: none; color: inherit; font: inherit; padding: 4px 8px 4px 4px; margin: -4px 0 -4px -4px; border-radius: var(--r-md); cursor: pointer; }
  .gamebtn:hover, .gamebtn:focus-visible { background: var(--hover); }                     /* the Glossary tab in its place: the list keeps its scroll */
  .glosswide { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--border-soft); }
  .lhead, .row { display: grid; grid-template-columns: 52px minmax(0, 1fr) minmax(0, 1fr); gap: 0 18px; padding-left: 20px; padding-right: 20px; }
  .lhead { position: sticky; top: 0; z-index: 2; padding-top: 8px; padding-bottom: 8px; background: var(--bg); border-bottom: 1px solid var(--border-soft);
    font-size: 12px; font-weight: 600; color: var(--text3); }
  .row { position: relative; padding-top: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--border-soft); }
  /* the line's state as a stripe on the left edge (phase 3); the filter chips carry the same colours as dots (.sdot) */
  .row::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; }
  .row.st-mt::before, .sdot.d-mt { background: var(--info); }
  .row.st-done::before, .sdot.d-done { background: var(--brand); }
  .row.st-proof::before, .sdot.d-proof { background: var(--ok); }
  .row.st-attention::before, .sdot.d-attention { background: var(--warn); }
  .row.st-skip::before { background: repeating-linear-gradient(to bottom, var(--border-strong) 0 4px, transparent 4px 8px); }
  .sdot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
  .sdot.d-empty, .sdot.d-skip { box-shadow: inset 0 0 0 1.5px var(--border-strong); }
  .ncol { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; }
  .nst { padding-left: 7px; font-size: 10.5px; font-weight: 600; color: var(--ok); }
  /* "All groups": a group's name over its first row */
  .ghdr { display: flex; align-items: baseline; gap: 10px; padding: 16px 20px 6px; border-bottom: 1px solid var(--border-soft);
    font-size: 13px; color: var(--text2); }
  .ghdr b { color: var(--text); font-weight: 600; }
  .row.sel { background: var(--panel); box-shadow: inset 0 0 0 1px var(--brand-line); }
  .row.findcur:not(.sel) { box-shadow: inset 0 0 0 1px var(--brand-line); }
  .src .mk.fhit { box-shadow: 0 0 0 2px var(--brand-line); }
  .src .mk.fhit.cur { box-shadow: 0 0 0 2px var(--brand); }
  .findlist { display: flex; flex-direction: column; gap: 2px; }
  .findlist h3 { margin-bottom: 2px; }
  .findlist .fcar { flex: 0 0 12px; color: var(--text3); font-size: 11px; }
  .findlist .fgname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .findlist .fgn { color: var(--text3); font-size: 11px; font-weight: 400; }
  .findlist .fno { flex: 0 0 auto; min-width: 38px; color: var(--text3); font-size: 11px; text-align: right; }
  .findlist .ftxt { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .findlist .fmore { padding: 2px 8px 6px 20px; }
  .num { min-width: 34px; height: 26px; padding: 0 6px; border-radius: 7px; border: 1px solid transparent; background: transparent;
    color: var(--text3); font-size: 12px; cursor: pointer; filter: none; }
  .row.sel .num { border-color: var(--brand-line); background: var(--brand-bg); color: var(--brand-ink); }
  .src { white-space: pre-line; color: var(--text); font-size: 14px; line-height: 1.55; overflow-wrap: anywhere; }
  /* the game's markup: chips in the source; the selected line's marks as insert buttons (the field's tint: styles.css .mkm) */
  /* a tight 1 px: wider padding read as a space the source doesn't have ("[panel=4] That's") */
  .src .mk, .tview .mk { font-family: var(--font-mono); font-size: .86em; padding: 0 1px; border-radius: 3px; background: var(--info-bg); color: var(--info); }
  /* phase 4: the translation read with its markup as chips, in the field's box AND the field's font: monospace chips
     wrapped 8 of 140 Windblown dialogue rows one line more, so the row jumped ~20 px when selected; with these 0 did */
  .tview .mk { font-family: inherit; font-size: inherit; padding: 0; }
  .tview { min-height: 40px; padding: 9px 11px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field);
    color: var(--text); font: 14px/1.55 var(--font-ui); white-space: pre-wrap; overflow-wrap: anywhere; cursor: text; }
  .tview:hover { border-color: var(--border-strong); }
  .tview.warnbox { border-color: var(--warn-line); }
  .mkrow { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 12px; }
  .mklbl { color: var(--text3); }
  .mkchip { display: inline-flex; align-items: center; gap: 5px; height: 22px; max-width: 100%; padding: 0 7px; border-radius: 6px;
    border: 1px solid var(--info-line); background: var(--info-bg); color: var(--info); font: 12px var(--font-mono); cursor: pointer; filter: none; }
  .mkchip:hover { border-color: var(--info); filter: none; }
  .mkchip.miss { border-style: dashed; background: transparent; }
  .mkn { color: var(--text3); font-size: 10.5px; }
  .mkt { min-width: 0; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dimsrc { color: var(--text3); }
  .tcol { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .src .terms { margin-top: 4px; white-space: normal; }
  .tlabel { display: block; position: relative; }   /* the spelling underline layer is laid over the field */
  .tgt { width: 100%; display: block; resize: vertical; field-sizing: content; min-height: 40px; padding: 9px 11px; border-radius: var(--r-sm);
    border: 1px solid var(--border); background: var(--field); color: var(--text); font: 14px/1.55 var(--font-ui); }
  .tgt:focus { border-color: var(--brand); outline: none; }
  .tgt.warnbox { border-color: var(--warn-line); }
  .tgt.unsavedbox { border-color: var(--danger-line); }
  /* left blank on purpose: a dashed field whose placeholder says so, in the translated colour; a chip under it */
  .tgt.blankbox { border-style: dashed; border-color: var(--brand-line); background: transparent; }
  .tgt.blankbox::placeholder { color: var(--brand-ink); font-style: italic; opacity: .85; }
  .blankchip { height: 20px; padding: 0 7px; display: inline-flex; align-items: center; border-radius: 999px; border: 1px dashed var(--brand-line);
    color: var(--brand-ink); font: 600 11px var(--font-ui); }
  .blanktxt { color: var(--brand-ink); }
  .tmeta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .lchip { display: inline-flex; align-items: center; height: 24px; padding: 0 9px; border-radius: 999px; font-size: 12px; font-weight: 600;
    border: 1px solid var(--border); color: var(--text3); white-space: nowrap; }
  .s-mt { color: var(--info); border-color: var(--info-line); background: var(--info-bg); }
  .s-done { color: var(--brand-ink); border-color: var(--brand-line); background: var(--brand-bg); }
  .s-proof { color: var(--ok); border-color: var(--ok-line); background: var(--ok-bg); }
  .s-attention { color: var(--warn); border-color: var(--warn-line); background: var(--warn-bg); }
  .s-skip { border-style: dashed; }
  .terms { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text3); }
  .aiok { font-size: 12px; color: var(--ok); }
  .skipbox { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--r-sm);
    border: 1px dashed var(--border-strong); color: var(--text2); font-size: 13px; }
  .skipbox svg { flex: 0 0 auto; }
  .sbtxt { flex: 1 1 180px; }
  .flag { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: var(--r-sm); background: var(--warn-bg); border: 1px solid var(--warn-line); }
  .fline { display: flex; gap: 8px; font-size: 13px; }
  .fline svg { flex: 0 0 auto; margin-top: 2px; color: var(--warn); }
  .fline b { font-weight: 600; color: var(--warn); }
  .ffix { font-size: 13px; padding-left: 23px; }
  .facts { display: flex; flex-wrap: wrap; gap: 6px; padding-left: 23px; }
  .empty, .more { padding: 16px 20px 28px; color: var(--text3); font-size: 13px; margin: 0; }

  /* 360 px on a laptop, wider on a big screen (vw ignores the interface zoom → ÷ --z); never scrolls sideways */
  /* --side-w = the width the user dragged (lf.sideW); max-width keeps half the window for the lines after a resize */
  .side { flex: 0 0 var(--side-w, clamp(360px, calc(24vw / var(--z)), 420px)); max-width: 50%; min-height: 0; overflow-y: auto; overflow-x: hidden; background: var(--panel);
    border-left: 1px solid var(--border-soft); display: flex; flex-direction: column; }
  /* the glossary scrolls its own list under a fixed search and footer; the panel keeps its width (a reference, not the
     editor of the list — that is the Glossary tab; decisions.md) */
  .side.fixed { overflow: hidden; }
  .gterm { color: var(--text); background: var(--brand-bg); border-bottom: 1px dotted var(--brand-ink); border-radius: 3px; padding: 0 2px; }
  .stabs { flex: 0 0 auto; display: flex; flex-wrap: wrap; padding: 0 6px; border-bottom: 1px solid var(--border-soft); }
  .stabs button { height: 44px; padding: 0 7px; display: flex; align-items: center; gap: 5px; border: 0; border-bottom: 2px solid transparent;
    border-radius: 0; background: transparent; color: var(--text2); font: 500 13.5px var(--font-ui); white-space: nowrap; cursor: pointer; filter: none; }
  .stabs button:hover { color: var(--text); filter: none; }
  .stabs button[aria-selected="true"] { color: var(--text); border-bottom-color: var(--brand); }
  .stabs .mono { font-size: 11px; }
  .warnc { color: var(--warn); }
  .pane { padding: 16px; display: flex; flex-direction: column; gap: 18px; }
  .sec { display: flex; flex-direction: column; gap: 8px; }
  .sec > button { align-self: flex-start; }
  .sec h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text2); text-transform: none; letter-spacing: 0; }
  .h3row { display: flex; align-items: center; gap: 8px; }
  .lnhead { display: flex; align-items: baseline; gap: 8px; }
  .kv { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 12.5px; color: var(--text3); }
  .kv code { font-size: 12px; color: var(--text2); background: var(--card); padding: 1px 6px; border-radius: 5px; overflow-wrap: anywhere; }
  .term { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); font-size: 13.5px; }
  .tkind { font-size: 12px; color: var(--text3); }
  .sugg { padding: 10px 12px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); font-size: 13.5px; line-height: 1.55; white-space: pre-line; }
  .row-acts { display: flex; flex-wrap: wrap; gap: 6px; }
  .note { padding: 10px 12px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); font-size: 13px; color: var(--text2); }
  .issue { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 10px 12px; border-radius: var(--r-md);
    border: 1px solid var(--border); background: var(--card); color: var(--text); text-align: left; font: 13px var(--font-ui); cursor: pointer; filter: none; }
  .issue:hover { background: var(--hover); filter: none; }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .dangerTxt { color: var(--danger); align-self: flex-start; }

  .foot { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 18px; min-height: 36px; padding: 6px 20px;
    border-top: 1px solid var(--border-soft); background: var(--panel); font-size: 12.5px; color: var(--text3); }
  .saved { color: var(--ok); }
  .saved.err { color: var(--danger); }
  kbd { font-family: var(--font-mono); font-size: 11px; padding: 1px 5px; border: 1px solid var(--border-strong); border-bottom-width: 2px;
    border-radius: 5px; color: var(--text2); background: var(--card); }

  @media (max-width: 1100px) { .side { flex-basis: var(--side-w, 280px); } }
  @media (max-width: 860px) {
    .body { flex-direction: column; }
    .side { flex: 0 0 auto; max-height: 45%; max-width: none; border-left: 0; border-top: 1px solid var(--border-soft); }
    .body > .resizer { display: none; }      /* the panel sits under the lines here: no width to drag */
    .lhead, .row { grid-template-columns: 40px minmax(0, 1fr); }
    .lhead span:last-child { display: none; }
    .tcol { grid-column: 2; }
  }
  .rctx { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 3px; font-size: 12px; color: var(--text3); }
  .rctx .who { color: var(--info); font-weight: 600; }
  .rctx .dnote { cursor: help; border-bottom: 1px dotted var(--text3); }
  .rctx .tkey { cursor: help; font-size: 11px; color: var(--text2); overflow-wrap: anywhere; }
  .kv.lookfld .pctin { width: 64px; height: 26px; padding: 0 6px; border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 12.5px var(--font-ui); }
  .kv .unnamed { cursor: help; color: var(--text3); font-style: italic; border-bottom: 1px dotted var(--text3); }
  .lim { font: 11.5px var(--font-mono); color: var(--text3); padding: 1px 6px; border-radius: 999px; border: 1px solid var(--border-soft); }
  .lim.over { color: var(--danger); border-color: var(--danger-line); background: var(--danger-bg); }
  .dnotebox { display: flex; flex-direction: column; gap: 2px; }
  .dnotebox .ntext { white-space: pre-wrap; color: var(--text); }
  .overtxt { color: var(--danger) !important; }
  .spbar { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 8px 20px;
    border-bottom: 1px solid var(--border-soft); background: var(--info-bg); color: var(--text2); font-size: 13px; }
  .spbar svg { flex: 0 0 auto; color: var(--info); }
  .sptext { flex: 1 1 320px; }
  .spw { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); }
  .spwhead { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
  .spword { font-weight: 600; text-decoration: underline wavy var(--danger); text-decoration-skip-ink: none; text-underline-offset: 3px; }
  .spword.mixed { text-decoration-color: var(--warn); }
  .mcheck { display: inline-block; width: 18px; color: var(--brand-ink); }
  .qachip { height: 22px; padding: 0 8px; border-radius: 999px; font: 600 11.5px var(--font-ui); cursor: pointer; filter: none;
    border: 1px solid var(--warn-line); background: var(--warn-bg); color: var(--warn); }
  .qachip.error { border-color: var(--danger-line); background: var(--danger-bg); color: var(--danger); }
  .qadot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: var(--warn); }
  .qadot.error { background: var(--danger); }
  .qadot.hint { background: var(--info); }
  .qachip.hint { border-color: var(--info-line); background: var(--info-bg); color: var(--info); }
  .rulist { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
  .qaw { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); }
  .qaw .spwhead { align-items: center; }
  .variant { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 13px; }
  .vtext { flex: 1 1 160px; color: var(--text); overflow-wrap: anywhere; }
  .qarow { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid transparent;
    background: transparent; color: var(--text); font: 13.5px var(--font-ui); text-align: left; cursor: pointer; filter: none; }
  .qarow:hover { background: var(--hover); filter: none; }
  .qarow[aria-pressed="true"] { border-color: var(--brand-line); background: var(--brand-bg); }
  .errc { color: var(--danger); }
  .okc { color: var(--ok); font-size: 12.5px; }

  /* the Checks tab (2026-12-12): one number, groups by risk, spelling by words, the dismissals */
  .qsum { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 14px 16px; border-radius: var(--r-lg);
    background: var(--card); border: 1px solid var(--border); }
  .qbig { display: flex; flex-direction: column; gap: 2px; font-size: 13px; color: var(--text2); }
  .qbig b { font-size: 28px; line-height: 1.1; color: var(--warn); }
  .qbig.ok { flex-direction: row; align-items: center; gap: 8px; font-size: 15px; color: var(--ok); }
  .qgrp { display: flex; flex-direction: column; gap: 6px; padding-top: 14px; border-top: 1px solid var(--border-soft); }
  .qghead { display: flex; align-items: center; gap: 8px; }
  .qghead h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  .qghead .mono { font-size: 12.5px; }
  .qpol { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; }
  .qsigns { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .sign { min-width: 22px; height: 22px; padding: 0 6px; display: inline-flex; align-items: center; justify-content: center; border-radius: var(--r-sm);
    border: 1px solid var(--border); background: var(--field); color: var(--text); font: 600 13.5px var(--font-ui); cursor: help; }
  .qpolset { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .qpolset .pfield select { width: 100%; height: 32px; }
  .qdis { border-top-style: dashed; }
  .qchips { display: flex; flex-wrap: wrap; gap: 4px; }
  .qtag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--border);
    background: var(--field); color: var(--text2); font: 500 11.5px var(--font-ui); white-space: nowrap; }
  .qtag.brand { border-color: var(--brand-line); background: var(--brand-bg); color: var(--brand-ink); }
  .qtag.warn { border-color: var(--warn-line); background: var(--warn-bg); color: var(--warn); }
  .linkbtn { align-self: flex-start; padding: 0; border: 0; background: none; color: var(--text3); font: 12.5px var(--font-ui); cursor: pointer;
    text-decoration: underline dotted; text-underline-offset: 3px; filter: none; }
  .linkbtn:hover { color: var(--text); filter: none; }
  .qback { display: flex; }
  .qh { margin: 0 0 2px; font-size: 15px; font-weight: 600; color: var(--text); text-transform: none; letter-spacing: 0; }
  .qcall { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px 14px; border-radius: var(--r-md);
    border: 1px solid var(--brand-line); background: var(--brand-bg); }
  .qcall .small { color: var(--text); line-height: 1.5; }
  .spg { display: flex; flex-direction: column; }
  .spgrow { display: flex; flex-direction: column; gap: 4px; padding: 9px 2px; border-bottom: 1px solid var(--border-soft); }
  .spg1 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .spgw { padding: 0 2px; border: 1px solid transparent; border-radius: var(--r-sm); background: none; color: var(--text);
    font: 13.5px var(--font-ui); cursor: pointer; filter: none; }
  .spgw:hover { background: var(--hover); filter: none; }
  .spgw[aria-pressed="true"] { border-color: var(--brand-line); background: var(--brand-bg); }
  .spforms { overflow-wrap: anywhere; }

  /* the Line tab (2026-12-12): hints in one card, stages folded, dismissals with their undo */
  .hcard { display: flex; flex-direction: column; border-radius: var(--r-lg); border: 1px solid var(--border); background: var(--card); }
  .hrow { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-top: 1px solid var(--border-soft); }
  .hrow:first-child { border-top: 0; }
  .hhd { display: flex; align-items: center; gap: 8px; font-size: 13px; }
  .hhd b { font-weight: 600; color: var(--text2); }
  .hcard .sugg { background: var(--field); }
  .fold > summary { cursor: pointer; display: flex; align-items: baseline; gap: 6px; font-size: 13px; color: var(--text2); }
  .fold > summary::before, .hist > summary::before { content: "▸"; width: 10px; color: var(--text3); }
  .fold[open] > summary::before, .hist[open] > summary::before { content: "▾"; }
  .fold > summary b { font-weight: 600; }
  .fold[open] > summary { margin-bottom: 4px; }
  .qdisrow { display: flex; align-items: center; gap: 8px; padding: 6px 0 0; border-top: 1px dashed var(--border-soft); }
</style>
