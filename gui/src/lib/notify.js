// In-app notifications: transient toasts (info/success/warning) + a styled modal (errors + confirmations),
// replacing native alert()/confirm() so messages look consistent and work the same in the Tauri window.
//
// ONE modal shows at a time; another that comes while one is open WAITS in a queue and shows when it closes (inventory
// 6a #4, 2026-12-04): a background job's error used to replace an open confirm — whose promise then never settled, so
// the action waiting on it neither went on nor stopped — and an open error replaced by a confirm was never seen. The
// same error text already open or waiting is not queued twice.
import { writable } from "svelte/store";
import { isNeedPython, askPython } from "./python.js";

export const toasts = writable([]);   // [{ id, msg, type }]
export const modal = writable(null);  // null | { kind:'error'|'confirm'|'choose', title?, msg, resolve? } — the one shown

let nid = 1;
let current = null;                   // what `modal` holds
const queue = [];                     // the modals waiting their turn, oldest first

export function toast(msg, type = "info", ms = 4000) {
  const id = nid++;
  toasts.update((a) => [...a, { id, msg: String(msg), type }]);
  setTimeout(() => toasts.update((a) => a.filter((t) => t.id !== id)), ms);
}

function show(m) {
  if (current) queue.push(m);
  else { current = m; modal.set(m); }
}

export function notifyError(msg, title) {
  if (isNeedPython(msg)) return void askPython();          // a Unity tool without Python: the one-click install (F1)
  const same = (m) => m && m.kind === "error" && m.msg === String(msg) && m.title === title;
  if (same(current) || queue.some(same)) return;
  show({ kind: "error", title, msg: String(msg) });
}

// Returns a Promise<boolean> — resolve(true) on confirm, resolve(false) on cancel/dismiss.
export function confirmDialog(msg, title) {
  return new Promise((resolve) => show({ kind: "confirm", title, msg: String(msg), resolve }));
}

// Options picker. options: [{value,label}]. Resolves the chosen value, or null on cancel/dismiss.
export function chooseDialog({ title, msg, options, value, okLabel } = {}) {
  return new Promise((resolve) => show({ kind: "choose", title, msg: String(msg || ""), options: options || [], value: value ?? (options && options[0] && options[0].value), okLabel, resolve }));
}

/** What Enter answers in the modal shown (Notifications.svelte) → `{ value }`, or null = nothing: a button of the dialog
 *  has the focus and answers by its own click. Enter on a focused "Cancel" answered "OK" first, so Reset or Restore went
 *  ahead, and on "Report…" the modal was gone before its click (DEF-174). Elsewhere: a choose's picked value, else true. */
export function enterAnswer(m, { onDialogButton = false, chooseVal } = {}) {
  if (!m || onDialogButton) return null;
  return { value: m.kind === "choose" ? chooseVal : true };
}

/** Close the modal shown with `result` (its promise's answer); the next one waiting shows. `which` = the modal the answer
 *  is for: another one shown by then is left alone — a second Enter (a held key's repeat) answered the dialog queued
 *  behind, unseen (inventory 40). */
export function closeModal(result, which) {
  if (which !== undefined && which !== current) return;
  const m = current;
  current = queue.shift() || null;
  modal.set(current);
  if (m && m.resolve) m.resolve(result);
}
