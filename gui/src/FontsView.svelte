<script>
  // The Fonts view (2026-12-12, the author: «редактор шрифтів якийсь …, щоб і аішка могла ним користуватись»): the
  // game's own fonts drawing a sample text — in the font itself, loaded from the copy the scan kept on this PC
  // (`/api/fonts/file`, src/fonts/game.mjs) —, the characters of the sample it lacks marked (the page draws them with
  // another font, the game would show boxes or another font), and the characters of the TRANSLATION each lacks with
  // the number of lines that use them (`/api/fonts/letters`). Where LocaForge replaces fonts (Unreal) the row's
  // checkbox is the Install tab's own choice (`pick` / `toggle`). The agent's side of the same data: `locaforge fonts`.
  import { onDestroy } from "svelte";
  import { t } from "./lib/i18n.js";
  import { getJson } from "./lib/api.js";

  export let appid;
  export let engine = "";
  export let scan = null;            // the fonts scan ({rows, replace, defaults}) the Install tab holds
  export let pick = new Set();       // the fonts an install replaces (Unreal)
  export let toggle = null;          // (path, on) → the Install tab changes its choice

  // a Ukrainian pangram: every letter of the alphabet, ґ ї є і and the apostrophe
  const PANGRAM = "Чуєш їх, доцю, га? Кумедна ж ти, прощайся без ґольфів! «Ґанок» — 1 234,5.";
  let sample = PANGRAM, size = 26, onlyText = true;
  let letters = null, sampleLacks = new Map(), loaded = {}, failed = {};
  const faces = [];

  $: rows = (scan?.rows || []).filter((r) => r.id && (!onlyText || r.verdict !== "none"));
  $: hidden = (scan?.rows || []).filter((r) => r.id && r.verdict === "none").length;
  $: replace = scan?.replace !== false;
  const q = encodeURIComponent;

  // the translation's characters each font lacks — once per scan
  let lettersFor = null;
  $: if (scan && appid && lettersFor !== scan) loadLetters();
  async function loadLetters() {
    lettersFor = scan;
    try { letters = await getJson(`/api/fonts/letters?appid=${q(appid)}&engine=${q(engine)}&locale=uk`); } catch { letters = null; }
  }
  $: lacksOf = new Map((letters?.fonts || []).map((f) => [f.path, f]));

  // the sample's characters each font lacks — asked again 400 ms after the sample changes
  let timer = null;
  $: if (scan && appid) askSample(sample);
  function askSample(text) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const r = await getJson(`/api/fonts/letters?appid=${q(appid)}&engine=${q(engine)}&locale=uk&text=${q(text.slice(0, 2000))}`);
        sampleLacks = new Map((r.fonts || []).map((f) => [f.path, new Set((f.lacks || []).map((x) => x.ch))]));
      } catch { sampleLacks = new Map(); }
    }, sampleLacks.size ? 400 : 0);
  }

  // each kept font loaded into the page once, under a name of its own
  $: for (const r of rows) load(r);
  async function load(r) {
    if (loaded[r.id] != null || failed[r.id]) return;
    loaded[r.id] = false;
    try {
      const face = new FontFace(fam(r.id), `url(/api/fonts/file?appid=${q(appid)}&id=${q(r.id)})`);
      await face.load();
      document.fonts.add(face); faces.push(face);
      loaded = { ...loaded, [r.id]: true };
    } catch { failed = { ...failed, [r.id]: true }; }
  }
  const fam = (id) => `lf-game-${id}`;
  onDestroy(() => { clearTimeout(timer); for (const f of faces) document.fonts.delete(f); });

  // the sample as pieces: the characters the font lacks apart, to be marked
  function pieces(text, lack) {
    const out = [];
    for (const ch of text) {
      const miss = !!lack?.has(ch), last = out[out.length - 1];
      if (last && last.miss === miss) last.s += ch; else out.push({ s: ch, miss });
    }
    return out;
  }
  const label = (r) => `${r.family || r.path}${r.style && !/^(regular|normal)$/i.test(r.style) ? ` ${r.style}` : ""}`;
