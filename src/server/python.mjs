// Python for Unity games, on demand (roadmap F). Only the Unity tools (tools/*.py on UnityPy) need Python, so the package
// no longer carries it (~60 MB): the first Unity game asks, and one click installs python.org's embeddable Python into
// tools/python/ (gitignored, like tools/media/) with UnityPy + py7zr from PyPI. A Python the launcher found
// (LOCAFORGE_PYTHON — an older package's runtime/python), or one on PATH that has UnityPy, counts as well.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { LOCAL_PYTHON_DIR as PY_DIR, localPythonExe, NEED_PYTHON } from "./util.mjs";
import { downloadFile } from "../download.mjs";
import { pins } from "../pins.mjs";
import { pythonInfo, resetPythonInfo } from "./about.mjs";

export const PY_VERSION = "3.12.8";
export { PY_DIR, NEED_PYTHON };
const WIN = process.platform === "win32";
const PACKAGES = ["UnityPy", "py7zr"];                 // + TypeTreeGeneratorAPI, best effort (IL2CPP games without type trees)

/** The on-demand Python's interpreter, when it has been installed (util.mjs puts it in the tools' Python list). */
export const localPython = localPythonExe;

/** { ready, version, unitypy, exe, local, installable, offer } — ready = a Python that can import UnityPy; local = it is
 *  the one LocaForge installed (Settings → About can remove it); offer = the Python version an install brings. */
export async function pythonStatus() {
  const info = await pythonInfo();
  const exe = info?.exe || null, mine = localPython();
  return { ready: !!info?.unitypy, version: info?.version || null, unitypy: info?.unitypy || null, exe,
    local: !!mine && !!exe && under(exe, PY_DIR), installed: !!mine,
    installable: WIN || canVenv(), offer: WIN ? PY_VERSION : null, platform: process.platform };
}
export async function pythonReady() { return !!(await pythonInfo())?.unitypy; }

const under = (p, dir) => { const a = path.resolve(p), b = path.resolve(dir) + path.sep; return WIN ? a.toLowerCase().startsWith(b.toLowerCase()) : a.startsWith(b); };
// a cancelled pip may leave a child holding a file for a moment: retry, and never let the cleanup hide the real error
const rmQuiet = (p) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left for the next install */ } };
let venv = null;                                       // Linux / macOS: can the system python3 make a venv (asked once)
function canVenv() {
  if (venv === null) { try { execFileSync("python3", ["-m", "venv", "--help"], { stdio: "ignore", timeout: 15000 }); venv = true; } catch { venv = false; } }
  return venv;
}

