// A description's file patterns: `{lang}` = a language's code, `*` = any part of one name; every part of a path is matched
// without regard to case, as Windows does (describe.mjs reads the game folder with them, fonts.mjs an archive).
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const segment = (seg, lang) => seg.split(/(\{lang\}|\*)/).map((p) => (p === "{lang}" ? escRe(lang ?? "{lang}") : p === "*" ? "([^/]*)" : escRe(p))).join("");
/** One part of a path; each `*` is a group. */
export const segmentRe = (seg, lang) => new RegExp(`^${segment(seg, lang)}$`, "i");
/** A whole path ("base/ui/font*.fnt"). */
export const patternRe = (pattern) => new RegExp(`^${segment(pattern)}$`, "i");
