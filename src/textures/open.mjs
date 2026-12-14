// Stage E: the user's copy of a texture opened in an outside editor, or shown in its folder. Windows: the file's "Edit"
// verb (Paint for a PNG unless the user set another editor), else its default program; the folder with the file
// selected. The path goes to PowerShell through the environment — never inside a command string.
import { spawn } from "node:child_process";
import path from "node:path";

function detached(cmd, args, env) {
  const cp = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, ...(env ? { env: { ...process.env, ...env } } : {}) });
  cp.on("error", () => {});
  cp.unref();
}

/** Open `file` for editing in the system's image editor. */
export function openInEditor(file) {
  if (process.platform === "win32") {
    detached("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "try { Start-Process -FilePath $env:LF_OPEN_FILE -Verb Edit -ErrorAction Stop } catch { Start-Process -FilePath $env:LF_OPEN_FILE }"],
    { LF_OPEN_FILE: file });
  } else detached(process.platform === "darwin" ? "open" : "xdg-open", [file]);
}

/** Show `file` in its folder (selected where the system can). */
export function revealFile(file) {
  if (process.platform === "win32") detached("explorer", [`/select,${file}`]);
  else if (process.platform === "darwin") detached("open", ["-R", file]);
  else detached("xdg-open", [path.dirname(file)]);
}
