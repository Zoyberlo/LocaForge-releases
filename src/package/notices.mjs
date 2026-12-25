// The licences of the third-party runtime a player package carries (inventory 6b #10, 2026-12-04). A Unity package ships
// BepInEx (LGPL-2.1) with Unity Doorstop, HarmonyX, MonoMod and Mono.Cecil, and XUnity.AutoTranslator (MIT) — the
// staged files of tools/install_runtime.py --package. MIT and the LGPL ask for their text to go with the binaries, so the
// package names each part it finds among its files, with its licence text, under licenses/ (both zips, as a donor font's
// OFL). LocaForge's own files (its installer, the LocaForge.Locale plugin) go with LICENSE_NAME (build.mjs).
//
// The texts: src/package/licenses/<name>.txt when the project's own licence file is there (none is yet — nothing was
// downloaded for this: docs → the 6b hand-over), else the licence's standard text: the LGPL-2.1 (the FSF's, the same for
// every project — licenses/LGPL-2.1.txt) or the MIT text naming "the authors of <its repository>" (as scripts/notices.mjs
// does for a crate that ships no licence file). A DLL no part claims is listed by name and folder, "licence not
// identified" — the gap shows instead of hiding.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LICENSES_DIR = path.join(HERE, "licenses");

export const MIT_TEXT = (holders) => `MIT License

Copyright (c) ${holders}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** The runtime parts a package may carry, each by the paths (under files/) that are its. The first part that matches a
 *  file takes it. `file` = its own licence file under licenses/ when there is one; `standard` = the licence text used
 *  without it. */
export const RUNTIME_PARTS = [
  { name: "BepInEx", license: "LGPL-2.1", source: "https://github.com/BepInEx/BepInEx", standard: "LGPL-2.1.txt",
    match: /^BepInEx\/core\/BepInEx[^/]*\.(dll|xml)$/i },
  { name: "Unity Doorstop", license: "LGPL-2.1", source: "https://github.com/NeighTools/UnityDoorstop", standard: "LGPL-2.1.txt",
    match: /^(winhttp\.dll|doorstop_config\.ini|\.doorstop_version)$/i },
  { name: "HarmonyX", license: "MIT", source: "https://github.com/BepInEx/HarmonyX", match: /(^|\/)0Harmony[^/]*\.(dll|xml)$/i },
  { name: "MonoMod", license: "MIT", source: "https://github.com/MonoMod/MonoMod", match: /(^|\/)MonoMod\.[^/]*\.(dll|xml)$/i },
  { name: "Mono.Cecil", license: "MIT", source: "https://github.com/jbevain/cecil", match: /(^|\/)Mono\.Cecil[^/]*\.(dll|xml)$/i },
  // its release's plugin folders carry more than XUnity.*.dll: ExIni.dll and Translators/*.dll (seen in a real install)
  { name: "XUnity.AutoTranslator", license: "MIT", source: "https://github.com/bbepis/XUnity.AutoTranslator",
    match: /(^|\/)XUnity\.[^/]*\.(dll|xml)$|^BepInEx\/plugins\/XUnity\.(AutoTranslator|ResourceRedirector)\/.+\.dll$/i },
  // BepInEx 6's dotnet/: the .NET runtime, which tools/install_runtime.py takes from Microsoft's own zip (6.0.36, with
  // its LICENSE.txt and ThirdPartyNotices.txt), and BepInEx's Microsoft.Extensions.* / Microsoft.Bcl.AsyncInterfaces —
  // all of dotnet/runtime, MIT, © .NET Foundation and Contributors
  { name: "Microsoft .NET Runtime", license: "MIT", source: "https://github.com/dotnet/runtime", holders: ".NET Foundation and Contributors",
    match: /^dotnet\/[^/]+$/i },
];
const OURS = /(^|\/)LocaForge\.[^/]*\.dll$/i;                    // our plugin: LocaForge's licence (build.mjs)
const readSoft = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };

/** The parts among a package's files → [{ name, license, source, files: [path], text, own }] in RUNTIME_PARTS' order, plus
 *  `unknown`: the DLLs no part claims (not ours). `licensesDir` = where the texts are (tests pass their own). */
export function runtimeParts(paths, { licensesDir = LICENSES_DIR } = {}) {
  const found = new Map(), unknown = [];
  for (const p of paths) {
    const part = RUNTIME_PARTS.find((r) => r.match.test(p));
    if (part) { if (!found.has(part.name)) found.set(part.name, { part, files: [] }); found.get(part.name).files.push(p); }
    else if (/\.dll$/i.test(p) && !OURS.test(p)) unknown.push(p);
  }
  const parts = RUNTIME_PARTS.filter((r) => found.has(r.name)).map((r) => {
    const own = readSoft(path.join(licensesDir, `${r.name}.txt`));
    const text = own ?? (r.standard ? readSoft(path.join(licensesDir, r.standard)) : r.license === "MIT" ? MIT_TEXT(r.holders || `the authors of ${r.source}`) : null);
    return { name: r.name, license: r.license, source: r.source, files: found.get(r.name).files, text, own: own != null };
  });
  return { parts, unknown };
}

/** The notices a package's zips carry for its runtime: one file per part, licenses/<name> — <licence>.txt (what it covers,
 *  where its source is, the licence text), and licenses/Other files.txt for the DLLs no part claims. [] when the package
 *  carries none (a Godot / Unreal / described game's package). */
export function runtimeNotices(paths, opts) {
  const { parts, unknown } = runtimeParts(paths, opts);
  const out = parts.map((p) => {
    const head = [
      `${p.name} — ${p.license}`,
      `The package carries: ${carried(p.files)}`,
      `Source code: ${p.source}`,
      p.own ? "" : p.license === "MIT" ? "(the standard MIT text: the project's own licence file is at its source code)" : `(the ${p.license} text)`,
      "",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "");
    return { name: `licenses/${p.name} — ${p.license}.txt`, data: Buffer.from(head.join("\r\n") + "\r\n" + (p.text || `the ${p.license} text: see ${p.source}`).replace(/\r?\n/g, "\r\n") + "\r\n", "utf8") };
  });
  if (unknown.length) {
    out.push({ name: "licenses/Other files.txt", data: Buffer.from([
      "Files the package carries whose licence LocaForge did not identify — they came with the releases above (BepInEx,",
      "XUnity.AutoTranslator) and keep their own licences:", "", ...byFolder(unknown), ""].join("\r\n"), "utf8") });
  }
  return out;
}

/** A part's files for its notice: each by name, or — more than 10 (the .NET runtime's ~190) — each folder with a count. */
function carried(files) {
  if (files.length <= 10) return files.join(", ");
  const dirs = new Map();
  for (const f of files) { const d = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "./"; dirs.set(d, (dirs.get(d) || 0) + 1); }
  return [...dirs].map(([d, n]) => `${d} (${n} files)`).join(", ");
}

/** The unidentified DLLs, a folder holding more than 5 of them as one line (BepInEx 6's Il2CppInterop / Cpp2IL in core/). */
function byFolder(files) {
  const dirs = new Map();
  for (const f of files) { const d = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : ""; dirs.set(d, [...(dirs.get(d) || []), f]); }
  return [...dirs].flatMap(([d, list]) => (d && list.length > 5 ? [`${d} — ${list.length} DLLs`] : list));
}
