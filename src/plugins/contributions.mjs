// Assemble the serializable bundle the frontend fetches once at startup (GET /api/contributions): theme
// CSS-variable sheets, i18n message packs, the declarative UI contributions (toolbar/sidebar/settings/tool
// pages), and the list of plugin endpoints (so the ToolPage interpreter can whitelist which /api calls an
// action may make). `version` lets the frontend know to refetch after a plugin is enabled/disabled.
import { registry } from "./registry.mjs";

const kind = (k) => registry.contributions.filter((c) => c.kind === k).map((c) => ({ ...c.spec, pluginId: c.pluginId }));

export function buildBundle() {
  return {
    version: registry.version,
    themes: [...registry.themes.entries()].map(([name, t]) => ({ name, css: t.css, pluginId: t.pluginId })),
    messages: registry.messages.map((m) => ({ lang: m.lang, obj: m.obj, pluginId: m.pluginId })),
    contributions: { toolbar: kind("toolbar"), sidebar: kind("sidebar"), settings: kind("settings"), toolPages: kind("toolPage") },
    endpoints: registry.endpoints.map((e) => ({ method: e.method, path: e.path, pluginId: e.pluginId })),
  };
}
