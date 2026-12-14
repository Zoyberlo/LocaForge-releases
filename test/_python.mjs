// Shared by tests that drive tools/*.py helpers (not a test file itself: no ".test." in the name).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const OWN = path.join(TOOLS, "python", process.platform === "win32" ? "python.exe" : "bin/python3");   // installed on demand (F1)

/** A Python ≥ 3.8 on this machine (LocaForge's own, then LOCAFORGE_PYTHON, like the server), or undefined → skip the test. */
export const PY = [fs.existsSync(OWN) && OWN, process.env.LOCAFORGE_PYTHON, "python3", "python", "py"].filter(Boolean)
  .find((c) => spawnSync(c, ["-c", "import sys; assert sys.version_info >= (3, 8)"], { windowsHide: true }).status === 0);

/** That Python can import UnityPy (the Unity extractor's dependency) — tests of the bundle readers need it; a CI box
 *  has Python but not UnityPy, so those tests skip there instead of failing. */
export const UNITYPY = !!PY && spawnSync(PY, ["-c", "import UnityPy"], { windowsHide: true }).status === 0;

/** Runs `code` with tools/ importable; the script must print one JSON value. */
export function py(code) {
  const r = spawnSync(PY, ["-X", "utf8", "-c", `import sys, json; sys.path.insert(0, ${JSON.stringify(TOOLS)})\n${code}`],
    { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}
