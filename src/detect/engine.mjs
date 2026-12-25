// Detect the game engine and, for Unity, its version and scripting backend.
import fs from "node:fs";
import { exists, isDir, listDir, readHead, path } from "./util.mjs";
import { findGameProject } from "../unreal/project.mjs";

const GDPC = 0x43504447;   // Godot pack magic 'GDPC'

/** Read the Godot version + pack format from a standalone .pck header (or null). */
function readPckHeader(pck) {
  try {
    const fd = fs.openSync(pck, "r");
    const b = Buffer.alloc(20);
    fs.readSync(fd, b, 0, 20, 0); fs.closeSync(fd);
    if (b.readUInt32LE(0) !== GDPC) return null;
    return { format: b.readUInt32LE(4), version: `${b.readUInt32LE(8)}.${b.readUInt32LE(12)}.${b.readUInt32LE(16)}` };
  } catch { return null; }
}

/** True if the exe has a Godot pck appended at EOF (footer: [pck][int64 size]['GDPC']). */
function hasEmbeddedPck(exe) {
  try {
    const fd = fs.openSync(exe, "r");
    const size = fs.fstatSync(fd).size;
    if (size < 12) { fs.closeSync(fd); return false; }
    const tail = Buffer.alloc(12);
    fs.readSync(fd, tail, 0, 12, size - 12);
    fs.closeSync(fd);
    return tail.readUInt32LE(8) === GDPC;   // last 4 bytes = magic
  } catch { return false; }
}

/** Find a Godot game: a standalone .pck (preferred by exe-name match), an embedded pck, or project.godot. */
function findGodotProject(root) {
  const entries = listDir(root);
  // only a pack with Godot's GDPC header: Wwise's sound banks are `.pck` too (inventory 18 #3: Audio.pck made a game "Godot")
  const pcks = entries.filter((e) => e.toLowerCase().endsWith(".pck") && readPckHeader(path.join(root, e)));
  // not the game: an uninstaller, a crash handler, a mod manager (Darkest Dungeon's own folder holds "DD1 Mod Manager.exe",
  // a Godot app with its pck inside — the game read as Godot once the list asked the claim, 2026-12-05)
  const exes = entries.filter((e) => e.toLowerCase().endsWith(".exe") && !/unins|crash|handler|setup|mod.?manager/i.test(e));
  const hasProject = entries.includes("project.godot");
  if (!pcks.length && !hasProject && !exes.length) return null;

  let pck = null, embedded = false;
  let exe = exes[0] ? path.join(root, exes[0]) : null;
  if (pcks.length) {
    // Prefer the .pck whose stem matches an exe (Game.pck ↔ Game.exe). None does: an exe with its own pck appended is
    // the game — a DLC / patch .pck beside it is not (it was taken as the game's text and install target, inventory 6b
    // code-only #9) —, else the first .pck.
    const stem = (n) => n.replace(/\.(pck|exe)$/i, "").toLowerCase();
    const match = pcks.find((p) => exes.some((x) => stem(x) === stem(p)));
    const own = match ? null : exes.find((x) => hasEmbeddedPck(path.join(root, x)));
    if (own) { exe = path.join(root, own); embedded = true; }
    else pck = path.join(root, match || pcks[0]);
  }
  // No standalone pck → maybe it's appended to the exe.
  if (!pck && !embedded && exe) embedded = hasEmbeddedPck(exe);
  if (!pck && !embedded && !hasProject) return null;

  const hdr = pck ? readPckHeader(pck) : null;
  return { pck, exe, embedded, projectGodot: hasProject ? path.join(root, "project.godot") : null, godotVersion: hdr?.version || null, packFormat: hdr?.format || null };
}

