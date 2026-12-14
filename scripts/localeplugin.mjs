// Build the separate locale's plugin for Unity IL2CPP games (roadmap U3, IL2CPP): tools/localeplugin/il2cpp, a BepInEx 6
// plugin built ONCE here with the .NET SDK — offline (the project's nuget.config clears every package source) — against
// BepInEx 6's own core DLLs, and shipped prebuilt (scripts/build.ps1); translators' PCs compile nothing for IL2CPP games.
// Output: tools/localeplugin/il2cpp/bin/LocaForge.Locale.IL2CPP.dll (gitignored, like obj/).
//
//   node scripts/localeplugin.mjs [--core <BepInEx 6 IL2CPP core folder>]
//
// The core folder: --core, else the env var LOCAFORGE_BEPINEX6_CORE, else the local cache
// tools/localeplugin/il2cpp/.bepinex6/BepInEx/core (scripts/build.ps1 fills it from the pinned BepInExPack_IL2CPP the
// Unity install uses). This script downloads nothing. Exit codes: 0 built · 2 no .NET SDK · 3 no core folder · 1 the
// build failed.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PROJECT_DIR = path.join(ROOT, "tools", "localeplugin", "il2cpp");
export const PROJECT = path.join(PROJECT_DIR, "LocaForge.Locale.IL2CPP.csproj");
export const OUTPUT = path.join(PROJECT_DIR, "bin", "LocaForge.Locale.IL2CPP.dll");
export const CORE_CACHE = path.join(PROJECT_DIR, ".bepinex6", "BepInEx", "core");
/** What the plugin references — all five must be in a core folder. */
export const CORE_DLLS = ["BepInEx.Core.dll", "BepInEx.Unity.IL2CPP.dll", "Il2CppInterop.Runtime.dll", "Il2CppInterop.Common.dll", "0Harmony.dll"];

const isCore = (dir) => !!dir && CORE_DLLS.every((n) => fs.existsSync(path.join(dir, n)));

/** The BepInEx 6 core folder to build against → { dir, from } or null: `arg` (--core), then `env`, then `cache`. */
export function findCore({ arg, env = process.env.LOCAFORGE_BEPINEX6_CORE, cache = CORE_CACHE } = {}) {
  for (const [dir, from] of [[arg, "--core"], [env, "LOCAFORGE_BEPINEX6_CORE"], [cache, "the cache"]]) if (isCore(dir)) return { dir: path.resolve(dir), from };
  return null;
}

/** The .NET SDKs `dotnet` knows (an empty list: no SDK, or no dotnet at all). */
export function dotnetSdks(run = spawnSync) {
  const r = run("dotnet", ["--list-sdks"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? String(r.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
}

/** Build the plugin → { ok, dll, bytes, core } or { error: "no-sdk" | "no-core" | "build", detail? }. */
export function buildLocalePlugin({ core: arg, env, cache, run = spawnSync, log = () => {} } = {}) {
  if (!dotnetSdks(run).length) return { error: "no-sdk" };
  const core = findCore({ arg, env, cache });
  if (!core) return { error: "no-core" };
  log(`BepInEx 6 core: ${core.dir} (${core.from})`);
  const r = run("dotnet", ["build", PROJECT, "-c", "Release", "-nologo", "-v:minimal", `-p:BepInExCore=${core.dir}`],
    { cwd: PROJECT_DIR, encoding: "utf8", windowsHide: true, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" } });
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  if (r.status !== 0 || !fs.existsSync(OUTPUT)) return { error: "build", detail: out.split(/\r?\n/).slice(-15).join("\n") };
  return { ok: true, dll: OUTPUT, bytes: fs.statSync(OUTPUT).size, core: core.dir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const i = process.argv.indexOf("--core");
  const r = buildLocalePlugin({ core: i > 0 ? process.argv[i + 1] : undefined, log: (m) => console.log(m) });
  if (r.ok) { console.log(`built ${path.relative(ROOT, r.dll)} (${r.bytes} bytes)`); process.exit(0); }
  if (r.error === "no-sdk") { console.error("no .NET SDK (dotnet --list-sdks is empty): the IL2CPP plugin is not built"); process.exit(2); }
  if (r.error === "no-core") {
    console.error(`no BepInEx 6 IL2CPP core folder (${CORE_DLLS.join(", ")}): pass --core <folder>, set LOCAFORGE_BEPINEX6_CORE, or let scripts/build.ps1 fill ${path.relative(ROOT, CORE_CACHE)}`);
    process.exit(3);
  }
  console.error(`the IL2CPP plugin's build failed:\n${r.detail}`);
  process.exit(1);
}
