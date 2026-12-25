// Unpacking an archive with the system's tar. Windows' own (bsdtar, Windows 10+) reads zip too; it is named by its full path,
// because Git's GNU tar earlier on PATH can't read a zip and takes "C:\…" for host:file.
//
// Windows' tar reads its command line in the PC's ANSI code page: a folder whose name has letters that page lacks (Cyrillic on
// an English Windows) reaches it as "??? ????" and nothing is found (DEF-287, found on GitHub's machine 2026-12-25; the
// author's PC has code page 1251 and never showed it). So tar runs INSIDE the folder and gets names relative to it.
import fs from "node:fs";
import path from "node:path";

export function systemTar() {
  if (process.platform !== "win32") return "tar";
  const t = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return fs.existsSync(t) ? t : "tar";
}

/** How to unpack `archive` into the existing folder `dir`: execFileSync(cmd, args, opts) or spawn(…). Keep the archive in
 *  `dir` or beside it, so that no name of the folders above is needed. */
export function unpackCall(archive, dir) {
  const rel = path.relative(dir, archive).split(path.sep).join("/");
  return { cmd: systemTar(), args: ["-xf", path.isAbsolute(rel) || rel.startsWith(".") ? rel : `./${rel}`], opts: { cwd: dir, windowsHide: true } };
}
