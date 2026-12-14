<script>
  // Generic interpreter for a plugin tool-page spec — the ONLY place a plugin's declarative UI is rendered
  // (plugins ship data, not UI code). Widgets come from a fixed vocabulary; a widget action may only call a
  // plugin endpoint that was actually registered (whitelist via pluginEndpoints).
  import { get } from "svelte/store";
  import { t } from "./lib/i18n.js";
  import { view } from "./stores.js";
  import { getJson, postJson } from "./lib/api.js";
  import { toast, notifyError } from "./lib/notify.js";
  import { icon } from "./lib/icons.js";
  import { pluginEndpoints, isAllowedEndpoint } from "./lib/contrib.js";
  import { isUkLang } from "./lib/engine.js";

  export let spec;

  let fields = {};   // input/select values keyed by widget id
  let dyn = {};      // data loaded by actions (widget id → response)

  function bindings(body) {
    const out = {};
    for (const k in (body || {})) { const v = body[k]; out[k] = (typeof v === "string" && /^\{.+\}$/.test(v)) ? fields[v.slice(1, -1)] : v; }
    return out;
  }
  async function runAction(a) {
    if (!a || !a.endpoint) return;
    const method = String(a.method || "GET").toUpperCase();
    if (!isAllowedEndpoint(get(pluginEndpoints), method, a.endpoint)) { notifyError($t("plugins.blockedEndpoint")); return; }
    try {
      const r = method === "GET" ? await getJson(a.endpoint) : await postJson(a.endpoint, bindings(a.body));
      if (a.into) dyn = { ...dyn, [a.into]: r };
      if (a.then === "toast") toast(r?.message || $t("tool.done"), "success");   // a tool that says nothing: "Done", not a hard-coded "OK"
      else if (a.then === "navigate" && r?.view) view.set(r.view);
    } catch (e) { notifyError(e.message); }
  }
</script>

<div class="view toolpage">
  <div class="pp-bar">
    <button class="icon-btn" data-tip={$t("ed.back")} on:click={() => view.set("browse")}>{@html icon("back")}</button>
    <h2>{spec.title || spec.id}</h2>
  </div>
  <div class="tp-body">
    {#each spec.widgets || [] as w}
      {#if w.type === "heading"}<h3 class="tp-h">{w.text}</h3>
      {:else if w.type === "text"}<p class="tp-text">{w.text}</p>
      {:else if w.type === "section"}<div class="tp-section">{w.text}</div>
      {:else if w.type === "stat"}<div class="chip"><span class="chip-l">{w.label}</span><span class="chip-v">{w.value}</span></div>
      {:else if w.type === "pillRow"}<div class="pills-wrap">{#each w.items || [] as p}<span class="pill {isUkLang(p) ? 'green' : ''}">{p}</span>{/each}</div>
      {:else if w.type === "list"}<ul class="tp-list">{#each w.items || [] as it}<li>{it}</li>{/each}</ul>
      {:else if w.type === "input"}<label class="lbl">{w.label} <input bind:value={fields[w.id]} placeholder={w.placeholder || ""} /></label>
      {:else if w.type === "select"}<label class="lbl">{w.label} <select bind:value={fields[w.id]}>{#each w.options || [] as o}<option value={o.value ?? o}>{o.label ?? o}</option>{/each}</select></label>
      {:else if w.type === "button"}<button class="primary-btn" on:click={() => runAction(w.action)}>{w.label}</button>
      {:else if w.type === "table"}
        <table class="tr-table"><thead><tr>{#each w.columns || [] as c}<th>{c}</th>{/each}</tr></thead>
          <tbody>{#each (dyn[w.id]?.rows || w.rows || []) as row}<tr>{#each w.columns || [] as c}<td>{row[c]}</td>{/each}</tr>{/each}</tbody></table>
      {/if}
    {/each}
  </div>
</div>
