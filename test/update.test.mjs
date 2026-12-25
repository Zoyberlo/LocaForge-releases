// Updates (roadmap F3): which version is newer, what the releases repository says (a stand-in for GitHub's API on this
// machine), the download checked by SHA-256 and staged, the copy over the app that never touches the user's data and
// renames an exe Windows keeps busy, and what the next start cleans up. Nothing here reaches the network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { compareVersions, checkUpdate, downloadUpdate, applyUpdate, pendingUpdate, cleanupAfterUpdate, resetUpdateCache, currentVersion } from "../src/server/update.mjs";
import { writeZip } from "../src/package/zip.mjs";
import { listenLoopback } from "../src/server/port.mjs";

const WIN = process.platform === "win32";
let srv, base, latest = { status: 200, body: null }, hits = 0, zipBuf, zipSha;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-update-тека-游戏-"));
const mkRoot = (name, version = "0.9.0") => {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, "runtime", "node"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "locaforge", version }));
  fs.writeFileSync(path.join(root, "serve.mjs"), "// old\n");
  return root;
};
const release = (tag, assets) => ({ tag_name: tag, name: `LocaForge ${tag}`, body: "Що нового: оновлення в один клік.", html_url: `https://github.com/x/y/releases/tag/${tag}`,
  published_at: "2026-10-10T12:00:00Z", assets });

before(async () => {
  const tmpZip = path.join(tmp, "build.zip");
  writeZip(tmpZip, [
    { name: "LocaForge/serve.mjs", data: Buffer.from("// new\n") },
    { name: "LocaForge/package.json", data: Buffer.from(JSON.stringify({ name: "locaforge", version: "9.9.9" })) },
    { name: "LocaForge/src/new.mjs", data: Buffer.from("export const x = 1;\n") },
    { name: "LocaForge/LocaForge.exe", data: Buffer.from("MZ-new") },
    { name: "LocaForge/projects/123/game.json", data: Buffer.from("{\"from\":\"the release\"}") },
    { name: "LocaForge/prefs.json", data: Buffer.from("{\"from\":\"the release\"}") },
    { name: "LocaForge/configs/plugins/games/1.json", data: Buffer.from("{\"shipped\":true}") },
    { name: "LocaForge/configs/plugins/games/2.json", data: Buffer.from("{\"shipped\":true}") },
  ]);
  zipBuf = fs.readFileSync(tmpZip);
  zipSha = crypto.createHash("sha256").update(zipBuf).digest("hex");
  srv = http.createServer((req, res) => {
    if (req.url === "/repos/LocaForgeUA/LocaForge/releases/latest") {
      hits++;
      res.writeHead(latest.status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(latest.body || {}));
    }
    if (req.url === "/dl/LocaForge-9.9.9-portable.zip") { res.writeHead(200, { "Content-Length": zipBuf.length }); return res.end(zipBuf); }
    if (req.url === "/dl/good.sha256") { res.writeHead(200); return res.end(`${zipSha}  LocaForge-9.9.9-portable.zip\n`); }
    if (req.url === "/dl/bad.sha256") { res.writeHead(200); return res.end("0".repeat(64)); }
    res.writeHead(404); res.end();
  });
  await listenLoopback(srv);
  base = `http://127.0.0.1:${srv.address().port}`;
  process.env.LOCAFORGE_UPDATE_API = base;
});
after(() => { srv?.close(); delete process.env.LOCAFORGE_UPDATE_API; fs.rmSync(tmp, { recursive: true, force: true }); });

const assets = (sum = "good") => [
  { name: "LocaForge-9.9.9-portable.zip", size: 0, browser_download_url: `${base}/dl/LocaForge-9.9.9-portable.zip` },
  { name: "LocaForge-9.9.9-portable.zip.sha256", size: 0, browser_download_url: `${base}/dl/${sum}.sha256` },
  { name: "notes.txt", size: 1, browser_download_url: `${base}/dl/notes.txt` },
];

test("versions: numbers as numbers, a pre-release before its release, a v prefix ignored", () => {
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareVersions("v1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0-beta.10", "1.0.0-beta.2"), 1);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.equal(compareVersions("0.9.0", "0.9.1"), -1);
});

