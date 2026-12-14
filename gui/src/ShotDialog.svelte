<script>
  // Screenshot → lines (roadmap B7): a screenshot of the game — pasted (Ctrl+V), dropped, chosen, or one of Steam's own
  // of this game — is read by Windows' text recognition on the server (/api/shots/read: in the source's language, and in
  // a Cyrillic recognizer for a Cyrillic target), and the game's lines on it are listed with their %, the recognized
  // lines boxed on the picture. A line opens in the editor ("jump"); the picked ones get the screenshot attached as their
  // context (/api/shots/attach → "attached" with the new index).
  import { createEventDispatcher, onMount, onDestroy } from "svelte";
  import { t, fmtNum } from "./lib/i18n.js";
  import { groupName } from "./lib/groups.js";
  import { getJson, postJson } from "./lib/api.js";
  import { toast } from "./lib/notify.js";
  import { onFileDrop, dragging } from "./lib/drop.js";
  export let appid = "", target = "uk", files = [], image = null;   // `image` = a File pasted in the editor

  const dispatch = createEventDispatcher();
  const close = () => dispatch("close");
  const q = encodeURIComponent;
  let steam = null, busy = false, err = "", res = null, src = "", blobUrl = "", pick = new Set(), dragOver = false, fileInp;

  const byId = new Map();
  $: { byId.clear(); for (const f of files) for (const e of f.entries) byId.set(`${f.file}\u0000${e.key}`, e); }
  const entryOf = (m) => byId.get(`${m.file}\u0000${m.key}`);

  onMount(async () => {
    if (image) readFile(image);
    try { steam = (await getJson(`/api/shots/steam?appid=${q(appid)}`)).shots || []; } catch { steam = []; }
  });
  onDestroy(() => { if (blobUrl) URL.revokeObjectURL(blobUrl); });
  // A picture dropped anywhere on the window while the dialog is open. The desktop app hands over its PATH (the shell
  // takes every drop; the zone's HTML5 drop never fires there — DEF-244), a browser its File; a .lfplugin is left to
  // App's install.
  const IMAGE = /\.(png|jpe?g)$/i;
  onDestroy(onFileDrop(({ paths, files: dropped }) => {
    const p = paths.find((x) => IMAGE.test(x));
    if (p) { read({ path: p }, ""); return true; }
    const f = dropped.find((x) => /^image\/(png|jpe?g)$/.test(x.type));
    if (f) { readFile(f); return true; }
    if ([...paths, ...dropped.map((x) => x.name)].some((n) => /\.lfplugin$/i.test(n))) return false;
    err = $t("shot.notImage");
    return true;
  }));

  const asDataUrl = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(file); });
  async function readFile(file) {
    if (!file || !/^image\/(png|jpe?g)$/.test(file.type)) { err = $t("shot.notImage"); return; }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(file);
    await read({ image: await asDataUrl(file) }, blobUrl);
  }
  // Only the LAST picture's reading counts: a second one pasted while the first was read showed the first's boxes and
  // lines over the second picture, and "Attach" attached the first (whichever answer came last won; DEF-111).
  let readSeq = 0;
  async function read(body, url) {
    const my = ++readSeq;
    busy = true; err = ""; res = null; src = url;
    try {
      const r = await postJson("/api/shots/read", { appid, locale: target, ...body });
      if (my !== readSeq) return;
      if (!url && r.id) src = `/api/shots/temp-image?id=${q(r.id)}`;   // a dropped path: the server's copy is the picture
      if (r.error) err = r.error === "no-ocr" ? $t("shot.noLang") : $t("shot.error", { error: r.error });
      res = r;
      pick = new Set((r.matches || []).filter((m) => m.percent >= 80).map((m) => `${m.file}\u0000${m.key}`));
    } catch (e) { if (my === readSeq) err = e.code === "not-image" ? $t("shot.notImage") : $t("shot.error", { error: e.message }); }
    finally { if (my === readSeq) busy = false; }
  }
  const readSteam = (s) => read({ steam: s.name }, `/api/shots/steam-image?appid=${q(appid)}&name=${q(s.name)}`);
  function onPaste(e) {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/"));
    if (f) { e.preventDefault(); readFile(f); }
  }
  function onDrop(e) {
    dragOver = false;
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith("image/"));
    if (f) readFile(f);
  }
  function toggle(m) {
    const k = `${m.file}\u0000${m.key}`;
    pick.has(k) ? pick.delete(k) : pick.add(k);
    pick = pick;
  }
  async function attach() {
    const lines = (res?.matches || []).filter((m) => pick.has(`${m.file}\u0000${m.key}`)).map((m) => ({ file: m.file, key: m.key }));
    if (!lines.length) return;
    try {
      const idx = await postJson("/api/shots/attach", { appid, id: res.id, lines, width: res.width, height: res.height });
      toast($t("shot.attached", { n: $fmtNum(lines.length) }), "success");
      dispatch("attached", idx);
      close();
    } catch (e) { err = $t("shot.error", { error: e.message }); }
  }
  // the recognized lines as boxes over the picture, in % of its size; the ones that matched a game line lit
  $: matched = new Set((res?.matches || []).flatMap((m) => m.ocr.map((i) => `${m.reading}:${i}`)));
  $: boxes = !res?.readings ? [] : res.readings.flatMap((r, ri) => r.lines.map((l, i) => ({ ...l, hit: matched.has(`${ri}:${i}`), ri })))
    .filter((b) => b.ri === 0 || b.hit);
  const pct = (v, of) => `${(100 * v) / (of || 1)}%`;
  const when = (ms) => new Date(ms).toLocaleString();
