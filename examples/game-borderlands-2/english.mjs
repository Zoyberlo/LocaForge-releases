// The English Borderlands 2 keeps only in its packages (roadmap D2, the author's call 2026-10-10): the localization files
// INT lacks (weapon and item names, some missions — 231 of the 433 every other language has). Their sections and keys come
// from a reference language's files (DEU); each value is read from the object in WillowGame/CookedPCConsole/*.upk. When
// the object doesn't carry the property at all, its archetype's (an object of the same package) is what the game shows.
// Anything not certain is null — the plugin then leaves the line out of the slot's file, and the game shows the object's
// own English (or its class default, which the INT-covered files translate). Read-only; kept in memory per game.
import fs from "node:fs";
import path from "node:path";
import { openPackage, tagsOf, fstringAt, stringArray, structArray } from "./upk.mjs";

const CACHE = new Map();                                          // root + dirs → { stamp, values: Map(base\0id → text | null) }
export const COOKED = "WillowGame/CookedPCConsole";

// What a cache entry is valid for: the main game's Startup.upk (most of its objects; 914 packages are too many to stat
// on every read), else every package of the dirs (a DLC has 7–180).
function stampOf(dirs) {
  return dirs.map((dir) => {
    try { const s = fs.statSync(path.join(dir, "Startup.upk")); return `${s.size}:${s.mtimeMs}`; } catch { /* not the main game's */ }
    let list;
    try { list = fs.readdirSync(dir).filter((f) => /\.upk$/i.test(f)).sort(); } catch { return ""; }
    return list.map((f) => { try { const s = fs.statSync(path.join(dir, f)); return `${f}:${s.size}:${s.mtimeMs}`; } catch { return f; } }).join("|");
  }).join("\u0000");
}

/**
 * The English of each request — { base, id, object: "A_Weapons.WeaponType_X:Sub", steps: [{ field, idx? } | { index }] }
 * (steps: from the line's property down to its text: Grades[0] → GradeModifiers → DisplayName) — as a Map(base + "\0" +
 * id → text), the text null when it isn't certain. `dirs` = where the packages are, relative to the game folder: the
 * main game's CookedPCConsole, or a DLC's Content folders (the first that holds an object wins). `log` gets a line about
 * the scan.
 */
export function packageEnglish(root, requests, log = () => {}, dirs = [COOKED]) {
  const abs = dirs.map((d) => path.join(root, ...d.split("/")));
  const key = [root, ...dirs].join("\u0000"), stamp = stampOf(abs);
  let c = CACHE.get(key);
  if (!c || c.stamp !== stamp) { c = { stamp, values: new Map() }; CACHE.set(key, c); }
  const id = (r) => `${r.base}\u0000${r.id}`;
  const todo = requests.filter((r) => !c.values.has(id(r)));
  if (todo.length) scan(abs, todo, c.values, log);
  return new Map(requests.map((r) => [id(r), c.values.get(id(r)) ?? null]));
}

function scan(dirs, todo, values, log) {
  const t0 = Date.now();
  // the requests by their object's path in the packages: <base>.<object, ":" read as ".">
  const byPath = new Map(), bases = new Set();
  for (const r of todo) {
    const full = `${r.base}.${r.object.replace(/:/g, ".")}`.toLowerCase();
    if (!byPath.has(full)) byPath.set(full, []);
    byPath.get(full).push(r);
    bases.add(r.base.toLowerCase());
  }
  const files = [];
  for (const dir of dirs) {
    let list = [];
    try { list = fs.readdirSync(dir).filter((f) => /\.upk$/i.test(f)); } catch { /* none */ }
    const first = (f) => (f.toLowerCase() === "startup.upk" ? 0 : 1);   // most of them are in Startup.upk
    list.sort((a, b) => first(a) - first(b) || a.localeCompare(b));
    for (const f of list) files.push(path.join(dir, f));
  }
  let opened = 0, found = 0, objects = 0;
  for (const f of files) {
    if (!byPath.size) break;
    let pkg;
    try { pkg = openPackage(f); } catch { continue; }                  // a package this reader doesn't know
    opened++;
    try {
      const tops = new Set();
      for (const e of pkg.exports) if (e.outer === 0 && bases.has(e.name.toLowerCase())) tops.add(e.name.toLowerCase());
      if (!tops.size) continue;
      for (let i = 0; i < pkg.exports.length; i++) {
        if (!byPath.size) break;
        const p = pkg.pathOf(i).toLowerCase();
        const reqs = tops.has(p.split(".")[0]) && byPath.get(p);
        if (!reqs) continue;
        objects++;
        for (const r of reqs) { const v = resolve(pkg, i, r.steps); values.set(`${r.base}\u0000${r.id}`, v); if (v !== null) found++; }
        byPath.delete(p);
      }
    } finally { pkg.close(); }
  }
  for (const reqs of byPath.values()) for (const r of reqs) values.set(`${r.base}\u0000${r.id}`, null);   // in no package
  log(`English from the packages: ${found} of ${todo.length} texts (${objects} objects, ${opened} packages opened), ${Date.now() - t0} ms`);
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// the text at `steps` in export i — or in its archetype's, when the object doesn't carry the property at all
function resolve(pkg, i, steps, depth = 0) {
  const e = pkg.exports[i], [top] = steps;
  if (!top || top.field === undefined) return null;
  let buf, tags;
  try { buf = pkg.bytes(e.off, e.size); tags = tagsOf(pkg, buf, 4); } catch { return null; }
  if (!tags) return null;
  const has = tags.some((t) => same(t.name, top.field) && (t.type === "ArrayProperty" || t.index === (top.idx ?? 0)));
  if (!has) return depth < 8 && e.arch > 0 && e.arch - 1 !== i ? resolve(pkg, e.arch - 1, steps, depth + 1) : null;
  try { return walk(pkg, buf, tags, steps); } catch { return null; }
}

// follow the steps through tagged properties: a field (a static array's element by its index), a struct's fields, a
// dynamic array's element. Only a string at the end is an answer.
function walk(pkg, buf, tags, steps) {
  const [s, ...rest] = steps;
  if (s.field === undefined) return null;
  const one = tags.find((t) => same(t.name, s.field) && t.type !== "ArrayProperty" && t.index === (s.idx ?? 0));
  if (one) {
    if (!rest.length) return one.type === "StrProperty" ? fstringAt(buf, one.start, one.start + one.size)?.s ?? null : null;
    if (one.type !== "StructProperty") return null;
    const inner = tagsOf(pkg, buf, one.start, one.start + one.size);
    return inner ? walk(pkg, buf, inner, rest) : null;
  }
  const arr = tags.find((t) => same(t.name, s.field) && t.type === "ArrayProperty");
  if (!arr) return null;
  let k, more;
  if (s.idx !== undefined) { k = s.idx; more = rest; }                    // Name[2]="…": the element itself
  else if (rest[0]?.index !== undefined) { k = rest[0].index; more = rest.slice(1); }   // Name=("…","…")
  else return null;
  if (!more.length) { const sa = stringArray(buf, arr.start, arr.size); return sa && k < sa.length ? sa[k] : null; }
  const st = structArray(pkg, buf, arr.start, arr.size);
  return st && k < st.length ? walk(pkg, buf, st[k], more) : null;
}
