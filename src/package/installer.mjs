// The player package's installer (tools/lfsetup.cs → tools/lfsetup.exe): built with the .NET Framework csc when the exe
// is missing or older than its source, like tools/pickfolder.cs (tools/*.exe is git-ignored; the portable build ships
// the exe, scripts/build.ps1). Windows only — csc is a .NET Framework tool; null elsewhere or when it can't be built.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT } from "../root.mjs";
import { findCsc } from "../unreal/csc.mjs";

export const SETUP_CS = path.join(ROOT, "tools", "lfsetup.cs");
export const SETUP_EXE = path.join(ROOT, "tools", "lfsetup.exe");
export const SETUP_NAME = "Встановити українську.exe";      // its name inside a package

const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

/** tools/lfsetup.exe, built when needed → its path, or throws with the reason. */
export function setupExe() {
  if (fs.existsSync(SETUP_EXE) && mtime(SETUP_EXE) >= mtime(SETUP_CS)) return SETUP_EXE;
  const csc = findCsc();
  if (!csc) {
    if (fs.existsSync(SETUP_EXE)) return SETUP_EXE;          // a shipped exe, its source newer (a dev checkout)
    throw new Error("the installer (tools/lfsetup.exe) can only be built on Windows with the .NET Framework");
  }
  const refs = ["System.Web.Extensions.dll", "System.Windows.Forms.dll", "System.Drawing.dll"].map((r) => "/r:" + r);
  // csc writes its errors to STDOUT: the thrown message had only "Command failed" and the empty stderr
  try { execFileSync(csc, ["/nologo", "/codepage:65001", "/target:winexe", "/optimize+", ...refs, "/out:" + SETUP_EXE, SETUP_CS], { stdio: "pipe", windowsHide: true }); }
  catch (e) {
    const why = `${e.stdout || ""}${e.stderr || ""}`.trim().split(/\r?\n/).filter((l) => /error/i.test(l)).slice(0, 5).join("; ");
    throw new Error(`could not build the installer (tools/lfsetup.cs)${why ? `: ${why}` : `: ${e.message}`}`);
  }
  return SETUP_EXE;
}
