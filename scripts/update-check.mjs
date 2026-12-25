// Will an installed LocaForge update itself to this build? Before a release goes public: the OLD public build is unpacked and
// started with a stand-in for GitHub (LOCAFORGE_UPDATE_API) that offers the NEW zip, and goes through what the window's
// buttons do: check → download (its SHA-256 checked by the old build) → restart. Then the server on the same port must be the
// new version and the user's own files must be as they were. Windows only, like the portable build.
//
//   node scripts/update-check.mjs <old zip> [<new zip>]
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT } from "../src/root.mjs";
import { readZip } from "../src/package/zip.mjs";
import { compareVersions } from "../src/server/update.mjs";
import { sleep, freePort, unpackBuild, userEnv, startBuild, stopBuild, removeBuild, waitAbout } from "./packaged.mjs";

const [oldZip, newZip = path.join(ROOT, "dist", "LocaForge-portable.zip")] = process.argv.slice(2);
if (process.platform !== "win32" || !oldZip || !fs.existsSync(oldZip) || !fs.existsSync(newZip)) { console.error("usage (Windows): node scripts/update-check.mjs <old zip> [<new zip>]"); process.exit(1); }

const versionOf = (z) => JSON.parse(readZip(z).find((e) => e.name === "LocaForge/package.json").data.toString("utf8")).version;
const version = versionOf(newZip);
const zip = fs.readFileSync(newZip), sha = crypto.createHash("sha256").update(zip).digest("hex"), name = `LocaForge-${version}-portable.zip`;
const asked = [];
const github = http.createServer((req, res) => {
  asked.push(req.url);
  const at = `http://127.0.0.1:${github.address().port}/dl/`;
  if (/^\/repos\/[^/]+\/[^/]+\/releases\/latest$/.test(req.url)) {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ tag_name: `v${version}`, name: `LocaForge ${version}`, body: "", assets: [
      { name, size: zip.length, browser_download_url: at + name }, { name: `${name}.sha256`, size: 99, browser_download_url: `${at + name}.sha256` }] }));
  }
  if (req.url === `/dl/${name}`) { res.writeHead(200, { "Content-Length": zip.length }); return res.end(zip); }
  if (req.url === `/dl/${name}.sha256`) { res.writeHead(200); return res.end(`${sha}  ${name}\n`); }
  res.writeHead(404); res.end();
});

let build = null, run = null, failed = null, port = 0;
try {
  await new Promise((r) => github.listen(0, "127.0.0.1", r));
  // 0.9.0 can't unpack in a folder whose name the PC's code page lacks (DEF-287; the first run on GitHub showed it): with it the
  // check is of the new build, in a plain folder. From 0.9.3 on, the folder is the hard one.
  build = unpackBuild(oldZip, compareVersions(versionOf(oldZip), "0.9.3") < 0 ? "My folder" : undefined);
  const { app, node } = build;
  // what a user has: it must come through untouched
  const mine = { "projects/999/uk.json": "{\"key\":\"мій переклад\"}", "prefs.json": "{\"theme\":\"dark\"}", "plugins/mine/plugin.json": "{}" };
  for (const [rel, text] of Object.entries(mine)) { const f = path.join(app, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  port = await freePort();
  const env = userEnv({ LOCAFORGE_PORT: String(port), LOCAFORGE_NO_OPEN: "1", LOCAFORGE_UPDATE_API: `http://127.0.0.1:${github.address().port}` });
  run = await startBuild(node, ["serve.mjs"], { cwd: app, env, port });
  const from = run.about.version, url = `http://127.0.0.1:${port}`;
  const ask = async (p, opts) => { const r = await fetch(url + p, opts), j = await r.json(); if (!r.ok || j.error) throw new Error(`${p}: ${j.error || r.status}`); return j; };

  const offer = await ask("/api/update?force=1");
  if (!offer.newer || offer.latest !== version || !offer.canApply) throw new Error(`${from} isn't offered ${version}: ${JSON.stringify(offer).slice(0, 300)}`);
  console.log(`${from} is offered ${version}`);
  await ask("/api/update/download", { method: "POST" });
  for (const until = Date.now() + 120000; !(await ask("/api/update?force=1")).pending;) {
    if (Date.now() > until) throw new Error(`the download didn't end: ${JSON.stringify(await ask("/api/update/progress"))}`);
    const p = await ask("/api/update/progress");
    if (p.error) throw new Error(`the download failed: ${p.error}`);
    await sleep(500);
  }
  console.log("downloaded and checked by the old build");
  await ask("/api/update/apply", { method: "POST" });
  const now = await waitAbout(port, { ok: (a) => a.version === version });
  if (!now) throw new Error(`after the restart ${version} doesn't answer: ${JSON.stringify(await waitAbout(port, { timeout: 2000 }))}`);
  console.log(`restarted as ${now.version}, on the same address`);
  for (const [rel, text] of Object.entries(mine)) if (fs.readFileSync(path.join(app, rel), "utf8") !== text) throw new Error(`the update changed the user's ${rel}`);
  console.log("the user's project, settings and plugin are as they were");
} catch (e) {
  failed = e.message;
} finally {
  if (port) await fetch(`http://127.0.0.1:${port}/api/quit`, { method: "POST" }).catch(() => { /* gone already */ });   // the new server is not our child
  await sleep(1500);
  stopBuild(run);
  github.close(); github.closeAllConnections?.();
  if (build) await removeBuild(build.base);
}
if (failed) { console.error(`update-check: ${failed}\n  asked: ${[...new Set(asked)].join(", ")}`); process.exit(1); }
console.log("OK");
