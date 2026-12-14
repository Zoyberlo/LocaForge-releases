import { writable, get } from "svelte/store";
import { getPref, setPref } from "./prefs.js";

// Persisted UI theme: "dark" (default), "light" — built-ins declared in styles.css via [data-theme] —, "system"
// (follows the OS light/dark setting, live) or a plugin theme name. Plugin themes are CSS-variable override sheets
// (host.registerTheme), delivered by /api/contributions; they may ONLY set custom properties (--var) on :root —
// everything else is stripped.
// Persisted via prefs.js; before the server answers, getPref falls back to localStorage so the theme still
// applies before first paint, and main.js re-applies the server value before mount.
export const theme = writable(getPref("lf.theme", "dark"));

const BUILTIN = new Set(["dark", "light", "system"]);
const osLight = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null;
let pluginThemes = {};   // name -> raw css

// Keep only `--var: value;` declarations and wrap them in :root — a plugin theme can recolor, never inject
// arbitrary selectors/rules into the host.
// A value: plain characters, (…) one level deep — url(data:…;base64,…), calc(var(--x) + 2px) — or a quoted string; the
// last declaration needs no ";" (":root{--a:red;--b:blue}" lost --b — inventory 40). No { } < anywhere: nothing leaves :root.
const VALUE = /(--[\w-]+)\s*:\s*((?:[^;{}()"'<]|\((?:[^(){}<]|\([^(){}<]*\))*\)|"[^"{}<]*"|'[^'{}<]*')+)/g;
export function sanitizeThemeCss(css) {
  const vars = [...String(css).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(VALUE)].map((m) => [m[1], m[2].trim()]).filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v};`);
  return vars.length ? `:root{${vars.join("")}}` : "";
}

function apply(name) {
  if (typeof document === "undefined") return;
  const isBuiltin = BUILTIN.has(name);
  document.documentElement.dataset.theme = name === "system" ? (osLight?.matches ? "light" : "dark")
    : isBuiltin ? name : "dark";                                        // plugin themes layer over dark
  let el = document.getElementById("lf-plugin-theme");
  if (!isBuiltin && pluginThemes[name]) {
    if (!el) { el = document.createElement("style"); el.id = "lf-plugin-theme"; document.head.appendChild(el); }
    el.textContent = sanitizeThemeCss(pluginThemes[name]);
  } else if (el) { el.textContent = ""; }
}

theme.subscribe((name) => { setPref("lf.theme", name); apply(name); });
osLight?.addEventListener?.("change", () => { if (get(theme) === "system") apply("system"); });

export function setTheme(name) { theme.set(name); }

/** Register plugin themes (from /api/contributions) and re-apply the current selection. */
export function registerThemes(list) {
  for (const th of (list || [])) if (th.name && th.css) pluginThemes[th.name] = th.css;
  apply(get(theme));
}

/** All selectable theme names (built-in + plugin). */
export function themeNames() { return ["dark", "light", "system", ...Object.keys(pluginThemes)]; }
