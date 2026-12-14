// Minimal engine glyphs (not official logos). Used via {@html engineSvg(name)}.
const ENGINE_SVG = {
  Unity: `<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 2 4 6.5v9L12 22l8-6.5v-9L12 2Zm0 2.3 5.4 3.1L12 10.5 6.6 7.4 12 4.3ZM6 9.1l5 2.9v6.1l-5-2.7V9.1Zm12 0v6.3l-5 2.7v-6.1l5-2.9Z"/></svg>`,
  Unreal: `<svg viewBox="0 0 24 24" width="15" height="15"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="currentColor" d="M9 8v5a3 3 0 0 0 6 0V8h-1.8v5a1.2 1.2 0 0 1-2.4 0V8H9Z"/></svg>`,
  Godot: `<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M4 7c0-1 .9-2 2-2h12c1.1 0 2 1 2 2v6l-3 2v1.5a2 2 0 0 1-2 2h-1.2L12 18l-1.8 2.5H9a2 2 0 0 1-2-2V15l-3-2V7Z"/><circle cx="9" cy="10" r="1.4" fill="#16181d"/><circle cx="15" cy="10" r="1.4" fill="#16181d"/></svg>`,
  Unknown: `<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M7 8h10a4 4 0 0 1 4 4v3a2 2 0 0 1-3.6 1.2L15.5 14h-7l-1.9 2.2A2 2 0 0 1 3 15v-3a4 4 0 0 1 4-4Z"/></svg>`,
};
/** The engines LocaForge can translate: the built-ins, and a game a plugin describes ("plugin:<id>", roadmap D1). */
const BUILT_IN = new Set(["Unity", "Unreal", "Godot"]);
export const isSupportedEngine = (name) => BUILT_IN.has(name) || /^plugin:/.test(String(name || ""));
/** A game list row's engine as shown: a described game's real engine (`engineLabel`, "GameMaker"), else the name. */
export const engineShown = (g) => g?.engineLabel || g?.engine || "";

export function engineSvg(engine) {
  const e = String(engine || "Unknown");
  return `<span class="engine-icon ${e.toLowerCase()}" title="${e}">${ENGINE_SVG[e] || ENGINE_SVG.Unknown}</span>`;
}
export const isUkLang = (s) => {
  s = String(s).trim().toLowerCase();
  return s === "uk" || s === "uk-ua" || s.startsWith("ukrain") || s.includes("українськ") || s.includes("украї");
};
