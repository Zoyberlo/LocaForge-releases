// Fonts are bundled (OFL, @fontsource → woff2 in gui/dist): the app works offline and never calls Google Fonts.
// Onest = UI, Unbounded = display (logo, headings), JetBrains Mono = codes/keys/counters. Cyrillic subsets included.
import { labelTip, labelTips } from "./lib/tiplabel.js";
import "@fontsource/onest/400.css";
import "@fontsource/onest/500.css";
import "@fontsource/onest/600.css";
import "@fontsource/onest/700.css";
import "@fontsource/unbounded/600.css";
import "@fontsource/unbounded/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "../styles.css";
import App from "./App.svelte";
import { theme } from "./lib/theme.js";        // applies the last-known theme (data-theme) before first paint
import { uiScale } from "./lib/scale.js";      // the same for the interface scale (zoom on <html>)
import { lang, t } from "./lib/i18n.js";
import { get } from "svelte/store";
import { setJobLostText, setTooLargeText } from "./lib/api.js";
import { initPrefs, getPref } from "./lib/prefs.js";
import { reloadContributions } from "./lib/contrib.js";

setJobLostText(() => get(t)("job.lost"));      // pollJob's lost-job error in the interface language (api.js can't import i18n.js)
setTooLargeText((mb) => get(t)("req.tooLarge", { mb }));   // a 413 from any route (DEF-202)
reloadContributions();                       // fold plugin i18n/themes/contributions into the reactive stores

// Heartbeat so the hidden server is reaped when the window closes. Beat immediately + on focus/
// visibility (Chromium throttles background timers; this refreshes liveness the moment we return).
const tauri = window.__TAURI__?.core;
if (!tauri) {
  const beat = () => fetch("/api/heartbeat").catch(() => {});
  beat();
  setInterval(beat, 3000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) beat(); });
  window.addEventListener("focus", beat);
}

// Accessibility: a control's `data-tip` (the custom tooltip) for screen readers — an icon's name, a worded control's
// description, followed when the tip changes (lib/tiplabel.js, DEF-259). Only what changed is looked at.
labelTips(document.body);
new MutationObserver((records) => {
  for (const r of records) {
    if (r.type === "attributes") labelTip(r.target);
    else for (const n of r.addedNodes) if (n.nodeType === 1) labelTips(n);
  }
}).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-tip"] });

// Load the user's preferences from the server first (they are port-independent, unlike localStorage), so
// the app mounts with the right language/theme/favorites. Without a server it falls back to localStorage.
initPrefs().finally(() => {
  lang.set(getPref("lang", "en"));
  theme.set(getPref("lf.theme", "dark"));
  uiScale.set(getPref("lf.uiScale", "auto"));
  new App({ target: document.getElementById("app") });
}).catch((e) => console.error("LocaForge failed to start:", e));
