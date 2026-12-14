import { writable, get } from "svelte/store";
import { getPref, setPref } from "./prefs.js";

// Interface scale (Settings → General): "auto" grows the whole UI with the window — 100% up to 1920 px wide, 150% at
// 3840 (4K at 100% Windows scaling reads like Full HD) — or a fixed factor. Applied as CSS `zoom` on <html>, which in
// Chromium scales layout like browser zoom EXCEPT for two things (decisions.md → "Interface scale is CSS zoom"):
// viewport units ignore it (100vh would be 1.5 screens) — styles divide them by `--z` — and getBoundingClientRect()
// returns screen pixels while `left/top` are zoomed — divide coordinates by `zoomFactor()` (Tooltip.svelte).
export const SCALES = ["auto", 0.9, 1, 1.1, 1.25, 1.5];
const MIN_LAYOUT = 1200;     // a fixed factor never squeezes the layout below this many CSS px (the panes need it)

export const uiScale = writable(getPref("lf.uiScale", "auto"));
export const zoom = writable(1);   // the factor in effect now (auto follows the window)

/** 1 at 1920 px wide → 1.5 at 3840, in 5% steps (no re-layout on every pixel of a resize). */
export function autoZoom(width) {
  return Math.round(Math.min(1.5, Math.max(1, 1 + (width - 1920) / 3840)) * 20) / 20;
}

/** The factor to apply for a preference ("auto" or a number) at a window width. */
export function effectiveZoom(pref, width) {
  if (pref === "auto") return autoZoom(width);
  const want = Number(pref) || 1;
  return want <= 1 ? want : Math.min(want, Math.max(1, Math.round((width / MIN_LAYOUT) * 100) / 100));
}

let current = 1;
/** The applied factor — divide getBoundingClientRect() coordinates by it before using them as CSS px. */
export function zoomFactor() { return current; }

function apply() {
  if (typeof document === "undefined") return;
  const z = effectiveZoom(get(uiScale), window.innerWidth);
  if (z === current && document.documentElement.style.getPropertyValue("--z")) return;
  current = z;
  document.documentElement.style.zoom = z === 1 ? "" : String(z);
  document.documentElement.style.setProperty("--z", String(z));
  zoom.set(z);
}

uiScale.subscribe((v) => { setPref("lf.uiScale", v); apply(); });
if (typeof window !== "undefined") window.addEventListener("resize", apply);
