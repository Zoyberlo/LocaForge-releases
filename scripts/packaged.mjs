// What scripts/smoke.mjs and scripts/update-check.mjs share: a packaged LocaForge unpacked into a new folder of its own and
// started there like on a user's PC. Nothing of this checkout or of an installed LocaForge is touched: a packaged build keeps
// its projects, settings and logs in its own folder, and LOCAFORGE_PORT keeps it away from a running one.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** Unpack the portable zip into a new folder → { base, app, node }. Its name is like a user's, and worse: a space, Cyrillic, and
 *  letters no Windows code page has together with it (DEF-287 showed only on a PC whose page lacks Cyrillic). */
export function unpackBuild(zip, name = "Моя тека 游戏") {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "lf-build-")), dir = path.join(base, name);
  fs.mkdirSync(dir);
  // Windows' own tar reads a zip; it runs inside the folder, so no Cyrillic goes through its command line
  execFileSync(path.join(process.env.WINDIR, "System32", "tar.exe"), ["-xf", path.resolve(zip)], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  const app = path.join(dir, "LocaForge"), node = path.join(app, "runtime", "node", "node.exe");
  if (!fs.existsSync(node)) throw new Error("the build has no Node of its own");
  return { base, app, node };
}

/** The environment of a user's PC: none of this machine's LOCAFORGE_* settings, plus `extra`. */
export const userEnv = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LOCAFORGE_|GH_TOKEN|GITHUB_TOKEN)/i.test(k))), ...extra });

/** Start `exe` and wait until it answers → { child, about, seconds, log() , gone() }; throws when it doesn't start. */
export async function startBuild(exe, args, { cwd, env, port, timeout = 120000 }) {   // a new exe's first start took 52 s once, the next one 8 s
  const started = Date.now();
  const child = spawn(exe, args, { cwd, env, stdio: args.length ? ["ignore", "pipe", "pipe"] : "ignore", windowsHide: true });
  let log = "", gone = null;
  child.stdout?.on("data", (d) => { log += d; });
  child.stderr?.on("data", (d) => { log += d; });
  child.on("error", (e) => { gone = e.message; });
  child.on("exit", (code) => { gone ??= `it ended with code ${code}`; });
  const run = { child, log: () => log, gone: () => gone };
  const about = await waitAbout(port, { timeout, stop: () => gone });
  if (!about) { stopBuild(run); throw new Error(`${gone ? `it didn't start: ${gone}` : `no answer in ${timeout / 1000} s`}${log ? `\n${log.slice(-2000)}` : ""}`); }
  return { ...run, about, seconds: (Date.now() - started) / 1000 };
}

/** What Settings → About shows, once the server on `port` answers (and `ok(about)` holds), or null. */
export async function waitAbout(port, { timeout = 60000, stop = () => false, ok = () => true } = {}) {
  const until = Date.now() + timeout;
  while (Date.now() < until && !stop()) {
    try { const a = await (await fetch(`http://127.0.0.1:${port}/api/about`, { signal: AbortSignal.timeout(5000) })).json(); if (ok(a)) return a; } catch { /* not yet */ }
    await sleep(250);
  }
  return null;
}

/** End what was started here, by its own process id only. */
export function stopBuild(run) {
  if (run?.child?.pid && run.child.exitCode === null) spawnSync("taskkill", ["/PID", String(run.child.pid), "/T", "/F"], { stdio: "ignore" });
}

export async function removeBuild(base) {
  await sleep(300);
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log(`left behind: ${base} (${e.code})`); }
}
