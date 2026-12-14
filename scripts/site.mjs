// The project page (roadmap F4): site/index.html + docs/verified-games.json → dist/site/ (index.html with the version, the
// date and the games filled in; fonts/ with their OFL licences; .nojekyll). With --publish — only with the author's OK,
// it is public — the page goes to Zoyberlo/LocaForge-releases, whose main branch GitHub Pages serves
// (https://zoyberlo.github.io/LocaForge-releases/): a clone in dist/site-repo, the files copied in, one commit, a push.
// The repository's README and releases stay as they are.
//
//   node scripts/site.mjs [--publish]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import { RELEASES_REPO } from "../src/server/update.mjs";

const publish = process.argv.includes("--publish");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
const ukDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: "numeric" });
const num = (n) => (n == null ? "—" : Number(n).toLocaleString("uk-UA"));

/** A status cell: "ok" / "seen" → ✓, "pending" → чекає, any other text (a package's size) → itself as done, nothing → —. */
function status(v) {
  if (v === "ok" || v === "seen") return '<span class="st ok">✓</span>';
  if (v === "pending") return '<span class="st wait">чекає</span>';
  if (v) return `<span class="st ok">${esc(v)}</span>`;
  return '<span class="st">—</span>';
}

/** The page's HTML from the template and the list (exported for the test). */
export function renderSite(template, list, version) {
  const games = list.games || [];
  const rows = games.map((g) => [
    "          <tr>",
    `<td class="game">${esc(g.name)}<span class="eng">${esc(g.engine)}</span></td>`,
    `<td class="num">${num(g.lines)}</td>`,
    `<td>${status(g.install)}</td>`,
    `<td>${status(g.package)}</td>`,
    `<td>${status(g.inGame)}</td>`,
    `<td class="note">${esc(g.note)}</td>`,
    "</tr>",
  ].join("")).join("\n");
  const found = (list.found || []).map((g) => [
    "          <tr>",
    `<td class="game">${esc(g.name)}<span class="eng">${esc(g.engine)}</span></td>`,
    `<td class="num">${num(g.lines)}</td>`,
    `<td class="note">${esc(g.system)}</td>`,
    `<td class="note">${esc(g.note)}</td>`,
    "</tr>",
  ].join("")).join("\n");
  const unsupported = (list.unsupported || []).map((u) => `      <li><b>${esc(u.name)}</b> (${esc(u.engine)}) — ${esc(u.why)}</li>`).join("\n");
  const out = template
    .replace("<!--GAMES-->", rows)
    .replace("<!--FOUND-->", found)
    .replace("<!--UNSUPPORTED-->", unsupported)
    .replaceAll("{{VERSION}}", esc(version))
    .replaceAll("{{UPDATED}}", esc(ukDate(list.updated)))
    .replaceAll("{{GAMES_COUNT}}", String(games.length))
    .replaceAll("{{FOUND_COUNT}}", String((list.found || []).length));
  if (/\{\{[A-Z_]+\}\}|<!--(GAMES|FOUND|UNSUPPORTED)-->/.test(out)) throw new Error("a placeholder was left in the page");
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {   // run, not imported (the test imports renderSite)
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "verified-games.json"), "utf8"));
  const html = renderSite(fs.readFileSync(path.join(ROOT, "site", "index.html"), "utf8"), list, version);
  const out = path.join(ROOT, "dist", "site");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(out, "index.html"), html);
  fs.writeFileSync(path.join(out, ".nojekyll"), "");
  for (const f of fs.readdirSync(path.join(ROOT, "site", "fonts"))) fs.copyFileSync(path.join(ROOT, "site", "fonts", f), path.join(out, "fonts", f));
  console.log(`dist/site: ${list.games.length} games with the full cycle, ${list.found?.length || 0} with the text found, ${list.unsupported?.length || 0} not supported, version ${version}, ${ukDate(list.updated)}`);
  if (!publish) { console.log("Not published. Look at dist/site/index.html; add --publish (with the author's OK) to put it online."); process.exit(0); }

  const repoDir = path.join(ROOT, "dist", "site-repo");
  const git = (...a) => execFileSync("git", ["-C", repoDir, ...a], { stdio: "inherit" });
  if (!fs.existsSync(path.join(repoDir, ".git"))) execFileSync("git", ["clone", `https://github.com/${RELEASES_REPO}.git`, repoDir], { stdio: "inherit" });
  else git("pull", "--ff-only");
  fs.cpSync(out, repoDir, { recursive: true });
  git("add", "index.html", ".nojekyll", "fonts");
  let staged = true;
  try { execFileSync("git", ["-C", repoDir, "diff", "--cached", "--quiet"]); staged = false; } catch { /* there are changes */ }
  if (!staged) { console.log("The page online is already this one."); process.exit(0); }
  git("commit", "-m", `Project page, ${list.updated}`);
  git("push");
  console.log(`Published: https://zoyberlo.github.io/${RELEASES_REPO.split("/")[1]}/`);
}
