// Does a packaged LocaForge really start? Unpacks the portable zip into a new folder, starts it on a free port and asks it:
// the version, the interface with its script and style, the agent command; then closes it and removes the folder. Used by
// the release workflow (.github/workflows/release.yml); fine to run by hand after build.bat.
//
//   node scripts/smoke.mjs [<zip>] [--version <expected>] [--window]
//   --window: start LocaForge.exe itself (it opens its window), not only the server inside
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "../src/root.mjs";
import { sleep, freePort, unpackBuild, userEnv, startBuild, stopBuild, removeBuild } from "./packaged.mjs";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const zip = path.resolve(args[0] && !args[0].startsWith("--") ? args[0] : path.join(ROOT, "dist", "LocaForge-portable.zip"));
const expected = opt("--version") || JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const viaWindow = args.includes("--window");

if (process.platform !== "win32") { console.error("smoke: the portable build is a Windows one"); process.exit(1); }
if (!fs.existsSync(zip)) { console.error(`smoke: no ${zip}`); process.exit(1); }

let build = null, run = null, failed = null;
try {
  build = unpackBuild(zip);
  const { app, node, base } = build;
  const port = await freePort(), env = userEnv({ LOCAFORGE_PORT: String(port), LOCAFORGE_NO_OPEN: "1" });
  run = await startBuild(viaWindow ? path.join(app, "LocaForge.exe") : node, viaWindow ? [] : ["serve.mjs"], { cwd: app, env, port });
  const { about } = run;
  console.log(`started in ${run.seconds.toFixed(1)} s${viaWindow ? " (LocaForge.exe)" : ""}: version ${about.version}, Node ${about.node}`);
  if (about.version !== expected) throw new Error(`it says version ${about.version}, expected ${expected}`);

  const url = `http://127.0.0.1:${port}`;
  const page = await fetch(`${url}/`);
  const html = await page.text();
  const assets = [...html.matchAll(/(?:src|href)="(\/?[^":]+\.(?:js|css))"/g)].map((m) => new URL(m[1], url + "/").href);
  if (!page.ok || !assets.some((a) => a.endsWith(".js"))) throw new Error(`the page is not the interface (HTTP ${page.status})`);
  for (const a of assets) { const r = await fetch(a); if (!r.ok || !(await r.arrayBuffer()).byteLength) throw new Error(`the interface's ${path.basename(a)}: HTTP ${r.status}`); }
  console.log(`the interface is served: ${assets.map((a) => path.basename(a)).join(", ")}`);

  const cli = spawnSync(node, [path.join(app, "src", "index.mjs"), "--help"], { cwd: base, env, encoding: "utf8", timeout: 30000 });
  if (cli.status !== 0 || !/LocaForge/.test(cli.stdout)) throw new Error(`the agent command doesn't answer (code ${cli.status}): ${(cli.stderr || cli.stdout || "").slice(0, 300)}`);
  console.log("the agent command answers");
  if (viaWindow) {
    await sleep(5000);   // the window needs a moment: a missing WebView2 ends the program here, after the server started
    if (run.gone()) throw new Error(`the window closed by itself: ${run.gone()}`);
    console.log("the window stays open");
  }
  await fetch(`${url}/api/quit`, { method: "POST" }).catch(() => { /* it may go before it answers */ });
  await sleep(1500);
} catch (e) {
  failed = e.message;
} finally {
  stopBuild(run);
  if (build) await removeBuild(build.base);
}
if (failed) { console.error(`smoke: ${failed}`); process.exit(1); }
console.log("OK");
