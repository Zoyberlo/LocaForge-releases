// Settings → About: what the user (or a bug report) needs to know about this install — versions, where the server
// listens and why there, where the app keeps its folders. Soft everywhere: a missing Python is a fact, not an error.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, pythonCommands } from "./util.mjs";
import { DEFAULT_PORT } from "./port.mjs";
import { SOURCE_URL } from "./update.mjs";
import { PLUGINS_DIR } from "../plugins/load.mjs";

const PY_PROBE = [
  "import sys, json",
  "try:",
  "    import UnityPy; u = UnityPy.__version__",
  "except Exception:",
  "    u = None",
  "print(json.dumps({'version': sys.version.split()[0], 'unitypy': u, 'exe': sys.executable}))",
].join("\n");

let pyInfo = null;
/** Probe again on the next call — after Python was installed or removed on demand (python.mjs). */
export function resetPythonInfo() { pyInfo = null; }
/** { version, unitypy, exe } of the Python the tools would use (util.mjs runPyScript skips one without UnityPy, so the
 *  first WITH it; else the first that runs — to show what was found), or null — probed once per process. */
export function pythonInfo() {
  if (pyInfo) return pyInfo;
  const cmds = pythonCommands();
  pyInfo = new Promise((resolve) => {
    let first = null;
    const attempt = (i) => {
      if (i >= cmds.length) return resolve(first);
      let out = "", settled = false;
      const next = (v) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (v?.unitypy) return resolve(v);
        first ??= v || null;
        attempt(i + 1);
      };
      const cp = spawn(cmds[i], ["-c", PY_PROBE], { windowsHide: true });
      const timer = setTimeout(() => { try { cp.kill(); } catch { /* gone */ } next(); }, 15000);
      cp.stdout.on("data", (d) => (out += d));
      cp.on("error", () => next());                                   // not this command — try the next one
      cp.on("close", (code) => {
        if (code !== 0) return next();
        try { next(JSON.parse(out.trim().split("\n").pop())); } catch { next(); }
      });
    };
    attempt(0);
  });
  return pyInfo;
}

export async function aboutInfo(ctx = {}) {
  let version = "", license = "";
  try { ({ version = "", license = "" } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))); } catch { /* soft */ }
  return {
    version, license, source: SOURCE_URL,                          // free software: the licence and where the code is
    build: ctx.version || "", node: process.versions.node, platform: process.platform, arch: process.arch,
    port: ctx.port || null, defaultPort: DEFAULT_PORT, portFromEnv: !!process.env.LOCAFORGE_PORT,
    portSkipped: (ctx.portSkipped || []).map((s) => ({ port: s.port, code: s.code })),   // EACCES = reserved by Windows
    python: await pythonInfo(),
    dirs: { root: ROOT, logs: path.join(ROOT, "logs"), plugins: PLUGINS_DIR, projects: path.join(ROOT, "projects") },
  };
}
