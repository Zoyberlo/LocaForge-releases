// Server jobs whose top-bar pill must outlive the page that started them (the editor's AI review): the page polls with
// its own AbortSignal while it is open; when it closes it hands the job here, and a reopened page takes it back.
import { pollJob } from "./api.js";
import { jobSet, jobEnd } from "../stores.js";

const followed = new Map();          // job id → AbortController

/** Keep updating the pill `id` from `url` until the job finishes (then the pill goes). */
export function followJob(id, url, label) {
  if (followed.has(id)) return;
  const ac = new AbortController();
  followed.set(id, ac);
  pollJob(url, (s) => jobSet(id, { label, done: s.done || 0, total: s.total || 0 }), { signal: ac.signal, intervalMs: 1500 })
    .catch(() => { /* aborted (a page took the job back) or the server went away */ })
    .finally(() => { if (followed.get(id) === ac) { followed.delete(id); jobEnd(id); } });
}

/** A page takes the job back: stop polling here, leave the pill (the page updates it). */
export function unfollowJob(id) {
  const ac = followed.get(id);
  if (ac) { followed.delete(id); ac.abort(); }
}