</script>

<div class="fv">
  <div class="fv-tools">
    <input class="fv-sample" type="text" bind:value={sample} aria-label={$t("gp.fv.sample")} placeholder={$t("gp.fv.sample")} />
    <button class="gbtn btn-sm" on:click={() => (sample = PANGRAM)} disabled={sample === PANGRAM}>{$t("gp.fv.pangram")}</button>
    <label class="fv-size">{$t("gp.fv.size")} <input type="range" min="12" max="64" bind:value={size} /> <span class="dim">{size}</span></label>
    {#if hidden}<label class="fv-size"><input type="checkbox" bind:checked={onlyText} /> {$t("gp.fv.onlyText", { n: hidden })}</label>{/if}
  </div>
  {#if !rows.length}
    <p class="note">{$t("gp.fv.none")}</p>
  {/if}
  {#each rows as r (r.id)}
    {@const lack = sampleLacks.get(r.path)}
    {@const tr = lacksOf.get(r.path)}
    <div class="fv-row" class:bad={r.verdict !== "ok"}>
      <div class="fv-head">
        {#if replace && toggle}
          <label class="slot"><input type="checkbox" checked={pick.has(r.path)} on:change={(e) => toggle(r.path, e.currentTarget.checked)} />
            <b>{label(r)}</b></label>
        {:else}<b>{label(r)}</b>{/if}
        <span class="dim">{r.path}{r.weight ? ` · ${r.weight}` : ""}</span>
        {#if replace && pick.has(r.path)}<span class="tag">{$t("gp.fv.replaced")}</span>{/if}
      </div>
      {#if failed[r.id]}
        <p class="note">{$t("gp.fv.cantDraw")}</p>
      {:else}
        <p class="fv-text" style="font-family: '{fam(r.id)}', var(--font-mono); font-size: {size}px">
          {#each pieces(sample, lack) as p}{#if p.miss}<mark title={$t("gp.fv.missTip")}>{p.s}</mark>{:else}{p.s}{/if}{/each}
        </p>
      {/if}
      <p class="fv-lacks">
        {#if !tr || tr.lacks == null}<span class="dim">{$t("gp.fv.notChecked")}</span>
        {:else if !letters?.lines}<span class="dim">{$t("gp.fv.noTranslation")}</span>
        {:else if !tr.lacks.length}<span class="ok">{$t("gp.fv.allChars", { n: letters.chars })}</span>
        {:else}
          <span>{$t("gp.fv.lacks", { lines: tr.lines })}</span>
          {#each tr.lacks.slice(0, 24) as x}<span class="lchip" title={$t("gp.fv.chipTip", { n: x.lines })}>{x.ch} <small>{x.lines}</small></span>{/each}
          {#if tr.lacks.length > 24}<span class="dim">+{tr.lacks.length - 24}</span>{/if}
        {/if}
      </p>
    </div>
  {/each}
</div>

<style>
  .fv { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
  .fv-tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .fv-sample { flex: 1 1 320px; min-width: 0; }
  .fv-size { display: inline-flex; gap: 6px; align-items: center; font-size: 12px; }
  .fv-row { border: 1px solid var(--border); border-radius: var(--r-md, 8px); padding: 8px 10px; }
  .fv-row.bad { border-color: var(--warn-line); }
  .fv-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; }
  .fv-text { margin: 6px 0; line-height: 1.35; overflow-wrap: anywhere; }
  .fv-text mark { background: var(--danger-bg); color: inherit; border-bottom: 2px solid var(--danger); }
  .fv-lacks { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0; font-size: 12px; }
  .lchip { display: inline-flex; gap: 4px; align-items: baseline; border: 1px solid var(--border); border-radius: 6px; padding: 0 6px; font-size: 14px; }
  .lchip small { opacity: .7; font-size: 11px; }
  .tag { font-size: 11px; border-radius: 6px; padding: 0 6px; background: var(--brand-bg); border: 1px solid var(--brand-line); }
  .ok { color: var(--ok); }
  .dim { color: var(--text3); font-size: 12px; }
</style>
