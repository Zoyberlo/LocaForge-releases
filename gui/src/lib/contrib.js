import { writable } from "svelte/store";
import { setPluginMessages } from "./i18n.js";
import { registerThemes } from "./theme.js";

// Declarative UI contributions from plugins (fetched from /api/contributions at boot). The host RENDERS
// these — plugins ship data, not UI code. `pages` maps a page id → its tool-page spec; App.svelte renders it
// through ToolPage.svelte when `view` is set to that id. `pluginEndpoints` is the whitelist a tool-page
// action may call (only endpoints a plugin actually registered).
export const pages = writable({});            // id -> { toolPage }
export const toolbar = writable([]);          // [{ id, icon?, label, action }]
export const sidebarSections = writable([]);  // [{ id, title, items:[...] }]
export const settingsEntries = writable([]);  // [{ id, label, ... }]
export const pluginEndpoints = writable([]);  // [{ method, path }]

/** Populate the stores from a /api/contributions bundle (fail-soft: undefined → empties). */
export function applyContributions(bundle) {
  const c = bundle?.contributions || {};
  const byId = {};
  for (const tp of (c.toolPages || [])) if (tp.id) byId[tp.id] = { toolPage: tp };
  pages.set(byId);
  toolbar.set(c.toolbar || []);
  sidebarSections.set(c.sidebar || []);
  settingsEntries.set(c.settings || []);
  pluginEndpoints.set(bundle?.endpoints || []);
}

/** Is this endpoint one a plugin registered? (ToolPage actions may only call whitelisted plugin endpoints.) */
export function isAllowedEndpoint(list, method, path) {
  return (list || []).some((e) => (e.method === "*" || e.method === String(method || "GET").toUpperCase()) && e.path === path);
}

/** Fetch /api/contributions and fold it into the reactive stores (i18n packs, themes, UI contributions).
 *  Non-blocking + fail-soft. Called at boot and after a plugin is enabled/disabled. */
export async function reloadContributions() {
  try {
    const r = await fetch("/api/contributions");
    if (!r.ok) return;
    const b = await r.json();
    setPluginMessages(b.messages || []);          // the built-ins + the enabled plugins' packs, rebuilt (a disabled one's leave)
    registerThemes(b.themes || []);
    applyContributions(b);
  } catch { /* built-ins only */ }
}