test("the check: a newer release with its build and hash; kept for a day unless forced; no release; offline", async () => {
  const root = mkRoot("check");
  resetUpdateCache(); hits = 0;
  latest = { status: 200, body: release("v9.9.9", assets()) };
  const r = await checkUpdate({ root, now: 1000 });
  assert.equal(r.current, "0.9.0");
  assert.equal(r.latest, "9.9.9");
  assert.equal(r.newer, true);
  assert.equal(r.asset.name, "LocaForge-9.9.9-portable.zip");
  assert.match(r.asset.sha256Url, /good\.sha256$/);
  assert.match(r.notes, /Що нового/);
  assert.equal(hits, 1);
  await checkUpdate({ root, now: 1000 + 3600e3 });                  // an hour later: from the cache
  assert.equal(hits, 1, "checked once a day");
  resetUpdateCache();                                              // a new process reads update/last-check.json
  assert.equal((await checkUpdate({ root, now: 1000 + 7200e3 })).latest, "9.9.9");
  assert.equal(hits, 1);
  await checkUpdate({ root, now: 1000 + 7200e3, force: true });   // the user's button
  assert.equal(hits, 2);
  latest = { status: 404, body: { message: "Not Found" } };
  const none = await checkUpdate({ root, force: true });
  assert.equal(none.latest, null);
  assert.equal(none.newer, false);
  latest = { status: 403, body: { message: "rate limited" } };
  const off = await checkUpdate({ root, force: true });
  assert.match(off.error, /403/);
  assert.equal(off.current, "0.9.0");
  resetUpdateCache();
});

test("the download: SHA-256 checked, unpacked, its version checked → waiting for a restart; a bad hash leaves nothing", { skip: !WIN && "unpacking a zip needs Windows' tar" }, async () => {
  const root = mkRoot("dl");
  resetUpdateCache();
  latest = { status: 200, body: release("v9.9.9", assets("bad")) };
  await assert.rejects(downloadUpdate({ root, info: await checkUpdate({ root, force: true }) }), /damaged/);
  assert.equal(pendingUpdate(root), null);
  assert.deepEqual(fs.readdirSync(path.join(root, "update")).filter((n) => n !== "last-check.json"), []);
  latest = { status: 200, body: release("v9.9.9", assets("good")) };
  const pct = [];
  const r = await downloadUpdate({ root, info: await checkUpdate({ root, force: true }), onProgress: (p) => pct.push(p) });
  assert.deepEqual(r, { ready: true, version: "9.9.9" });
  assert.equal(pct.at(-1), 100);
  assert.equal(pendingUpdate(root).version, "9.9.9");
  latest = { status: 200, body: release("v9.9.9", [assets()[0]]) };   // no .sha256 next to the build
  await assert.rejects(downloadUpdate({ root, info: await checkUpdate({ root, force: true }) }), /sha256/);
  resetUpdateCache();
});

test("a copy that fails part-way (a full disk) puts the app back as it was and keeps the update waiting (DEF-199)", () => {
  const root = mkRoot("apply-fail");
  fs.writeFileSync(path.join(root, "LocaForge.exe"), "MZ-old");
  const stage = path.join(root, "update", "stage", "LocaForge");
  for (const [rel, data] of [["serve.mjs", "// new\n"], ["package.json", JSON.stringify({ version: "9.9.9" })], ["LocaForge.exe", "MZ-new"],
    ["src/a.mjs", "export const a = 1;\n"], ["src/b.mjs", "export const b = 1;\n"], ["configs/plugins/games/2.json", "{}"]]) {
    fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
    fs.writeFileSync(path.join(stage, rel), data);
  }
  fs.writeFileSync(path.join(root, "update", "ready.json"), JSON.stringify({ version: "9.9.9", dir: "stage/LocaForge" }));
  let busy = true;
  const copy = (from, to) => {
    if (busy && path.basename(to) === "LocaForge.exe" && fs.existsSync(to)) { busy = false; throw Object.assign(new Error("busy"), { code: "EBUSY" }); }
    if (path.basename(to) === "b.mjs") throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    fs.copyFileSync(from, to);
  };
  assert.throws(() => applyUpdate({ root, copy }), (e) => e.code === "ENOSPC" && /put back/.test(e.message));
  assert.equal(currentVersion(root), "0.9.0", "package.json is the old one again");
  assert.equal(fs.readFileSync(path.join(root, "serve.mjs"), "utf8"), "// old\n");
  assert.equal(fs.readFileSync(path.join(root, "LocaForge.exe"), "utf8"), "MZ-old");
  assert.ok(!fs.existsSync(path.join(root, "src", "a.mjs")), "a file the update added is gone");
  assert.ok(!fs.existsSync(path.join(root, "src", "b.mjs")));
  assert.ok(!fs.existsSync(path.join(root, "configs", "plugins", "games", "2.json")));
  assert.ok(pendingUpdate(root), "the update still waits: Restart can try again");
  assert.ok(!fs.existsSync(path.join(root, "update", "rollback")), "the copies of the old files are gone");
  // tried again with room: it goes in
  const r = applyUpdate({ root });
  assert.equal(r.version, "9.9.9");
  assert.equal(fs.readFileSync(path.join(root, "src", "b.mjs"), "utf8"), "export const b = 1;\n");
  assert.ok(!fs.existsSync(path.join(root, "update", "rollback")));
});

