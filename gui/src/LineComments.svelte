<script>
  // A line's comments and questions (roadmap B6) in the editor's side panel, the Line tab. A line with a thread shows
  // it right under the line's data, before the glossary, the memory and machine translation; a line without one keeps
  // the box lower down (the editor rework, phase 2 — docs/EDITOR-AUDIT-2026-12.md). The editor owns the data and the
  // calls: this renders and dispatches resolve (the comment) / remove (the comment) / add ("comment" | "question").
  import { createEventDispatcher } from "svelte";
  import { t } from "./lib/i18n.js";
  export let thread = [];                   // [{ id, kind, text, author, t, resolved }]
  export let members = [];                  // the team (its @names are marked and offered as buttons)
  export let me = null;                     // my member id
  export let linked = false;                // in a team
  export let draft = "";                    // bound: the text being written (shared across lines, as before)
  export let when = (ms) => String(ms);
  export let mentionParts = (text) => [{ t: text }];
  const dispatch = createEventDispatcher();
  const mention = (name) => { draft = `${draft}${draft && !/\s$/.test(draft) ? " " : ""}@${name} `; };
</script>

<section class="sec" aria-label={$t("cm.title")}>
  <div class="h3row"><h3>{$t("cm.title")}</h3>{#if thread.length}<span class="dim small">{thread.length}</span>{/if}</div>
  {#each thread as c (c.id)}
    <div class="cmt" class:q={c.kind === "question" && !c.resolved}>
      <div class="cmhead"><b>{c.author || $t("cm.noName")}</b><span class="dim small">{when(c.t)}</span>
        {#if c.kind === "question"}<span class="qtag" class:done={c.resolved}>{$t(c.resolved ? "cm.answered" : "cm.question")}</span>{/if}</div>
      <div class="cmtext">{#each mentionParts(c.text, members) as p}{#if p.m}<b class="mention">{p.t}</b>{:else}{p.t}{/if}{/each}</div>
      <div class="row-acts">
        {#if c.kind === "question"}<button class="gbtn btn-sm" on:click={() => dispatch("resolve", c)}>{$t(c.resolved ? "cm.reopen" : "cm.resolve")}</button>{/if}
        <button class="gbtn btn-sm" on:click={() => dispatch("remove", c)}>{$t("cm.remove")}</button>
      </div>
    </div>
  {/each}
  <textarea class="field cmnew" rows="2" bind:value={draft} placeholder={$t("cm.placeholder")} aria-label={$t("cm.placeholder")}></textarea>
  {#if linked && members?.length > 1}
    <div class="mentions" aria-label={$t("team.mention")}>
      {#each members.filter((m) => m.id !== me) as m (m.id)}
        <button class="gbtn btn-sm" on:click={() => mention(m.name)}>@{m.name}</button>
      {/each}
    </div>
  {/if}
  <div class="row-acts">
    <button class="sbtn btn-sm" disabled={!draft.trim()} on:click={() => dispatch("add", "comment")}>{$t("cm.add")}</button>
    <button class="gbtn btn-sm" disabled={!draft.trim()} on:click={() => dispatch("add", "question")}>{$t("cm.ask")}</button>
  </div>
</section>

<style>
  .sec { display: flex; flex-direction: column; gap: 8px; }
  .sec h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text2); text-transform: none; letter-spacing: 0; }
  .h3row { display: flex; align-items: center; gap: 8px; }
  .row-acts { display: flex; flex-wrap: wrap; gap: 6px; }
  .dim { color: var(--text3); }
  .small { font-size: 12.5px; margin: 0; }
  .cmt { display: flex; flex-direction: column; gap: 3px; padding: 7px 9px; border-radius: var(--r-sm); background: var(--card); border: 1px solid var(--border-soft); }
  .cmt.q { border-color: var(--warn-line); }
  .cmhead { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: 12.5px; }
  .qtag { font-size: 11px; font-weight: 600; color: var(--warn); }
  .qtag.done { color: var(--ok); }
  .cmtext { font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .cmnew { width: 100%; resize: vertical; min-height: 44px; font: 13px var(--font-ui); }
  .mention { color: var(--brand-ink); font-weight: 600; }
  .mentions { display: flex; flex-wrap: wrap; gap: 4px; }
</style>