/** Score a candidate *_Data dir so we pick the real game (not a launcher / wrong regional build). */
function scoreDataDir(d) {
  let s = 0;
  const name = path.basename(d).toLowerCase();
  const parent = path.basename(path.dirname(d)).toLowerCase();
  const toks = new Set((name + " " + parent).split(/[_\s.+-]+/));
  if (toks.has("launcher") || name.includes("launcher")) s -= 10;                 // launcher, not the game
  if (exists(path.join(d, "globalgamemanagers"))) s += 2;
  if (isDir(path.join(d, "Managed")) || isDir(path.join(d, "il2cpp_data"))) s += 2;
  if (isDir(path.join(d, "StreamingAssets"))) s += 1;
  if (["us", "en", "eng", "english", "global", "ww", "intl", "international", "row"].some((t) => toks.has(t))) s += 2;  // prefer English/global build
  if (["jp", "jpn", "ja", "kr", "kor", "ko", "cn", "zh", "tw", "sea"].some((t) => toks.has(t))) s -= 1;                // de-prioritize other regions
  try { s += Math.min(listDir(d).length, 30) / 30; } catch { /* ignore */ }       // content-size tiebreak
  return s;
}

/** A `*_Data` folder Unity wrote: it has one of the player's own files or folders. Any `*_Data` folder made an Unreal
 *  game's `Saved_Data` "Unity" — Unity's detector comes first (inventory 18 #4). */
function isUnityData(d) {
  if (!isDir(d)) return false;
  return ["globalgamemanagers", "data.unity3d", "mainData", "level0", "resources.assets"].some((f) => exists(path.join(d, f)))
    || ["Managed", "il2cpp_data", "StreamingAssets"].some((f) => isDir(path.join(d, f)));
}

/** Find the game's *_Data folder, handling launchers + multi-region builds (pick the best, not the first). */
export function findUnityDataDir(root) {
  if (path.basename(root).endsWith("_Data") && isUnityData(root)) return root;   // basename: "X_Data\" too (#5)
  const candidates = [];
  for (const e of listDir(root)) {                                   // direct children
    if (e.endsWith("_Data") && isUnityData(path.join(root, e))) candidates.push(path.join(root, e));
  }
  // Launcher/regional layouts nest the real data one level down (<root>/<build>/<X>_Data). Not an extra beside the game:
  // ELDEN RING NIGHTREIGN's `ArtbookOST/… Digital Artbook & Mini Soundtrack_Data` is a Unity app, the game is not (seen
  // 2026-12-05 once the list asked this rule — inventory 18 #2). Nor anything one level down in an Unreal game: Echoes of
  // Aincrad's `Bonus Contents App/` (a Unity art book) made the game "Unity" (DEF-280). Its own Content/Paks says what it is.
  if ((!candidates.length || candidates.every((c) => /launcher/i.test(path.basename(c)))) && !findUnrealProject(root)) {
    for (const e of listDir(root)) {
      const sub = path.join(root, e);
      if (!isDir(sub) || /artbook|soundtrack/i.test(e)) continue;
      for (const e2 of listDir(sub)) {
        if (e2.endsWith("_Data") && isUnityData(path.join(sub, e2))) candidates.push(path.join(sub, e2));
      }
    }
  }
  if (!candidates.length) return null;
  if (candidates.length === 1) return candidates[0];
  return candidates.map((c) => [scoreDataDir(c), c]).sort((a, b) => b[0] - a[0])[0][1];
}

/** Extract the Unity version from binaries (globalgamemanagers / level0). */
function readUnityVersion(dataDir) {
  const re = /(\d{1,4}\.\d+\.\d+(?:[abfpx]\d+)?)/;
  for (const f of ["globalgamemanagers", "data.unity3d", "level0", "globalgamemanagers.assets"]) {
    const head = readHead(path.join(dataDir, f), 4096);
    const m = head.match(re);
    if (m) return m[1];
  }
  return null;
}

/** Find the Unreal project folder (holds Content/Paks) — `<root>/<Project>/Content/Paks`. A game may ship another UE
 *  program beside it with paks of its own (Deep Rock Galactic: Rogue Core's `BugReportClient`, first by name; P3R's
 *  Artbook and Soundtrack): the rule that picks the game's is `../unreal/project.mjs` `findGameProject`, shared with the
 *  pak readers, so the folder detected (and installed into) is the folder the extraction reads (DEF-54). */
const findUnrealProject = findGameProject;

