<script>
  // The Video page's subtitle list (the right pane), in two modes (the author's call, 2026-12-08):
  // · Transcript — the RECOGNIZED text read like a document (the author's model: Bubbles): the cues run on in paragraphs
  //   (a pause ≥ 2 s or a long paragraph ending a sentence starts the next), each with its time; a click on a sentence
  //   plays the video from there, the one being said is lit, a search keeps the paragraphs that have the words. Hover a
  //   sentence → ✎ in the paragraph's margin → an editor in its place: the text, its start / end (±0.1 s, "now" = the
  //   playhead), Save / Cancel, Remove (asked first) — /api/media/cue, one cue (the same words elsewhere may have been
  //   heard right). A translation made for the old text follows it, marked "check it". A Russian transcript is shown and
  //   fixed here, and only here: it is never translated.
  // · Translation — the original and its translation edited in place (/api/save, origin "own": the line's history and the
  //   memory see it, a machine mark goes). A text said twice is ONE line of the project, so its cues change together.
  // The cue under the playhead is lit and kept in view while the video plays — unless something is being edited.
  // Machine translation, AI review and the glossary stay in the editor ("Open in the editor").
  import { createEventDispatcher, tick } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { postJson } from "./lib/api.js";
  import { notifyError, confirmDialog } from "./lib/notify.js";

  export let appid = "";
  export let file = "";
  export let target = "uk";
  export let cues = [];                 // [{ start, end, text, key, target, mt?, skip?, stale?, edited? }] — bound: a save updates it
  export let time = 0;
  export let playing = false;
  export let mode = "tr";               // tr | src — bound
  export let russian = false;           // a Russian transcript: no Translation mode
  export let lang = "";                 // the transcript's language (detected or asked)
  export let duration = 0;              // ms — the video's (a cue can't end past it)
  const dispatch = createEventDispatcher();
  let filter = "all", listEl, drafts = {}, failed = {}, sticky = new Set();

  const fmt = (ms) => {
    const s = Math.floor((ms || 0) / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  };
  $: if (russian && mode === "tr") mode = "src";
  $: tr = mode === "tr";
  $: mode, (drafts = {}), (failed = {}), (ed = null);       // a draft belongs to one mode's fields
  // the project's lines = the distinct keys; what counts as done is the saved text, not a draft
  $: keys = new Map(cues.filter((c) => c.key != null && !c.skip).map((c) => [c.key, !!c.target]));
  $: total = keys.size;
  $: done = [...keys.values()].filter(Boolean).length;
  $: todo = total - done;
  $: edited = cues.filter((c) => c.edited).length;
  $: filter, (sticky = new Set());                         // a line translated under "Untranslated" stays until the filter changes
  $: rows = tr ? cues.map((c, i) => ({ c, i })).filter(({ c }) => filter === "all" || (!c.skip && c.key != null && (!c.target || sticky.has(c.key)))) : [];
  $: nowI = cues.findIndex((c) => time >= c.start && time < c.end);
  $: if (playing && nowI >= 0) follow(nowI);
  function follow(i) {
    if (!listEl || ed || (listEl.contains(document.activeElement) && /TEXTAREA|INPUT/.test(document.activeElement?.tagName))) return;
    listEl.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ── Transcript: paragraphs ──
  const GAP = 2000, LONG = 360;                            // ms of silence · characters before a sentence end closes one
  function paragraphs(cs) {
    const out = [];
    let p = null, len = 0;
    cs.forEach((c, i) => {
      const prev = cs[i - 1];
      if (!p || c.start - prev.end >= GAP || (len >= LONG && /[.!?…]["»”')\]]*$/.test(prev.text))) { p = { start: c.start, items: [] }; out.push(p); len = 0; }
      p.items.push({ c, i });
      len += c.text.length + 1;
    });
    return out;
  }
  let q = "";
  $: ql = q.trim().toLowerCase();
  $: paras = tr ? [] : paragraphs(cues);
  $: shown = ql ? paras.filter((p) => p.items.some(({ c }) => c.text.toLowerCase().includes(ql))) : paras;
  $: hits = ql ? cues.filter((c) => c.text.toLowerCase().includes(ql)).length : 0;
  /** a text with the search's words marked */
  function parts(text, needle) {
    if (!needle) return [{ s: text }];
    const out = [], low = text.toLowerCase();
    let at = 0, k;
    while ((k = low.indexOf(needle, at)) >= 0) { if (k > at) out.push({ s: text.slice(at, k) }); out.push({ s: text.slice(k, k + needle.length), hit: true }); at = k + needle.length; }
    if (at < text.length) out.push({ s: text.slice(at) });
    return out;
  }

  // ✎ in the hovered paragraph's margin, level with the hovered sentence's first line
  let hov = null;                                          // { i, top }
  function hover(i, e) {
    const span = e.currentTarget, para = span.closest(".para");
    const r = span.getClientRects()[0], pr = para.getBoundingClientRect();
    if (r) hov = { i, top: (r.top - pr.top) / (pr.height ? para.offsetHeight / pr.height : 1) };   // ÷ the interface zoom
  }

  // ── the editor of one cue ──
  let ed = null;                                           // { i, at, text, start, end, busy }
  let edText;
  const fmtT = (ms) => {
    const t10 = Math.round((ms || 0) / 100), s = Math.floor(t10 / 10), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    const ss = `${String(s % 60).padStart(2, "0")}.${t10 % 10}`;
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  };
  /** "1:02.5", "62.5", "0:01:02.5" → ms; else null */
  function parseT(v) {
    const m = String(v).trim().replace(",", ".").match(/^(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const [h, mi] = m[2] != null ? [Number(m[1] || 0), Number(m[2])] : [0, Number(m[1] || 0)];
    return Math.round(((h * 60 + mi) * 60 + Number(m[3])) * 1000);
  }
  // the limits the server keeps: in order with the neighbours (by start), ≥ 0.2 s, inside the video
  $: lim = ed ? { lo: cues[ed.i - 1]?.start ?? 0, hi: cues[ed.i + 1]?.start ?? Infinity, end: duration || Infinity } : null;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  function setStart(v) { if (v != null) ed = { ...ed, start: clamp(Math.round(v), lim.lo, Math.min(lim.hi, ed.end - 200)) }; }
  function setEnd(v) { if (v != null) ed = { ...ed, end: clamp(Math.round(v), ed.start + 200, lim.end) }; }
  async function openEd(i) {
    if (ed?.busy) return;
    const c = cues[i];
    ed = { i, at: c.start, text: c.text, start: c.start, end: c.end, busy: false };
    hov = null;
    dispatch("focuscue", c);                                // paused: the picture shows the sentence
    await tick();
    edText?.focus();
  }
  function closeEd() { if (!ed?.busy) ed = null; }
  // every code `/api/media/cue` answers (src/media/project.mjs editCue / removeCue): one missing showed the server's English
  const CUE_ERR = { "job-running": "vid.cueBusy", "cue-moved": "vid.cueMoved", "bad-time": "vid.badTime", "empty-text": "vid.emptyText",
    "bad-cue": "vid.cueTooLong", "no-lines": "vid.err.noLines" };
  function cueFail(e) {
    notifyError(CUE_ERR[e.code] ? $t(CUE_ERR[e.code]) : $t("vid.saveFailed", { e: e.message }));
    if (e.code === "cue-moved") { ed = null; dispatch("srcsaved", {}); }
  }
  async function saveEd() {
    if (!ed || ed.busy) return;
    const c = cues[ed.i];
    const text = ed.text.trim();
    if (!text) return notifyError($t("vid.emptyText"));
    if (text === c.text && ed.start === c.start && ed.end === c.end) return (ed = null);
    ed = { ...ed, busy: true };
    try { await postJson("/api/media/cue", { id: appid, index: ed.i, at: ed.at, text, start: ed.start, end: ed.end }); }
    catch (e) { ed = { ...ed, busy: false }; return cueFail(e); }
    ed = null;
    dispatch("srcsaved", {});                               // the page reads the cues again: a new text is another line
  }
  async function removeEd() {
    if (!ed || ed.busy) return;
    const c = cues[ed.i];
    if (!(await confirmDialog($t("vid.removeCueQ", { at: fmt(c.start), text: c.text.length > 80 ? c.text.slice(0, 80) + "…" : c.text }), $t("vid.removeCueTitle")))) return;
    ed = { ...ed, busy: true };
    let r;
    try { r = await postJson("/api/media/cue", { id: appid, index: ed.i, at: ed.at, remove: true }); }
    catch (e) { ed = { ...ed, busy: false }; return cueFail(e); }
    ed = null;
    dispatch("srcsaved", { lines: r.lines });
  }
  function edKey(e) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEd(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeEd(); }
  }
  function cueKey(i, e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); dispatch("seek", cues[i].start); }
    else if (e.key === "F2" || (e.key === "Enter" && e.shiftKey)) { e.preventDefault(); openEd(i); }
  }

  // ── Translation: a field per cue ──
  function input(id, e) { drafts = { ...drafts, [id]: e.target.value }; }
  function settle(id, ok) {
    const { [id]: _, ...rest } = drafts; drafts = rest;
    if (ok) { const { [id]: __, ...okNow } = failed; failed = okNow; } else failed = { ...failed, [id]: true };
  }
  async function save(c) {
    const id = c.key, v = drafts[id];
    if (v == null) return true;
    if (v === c.target) { settle(id, true); return true; }
    try {
      await postJson("/api/save", { appid, locale: target, file, key: c.key, value: v, origin: "own" });
    } catch (e) {
      failed = { ...failed, [id]: true };
      notifyError($t("vid.saveFailed", { e: e.message }));
      return false;
    }
    cues = cues.map((x) => (x.key === c.key ? { ...x, target: v, mt: false, stale: false } : x));
    settle(id, true);
    sticky.add(c.key);
    dispatch("saved", { key: c.key });
    return true;
  }
  function keydown(c, i, e) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {    // save and go on to the next cue in the list
      e.preventDefault();
      save(c).then((ok) => {
        if (!ok) return;
        const at = rows.findIndex((r) => r.i === i), next = rows.slice(at + 1).find((r) => !r.c.skip && r.c.key != null);
        if (next) listEl?.querySelector(`[data-i="${next.i}"] textarea`)?.focus();
      });
    } else if (e.key === "Escape") {                          // back to the saved text
      settle(c.key, true);
      e.target.blur();
    }
  }
</script>

<section class="vc" aria-label={$t("vid.subs")}>
  <header class="vch">
    <div class="vct">
      <div class="seg" role="group" aria-label={$t("vid.mode")}>
        <button aria-pressed={!tr} on:click={() => (mode = "src")}>{$t("vid.mode.src")}</button>
        <button aria-pressed={tr} disabled={russian} title={russian ? $t("vid.noRussianTr") : ""} on:click={() => (mode = "tr")}>{$t("vid.mode.tr")}</button>
      </div>
      <span class="grow"></span>
      {#if tr}<slot name="actions" />{/if}
      <slot name="close" />
    </div>
    {#if tr}
      <p class="dim small">{$t("vid.progress", { done: $fmtNum(done), total: $fmtNum(total), pct: total ? Math.round((done / total) * 100) : 0 })}</p>
      <div class="chips" role="group" aria-label={$t("vid.filter")}>
        <button class="chipbtn" aria-pressed={filter === "all"} on:click={() => (filter = "all")}>{$t("vid.f.all")} <span class="n">{$fmtNum(cues.length)}</span></button>
        <button class="chipbtn" aria-pressed={filter === "todo"} on:click={() => (filter = "todo")}>{$t("vid.f.todo")} <span class="n">{$fmtNum(todo)}</span></button>
      </div>
    {:else}
      <p class="dim small">{[$t("vid.have", { n: $fmtNum(cues.length) }), lang ? $t("vid.heardLang", { lang }) : "", edited ? $t("vid.editedN", { n: $fmtNum(edited) }) : ""].filter(Boolean).join(" · ")}</p>
      {#if russian}<p class="note small">{$t("vid.noRussianTr")}</p>{/if}
      <div class="find">
        <label class="field-search">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input class="field" type="search" bind:value={q} placeholder={$t("vid.find")} aria-label={$t("vid.find")} />
        </label>
        {#if ql}<span class="dim small">{$t("vid.found", { n: $fmtNum(hits) })}</span>{/if}
      </div>
    {/if}
  </header>

  <div class="list" class:doc={!tr} bind:this={listEl}>
    {#if tr}
      {#each rows as { c, i } (i)}
        <div class="cue" class:now={i === nowI} data-i={i}>
          <div class="meta">
            <button class="tm mono" on:click={() => dispatch("seek", c.start)} title={$t("vid.seek")}>{fmt(c.start)}</button>
            {#if c.mt && drafts[c.key] == null}<span class="badge info">{$t("vid.mt")}</span>{/if}
            {#if c.stale && drafts[c.key] == null}<span class="badge warn" title={$t("vid.staleTip")}>{$t("vid.stale")}</span>{/if}
          </div>
          <p class="src">{c.text}</p>
          {#if c.skip || c.key == null}
            <p class="dim small">{$t("vid.skipLine")}</p>
          {:else}
            <textarea class="tr" class:bad={failed[c.key]} rows="1" spellcheck="false" placeholder={$t("vid.trPh")} aria-label={$t("vid.trAt", { at: fmt(c.start) })}
              value={drafts[c.key] ?? c.target} on:input={(e) => input(c.key, e)} on:blur={() => save(c)} on:keydown={(e) => keydown(c, i, e)}
              on:focus={() => dispatch("focuscue", c)}></textarea>
          {/if}
        </div>
      {:else}
        <p class="empty dim">{$t("vid.allDone")}</p>
      {/each}
    {:else}
      {#each shown as p (p.items[0].i)}
        <div class="para" role="group" on:mouseleave={() => (hov = null)}>
          <button class="tm mono" on:click={() => dispatch("seek", p.start)} title={$t("vid.seek")}>{fmt(p.start)}</button>
          <p class="ptext">
            {#each p.items as { c, i } (i)}
              {#if ed?.i === i}
                <span class="edbox" role="group" aria-label={$t("vid.editCue", { at: fmt(c.start) })}>
                  <textarea bind:this={edText} bind:value={ed.text} rows="2" spellcheck="false" disabled={ed.busy} on:keydown={edKey}
                    aria-label={$t("vid.srcAt", { at: fmt(c.start) })}></textarea>
                  <span class="times">
                    <span class="tbox">
                      <span class="dim">{$t("vid.cueStart")}</span>
                      <button class="gbtn btn-sm" on:click={() => setStart(ed.start - 100)} disabled={ed.busy} aria-label={$t("vid.earlier")}>−</button>
                      <input class="mono" value={fmtT(ed.start)} on:change={(e) => { setStart(parseT(e.currentTarget.value)); e.currentTarget.value = fmtT(ed.start); }} disabled={ed.busy} aria-label={$t("vid.cueStart")} />
                      <button class="gbtn btn-sm" on:click={() => setStart(ed.start + 100)} disabled={ed.busy} aria-label={$t("vid.later")}>+</button>
                      <button class="gbtn btn-sm" on:click={() => setStart(time)} disabled={ed.busy} title={$t("vid.toNowTip")}>{$t("vid.toNow")}</button>
                    </span>
                    <span class="tbox">
                      <span class="dim">{$t("vid.cueEnd")}</span>
                      <button class="gbtn btn-sm" on:click={() => setEnd(ed.end - 100)} disabled={ed.busy} aria-label={$t("vid.earlier")}>−</button>
                      <input class="mono" value={fmtT(ed.end)} on:change={(e) => { setEnd(parseT(e.currentTarget.value)); e.currentTarget.value = fmtT(ed.end); }} disabled={ed.busy} aria-label={$t("vid.cueEnd")} />
                      <button class="gbtn btn-sm" on:click={() => setEnd(ed.end + 100)} disabled={ed.busy} aria-label={$t("vid.later")}>+</button>
                      <button class="gbtn btn-sm" on:click={() => setEnd(time)} disabled={ed.busy} title={$t("vid.toNowTip")}>{$t("vid.toNow")}</button>
                    </span>
                  </span>
                  <span class="edacts">
                    <button class="pbtn btn-sm" on:click={saveEd} disabled={ed.busy}>{$t("vid.saveCue")}</button>
                    <button class="sbtn btn-sm" on:click={closeEd} disabled={ed.busy}>{$t("modal.cancel")}</button>
                    <button class="gbtn btn-sm" on:click={() => dispatch("seek", ed.start)} disabled={ed.busy} title={$t("vid.playCueTip")}>▶ {$t("vid.playCue")}</button>
                    <span class="grow"></span>
                    <button class="dbtn btn-sm" on:click={removeEd} disabled={ed.busy}>{$t("vid.removeCue")}</button>
                  </span>
                </span>
              {:else}
                <!-- the {" "} after the span is a real space: the {/if} below would trim a plain one -->
                <!-- eslint-disable svelte/no-useless-mustaches -->
                <span class="s" class:now={i === nowI} class:edited={c.edited} class:hov={hov?.i === i} data-i={i} role="button" tabindex="0"
                  title={c.edited ? $t("vid.editedTip") : ""} aria-label={$t("vid.srcAt", { at: fmt(c.start) }) + ": " + c.text}
                  on:mouseenter={(e) => hover(i, e)} on:focus={(e) => hover(i, e)} on:click={() => dispatch("seek", c.start)} on:keydown={(e) => cueKey(i, e)}
                  >{#each parts(c.text, ql) as part}{#if part.hit}<mark>{part.s}</mark>{:else}{part.s}{/if}{/each}</span>{" "}
                <!-- eslint-enable svelte/no-useless-mustaches -->
              {/if}
            {/each}
          </p>
          {#if hov && !ed && p.items.some((x) => x.i === hov.i)}
            <button class="pen" style:top="{hov.top}px" on:click={() => openEd(hov.i)} title={$t("vid.editCueTip")} aria-label={$t("vid.editCue", { at: fmt(cues[hov.i]?.start) })}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M11.3 2.3a1 1 0 0 1 1.4 0l1 1a1 1 0 0 1 0 1.4l-7.6 7.6-2.8.7.7-2.8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>
            </button>
          {/if}
        </div>
      {:else}
        <p class="empty dim">{ql ? $t("vid.notFound") : $t("vid.noLinesTitle")}</p>
      {/each}
    {/if}
  </div>

  <footer class="vcf">
    {#if tr}
      <button class="sbtn" on:click={() => dispatch("editor")}>{$t("vid.openEditor")}</button>
      <p class="dim small">{$t("vid.editorHint")}</p>
    {:else}
      <p class="dim small">{$t("vid.srcHint")}</p>
    {/if}
  </footer>
</section>

<style>
  .vc { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .vch { display: flex; flex-direction: column; gap: 8px; padding: 14px 16px 12px; border-bottom: 1px solid var(--border-soft); }
  .vct { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  .seg { display: inline-flex; border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; }
  .seg button { height: 30px; padding: 0 12px; border: 0; background: transparent; color: var(--text2); font: 500 13px var(--font-ui); cursor: pointer; filter: none; }
  .seg button + button { border-left: 1px solid var(--border); }
  .seg button[aria-pressed="true"] { background: var(--brand-bg); color: var(--brand-ink); }
  .seg button:disabled { opacity: .45; cursor: not-allowed; }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chips .chipbtn { height: 26px; font-size: 12.5px; }
  .find { display: flex; align-items: center; gap: 8px; }
  .find .field-search { flex: 1; min-width: 0; }
  .find .field { width: 100%; height: 32px; }
  .find .field-search svg { top: 8px; }
  .list { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; }
  .list.doc { padding: 10px 6px 16px 14px; gap: 14px; }
  .cue { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--r-md); border: 1px solid transparent; }
  .cue:hover { background: var(--hover); }
  .cue.now { border-color: var(--brand-line); background: var(--brand-bg); }
  .meta { display: flex; align-items: center; gap: 8px; }
  .tm { padding: 0; border: 0; background: none; color: var(--text3); font-size: 12px; cursor: pointer; filter: none; align-self: flex-start; }
  .tm:hover { color: var(--brand-ink); text-decoration: underline; filter: none; }
  .meta .badge { font-size: 10.5px; padding: 0 6px; }
  .src { margin: 0; font-size: 13px; color: var(--text2); line-height: 1.45; overflow-wrap: anywhere; }
  .tr { width: 100%; box-sizing: border-box; field-sizing: content; min-height: 32px; resize: none; padding: 6px 8px;
    border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text);
    font: 13.5px/1.45 var(--font-ui); }
  .tr:focus { outline: none; border-color: var(--brand-line); box-shadow: 0 0 0 2px var(--brand-bg); }
  .tr.bad { border-color: var(--danger); }
  /* the transcript as a document */
  .para { position: relative; display: flex; flex-direction: column; gap: 3px; padding-right: 30px; }
  .ptext { margin: 0; font-size: 13.5px; line-height: 1.6; color: var(--text); overflow-wrap: anywhere; }
  .s { border-radius: 3px; cursor: pointer; -webkit-box-decoration-break: clone; box-decoration-break: clone; padding: 1px 0; }
  .s.hov, .s:focus-visible { background: var(--hover); outline: none; }
  .s.now { background: var(--brand-bg); color: var(--brand-ink); }
  .s.edited { text-decoration: underline dotted var(--text3); text-underline-offset: 3px; }
  .s mark { background: var(--warn-bg, rgba(255, 200, 0, .25)); color: inherit; border-radius: 2px; }
  .pen { position: absolute; right: 2px; width: 24px; height: 24px; margin-top: -2px; display: grid; place-items: center; padding: 0;
    border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--card); color: var(--text2); cursor: pointer; filter: none; }
  .pen:hover, .pen:focus-visible { color: var(--brand-ink); border-color: var(--brand-line); filter: none; }
  /* the editor takes the pencil's margin too (no pencil while it is open): the time rows need the room in Ukrainian */
  .edbox { display: flex; flex-direction: column; gap: 8px; margin: 6px -26px 6px 0; padding: 10px; border: 1px solid var(--brand-line);
    border-radius: var(--r-md); background: var(--card); }
  .edbox textarea { width: 100%; box-sizing: border-box; field-sizing: content; min-height: 52px; resize: none; padding: 6px 8px;
    border-radius: var(--r-sm); border: 1px solid var(--border); background: var(--field); color: var(--text); font: 13.5px/1.45 var(--font-ui); }
  .edbox textarea:focus { outline: none; border-color: var(--brand-line); box-shadow: 0 0 0 2px var(--brand-bg); }
  /* the two time rows share their columns: label · − · the time (takes what is left) · + · Now */
  .times { display: grid; grid-template-columns: auto auto minmax(4.2em, 7em) auto auto; align-items: center; gap: 6px 4px; font-size: 12.5px;
    white-space: nowrap; overflow-wrap: normal; }
  .tbox { display: contents; }
  .tbox > .dim:first-child { padding-right: 4px; }
  .tbox input { width: 100%; min-width: 0; height: 26px; box-sizing: border-box; padding: 0 4px; text-align: center; border-radius: var(--r-sm);
    border: 1px solid var(--border); background: var(--field); color: var(--text); font-size: 12.5px; }
  .tbox .gbtn { min-width: 24px; padding: 0 6px; }
  .edacts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .empty { margin: 16px 8px; font-size: 13px; }
  .vcf { display: flex; flex-direction: column; gap: 6px; padding: 12px 16px 16px; border-top: 1px solid var(--border-soft); }
  .vcf .sbtn { align-self: flex-start; }
  .vcf p { margin: 0; }
  .note { color: var(--warn); }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
</style>
