// Files dropped on the window. The desktop app takes every file drop itself on Windows (Tauri's drop handler: HTML5 drop
// events never reach the page) and hands the page the files' FULL PATHS as a `lf-drop` event — `detail: {kind, paths}`,
// kind enter / drop / leave (gui/src-tauri/src/main.rs → forward_drop). A browser gives File objects without a path (an
// HTML5 drop, App.svelte → dropFiles). Either way the handlers get `{ paths, files }`, the newest first and a fallback
// last; the first that returns true took the drop.
import { writable } from "svelte/store";

/** Files are being dragged over the window (the desktop app's enter … leave / drop; a browser's dragenter … dragleave). */
export const dragging = writable(false);

const handlers = [];
/** `fn({ paths, files })` → true when it took the drop (it reports its own errors). `fallback` = asked after every other
 *  handler (App's .lfplugin install). Returns the function that unregisters it. */
export function onFileDrop(fn, { fallback = false } = {}) {
  const h = { fn, fallback };
  // the newest first (a dialog mounted later sees the drop before the page under it); fallbacks stay at the end
  if (fallback) handlers.push(h); else handlers.unshift(h);
  return () => { const k = handlers.indexOf(h); if (k >= 0) handlers.splice(k, 1); };
}
/** Hand a drop to the handlers → whether one took it. */
export async function dropFiles(d) {
  for (const h of [...handlers]) {
    try { if (await h.fn({ paths: d.paths || [], files: d.files || [] })) return true; }
    catch (e) { console.error("a drop handler failed", e); }
  }
  return false;
}
/** A path's last part (either separator). */
export const pathName = (p) => String(p || "").split(/[\\/]/).pop();

if (typeof window !== "undefined") {
  window.addEventListener("lf-drop", (e) => {
    const { kind, paths } = e.detail || {};
    if (kind === "enter") dragging.set(true);
    else if (kind === "leave") dragging.set(false);
    else if (kind === "drop") { dragging.set(false); dropFiles({ paths: Array.isArray(paths) ? paths : [] }); }
  });
  // a browser: dragenter / dragleave fire for every element crossed — counted, so the highlight doesn't flicker
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (e) => { if (hasFiles(e) && ++depth === 1) dragging.set(true); });
  window.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; dragging.set(false); } });
  window.addEventListener("drop", () => { depth = 0; dragging.set(false); }, true);
}
