// The AI review's results of a group, run after run (inventory 7 #1 / #6, 2026-12-04). Pure: the server (a review that
// ends while no editor follows it) and the editor (`@core`, its live flags while a review runs) merge the same way.
//
// A group's saved review (`reviews-<locale>.json`, store.setReviewFile) = { reviewed: [key], issues: [{ key, issue, fix?,
// code?, p? }], resolved: [key], reason }. A run = what review.mjs returns: { reviewed, issues, reason }.

/** What a group's review says after a run: the run's verdicts replace the earlier ones for the lines IT checked (a line
 *  it found fine loses its old flag); every line it didn't reach keeps the earlier verdict — a 5-minute check after a
 *  night's review used to drop the night's results. `resolved` (the flags the translator ignored; an applied fix is an edit — its verdict goes) is kept, and
 *  a flag the run raises again on such a line is not shown. `drop` = lines whose translation changed while the run read
 *  them: the run's verdict on the old text is no verdict, and the earlier one isn't either. */
export function mergeReview(prev, run, { drop = [] } = {}) {
  const gone = new Set(drop);
  const resolved = new Set(prev?.resolved || []);
  const checked = new Set(run?.reviewed || []);
  const reviewed = new Set();
  for (const k of prev?.reviewed || []) if (!gone.has(k)) reviewed.add(k);
  for (const k of checked) if (!gone.has(k)) reviewed.add(k);
  const issues = new Map();
  const keep = (it) => it && it.key != null && !gone.has(it.key) && !resolved.has(it.key);
  for (const it of prev?.issues || []) if (keep(it) && !checked.has(it.key)) issues.set(it.key, it);
  for (const it of run?.issues || []) if (keep(it)) issues.set(it.key, it);
  return { reviewed: [...reviewed], issues: [...issues.values()], resolved: [...resolved] };
}
