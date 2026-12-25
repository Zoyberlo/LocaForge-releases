// The project page (roadmap F4): site/index.html + docs/verified-games.json → dist/site/ (index.html with the released
// version, the date and the games filled in; fonts/ with their OFL licences; .nojekyll). With --publish — only with the author's OK,
// it is public — the page goes to SITE_REPO, whose main branch GitHub Pages serves (SITE_URL): a clone in
// dist/, the files copied in, one commit under this repository's own noreply address, a push.
// The repository's README and releases stay as they are.
//
//   node scripts/site.mjs [--publish]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/root.mjs";
import { SITE_REPO, SITE_URL, SOURCE_URL, compareVersions } from "../src/server/update.mjs";

const publish = process.argv.includes("--publish");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
const ukDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: "numeric" });
const num = (n) => (n == null ? "—" : Number(n).toLocaleString("uk-UA"));

const month = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("uk-UA", { month: "long", year: "numeric" }).replace(/\s*р\.$/, "");

/** How much of the game's text is translated, in words that can't be read as more than it is. */
function translated(g) {
  if (g.text === "test" || !g.translated) return '<span class="st">перевірочний текст</span>';
  if (g.translated >= g.lines) return `<span class="st ok">увесь текст</span>`;
  return `<span class="st wait">${num(g.translated)} з ${num(g.lines)}</span>`;
}

/** The page's HTML from the template and the list (exported for the test). The version is the list's `release` — the
 *  build a visitor can download — never package.json's: the code is often ahead of it. */
export function renderSite(template, list) {
  const row = (g) => [
    "          <tr>",
    `<td class="game">${esc(g.name)}<span class="eng">${esc(g.engine)}</span></td>`,
    `<td class="num">${num(g.lines)}</td>`,
    `<td>${translated(g)}</td>`,
    `<td class="note">${esc(g.note)}</td>`,
    "</tr>",
  ].join("");
  const { seen = [], installed = [], found = [], unsupported = [] } = list;
  const fill = {
    SEEN: seen.map(row).join("\n"),
    INSTALLED: installed.map(row).join("\n"),
    FOUND: found.map((g) => `      <li><b>${esc(g.name)}</b> <span>${esc(g.engine)} · ${num(g.lines)}</span></li>`).join("\n"),
    UNSUPPORTED: unsupported.map((u) => `      <li><b>${esc(u.name)}</b> (${esc(u.engine)}): ${esc(u.why)}. <span class="when">Перевірено: ${esc(month(u.checked))}</span></li>`).join("\n"),
  };
  // «новий код» = what the released build doesn't have yet: data-since names the first version that has it. A release that
  // caught up takes the mark away, and with the last mark goes the row that explains them (IF-NEWER).
  let newer = 0;
  let out = template.replace(/<span class="new" data-since="([^"]+)">(.*?)<\/span>/g, (_, since, text) => {
    if (compareVersions(since, list.release) <= 0) return "";
    newer++;
    return `<span class="new">${text}</span>`;
  });
  out = out.replace(/<!--IF-NEWER-->\n?([\s\S]*?)<!--\/IF-NEWER-->\n?/g, (_, row) => (newer ? row : ""));
  for (const [k, html] of Object.entries(fill)) out = out.replace(`<!--${k}-->`, () => html);   // a function: "$" in a name stays
  out = out
    .replaceAll("{{REPO}}", esc(SOURCE_URL))
    .replaceAll("{{VERSION}}", esc(list.release))
    .replaceAll("{{RELEASED}}", esc(ukDate(list.releaseDate)))
    .replaceAll("{{UPDATED}}", esc(ukDate(list.updated)))
    .replaceAll("{{SEEN_COUNT}}", String(seen.length))
    .replaceAll("{{INSTALLED_COUNT}}", String(installed.length))
    .replaceAll("{{FOUND_COUNT}}", String(found.length));
  if (/\{\{[A-Z_]+\}\}|<!--\/?(SEEN|INSTALLED|FOUND|UNSUPPORTED|IF-NEWER)-->|data-since/.test(out)) throw new Error("a placeholder was left in the page");
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {   // run, not imported (the test imports renderSite)
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "verified-games.json"), "utf8"));
  const html = renderSite(fs.readFileSync(path.join(ROOT, "site", "index.html"), "utf8"), list);
  const out = path.join(ROOT, "dist", "site");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
  fs.writeFileSync(path.join(out, "index.html"), html);
  fs.writeFileSync(path.join(out, ".nojekyll"), "");
  for (const f of fs.readdirSync(path.join(ROOT, "site", "fonts"))) fs.copyFileSync(path.join(ROOT, "site", "fonts", f), path.join(out, "fonts", f));
  console.log(`dist/site: ${list.seen.length} games seen running, ${list.installed.length} installed only, ${list.found.length} with the text found, ${list.unsupported.length} not supported, release ${list.release}, ${ukDate(list.updated)}`);
  if (!publish) { console.log("Not published. Look at dist/site/index.html; add --publish (with the author's OK) to put it online."); process.exit(0); }

  // A fresh clone takes the PC's global identity: the two commits of 2026-10-10 went public with the author's own e-mail
  // that way. So: this repository's identity, and only a GitHub noreply address.
  const conf = (k) => { try { return execFileSync("git", ["config", k], { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return ""; } };
  const [name, email] = [conf("user.name"), conf("user.email")];
  if (!name || !/@users\.noreply\.github\.com$/i.test(email)) { console.error("site: git config user.email here is not a GitHub noreply address: nothing published"); process.exit(1); }
  const repoDir = path.join(ROOT, "dist", SITE_REPO.split("/")[1]);   // named after the repository: an old clone pushes elsewhere
  const git = (...a) => execFileSync("git", ["-C", repoDir, "-c", `user.name=${name}`, "-c", `user.email=${email}`, ...a], { stdio: "inherit" });
  if (!fs.existsSync(path.join(repoDir, ".git"))) execFileSync("git", ["clone", `https://github.com/${SITE_REPO}.git`, repoDir], { stdio: "inherit" });
  else git("pull", "--ff-only", "origin", "main");
  fs.cpSync(out, repoDir, { recursive: true });
  git("add", "index.html", ".nojekyll", "fonts");
  let staged = true;
  try { execFileSync("git", ["-C", repoDir, "diff", "--cached", "--quiet"]); staged = false; } catch { /* there are changes */ }
  if (!staged) { console.log("The page online is already this one."); process.exit(0); }
  git("commit", "-m", `Project page, ${list.updated}`);
  git("push", "origin", "HEAD:main");
  console.log(`Published: ${SITE_URL}`);
}
