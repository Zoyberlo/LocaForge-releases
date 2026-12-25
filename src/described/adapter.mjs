// A game the core extracts, installs, checks and packages, whichever way a plugin describes it (roadmap D1 / D2): a JSON
// description (describe.mjs) or a code plugin's own read / write (code.mjs). Both become this one shape, so install.mjs,
// check.mjs and plugin.mjs have one path — and the safety stays the core's: every replaced file backed up, every line read
// back the way the game reads it, removal = the game byte for byte.
//
// adapter = { name, engine, source, languages: { code: iso }, slots: [code], matchFiles: [rel], blocks?, formats: [..], builds: [steam build],
//   newLanguage?: { code, iso },                                    a language the translation ADDS: the first of `slots`, not in `languages`
//   taken?(root, ours) → [rel],                                     what the game has of it that isn't ours (then it can't be added)
//   fonts?(root, { pick, onFont }?) → { rows, files },              the game's fonts with the Ukrainian letters added (fonts.mjs)
//   matches(root) → bool,
//   lines(root, lang) → [{ group, key, text, note? }],            the game's text in one of its languages
//   extract(root) → { source, locales, system, files: [{ file, entries: [{ key, source, note? }]}], blocks? },
//   build(root, slot, tr, { ours }?) → { files: [{ rel, data }], count, lines, expect },   tr = Map("group\0key" → text)
//   touchable(root, slot?) → [rel] }                                what a translation could change (the check hashes it)
import { matches, linesOf, extractDescribed, slotFiles, touchable, newLanguageTaken } from "./describe.mjs";
import { bitmapFonts } from "./fonts.mjs";

/** A JSON description (D1) as an adapter. */
export function descriptionAdapter(desc) {
  const nl = desc.newLanguage;
  return {
    name: desc.name, engine: desc.engine, source: desc.source, languages: desc.languages, slots: [...(nl ? [nl.code] : []), ...desc.slots],
    ...(nl ? { newLanguage: { code: nl.code, iso: nl.iso }, taken: (root, ours) => newLanguageTaken(desc, root, ours) } : {}),
    ...(desc.fonts ? { fonts: (root, opts) => bitmapFonts(desc, root, opts), fontsKey: JSON.stringify(desc.fonts) } : {}),
    matchFiles: desc.match.files, blocks: desc.blocks, formats: [...new Set(desc.text.map((t) => t.format))], builds: (desc.builds || []).map(String),
    matches: (root) => matches(desc, root),
    lines: (root, lang) => linesOf(desc, root, lang),
    extract: (root) => extractDescribed(desc, root),
    build: (root, slot, tr, opts) => slotFiles(desc, root, slot, tr, opts),
    touchable: (root) => touchable(desc, root),
  };
}

/** An adapter, or a description turned into one (the D1 callers and tests pass descriptions). */
export const asAdapter = (x) => (x && typeof x.lines === "function" && typeof x.build === "function" ? x : descriptionAdapter(x));
