<script>
  // Find & replace in TRANSLATIONS (roadmap B5), from the editor's ⋯ menu or Ctrl+H. Plain text or a regular expression
  // (JavaScript, $1 in the replacement), letter case, whole words; in this group, the whole game or the lines the
  // filter shows. A preview "before → after" with a checkbox per line, then the server makes a copy of the project and
  // writes only lines that still read what was previewed (/api/replace). Sources are never touched; a line keeps its
  // state (machine stays machine). → dispatches "replaced" with { items, skipped }.
  import { createEventDispatcher, onMount, tick } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { groupName } from "./lib/groups.js";
  import { postJson } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { diffWords } from "./lib/tmdiff.js";
  export let appid = "", target = "uk";
  export let files = [];                // the project's groups: [{ file, entries: [{ key, source, target }] }]
  export let group = "";                // "this group": the picked one, else the selected line's
  export let shown = [];                // the lines the filter shows, "file\0key" (every group listed)
  export let start = "group";           // the scope it opens on ("all" while the editor lists every group)
  export let query = "";

  const dispatch = createEventDispatcher();
  const close = () => { if (!busy) dispatch("close"); };
  const SHOW = 300;
  let find = query, repl = "", regex = false, matchCase = false, word = false, scope = start, busy = false, inp;
  let off = new Set();                  // previewed lines the translator unticked (file \0 key)

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function makeRe(f, rx, mc, w) {
    if (!f) return { re: null, error: "" };
    try {
      const body = rx ? f : esc(f);
      const re = new RegExp(w ? `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])` : body, "gu" + (mc ? "" : "i"));
      if (new RegExp(re.source, re.flags.replace("g", "")).test("")) return { re: null, error: $t("rp.empty") };
      return { re, error: "" };
    } catch (e) { return { re: null, error: $t("rp.badRe", { error: e.message }) }; }
  }
  $: made = makeRe(find, regex, matchCase, word);
  $: shownSet = new Set(shown);
  $: pool = scope === "all" ? files.flatMap((f) => f.entries.map((e) => ({ f: f.file, e })))
    : scope === "shown" ? files.flatMap((f) => f.entries.filter((e) => shownSet.has(f.file + "\0" + e.key)).map((e) => ({ f: f.file, e })))
    : (files.find((f) => f.file === group)?.entries || []).map((e) => ({ f: group, e }));
  $: changes = ((re, rx, r, list) => {
    if (!re) return [];
    const out = [];
    for (const { f, e } of list) {
      const before = e.target;
      if (!before || !String(before).trim()) continue;
      re.lastIndex = 0;
      const n = (before.match(re) || []).length;
      if (!n) continue;
      const after = rx ? before.replace(re, r) : before.replace(re, () => r);
      if (after !== before) out.push({ id: f + "\0" + e.key, file: f, key: e.key, before, after, n });
    }
    return out;
  })(made.re, regex, repl, pool);
  $: picked = changes.filter((c) => !off.has(c.id) && c.after.trim());   // a replace never clears a line
  $: hits = picked.reduce((s, c) => s + c.n, 0);
  $: counts = { group: (files.find((f) => f.file === group)?.entries || []).length, all: files.reduce((s, f) => s + f.entries.length, 0), shown: shown.length };
  function toggle(id, on) { const next = new Set(off); if (on) next.delete(id); else next.add(id); off = next; }
  const emptyAfter = (c) => !c.after.trim();

  // the matches in the line as it is now, marked
  function marks(text, re) {
    const out = [];
    let at = 0;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m.index > at) out.push({ t: text.slice(at, m.index), d: false });
      out.push({ t: m[0], d: true });
      at = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    if (at < text.length) out.push({ t: text.slice(at), d: false });
    return out;
  }

  async function go() {
    const items = picked.map((c) => ({ file: c.file, key: c.key, from: c.before, value: c.after }));
    if (!items.length) return;
    busy = true;
    try {
      const r = await postJson("/api/replace", { appid, locale: target, items });
      toast($t("rp.done", { n: $fmtNum(r.replaced) }) + (r.skipped ? " " + $t("rp.skipped", { n: $fmtNum(r.skipped) }) : ""), "success", 7000);
      dispatch("replaced", { items, skipped: r.skipped || 0 });
    } catch (e) { notifyError(e.message); }
    finally { busy = false; }
  }
  onMount(() => tick().then(() => { inp?.focus(); inp?.select(); }));
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="rpdlg" role="dialog" aria-modal="true" aria-label={$t("rp.title")}>
    <div class="head"><b>{$t("rp.title")}</b>
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close} disabled={busy}>✕</button></div>

    <div class="grid">
      <label for="rp-find">{$t("rp.find")}</label>
      <input id="rp-find" class="field mono" bind:this={inp} bind:value={find} spellcheck="false" />
      <label for="rp-with">{$t("rp.with")}</label>
      <input id="rp-with" class="field mono" bind:value={repl} spellcheck="false" />
    </div>
    <div class="opts">
      <label class="chk"><input type="checkbox" bind:checked={matchCase} /> {$t("rp.case")}</label>
      <label class="chk"><input type="checkbox" bind:checked={word} /> {$t("rp.word")}</label>
      <label class="chk"><input type="checkbox" bind:checked={regex} /> {$t("rp.regex")}</label>
    </div>
    <div class="opts" role="radiogroup" aria-label={$t("rp.scope")}>
      <span class="dim small">{$t("rp.scope")}:</span>
      {#each ["group", "all", "shown"] as s (s)}
        <label class="chk"><input type="radio" bind:group={scope} value={s} disabled={!counts[s]} /> {$t("rp.s." + s, { n: $fmtNum(counts[s]) })}</label>
      {/each}
    </div>

    {#if made.error}<p class="bad small">{made.error}</p>
    {:else if find && !changes.length}<p class="dim small">{$t("rp.none")}</p>
    {:else if changes.length}
      <p class="small">{$t("rp.count", { lines: $fmtNum(picked.length), n: $fmtNum(hits) })}{#if changes.length > SHOW}&nbsp;· <span class="dim">{$t("rp.shownOf", { n: $fmtNum(SHOW), total: $fmtNum(changes.length) })}</span>{/if}</p>
      <div class="list">
        {#each changes.slice(0, SHOW) as c (c.id)}
          <label class="chg" class:offc={off.has(c.id)}>
            <input type="checkbox" checked={!off.has(c.id)} on:change={(ev) => toggle(c.id, ev.currentTarget.checked)} />
            <span class="body">
              <span class="dim small mono">{$groupName(c.file)} · {c.key}</span>
              <span class="before">{#each marks(c.before, made.re) as p}{#if p.d}<mark class="del">{p.t}</mark>{:else}{p.t}{/if}{/each}</span>
              <span class="after">→ {#each diffWords(c.before, c.after) as p}{#if p.d}<mark class="ins">{p.t}</mark>{:else}{p.t}{/if}{/each}</span>
              {#if emptyAfter(c)}<span class="bad small">{$t("rp.wouldEmpty")}</span>{/if}
            </span>
          </label>
        {/each}
      </div>
    {/if}
    <p class="dim small">{$t("rp.note")}</p>
    <div class="acts">
      <button class="gbtn" on:click={close} disabled={busy}>{$t("modal.cancel")}</button>
      <button class="pbtn" on:click={go} disabled={busy || !picked.length}>{$t("rp.go", { n: $fmtNum(picked.length) })}</button>
    </div>
  </div>
</div>

<style>
  .rpdlg { width: min(820px, calc(94vw / var(--z))); max-height: calc(88vh / var(--z)); display: flex; flex-direction: column;
    gap: 10px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 15px; }
  .grid { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px 12px; }
  .grid label { font-size: 13px; color: var(--text2); }
  .opts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
  .chk { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--text); cursor: pointer; }
  .chk input { accent-color: var(--brand); }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .bad { color: var(--danger); }
  .list { flex: 1; min-height: 0; max-height: calc(46vh / var(--z)); overflow: auto; display: flex; flex-direction: column; gap: 6px; padding-right: 4px; }
  .chg { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); cursor: pointer; }
  .chg input { margin-top: 3px; accent-color: var(--brand); flex: 0 0 auto; }
  .chg.offc .body { opacity: .5; }
  .body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .before, .after { font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .before { color: var(--text2); }
  mark { color: inherit; border-radius: 3px; }
  mark.del { background: var(--danger-bg); box-shadow: 0 0 0 1px var(--danger-line); text-decoration: line-through; }
  mark.ins { background: var(--ok-bg); box-shadow: 0 0 0 1px var(--ok-line); }
  .acts { display: flex; justify-content: flex-end; gap: 8px; }
</style>