// ---- per-engine CLAIM functions ----
// Each returns its `{engine, <block>}` claim or null. Registered as the built-in engine detectors
// (src/plugins/builtin/*), so the plugin registry drives dispatch and a plugin can add/override an engine.

/** Unity claim: a *_Data folder or UnityPlayer.dll → {engine, unity}. */
export function unityClaim(root) {
  const dataDir = findUnityDataDir(root);
  const hasUnityPlayer = exists(path.join(root, "UnityPlayer.dll"));
  if (!(dataDir || hasUnityPlayer)) return null;
  const evidence = [];
  if (dataDir) evidence.push(`found ${path.basename(dataDir)}/`);
  if (hasUnityPlayer) evidence.push("UnityPlayer.dll");
  let backend = "Unknown";
  // GameAssembly.dll beside the data folder found — a launcher's at the root says nothing of a build in a subfolder (#6)
  const exeDir = dataDir ? path.dirname(dataDir) : root;
  if (exists(path.join(exeDir, "GameAssembly.dll")) || (dataDir && isDir(path.join(dataDir, "il2cpp_data")))) {
    backend = "IL2CPP"; evidence.push("GameAssembly.dll / il2cpp_data → IL2CPP");
  } else if (dataDir && isDir(path.join(dataDir, "Managed"))) {
    backend = "Mono"; evidence.push("Managed/ → Mono");
  }
  const version = dataDir ? readUnityVersion(dataDir) : null;
  if (version) evidence.push(`Unity version: ${version}`);
  const monoMod = backend === "Mono" ? ownMonoMod(dataDir) : [];
  return {
    engine: { name: "Unity", confidence: dataDir && hasUnityPlayer ? "high" : "medium", evidence },
    unity: { dataDir, version, scriptingBackend: backend, ...(monoMod.length ? { ownMonoMod: monoMod } : {}) },
  };
}

/** The MonoMod DLLs a Mono game ships itself (`MonoMod*.dll` in `<Game>_Data/Managed` — Haste 1.3's MonoMod 25.x, for
 *  its Steam Workshop modloader), sorted. LocaForge's Unity install then points Doorstop at BepInEx's own libraries
 *  first (tools/install_runtime.py `game_monomod` — the same rule); the Install tab says what that costs. */
export function ownMonoMod(dataDir) {
  return listDir(path.join(dataDir, "Managed")).filter((f) => /^monomod.*\.dll$/i.test(f)).sort();
}

/** What says "Unreal" about a folder. UE4 / 5: a project's Content/Paks, a *-Shipping.exe (the root or
 *  <Project>/Binaries/Win64), Engine/Binaries/Win64. UE3: a <Game>/CookedPC* folder or Engine/Config/BaseEngine.ini. An
 *  Engine folder alone is NOT enough: NetEase's Messiah has one too (Where Winds Meet — see messiahClaim). */
function unrealMarks(root) {
  const entries = listDir(root);
  const dirs = entries.filter((e) => isDir(path.join(root, e)) && e.toLowerCase() !== "engine");
  const ue = findUnrealProject(root);
  const shipping = entries.some((e) => /-Shipping\.exe$/i.test(e))
    || dirs.some((d) => listDir(path.join(root, d, "Binaries", "Win64")).some((f) => /-Shipping\.exe$/i.test(f)));
  const engineWin64 = isDir(path.join(root, "Engine", "Binaries", "Win64"));
  let cooked = null;
  for (const d of dirs) { const c = listDir(path.join(root, d)).find((x) => /^CookedPC/i.test(x) && isDir(path.join(root, d, x))); if (c) { cooked = { game: d, dir: c }; break; } }
  const baseIni = exists(path.join(root, "Engine", "Config", "BaseEngine.ini"));
  return { ue, shipping, engineWin64, cooked, baseIni, ue3: !ue && !shipping && !engineWin64 && !!(cooked || baseIni) };
}

/** Unreal claim → {engine, unreal}: UE4 / 5 with its project and packaging; UE3 as `unreal.generation: 3` with its game
 *  folder and Localization/ (text in .int files and .upk packages — read by nothing here yet). */