test("the copy over the app: the user's data untouched, their configs kept, a busy exe renamed and cleaned up at the next start", () => {
  const root = mkRoot("apply");
  // what the user has
  fs.mkdirSync(path.join(root, "projects", "123"), { recursive: true });
  fs.writeFileSync(path.join(root, "projects", "123", "game.json"), "{\"mine\":true}");
  fs.writeFileSync(path.join(root, "prefs.json"), "{\"mine\":true}");
  fs.mkdirSync(path.join(root, "configs", "plugins", "games"), { recursive: true });
  fs.writeFileSync(path.join(root, "configs", "plugins", "games", "1.json"), "{\"diagnosed\":true}");
  fs.writeFileSync(path.join(root, "LocaForge.exe"), "MZ-old");
  // a staged build, as downloadUpdate leaves it
  const stage = path.join(root, "update", "stage", "LocaForge");
  for (const [rel, data] of [["serve.mjs", "// new\n"], ["package.json", JSON.stringify({ version: "9.9.9" })], ["src/new.mjs", "export const x = 1;\n"],
    ["LocaForge.exe", "MZ-new"], ["projects/123/game.json", "{\"from\":\"the release\"}"], ["prefs.json", "{\"from\":\"the release\"}"],
    ["configs/plugins/games/1.json", "{\"shipped\":true}"], ["configs/plugins/games/2.json", "{\"shipped\":true}"]]) {
    fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true });
    fs.writeFileSync(path.join(stage, rel), data);
  }
  fs.writeFileSync(path.join(root, "update", "ready.json"), JSON.stringify({ version: "9.9.9", dir: "stage/LocaForge" }));
  // Windows won't overwrite the running LocaForge.exe — once
  let busy = true;
  const copy = (from, to) => {
    if (busy && path.basename(to) === "LocaForge.exe" && fs.existsSync(to)) { busy = false; throw Object.assign(new Error("busy"), { code: "EBUSY" }); }
    fs.copyFileSync(from, to);
  };
  const r = applyUpdate({ root, copy });
  assert.equal(r.version, "9.9.9");
  assert.deepEqual(r.renamed, ["LocaForge.exe"]);
  assert.equal(currentVersion(root), "9.9.9");
  assert.equal(fs.readFileSync(path.join(root, "serve.mjs"), "utf8"), "// new\n");
  assert.ok(fs.existsSync(path.join(root, "src", "new.mjs")));
  assert.equal(fs.readFileSync(path.join(root, "LocaForge.exe"), "utf8"), "MZ-new");
  assert.equal(fs.readFileSync(path.join(root, "LocaForge.exe.old"), "utf8"), "MZ-old");
  assert.equal(fs.readFileSync(path.join(root, "projects", "123", "game.json"), "utf8"), "{\"mine\":true}", "projects untouched");
  assert.equal(fs.readFileSync(path.join(root, "prefs.json"), "utf8"), "{\"mine\":true}", "prefs untouched");
  assert.equal(fs.readFileSync(path.join(root, "configs", "plugins", "games", "1.json"), "utf8"), "{\"diagnosed\":true}", "the user's config wins");
  assert.equal(fs.readFileSync(path.join(root, "configs", "plugins", "games", "2.json"), "utf8"), "{\"shipped\":true}", "a new config arrives");
  assert.equal(pendingUpdate(root), null);
  assert.ok(!fs.existsSync(path.join(root, "update", "stage")));
  assert.throws(() => applyUpdate({ root }), /no update/);
  cleanupAfterUpdate(root);                                        // the next start
  assert.ok(!fs.existsSync(path.join(root, "LocaForge.exe.old")));
  assert.ok(fs.existsSync(path.join(root, "LocaForge.exe")));
});
