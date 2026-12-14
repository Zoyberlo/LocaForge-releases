// A message's `{name}` placeholders filled in (`$t(key, vars)` — i18n.js). Pure, so Node's tests import it (i18n.js imports
// the JSON packs, which Node can't).
/** `fill("Launched {name}", { name })` — each value put in AS IT IS: given to replaceAll as a string, it was a
 *  replacement pattern, and `$$` / `$&` / `` $` `` in a game's name, a path or a server's message came out mangled (DEF-180). */
export function fill(s, vars) {
  if (!vars) return s;
  // one pass: a value holding "{b}" is not filled again by a later key; a value not given (undefined / null) is "" — not
  // "undefined" (inventory 40); a name not in `vars` stays as it is
  return String(s).replace(/\{([^{}]+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? (vars[k] == null ? "" : String(vars[k])) : m));
}
