// What "Restore the original" says once the removal answered (inventory 6a #8, 2026-12-04) — the game page's and the
// editor's. It said "Runtime mod removed." for every engine but a described game, and read nothing of the answer:
// Unreal's `uninstalled: false` (no patch was there) and Godot's / a described game's `missing` (no backup / no install
// record — the game's files were left as they were) both read as a success.
//   r      — the answer of /api/uninstall-runtime · /api/uninstall-unreal (gameActions.js runUninstall)
//   kind   — "unreal" | "godot" | "described" | anything else = Unity's runtime mod
//   files  — gameActions.js changedText(r): what the game changed since the install and the removal left ("" = none)
// → { type: toast type, or "error" for the error dialog; key: the i18n key; vars }
export function removalMessage(r, kind, files = "") {
  if (r?.missing) return { type: "error", key: "ed.restoreMissing", vars: {} };
  if (r?.uninstalled === false) return { type: "info", key: "ed.restoredNothing", vars: {} };
  if (files) return { type: "warning", key: "ed.restoredChanged", vars: { files } };
  const key = kind === "unreal" ? "ed.restoredUE" : kind === "godot" ? "ed.restoredGodot" : kind === "described" ? "ed.restoredSlot" : "ed.restored";
  return { type: "success", key, vars: {} };
}
