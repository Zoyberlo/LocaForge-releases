// Auto-translate runs — ONE per game, known outside the editor that started it (inventory 7 #9, 2026-12-04).
// The run is a loop in the editor that started it, and leaving that editor doesn't stop it (whether it should is the
// author's call). A reopened editor of the game used to know nothing of it: its button offered a second run over the
// same lines (billed twice on a cloud engine), its lines stayed empty as the first run filled them, and the two runs
// shared one top-bar pill. Now an editor asks here: a run of its game shows its progress, keeps the button off, and the
// lines the run saves reach every editor of the game (`watchRun` → `lines`). Pure JS: Node's tests drive it.

const runs = new Map();                 // appid → { id, appid, locale, done, total }
const subs = new Map();                 // appid → Set(listener)
let seq = 0;

const copy = (run) => ({ ...run });
function emit(appid, ev) {
  for (const fn of [...(subs.get(appid) || [])]) {
    try { fn(ev); } catch { /* one editor's failure doesn't stop the run or the others */ }
  }
}

/** The run of this game now, or null: `{ id, appid, locale, done, total }` (a copy). */
export function runOf(appid) { const r = runs.get(String(appid)); return r ? copy(r) : null; }

/** Start a run → its handle, or null when this game already has one (the caller says so; nothing starts). */
export function beginRun(appid, locale, total) {
  const key = String(appid);
  if (runs.has(key)) return null;
  const run = { id: ++seq, appid: key, locale, done: 0, total };
  runs.set(key, run);
  emit(key, { kind: "begin", run: copy(run) });
  return run;
}

/** `done` of the run's `total` lines. */
export function runProgress(run, done) {
  if (!run || runs.get(run.appid) !== run) return;
  run.done = done;
  emit(run.appid, { kind: "progress", run: copy(run) });
}

/** Lines the run saved, as the server holds them now: [{ file, key, value, mt }] (a line translated meanwhile = the text
 *  the server kept, DEF-51). */
export function runLines(run, lines) {
  if (!run || runs.get(run.appid) !== run || !lines?.length) return;
  emit(run.appid, { kind: "lines", locale: run.locale, lines });
}

/** The run is over (finished, stopped, failed). */
export function endRun(run) {
  if (!run || runs.get(run.appid) !== run) return;
  runs.delete(run.appid);
  emit(run.appid, { kind: "end", run: copy(run) });
}

/** Follow the runs of a game: `fn({ kind: "begin" | "progress" | "lines" | "end", run?, locale?, lines? })` → unwatch. */
export function watchRun(appid, fn) {
  const key = String(appid);
  let set = subs.get(key);
  if (!set) subs.set(key, (set = new Set()));
  set.add(fn);
  return () => { set.delete(fn); if (!set.size && subs.get(key) === set) subs.delete(key); };
}
