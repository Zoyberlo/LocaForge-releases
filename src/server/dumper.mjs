// Compile + install the AssetBundle-dump BepInEx plugin (tools/bundledumper/BundleDumper.cs) into a Mono
// game. Reuses the shared .NET-Framework csc locator (no downloads). Mono only — the plugin references
// UnityEngine assemblies from the game's Managed/ folder (absent on IL2CPP).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ROOT } from "../root.mjs";
import { findCsc } from "../unreal/csc.mjs";

const SRC = path.join(ROOT, "tools", "bundledumper", "BundleDumper.cs");

/** Returns { ok, dumpDir } or { error }. `gameDir` = the game root, `dataDir` = <game>_Data. */
export function installDumper(gameDir, dataDir) {
  const managed = path.join(dataDir, "Managed");
  if (!fs.existsSync(managed)) return { error: "Bundle-dump needs a Mono game (no Managed/ folder — this is IL2CPP)." };
  const core = path.join(gameDir, "BepInEx", "core");
  if (!fs.existsSync(path.join(core, "BepInEx.dll"))) return { error: "Install the BepInEx runtime first (the game page's Install button)." };
  const csc = findCsc();
  if (!csc) return { error: "no .NET Framework csc found to compile the plugin" };

  const maybe = (p) => (fs.existsSync(p) ? [p] : []);
  const refs = [
    path.join(core, "BepInEx.dll"),
    path.join(core, "0Harmony.dll"),
    ...maybe(path.join(managed, "UnityEngine.CoreModule.dll")),
    ...maybe(path.join(managed, "UnityEngine.AssetBundleModule.dll")),
    ...maybe(path.join(managed, "UnityEngine.dll")),
    ...maybe(path.join(managed, "netstandard.dll")),
  ].filter((p) => fs.existsSync(p));

  const pluginsDir = path.join(gameDir, "BepInEx", "plugins");
  try { fs.mkdirSync(pluginsDir, { recursive: true }); } catch { /* */ }
  const out = path.join(pluginsDir, "LocaForgeBundleDumper.dll");
  try {
    execFileSync(csc, ["/nologo", "/target:library", "/optimize+", "/out:" + out, ...refs.map((r) => "/reference:" + r), SRC], { stdio: "pipe" });
    if (!fs.existsSync(out)) return { error: "compile produced no dll" };
    return { ok: true, dumpDir: path.join(gameDir, "BepInEx", "loca_dump"), plugin: out };
  } catch (e) {
    return { error: "compile failed: " + String(e.stderr || e.message || e).slice(-500) };
  }
}

/** Remove the installed dumper plugin (leaves the dumped bundles). */
export function uninstallDumper(gameDir) {
  try { fs.rmSync(path.join(gameDir, "BepInEx", "plugins", "LocaForgeBundleDumper.dll"), { force: true }); return { ok: true }; }
  catch (e) { return { error: String(e?.message || e) }; }
}
