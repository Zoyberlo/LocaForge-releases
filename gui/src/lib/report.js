// "Report a problem" (roadmap F2): ReportDialog.svelte (mounted once in App) opens from Settings → About and from an
// error message ("Report…", the error prefilled). The server (/api/report, src/server/report.mjs) adds its own facts and
// the logs; the page adds what only it knows.
import { writable, get } from "svelte/store";
import { lang } from "./i18n.js";
import { theme } from "./theme.js";
import { uiScale, zoom } from "./scale.js";
import { getPref } from "./prefs.js";
import { view } from "../stores.js";

export const reportAsk = writable(null);          // null | { text } — the open dialog

export function openReport(text = "") { reportAsk.set({ text: String(text || "") }); }
export function closeReport() { reportAsk.set(null); }

/** The page's facts for a report: the interface, the window, the engine pref, where the user was. */
export function clientDiag() {
  return [
    `UI: ${get(lang)} · theme ${get(theme)} · scale ${get(uiScale)} (${Math.round(get(zoom) * 100)}%, ${window.innerWidth}×${window.innerHeight} px)`,
    `engine ${getPref("lf.trEngine", "") || "google"} · AI helper ${getPref("lf.aiEngine", "") || "auto"} · view ${get(view)}`,
    `browser: ${navigator.userAgent}`,
  ].join("\n");
}
