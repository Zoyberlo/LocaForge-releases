// Raise the version: the one act that releases (.github/workflows/release.yml publishes a push to main that carries it). Writes
// the version into package.json, package-lock.json and docs/verified-games.json (the page names it with today's date).
// Refuses without docs/releases/<version>.md. It commits and pushes nothing: that is the release, on the author's word only.
//
//   node scripts/bump.mjs <version>
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/root.mjs";
import { compareVersions } from "../src/server/update.mjs";
import { notesPath, notReady } from "./release-plan.mjs";

const version = process.argv[2] || "";
const file = (rel) => path.join(ROOT, rel);
const die = (m) => { console.error(`bump: ${m}`); process.exit(1); };
const now = JSON.parse(fs.readFileSync(file("package.json"), "utf8")).version;
let notes = "";
try { notes = fs.readFileSync(file(notesPath(version)), "utf8"); } catch { /* said below */ }
const problem = notReady({ version, notes, listed: version });
if (problem) die(problem);
if (compareVersions(version, now) <= 0) die(`package.json already says ${now}`);

/** Replace exactly `times` places; the file keeps its layout and line ends. */
function put(rel, re, text, times) {
  const s = fs.readFileSync(file(rel), "utf8");
  const found = [...s.matchAll(re)].slice(0, times);
  if (found.length !== times) die(`${rel}: the version was not found where it should be; nothing more was written`);
  let left = times;
  fs.writeFileSync(file(rel), s.replace(re, (m) => (left-- > 0 ? text(m) : m)));
}
const v = (m) => m.replace(/"[^"]*"$/, `"${version}"`);
put("package.json", /"version": "[^"]*"/g, v, 1);
put("package-lock.json", /"version": "[^"]*"/g, v, 2);          // the file's own and the root package's: the first two
put("docs/verified-games.json", /"release": "[^"]*"/g, v, 1);
put("docs/verified-games.json", /"releaseDate": "[^"]*"/g, (m) => m.replace(/"[^"]*"$/, `"${new Date().toLocaleDateString("sv-SE")}"`), 1);
console.log(`${now} → ${version}: package.json, package-lock.json, docs/verified-games.json. Nothing is committed.`);
console.log("Commit and push = the release goes public. Only on the author's word for this version.");
