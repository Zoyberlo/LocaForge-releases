// Keys LocaForge makes up for a line the game names nowhere LocaForge can read. Pure: the server, the Godot codec and the
// editor (`@core`) share it.
//
// An ELEMENT ID is a compiled Godot translation's line whose key name was not recovered (src/godot/names.mjs): an
// OptimizedTranslation stores only hashes of its keys, so the line is known by its place in the perfect-hash table —
// the bucket's slot in `hash_table` and the element's 32-bit hash in that bucket (`#<slot>:<8 hex>`). It is stable for
// one build of the game; a build with another key set gets other ids (the table is sized and seeded from the keys), and
// a re-extraction then moves translations by their text, as for any key that went away (store.mjs migrateLocales).

const ELEMENT_ID = /^#(\d{1,9}):([0-9a-f]{8})$/;

/** The id of the element in bucket `slot` whose hash is `hash` (a u32). */
export function elementId(slot, hash) {
  return `#${slot}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/** `#<slot>:<hash>` → { slot, hash }, or null for any other key. */
export function parseElementId(key) {
  const m = ELEMENT_ID.exec(String(key ?? ""));
  return m ? { slot: Number(m[1]), hash: parseInt(m[2], 16) >>> 0 } : null;
}

/** Is this key an element id (a line the game's files name nowhere we could read)? */
export const isElementId = (key) => ELEMENT_ID.test(String(key ?? ""));
