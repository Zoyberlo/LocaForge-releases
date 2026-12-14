<script>
  // The editor's Team tab (roadmap B9): this game translated together through a shared folder — Google Drive, Dropbox,
  // OneDrive, Syncthing (src/team/team.mjs). Not in a team: start one in a folder or join one (the folder picker, a name).
  // In a team: who is in it with their progress, the lines given to someone (this group / the filtered lines / a block),
  // who does each stage, leaving. The editor syncs every few seconds and passes the team view in (`team`, two-way).
  import { createEventDispatcher } from "svelte";
  import { t, fmtNum, langName } from "./lib/i18n.js";
  import { getJson, postJson } from "./lib/api.js";
  import { toast, notifyError, confirmDialog } from "./lib/notify.js";
  import { setPref } from "./lib/prefs.js";
  export let appid, target = "uk", team = { linked: false }, userName = "", stages = [], scopes = [], linesOf = () => [];

  const dispatch = createEventDispatcher();
  let name = userName, busy = "", err = "", to = "", scope = scopes[0]?.id || "group";
  $: if (!scopes.some((s) => s.id === scope) && scopes.length) scope = scopes[0].id;
  $: me = team.me?.id;
  const nameOf = (id) => team.members?.find((m) => m.id === id)?.name || id;
  const ago = (ms) => {
    if (!ms) return "—";
    const s = Math.round((Date.now() - ms) / 1000);
    return s < 90 ? $t("team.now") : s < 5400 ? $t("team.min", { n: Math.round(s / 60) }) : new Date(ms).toLocaleString();
  };
  const ERR = { taken: "team.e.taken", "no-team": "team.e.noTeam", "other-game": "team.e.otherGame", folder: "team.e.folder", name: "team.e.name", project: "team.e.project" };
  // a thrown refusal (`message`, and the route's `game` — lib/api.js copies it) or an answer with `error`
  const errText = (e) => { const m = e.message ?? e.error; return ERR[m] ? $t(ERR[m], { game: e.game || "" }) : m; };

  async function start(act) {
    err = "";
    const who = name.trim();
    if (!who) { err = $t("team.e.name"); return; }
    let folder;
    try { folder = (await getJson(`/api/pick-folder?title=${encodeURIComponent($t(act === "create" ? "team.pickCreate" : "team.pickJoin"))}`)).path; }
    catch (e) { err = e.message; return; }
    if (!folder) return;
    busy = $t(act === "create" ? "team.creating" : "team.joining");
    try {
      const r = await postJson(`/api/team/${act}`, { appid, folder, name: who, locale: target });
      if (r.error) { err = errText(r); return; }
      setPref("lf.userName", who); userName = who;
      team = r; dispatch("changed", r);
      toast($t(act === "create" ? "team.created" : "team.joined"), "success");
    } catch (e) { err = errText(e); }
    finally { busy = ""; }
  }
  async function leave() {
    if (!(await confirmDialog($t("team.leaveConfirm")))) return;
    try { team = await postJson("/api/team/leave", { appid }); dispatch("changed", team); } catch (e) { notifyError(e.message); }
  }
  async function resync() {
    busy = $t("team.resyncing");
    try { await postJson("/api/team/resync", { appid }); dispatch("synced"); toast($t("team.resynced"), "success"); }
    catch (e) { notifyError(e.message); }
    finally { busy = ""; }
  }
  async function assign(member) {
    const lines = linesOf(scope);
    if (!lines.length) return;
    try {
      team = await postJson("/api/team/assign", { appid, lines, to: member || null });
      dispatch("changed", team);
      toast($t(member ? "team.assigned" : "team.unassigned", { n: $fmtNum(lines.length), name: member ? nameOf(member) : "" }), "success");
    } catch (e) { notifyError(e.message); }
  }
  async function owner(round, member) {
    try { team = await postJson("/api/team/stage-owner", { appid, round, to: member || null }); dispatch("changed", team); }
    catch (e) { notifyError(e.message); }
  }
  const openFolder = () => postJson("/api/open-folder", { dir: team.folder }).catch(() => {});
</script>

