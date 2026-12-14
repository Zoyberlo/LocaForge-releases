// A tooltip (`data-tip`) for screen readers (2026-12-12, DEF-259). An icon-only control ("⋯", "↻", an SVG) gets it as its
// NAME (`aria-label`); a control with words of its own keeps them as its name and gets the tip as its DESCRIPTION
// (`aria-description`) — a label there hid the words on the button ("Ask for variants" read as the tip). The tip is
// followed when it changes: what this sets is marked (`data-tip-aria` = the attribute it wrote), so a label the markup
// gives itself is never touched, and a tip that changes (no AI yet → one found) or goes away is followed. Pure: Node's
// tests drive it with stand-in elements.
export const TIP_MARK = "data-tip-aria";
const WORDY = /[\p{L}\p{N}]/u;

/** One element: its tip as its name or its description, kept in step with `data-tip`. */
export function labelTip(el) {
  const mine = el.getAttribute(TIP_MARK);
  const tip = el.getAttribute("data-tip") || "";
  const want = WORDY.test(el.textContent || "") ? "aria-description" : "aria-label";
  if (!mine && (el.hasAttribute("aria-label") || el.hasAttribute(want))) return;   // the markup's own
  if (mine && (mine !== want || !tip)) el.removeAttribute(mine);
  if (!tip) { if (mine) el.removeAttribute(TIP_MARK); return; }
  if (el.getAttribute(want) !== tip) el.setAttribute(want, tip);
  if (mine !== want) el.setAttribute(TIP_MARK, want);
}

/** An element and everything under it. */
export function labelTips(root) {
  if (!root) return;
  if (root.matches?.("[data-tip]")) labelTip(root);
  for (const el of root.querySelectorAll?.(`[data-tip], [${TIP_MARK}]`) || []) labelTip(el);
}
