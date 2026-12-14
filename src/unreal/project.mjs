// Which folder under an Unreal game's root is the game. A UE4 / 5 game is `<root>/<Project>/Content/Paks` (+ `Engine/`),
// but some ship other UE programs beside it, each with paks, `.locres` and fonts of its own: Deep Rock Galactic: Rogue
// Core's `BugReportClient/` (first by name), Persona 3 Reload's `Artbook/P3R_Artbook/` and `Soundtrack/P3R_Soundtrack/`.
// Shared by the pak readers (pakextract.mjs gamePaks) and the detection (src/detect/engine.mjs), so both name the same
// folder. Zero dependencies, soft: an unreadable folder is an empty one.
import fs from "node:fs";
import path from "node:path";

const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** The game's own project among `<root>/<X>/Content/Paks` (not `Engine`) → { project, projectDir, paksDir } | null. Of
 *  several, the first by: not a crash / bug reporter by name → its `Binaries/Win64` holds a `*-Shipping.exe` → the root's
 *  launcher exe bears its name → the most pak bytes. */
export function findGameProject(root) {
  const found = [];
  for (const e of list(root)) {
    if (e.toLowerCase() === "engine") continue;
    const paksDir = path.join(root, e, "Content", "Paks");
    if (isDir(paksDir)) found.push({ project: e, projectDir: path.join(root, e), paksDir });
  }
  if (found.length < 2) return found[0] || null;
  const rootExes = new Set(list(root).filter((n) => /\.exe$/i.test(n)).map((n) => n.replace(/\.exe$/i, "").toLowerCase()));
  const bytes = (dir) => list(dir).reduce((n, f) => { try { return n + fs.statSync(path.join(dir, f)).size; } catch { return n; } }, 0);
  const rank = (c) => [
    /crash|bugreport/i.test(c.project) ? 0 : 1,
    list(path.join(c.projectDir, "Binaries", "Win64")).some((n) => /-Shipping\.exe$/i.test(n)) ? 1 : 0,
    rootExes.has(c.project.toLowerCase()) ? 1 : 0,
    bytes(c.paksDir),
  ];
  const ranked = found.map((c) => [rank(c), c]).sort(([a], [b]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i]; return 0; });
  return ranked[0][1];
}

/** The folders whose paks are the game's: its project folder and the root's `Engine/` — or, with no project folder
 *  found, the root itself (every pak under it, as before). */
export function gamePakRoots(root) {
  const proj = findGameProject(root);
  if (!proj) return [root];
  const engine = list(root).find((e) => e.toLowerCase() === "engine" && isDir(path.join(root, e)));
  return engine ? [proj.projectDir, path.join(root, engine)] : [proj.projectDir];
}
