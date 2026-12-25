// After a release: is it really there for people? Reads everything back from outside, as an installed LocaForge and a visitor
// would: the update check of 0.9.0 (which asks the repository's OLD name) and of this version offer it, the zip downloads and
// matches its SHA-256, the source tag holds the snapshot of this commit, the page names the version (GitHub Pages needs a
// minute or two). Publishes nothing. The last step of the release workflow; fine to run by hand on the released commit.
//
//   node scripts/release-check.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT } from "../src/root.mjs";
import { PUBLIC_REPO, SITE_URL, SOURCE_URL } from "../src/server/update.mjs";
import { snapshotTree } from "./publish-source.mjs";

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version, tag = `v${version}`;
const token = process.env.GH_TOKEN;   // GitHub's machines share an address, and its limit without a token
const headers = { "User-Agent": `LocaForge/${version}`, Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
async function check(what, fn, { tries = 3, wait = 5000 } = {}) {
  for (let i = 1; ; i++) {
    try { console.log(`ok    ${what}: ${await fn()}`); return; } catch (e) {
      if (i >= tries) { console.log(`FAIL  ${what}: ${e.message}`); bad++; return; }
      await sleep(wait);
    }
  }
}
const get = async (url, opts) => { const r = await fetch(url, opts); if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`); return r; };

let assets = [];
for (const repo of [PUBLIC_REPO, "Zoyberlo/LocaForge-releases"]) {
  await check(`updates of ${repo === PUBLIC_REPO ? "this version" : "0.9.0 (the old name)"}`, async () => {
    const j = await (await get(`https://api.github.com/repos/${repo}/releases/latest`, { headers })).json();
    if (j.tag_name !== tag) throw new Error(`the latest is ${j.tag_name}`);
    assets = j.assets;
    return `${j.tag_name}, ${j.assets.length} files`;
  });
}
await check("the download", async () => {
  const zip = assets.find((a) => /^LocaForge-\d[^/]*-portable\.zip$/i.test(a.name)), sum = assets.find((a) => a.name === `${zip?.name}.sha256`);
  if (!zip || !sum) throw new Error("the zip or its .sha256 is missing");
  const want = (await (await get(sum.browser_download_url)).text()).match(/[0-9a-f]{64}/)?.[0];
  const data = Buffer.from(await (await get(zip.browser_download_url)).arrayBuffer());
  if (crypto.createHash("sha256").update(data).digest("hex") !== want) throw new Error("its SHA-256 differs");
  return `${zip.name}, ${(data.length / 1e6).toFixed(1)} MB, SHA-256 matches`;
});
await check("the source", async () => {
  execFileSync("git", ["fetch", "--no-tags", "--quiet", `${SOURCE_URL}.git`, `refs/tags/${tag}`], { cwd: ROOT });
  const there = execFileSync("git", ["rev-parse", "FETCH_HEAD^{tree}"], { cwd: ROOT, encoding: "utf8" }).trim();
  if (there !== snapshotTree("HEAD")) throw new Error(`${tag} holds other files than this commit's snapshot`);
  return `${tag} = the snapshot of this commit`;
});
await check("the page", async () => {
  const html = await (await get(`${SITE_URL}?${Date.now()}`)).text();
  if (!html.includes(`Остання збірка ${version} `)) throw new Error(`${SITE_URL} doesn't name ${version} yet`);
  return `${SITE_URL} names ${version}`;
}, { tries: 40, wait: 15000 });

if (bad) { console.error(`release-check: ${bad} not as it should be. What is public stays public: look at it now.`); process.exit(1); }
console.log("OK");
