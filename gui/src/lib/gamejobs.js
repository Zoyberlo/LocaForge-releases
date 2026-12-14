// A game's jobs (inventory 6a #3, 2026-12-04; shared since 2026-12-12 — docs/PLAN-GAME-PAGE-2026-12.md step 1): finding
// the text, installing, the pseudo-translation, the plugin check, a package, diagnose, the fonts scan, the capture
// install, the dump import, the AES key search. A job belongs to ITS game, not to the page that started it, so the game
// page and the work page (the editor's Текст tab) start, follow and show the same jobs.
// - The busy lines live per game in `busyAll` (a page opened again shows them).
// - What a job says at its end is said wherever the user is: the game's name goes in front when another game is shown
//   (`forGame`).
// - What a job changes on a page goes through `ended`. Only a page showing THAT game takes it, by a store subscription:
//   never a `$:` (DEF-247 — a `$:` ran inside the page's update and froze the window).
// - Only a lost job stops a poll: the server restarted, so a status has no `total`. The poll then rejects with
//   `jobLostError()` and the job's catch says so (DEF-125).
import { writable, get } from "svelte/store";
import { selected, jobSet, jobEnd } from "../stores.js";
import { jobLostError } from "./api.js";
import { t } from "./i18n.js";
import { isNeedPython } from "./python.js";

/** "<slot>:<appid>" → {key, pct, kind}: a running job's line, per GAME. Slots: main (the busy line), cap, dump, fonts, aes. */
export const busyAll = writable({});
/** "<kind>:<appid>": the jobs a poll of this window follows — a re-attach never polls one twice. */
export const following = new Set();
/** {kind, appid, s, n}: a job that ended — the page showing that game takes its result. */
export const ended = writable(null);
/** "check:<appid>" / "package:<appid>" → its last result: shown again when the game is. */
export const results = {};
let endN = 0;

export const busyId = (slot, appid) => `${slot}:${appid}`;
export function busy(slot, appid, key, pct = null, kind = "") { busyAll.update((m) => ({ ...m, [busyId(slot, appid)]: { key, pct, kind } })); }
export function unbusy(slot, appid) { busyAll.update((m) => { const n = { ...m }; delete n[busyId(slot, appid)]; return n; }); }
/** The game shown now, on the game page or the work page (both set `selected`) — right in a closed page too. */
export const shown = (appid) => String(get(selected)?.appid ?? "") === String(appid);
export const forGame = (appid, nm, msg) => (shown(appid) || isNeedPython(msg) ? msg : get(t)("gp.jobFor", { name: nm, msg }));
/** `tr` = $t, so a language switch re-renders. */
export const busyText = (b, tr) => (b ? tr(b.key) + (b.pct != null ? ` ${b.pct}%` : "") : "");

/** A job starts: its busy line, its pill (when it has a `label`), its poll's own AbortController. The controller is aborted
 *  only when the server lost the job (`tick` sees a status with no `total`), with `jobLostError()` as the reason.
 *  `end()` (safe twice) takes the line and the pill away. */
export function begin({ kind, appid, name: nm, key, label = "", slot = "main" }) {
  const id = `${kind}:${appid}`, ac = new AbortController();
  let over = false;
  following.add(id); busy(slot, appid, key, null, kind);
  if (label) jobSet(id, { label: get(t)(label, { name: nm }) });
  return {
    signal: ac.signal,
    tick: (x) => {
      if (over) return;
      if (x && x.total == null && !x.finished) return ac.abort(jobLostError());
      const p = x?.percent || 0;
      busy(slot, appid, key, p, kind); if (label) jobSet(id, { done: p, total: 100 });
    },
    end: () => { if (over) return; over = true; following.delete(id); unbusy(slot, appid); if (label) jobEnd(id); },
  };
}
export const finished = (kind, appid, s) => ended.set({ kind, appid: String(appid), s, n: ++endN });