export function unrealClaim(root) {
  const m = unrealMarks(root);
  const { ue, shipping } = m;
  if (!(ue || shipping || m.engineWin64 || m.ue3)) return null;
  if (m.ue3) {
    const gameDir = m.cooked ? path.join(root, m.cooked.game) : null;
    const loc = gameDir && isDir(path.join(gameDir, "Localization")) ? path.join(gameDir, "Localization") : null;
    const why = m.cooked ? `${m.cooked.game}/${m.cooked.dir}` : "Engine/Config/BaseEngine.ini";
    return { engine: { name: "Unreal", confidence: "high", evidence: [`Unreal Engine 3 layout (${why})`] }, unity: null,
      unreal: { generation: 3, gameDir, localizationDir: loc } };
  }
  const evidence = [`Unreal layout (${ue ? "Content/Paks" : shipping ? "*-Shipping.exe" : "Engine/Binaries/Win64"})`];
  let unreal = null;
  if (ue) {
    const paks = listDir(ue.paksDir).filter((f) => /\.(pak|utoc)$/i.test(f));
    const hasIo = paks.some((f) => /\.utoc$/i.test(f));
    const hasPak = paks.some((f) => /\.pak$/i.test(f));
    unreal = {
      project: ue.project, projectDir: ue.projectDir, paksDir: ue.paksDir,
      packaging: hasIo && hasPak ? "pak+iostore" : hasIo ? "iostore" : "pak",
    };
    evidence.push(`project ${ue.project}/ · ${unreal.packaging}`);
  }
  return { engine: { name: "Unreal", confidence: ue || shipping ? "high" : "medium", evidence }, unity: null, unreal };
}

/** Godot claim: a standalone/embedded .pck or project.godot → {engine, godot}. */
export function godotClaim(root) {
  const godot = findGodotProject(root);
  if (!godot) return null;
  const evidence = [];
  if (godot.pck) evidence.push(`found ${path.basename(godot.pck)}`);
  else if (godot.embedded) evidence.push(`.pck embedded in ${path.basename(godot.exe)}`);
  if (godot.projectGodot) evidence.push("project.godot");
  if (godot.godotVersion) evidence.push(`Godot ${godot.godotVersion}`);
  return {
    engine: { name: "Godot", confidence: godot.pck || godot.embedded ? "high" : "medium", evidence },
    unity: null, godot,
  };
}

// ---- fast file-signature tags for the game list (no full analysis) ----
// The list's tags follow the claims' own rules — a nested `Build/G_Data`, an exe with its pck inside were missing from the
// list, a FILE named `x_Data` was "Unity" (inventory 18 #2).
export function quickUnity(dir) { return findUnityDataDir(dir) || exists(path.join(dir, "UnityPlayer.dll")) ? "Unity" : null; }
export function quickUnreal(dir) { const m = unrealMarks(dir); return m.ue || m.shipping || m.engineWin64 || m.ue3 ? "Unreal" : null; }

/** NetEase Messiah (Where Winds Meet: its exe is built from "messiah_src"): .mpk packs + Engine/Binaries/Win64r. It has an
 *  Engine folder, which once made it "Unreal"; recognized only to name it — LocaForge reads none of its text. */
export function messiahClaim(root) {
  if (!listDir(root).some((e) => /\.mpk$/i.test(e)) || !isDir(path.join(root, "Engine", "Binaries", "Win64r"))) return null;
  return { engine: { name: "Messiah", confidence: "high", evidence: [".mpk packs + Engine/Binaries/Win64r (NetEase Messiah)"] }, unity: null };
}
export function quickMessiah(dir) { return messiahClaim(dir) ? "Messiah" : null; }
export function quickGodot(dir) { return findGodotProject(dir) ? "Godot" : null; }

/** Registry-free fallback (Unity→Unreal→Godot). analyze.mjs uses the plugin registry instead; this stays
 *  for any direct/legacy caller and as the reference order the built-in detectors are registered in. */
export function detectEngine(root) {
  return unityClaim(root) || unrealClaim(root) || godotClaim(root) || messiahClaim(root)
    || { engine: { name: "Unknown", confidence: "low", evidence: ["engine not recognized"] }, unity: null };
}
