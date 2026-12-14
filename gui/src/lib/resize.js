// A drag handle that resizes a side pane, like Steam's library list (the author, 2026-12-04): the editor's side panel
// and the library's game list. `use:resizer={{ pane, edge, min, max, get, set, save, reset }}` on the handle element.
//   pane()  → the element being resized (its width is read when a drag starts)
//   edge    → "left" (the handle is on the pane's left edge: dragging left widens it) or "right"
//   min/max → CSS px; max may be a function (e.g. half the window)
//   set(w)  → live width while dragging / on a key; save(w) → once, when the drag ends (a pref); reset() → double-click
// The handle is a focusable `role="separator"`: ←/→ change the width by 16 px (Shift: 64), Home / End = min / max.
// Widths are CSS px. The interface scale is CSS `zoom` on <html>, and pointer / rect coordinates are screen px there
// (lib/scale.js), so a drag's screen distance is divided by the pane's own screen-to-CSS ratio.

// an option is a number or a function giving one; `d` when it gives none (no `max` → NaN before — inventory 40)
const num = (v, d) => (typeof v === "function" ? v() : v) ?? d;

export function clampWidth(w, min, max) {
  return Math.round(Math.max(min, Math.min(max, w)));
}

export function resizer(node, opts) {
  let o = opts;
  const bounds = () => {
    const min = num(o.min, 0), max = Math.max(min, num(o.max, Infinity));
    return { min, max };
  };
  const widthNow = () => { const p = o.pane?.(); return p ? p.offsetWidth : 0; };
  const sync = () => {
    const { min, max } = bounds();
    node.setAttribute("aria-valuemin", String(Math.round(min)));
    node.setAttribute("aria-valuemax", String(Math.round(max === Infinity ? min : max)));
    node.setAttribute("aria-valuenow", String(widthNow()));
  };

  function down(e) {
    if (e.button !== 0) return;
    const pane = o.pane?.();
    if (!pane) return;
    e.preventDefault();
    const w0 = pane.offsetWidth;
    const scale = pane.getBoundingClientRect().width / (w0 || 1) || 1;   // screen px per CSS px (the zoom)
    const x0 = e.clientX;
    let last = w0;
    try { node.setPointerCapture?.(e.pointerId); } catch { /* not an active pointer (a synthetic event): moves still reach the handle */ }
    document.documentElement.classList.add("lf-resizing");
    const move = (ev) => {
      const dx = (ev.clientX - x0) / scale;
      const { min, max } = bounds();
      last = clampWidth(o.edge === "left" ? w0 - dx : w0 + dx, min, max);
      o.set(last);
    };
    const up = () => {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      document.documentElement.classList.remove("lf-resizing");
      if (last !== w0) o.save?.(last);
      sync();
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
  }
  function key(e) {
    const { min, max } = bounds();
    const step = e.shiftKey ? 64 : 16, w = widthNow();
    // on the left edge, ← widens the pane (the edge moves left); on the right edge, → does
    const grow = o.edge === "left" ? "ArrowLeft" : "ArrowRight", shrink = o.edge === "left" ? "ArrowRight" : "ArrowLeft";
    let next = null;
    if (e.key === grow) next = w + step;
    else if (e.key === shrink) next = w - step;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max === Infinity ? w : max;
    if (next == null) return;
    e.preventDefault();
    next = clampWidth(next, min, max);
    o.set(next); o.save?.(next);
    requestAnimationFrame(sync);
  }
  function dbl() { o.reset?.(); requestAnimationFrame(sync); }

  node.addEventListener("pointerdown", down);
  node.addEventListener("keydown", key);
  node.addEventListener("dblclick", dbl);
  node.addEventListener("focus", sync);
  sync();
  requestAnimationFrame(sync);   // the pane's real width and max: the layout isn't done while the action mounts
  return {
    update(next) { o = next; },
    destroy() {
      node.removeEventListener("pointerdown", down);
      node.removeEventListener("keydown", key);
      node.removeEventListener("dblclick", dbl);
      node.removeEventListener("focus", sync);
      document.documentElement.classList.remove("lf-resizing");
    },
  };
}