</script>

<svelte:window on:keydown={(e) => { if (e.key === "Escape") close(); }} on:paste={onPaste} />

<div class="gloss-back" on:click|self={close} role="presentation">
  <div class="shotdlg" role="dialog" aria-modal="true" aria-label={$t("shot.title")}>
    <div class="head"><b>{$t("shot.title")}</b>
      <span class="grow"></span>
      {#if res || err}<button class="gbtn btn-sm" on:click={() => { res = null; err = ""; src = ""; }}>{$t("shot.another")}</button>{/if}
      <button class="gbtn btn-icon btn-sm" aria-label={$t("modal.close")} on:click={close}>✕</button></div>

    {#if busy}
      <p class="small">{$t("shot.reading")}</p>
    {:else if !res && !err}
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div class="drop" class:over={dragOver || $dragging} on:dragover|preventDefault={() => (dragOver = true)} on:dragleave={() => (dragOver = false)} on:drop|preventDefault={onDrop}>
        <p>{$t("shot.paste")}</p>
        <button class="sbtn btn-sm" on:click={() => fileInp.click()}>{$t("shot.choose")}</button>
        <input bind:this={fileInp} type="file" accept="image/png,image/jpeg" hidden on:change={(e) => readFile(e.currentTarget.files?.[0])} />
      </div>
      <h3>{$t("shot.steam")}</h3>
      {#if steam === null}<p class="dim small">…</p>
      {:else if !steam.length}<p class="dim small">{$t("shot.steamNone")}</p>
      {:else}
        <div class="grid">
          {#each steam as s (s.name)}
            <button class="thumb" on:click={() => readSteam(s)} title={when(s.at)}>
              <img src={`/api/shots/steam-image?appid=${q(appid)}&name=${q(s.name)}&thumb=1`} alt={when(s.at)} loading="lazy" />
            </button>
          {/each}
        </div>
      {/if}
      <p class="dim small">{$t("shot.hint")}</p>
    {:else}
      {#if err}<p class="bad small">{err}</p>{/if}
      {#if res?.readings}
        <div class="result">
          <div class="pic">
            <img src={src} alt={$t("shot.title")} />
            {#each boxes as b, i (i)}
              <span class="box" class:hit={b.hit} title={b.text}
                style:left={pct(b.x, res.width)} style:top={pct(b.y, res.height)} style:width={pct(b.w, res.width)} style:height={pct(b.h, res.height)}></span>
            {/each}
          </div>
          <div class="side">
            <p class="small dim">{$t("shot.read", { langs: res.readings.map((r) => r.lang).join(", ") })}</p>
            {#if res.matches.length}
              <p class="small"><b>{$t("shot.found", { n: $fmtNum(res.matches.length) })}</b></p>
              <div class="list">
                {#each res.matches as m (m.file + "\u0000" + m.key)}
                  {@const e = entryOf(m)}
                  <div class="match">
                    <input type="checkbox" checked={pick.has(m.file + "\u0000" + m.key)} on:change={() => toggle(m)} aria-label={$t("shot.pickLine")} />
                    <button class="mtext" on:click={() => dispatch("jump", { file: m.file, key: m.key })} title={$t("shot.open")}>
                      <span class="meta"><span class="pct" class:low={m.percent < 80}>{m.percent}%</span>
                        <span class="dim">{$groupName(m.file)} · {$t("shot.via." + m.via)}</span></span>
                      <span class="src">{e?.source ?? m.key}</span>
                      {#if e?.target}<span class="tgt">{e.target}</span>{/if}
                    </button>
                  </div>
                {/each}
              </div>
              <div class="acts"><button class="pbtn" on:click={attach} disabled={!pick.size}>{$t("shot.attach", { n: $fmtNum(pick.size) })}</button></div>
            {:else}
              <p class="small">{$t("shot.none")}</p>
              <ul class="read">{#each res.readings[0].lines as l}<li>{l.text}</li>{/each}</ul>
            {/if}
          </div>
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .shotdlg { width: min(1180px, calc(96vw / var(--z))); height: min(calc(88vh / var(--z)), 860px); display: flex; flex-direction: column;
    gap: 10px; padding: 18px 20px; background: var(--panel); border: 1px solid var(--border); border-radius: var(--r-lg);
    box-shadow: 0 18px 40px rgba(0, 0, 0, .45); overflow: auto; }
  .head { display: flex; align-items: center; gap: 10px; font-size: 15px; }
  .grow { flex: 1; }
  h3 { margin: 6px 0 0; font-size: 13.5px; }
  .small { font-size: 12.5px; margin: 0; }
  .dim { color: var(--text3); }
  .bad { color: var(--danger); }
  .drop { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 120px; padding: 18px;
    border: 2px dashed var(--border-strong); border-radius: var(--r-lg); color: var(--text2); text-align: center; }
  .drop.over { border-color: var(--brand); background: var(--brand-bg); }
  .drop p { margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .thumb { padding: 0; border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; background: var(--card); cursor: pointer; aspect-ratio: 16 / 10; }
  .thumb:hover { border-color: var(--brand-line); }
  .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .result { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(280px, 1fr); gap: 14px; min-height: 0; flex: 1; }
  .pic { position: relative; align-self: start; border-radius: var(--r-md); overflow: hidden; border: 1px solid var(--border); }
  .pic img { display: block; width: 100%; height: auto; }
  .box { position: absolute; border: 1px solid rgba(255, 255, 255, .35); border-radius: 2px; pointer-events: auto; }
  .box.hit { border: 2px solid var(--brand); background: color-mix(in srgb, var(--brand) 18%, transparent); }
  .side { display: flex; flex-direction: column; gap: 8px; min-height: 0; min-width: 0; }
  .list { display: flex; flex-direction: column; gap: 6px; overflow: auto; min-height: 0; flex: 1; padding-right: 4px; }
  .match { display: flex; gap: 8px; align-items: flex-start; padding: 7px 9px; border-radius: var(--r-md); background: var(--card); border: 1px solid var(--border); }
  .match input { margin-top: 3px; accent-color: var(--brand); }
  .mtext { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; text-align: left; background: none; border: 0; padding: 0; color: inherit; cursor: pointer; font: inherit; }
  .mtext:hover .src { color: var(--text); }
  .meta { display: flex; gap: 8px; align-items: center; font-size: 12px; min-width: 0; }
  .meta .dim { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pct { font-weight: 700; color: var(--ok); flex: 0 0 auto; }
  .pct.low { color: var(--warn); }
  .src { font-size: 13px; color: var(--text2); white-space: pre-wrap; overflow-wrap: anywhere; }
  .tgt { font-size: 13px; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
  .acts { display: flex; justify-content: flex-end; }
  .read { margin: 0; padding-left: 18px; font-size: 12.5px; color: var(--text2); overflow: auto; }
</style>
