// User preferences (UI language, theme, favorite games, filters, editor choices), stored SERVER-side via
// /api/prefs. localStorage is per ORIGIN and the origin includes the server port, which can change (Windows
// may reserve 8731) — a preference kept only in localStorage would silently reset. localStorage is still
// written as a mirror, so the app behaves as before when no server answers (demo / browser preview).
const OURS = /^(lang|lf\..+)$/;

let cache = {};
let ready = false;
let chain = Promise.resolve();          // serializes POSTs so two quick changes can't land out of order

function mirror(key, value) {
  try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* storage off */ }
}

function localSnapshot() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (OURS.test(k)) out[k] = localStorage.getItem(k);
    }
  } catch { /* storage off */ }
  return out;
}

function save(set) {
  chain = chain.then(() => fetch("/api/prefs", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ set }),
  })).catch(() => { /* offline: the localStorage mirror still has it */ });
  return chain;
}

/** Load prefs from the server once, before the app mounts. Falls back to localStorage if there's no server —
 *  or if it doesn't answer quickly: the window must never stay blank waiting for preferences. */
export async function initPrefs(timeoutMs = 2500) {
  const local = localSnapshot();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch("/api/prefs", { signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    if (d.fresh) {                      // first run with server prefs and nothing to import: adopt this origin's
      cache = { ...local };
      if (Object.keys(local).length) await save(local);
    } else {
      cache = { ...(d.prefs || {}) };
    }
    for (const [k, v] of Object.entries(cache)) mirror(k, v);
  } catch {
    cache = local;
  } finally {
    clearTimeout(timer);
  }
  ready = true;
}

/** Synchronous read (after initPrefs; before it, falls back to this origin's localStorage). */
export function getPref(key, fallback = null) {
  let v = cache[key];
  if (v == null && !ready) { try { v = localStorage.getItem(key); } catch { /* storage off */ } }
  return v == null ? fallback : v;
}

/** Store a preference (string, or null to remove). Unchanged values are not re-sent. */
export function setPref(key, value) {
  const v = value == null ? null : String(value);
  if ((cache[key] ?? null) === v) return;
  if (v == null) delete cache[key]; else cache[key] = v;
  mirror(key, v);
  if (ready) save({ [key]: v });       // before initPrefs: only module-init defaults — the server copy wins
}