function run(exe, args, { signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const cp = spawn(exe, args, { windowsHide: true, signal });
    let err = "";
    cp.stdout.on("data", (d) => onLine?.(String(d)));
    cp.stderr.on("data", (d) => { err += d; onLine?.(String(d)); });
    cp.on("error", reject);
    const what = args[0] === "-m" ? args.slice(1, 3).join(" ") : args[0] === "-c" ? "python -c" : path.basename(args[0]);   // "pip install"
    cp.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed: ${err.trim().slice(-300)}`))));
  });
}

/** The embeddable Python's ._pth with `import site` turned on (site-packages, where pip installs, joins sys.path). Line by
 *  line: a /m regex's ^ also matches after a lone \r, and \s* then ate the line break — "import site" landed inside
 *  the comment line above it and pip was never found. */
export function enableSite(pth) {
  return String(pth).split(/\r?\n/).map((l) => (/^\s*#\s*import\s+site\s*$/.test(l) ? "import site" : l)).join("\r\n");
}
// Windows' own tar (bsdtar, Windows 10+) reads zip; a GNU tar earlier on PATH (Git's usr\bin) does not
const winTar = () => { const t = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"); return fs.existsSync(t) ? t : "tar"; };

/** Install Python + the Unity packages. Windows: the embeddable zip (python.org) unpacked into tools/python.new, `import
 *  site` turned on, pip bootstrapped (get-pip.py), the packages installed, UnityPy imported once — then swapped in as
 *  tools/python. Linux / macOS: a venv from the system python3. `onProgress(percent, step)`; `signal` cancels. */
export async function installPython({ onProgress = () => {}, signal } = {}) {
  const tmp = PY_DIR + ".new";
  rmQuiet(tmp);
  try {
    let exe;
    if (WIN) {
      fs.mkdirSync(tmp, { recursive: true });
      const zip = path.join(tmp, "python-embed.zip");
      // refused unless it is the pinned file (src/pins.json `python` — its size and python.org's checksum; a pin of another
      // version is not this file's)
      const url = `https://www.python.org/ftp/python/${PY_VERSION}/python-${PY_VERSION}-embed-amd64.zip`, pz = pins().python;
      await downloadFile(url, zip, { signal, expect: pz?.version === PY_VERSION && pz.url === url ? pz : null,
        onProgress: (got, total) => onProgress(total ? Math.round((got / total) * 20) : 5, "python") });
      execFileSync(winTar(), ["-xf", zip, "-C", tmp], { windowsHide: true });
      fs.rmSync(zip, { force: true });
      const pth = fs.readdirSync(tmp).find((f) => /^python\d+\._pth$/i.test(f));
      if (!pth) throw new Error("the embeddable Python has no ._pth file");
      const pthFile = path.join(tmp, pth);
      fs.writeFileSync(pthFile, enableSite(fs.readFileSync(pthFile, "utf8")));
      exe = path.join(tmp, "python.exe");
      const getPip = path.join(tmp, "get-pip.py");
      // get-pip.py at a pinned pypa/get-pip commit, refused unless it is that file (src/pins.json `getPip`, DEF-186)
      const gp = pins().getPip;
      await downloadFile(gp?.url || "https://bootstrap.pypa.io/get-pip.py", getPip, { signal, expect: gp || null });
      onProgress(30, "pip");
      await run(exe, [getPip, "--no-warn-script-location"], { signal });
      fs.rmSync(getPip, { force: true });
    } else {
      onProgress(10, "venv");
      await run("python3", ["-m", "venv", tmp], { signal });
      exe = path.join(tmp, "bin", "python3");
    }
    onProgress(40, "packages");
    // setuptools + wheel first: some of UnityPy's dependencies ship only an sdist (scripts/build.ps1 found it out)
    await run(exe, ["-m", "pip", "install", "--no-warn-script-location", "setuptools", "wheel"], { signal });
    let n = 0;
    await run(exe, ["-m", "pip", "install", "--no-warn-script-location", ...PACKAGES], { signal,
      onLine: (s) => { if (/Collecting|Downloading|Installing/.test(s)) onProgress(Math.min(90, 45 + ++n), "packages"); } });
    try { await run(exe, ["-m", "pip", "install", "--no-warn-script-location", "TypeTreeGeneratorAPI"], { signal }); } catch { /* best effort */ }
    await run(exe, ["-c", "import UnityPy"], { signal });
    // the old one aside first, then the new one in: a locked python.exe made the delete throw half-way and the catch below
    // deleted the new one too — no Python at all (inventory 34)
    const aside = `${PY_DIR}.old`;
    rmQuiet(aside);
    if (fs.existsSync(PY_DIR)) fs.renameSync(PY_DIR, aside);
    try { fs.renameSync(tmp, PY_DIR); }
    catch (e) { try { fs.renameSync(aside, PY_DIR); } catch { /* left aside */ } throw e; }
    rmQuiet(aside);
    resetPythonInfo();
    onProgress(100, "done");
    return pythonStatus();
  } catch (e) {
    rmQuiet(tmp);
    throw e;
  }
}

/** Remove the on-demand Python (Settings → About). Throws when a file is still in use (a Unity tool running). */
export function removePython() {
  try { fs.rmSync(PY_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
  finally { resetPythonInfo(); }
}