<div class="pane tp">
  {#if !team.linked}
    <h3>{$t("team.title")}</h3>
    <p class="small">{$t("team.lead")}</p>
    <label class="lbl">{$t("team.name")}<input class="field" bind:value={name} maxlength="60" placeholder={$t("set.userNamePh")} /></label>
    <div class="row-acts">
      <button class="pbtn btn-sm" on:click={() => start("create")} disabled={!!busy}>{$t("team.create")}</button>
      <button class="sbtn btn-sm" on:click={() => start("join")} disabled={!!busy}>{$t("team.join")}</button>
    </div>
    {#if busy}<p class="small dim">{busy}</p>{/if}
    {#if err}<p class="bad small">{err}</p>{/if}
    <p class="small dim">{$t("team.how")}</p>
  {:else}
    <div class="head">
      <h3>{$t("team.title")}</h3>
      <span class="grow"></span>
      <button class="gbtn btn-sm" on:click={openFolder} title={team.folder}>{$t("team.folder")}</button>
    </div>
    {#if team.error}<p class="warnline small">{$t(team.error === "folder" ? "team.offline" : "team.errorAny", { n: team.pending || 0, error: team.error })}</p>
    {:else}<p class="small dim">{$t("team.synced", { time: ago(team.lastSync) })}</p>{/if}
    <!-- the team translates into another language than the editor shows: the editor syncs only in the team's language,
         and it used to wait without a word (a team joined from another language's editor, or the language switched) -->
    {#if team.locale && team.locale !== target}
      <p class="warnline small">{$t("team.otherLang", { team: langName(team.locale) || team.locale, here: langName(target) || target })}</p>
      <div class="row-acts"><button class="sbtn btn-sm" on:click={() => dispatch("locale", team.locale)}>{$t("team.toLang", { lang: langName(team.locale) || team.locale })}</button></div>
    {/if}

    <section class="sec" aria-label={$t("team.members")}>
      <h3>{$t("team.members")} <span class="dim small">{team.members?.length || 0}</span></h3>
      {#each team.members || [] as m (m.id)}
        <div class="member">
          <div class="mhead"><b>{m.name}</b>{#if m.id === me}<span class="dim small">{$t("team.you")}</span>{/if}<span class="grow"></span><span class="dim small">{m.id === me ? "" : ago(m.seen)}</span></div>
          <div class="mstats small dim">
            <span>{$t("team.translated", { n: $fmtNum(m.translated) })}</span>
            {#if m.assigned}<span>{$t("team.assignedN", { done: $fmtNum(m.assignedDone), n: $fmtNum(m.assigned) })}</span>{/if}
            {#if m.ticked}<span>{$t("team.ticked", { n: $fmtNum(m.ticked) })}</span>{/if}
          </div>
          {#if m.assigned}<div class="mbar"><span style:width="{(100 * m.assignedDone) / m.assigned}%"></span></div>{/if}
        </div>
      {/each}
    </section>

    <section class="sec" aria-label={$t("team.give")}>
      <h3>{$t("team.give")}</h3>
      <label class="lbl">{$t("team.scope")}
        <select class="field" bind:value={scope}>{#each scopes as s (s.id)}<option value={s.id}>{s.label}</option>{/each}</select></label>
      <label class="lbl">{$t("team.to")}
        <select class="field" bind:value={to}>{#each team.members || [] as m (m.id)}<option value={m.id}>{m.name}{m.id === me ? ` (${$t("team.you")})` : ""}</option>{/each}</select></label>
      <div class="row-acts">
        <button class="sbtn btn-sm" on:click={() => assign(to || me)}>{$t("team.assign")}</button>
        <button class="gbtn btn-sm" on:click={() => assign(null)}>{$t("team.unassign")}</button>
      </div>
    </section>

    {#if stages.length}
      <section class="sec" aria-label={$t("team.stages")}>
        <h3>{$t("team.stages")}</h3>
        <p class="small dim">{$t("team.stagesHint")}</p>
        {#each stages as st, r (r)}
          <label class="lbl">{st}
            <select class="field" value={team.stageOwners?.[r] || ""} on:change={(e) => owner(r, e.currentTarget.value)}>
              <option value="">{$t("team.anyone")}</option>
              {#each team.members || [] as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
            </select></label>
        {/each}
      </section>
    {/if}

    <div class="row-acts">
      <button class="gbtn btn-sm" on:click={resync} disabled={!!busy}>{busy || $t("team.resync")}</button>
      <span class="grow"></span>
      <button class="gbtn btn-sm dangerTxt" on:click={leave}>{$t("team.leave")}</button>
    </div>
    <p class="small dim">{$t("team.leaveHint")}</p>
  {/if}
</div>

<style>
  /* the editor's .pane / .sec / .row-acts are scoped to Editor.svelte and never reached this component: no padding, and
     the two buttons side by side made the side panel scroll sideways */
  .tp { padding: 16px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .sec { display: flex; flex-direction: column; gap: 8px; }
  .row-acts { display: flex; flex-wrap: wrap; gap: 6px; }
  .warnline { margin: 0; color: var(--warn); }
  .head { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  h3 { margin: 0; font-size: 13.5px; }
  .small { font-size: 12.5px; margin: 0; }
  .dim { color: var(--text3); }
  .bad { color: var(--danger); }
  .lbl { display: flex; flex-direction: column; align-items: stretch; gap: 4px; font-size: 12.5px; color: var(--text2); text-align: left; }
  .member { display: flex; flex-direction: column; gap: 3px; padding: 7px 0; border-top: 1px solid var(--border-soft); }
  .mhead { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .mhead b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mstats { display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .mbar { height: 4px; border-radius: 2px; background: var(--border-soft); overflow: hidden; }
  .mbar span { display: block; height: 100%; background: var(--brand); }
  .dangerTxt { color: var(--danger); }
</style>
