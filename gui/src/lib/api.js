import { demo as demoStore } from "../stores.js";

export const tauri = window.__TAURI__?.core;

async function httpRpc(method, params) {
  let url;
  if (method === "listSteamGames") url = `/api/games`;
  else if (method === "analyze") url = `/api/analyze?path=${encodeURIComponent(params.path)}&target=${params.target || "uk"}&appid=${encodeURIComponent(params.appid || "")}${params.fresh ? "&fresh=1" : ""}`;
  else throw new Error("unknown method " + method);
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "request failed");
  return data;
}

// Transport: Tauri invoke → local HTTP server (serve.mjs) → demo mock (browser preview).
export async function rpc(method, params = {}) {
  if (tauri) {
    if (method === "listSteamGames") return tauri.invoke("list_games", { onlyUnity: !!params.onlyUnity });
    if (method === "analyze") return tauri.invoke("analyze_path", { path: params.path, target: params.target || "uk" });
    throw new Error("unknown method " + method);
  }
  try {
    return await httpRpc(method, params);
  } catch (e) {
    if (e instanceof TypeError) { demoStore.set(true); return demo(method, params); }  // no server → preview
    throw e;
  }
}

export async function getJson(url) {
  const r = await fetch(url); const d = await r.json();
  if (!r.ok) throw new Error(d.error || "request failed");
  return d;
}
export async function postJson(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {                                   // `code`: a refusal the page words itself, in the interface language
    // a body over the route's limit (413, DEF-202): the server's English words → the interface's
    const e = new Error(d.code === "too-large" ? tooLargeText(d.limitMb) : d.error || "HTTP " + r.status);
    e.status = r.status; if (d.code) e.code = d.code;
    // the refusal's other fields too (`game` of the team's "other-game" — inventory 6a #9); never over Error's own
    for (const [k, v] of Object.entries(d)) if (!(k in e) && k !== "error") e[k] = v;
    e.data = d;
    throw e;
  }
  return d;
}
export function postQuiet(url, body) { postJson(url, body).catch(() => {}); }

// Poll a job-status endpoint until it reports `finished`. Options:
//   signal    — an AbortSignal (abort onDestroy) so navigating away stops the loop instead of leaking
//               (it kept polling + mutating an unmounted component forever).
//   intervalMs, maxMs — poll cadence + hard cap so a job that never finishes can't loop indefinitely.
// Rejects with AbortError on abort, "job polling timed out" past maxMs, or a fetch/parse error.
// A job the server stops knowing while it is followed (it answered a `total`, now none and not finished — every progress
// route is `jobStatus`, which has a `total` for a job it knows): the server restarted — a crash, a relaunch's /api/quit,
// an update — and its jobs are gone. Polling on spun to `maxMs`, an hour (inventory 6b, code-only #1); it rejects with
// `job.lost` worded (main.js hands in the words: Node's tests import this module, and i18n.js imports the JSON
// dictionaries, which Node refuses without an import attribute), `code: "job-lost"`.
let lostText = () => "The job was lost: LocaForge's server restarted.";
export function setJobLostText(f) { lostText = f; }
let tooLargeText = (mb) => `The request is over ${mb} MB, LocaForge's limit for it.`;   // main.js hands in req.tooLarge
export function setTooLargeText(f) { tooLargeText = f; }
/** The error a lost job ends with. A page that tells a lost job itself (the game page's `tick`) aborts its poll with it
 *  as the reason, and the poll rejects with it, not with an AbortError its catch keeps quiet about (DEF-125). */
export const jobLostError = () => Object.assign(new Error(lostText()), { code: "job-lost" });
export function pollJob(url, onTick, { signal, intervalMs = 500, maxMs = 60 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    let done = false, seen = false;
    const cleanup = () => { done = true; signal?.removeEventListener("abort", onAbort); };
    const onAbort = () => { cleanup(); reject(signal?.reason?.code === "job-lost" ? signal.reason : new DOMException("aborted", "AbortError")); };
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener("abort", onAbort, { once: true }); }
    const tick = async () => {
      if (done) return;
      try {
        const r = await fetch(url, signal ? { signal } : undefined), s = await r.json().catch(() => ({}));
        if (done) return;
        // a refusal is said, not polled for an hour (inventory 40: a 404 / 500 ended as "job polling timed out")
        if (r.ok === false) { cleanup(); return reject(Object.assign(new Error(s?.error || `HTTP ${r.status}`), { status: r.status, ...(s?.code ? { code: s.code } : {}) })); }
        onTick?.(s);
        if (done) return;                       // onTick aborted it (the game page's own lost-job check)
        if (s.finished) { cleanup(); return resolve(s); }
        if (s.total != null) seen = true;
        else if (seen) { cleanup(); return reject(jobLostError()); }   // never seen: waited for (decisions → "A followed job…")
        if (Date.now() - start > maxMs) { cleanup(); return reject(new Error("job polling timed out")); }
      } catch (e) {
        if (done) return;                       // aborted fetch throws — already handled by onAbort
        cleanup(); return reject(e);
      }
      setTimeout(tick, intervalMs);
    };
    setTimeout(tick, intervalMs);
  });
}

export function demo(method) {
  if (method === "listSteamGames") return [
    { appid: "1911610", name: "Windblown", path: "A:/…/Windblown", engine: "Unity", loc: "yes" },
    { appid: "0", name: "(demo) another game", path: "…", engine: "Unity", loc: "maybe" },
  ];
  return {
    root: "A:/games/steam/steamapps/common/Windblown",
    engine: { name: "Unity", confidence: "high", evidence: [] },
    unity: { version: "6000.3.5f2", scriptingBackend: "IL2CPP" },
    localization: {
      system: "Unity Localization (official package)", storage: "Addressables (bundles)",
      locales: ["de", "en", "es", "es-419", "fr", "ja", "ko", "pt-BR", "ru", "zh-Hans", "zh-Hant"],
      ukrainianPresent: false, stringTables: ["BoscoStringTable"],
    },
    recommendation: {
      summary: "Unity 6000.3.5f2 (IL2CPP); Unity Localization. Loader: BepInEx 6.",
      modes: [
        { title: "Auto (existing tools)", tool: "XUnity.AutoTranslator", pros: ["no code", "fast"], cons: ["no menu entry"], fonts: "OverrideFont / fallback" },
        { title: "Separate locale (LocaForge plugin)", tool: "Generated BepInEx plugin", pros: ["real locale", "by key"], cons: [], fonts: ".ttf as TMP fallback" },
      ],
      caveats: ["Check the font for glyphs: і ї є ґ", "Bundle replacement is reverted by Steam verification."],
    },
  };
}
