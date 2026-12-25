// THIRD-PARTY-NOTICES.txt for the portable build. LocaForge itself is free software, GPL-3.0-or-later (LICENSE — the
// author's call 2026-10-11); what the build carries that others made goes with its own licence, as those licences ask:
//   - Node.js (runtime/node/node.exe): its LICENSE beside it — scripts/build.ps1 downloads it with node.exe;
//   - the interface: the npm packages Vite put into gui/dist (gui/dist/bundled-packages.json, written by the build);
//   - the window (LocaForge.exe, Tauri): the Rust crates linked into it — `cargo metadata --filter-platform` for Windows
//     x64, the NORMAL dependencies reachable from the app's crate, proc-macros left out (they only run at build time) —
//     with the licence files each crate ships;
//   - code ported into LocaForge's own src/ (`PORTED`, every build): the smaz codebook (BSD-3-Clause) — inventory 6b #11;
//   - font data made from others' fonts (`FONT_DATA`, every build): the separate locale's Ukrainian letters for Team
//     Cherry's games, baked from Forum and EB Garamond (SIL OFL 1.1) — tools/localeplugin/fonts/;
//   - word data made from others' dictionaries (`WORD_DATA`, every build): the Russianism check's dictionary hints —
//     LanguageTool's Ukrainian replace lists and dict_uk's VESUM for LanguageTool (both LGPL-2.1+) — src/qa/data/.
// Each licence text is printed once, after the list of what it covers. scripts/build.ps1 (Windows) and
// scripts/pack-linux.mjs (Linux / macOS, without Node and crates) both write it.
//
//   node scripts/notices.mjs <out file> [--gui gui/dist] [--node <version>] [--crate gui/src-tauri] [--cargo <cargo>]
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { MIT_TEXT } from "../src/package/notices.mjs";

const TRIPLE = "x86_64-pc-windows-msvc";
const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)([-._ ].*)?$/i;

/** The licence files in a package's folder → [{ file, text }] (sorted by name; none → []). */
export function licenseFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && LICENSE_FILE.test(e.name)).map((e) => e.name).sort(); } catch { return []; }
  return names.map((file) => ({ file, text: fs.readFileSync(path.join(dir, file), "utf8") }));
}

const spdx = (pkg) => (typeof pkg.license === "string" ? pkg.license : pkg.license?.type
  || (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type || l).join(" OR ") : "")) || "?";

/** The npm packages the interface build bundled (gui/dist/bundled-packages.json) → [{ name, version, license, texts }]. */
export function npmPackages(guiDist, nodeModules) {
  let names;
  try { names = JSON.parse(fs.readFileSync(path.join(guiDist, "bundled-packages.json"), "utf8")); } catch { return null; }
  return names.map((name) => {
    const dir = path.join(nodeModules, ...name.split("/"));
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); } catch { /* listed below as unknown */ }
    return { name, version: pkg.version || "?", license: spdx(pkg), texts: licenseFiles(dir) };
  });
}

/** The crates linked into the app's binary, from `cargo metadata --filter-platform` output: the normal dependencies
 *  reachable from the root, proc-macros left out → [{ name, version, license, dir, licenseFile }]. */
export function linkedCrates(meta) {
  const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const procMacro = (p) => (p?.targets || []).some((t) => (t.kind || []).includes("proc-macro"));
  const seen = new Set(), queue = [meta.resolve.root];
  while (queue.length) {
    for (const d of nodes.get(queue.shift())?.deps || []) {
      if (seen.has(d.pkg)) continue;
      if (!(d.dep_kinds || []).some((k) => k.kind == null) || procMacro(pkgs.get(d.pkg))) continue;
      seen.add(d.pkg);
      queue.push(d.pkg);
    }
  }
  return [...seen].map((id) => pkgs.get(id)).filter(Boolean)
    .map((p) => ({ name: p.name, version: p.version, license: p.license || "?", dir: path.dirname(p.manifest_path), licenseFile: p.license_file || null,
      authors: (p.authors || []).map((a) => a.replace(/\s*<[^>]*>/, "")).filter(Boolean), repository: p.repository || "" }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** Code copied into LocaForge's own sources from another project (not a package it bundles): listed in every build.
 *  The smaz codebook in src/godot/smaz.mjs was generated verbatim from Godot's thirdparty/misc/smaz.c (decisions.md →
 *  "The smaz codebook…"); smaz is BSD-3-Clause, which asks for its notice in a binary distribution's documentation.
 *  Godot's own code (MIT: the pack / resource layouts and the translation hash read in src/godot/) is not listed — the
 *  author's call (inventory 6b #11). The text below is the standard BSD-3-Clause with smaz's copyright line as Godot's
 *  COPYRIGHT.txt gives it: check it against smaz.c when the Godot source is at hand. */
export const PORTED = [
  { name: "smaz (the codebook in src/godot/smaz.mjs, via Godot's thirdparty/misc/smaz.c)", license: "BSD-3-Clause",
    texts: [{ file: "smaz.c's licence", text: `Copyright (c) 2006-2009, Salvatore Sanfilippo
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

    * Redistributions of source code must retain the above copyright notice,
      this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright notice,
      this list of conditions and the following disclaimer in the documentation
      and/or other materials provided with the distribution.
    * Neither the name of Smaz nor the names of its contributors may be used to
      endorse or promote products derived from this software without specific
      prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.` }] },
];

/** Font data made from others' fonts that every build carries: tools/localeplugin/fonts/*.lffont (signed distance atlases
 *  tools/bake_sdf.py baked from the OFL fonts sources.json pins; they also go into a game, with their licence files, when
 *  the separate locale is installed for a Team Cherry game). The OFL asks for its text and the copyright with the Font
 *  Software and its modified versions; the texts are read from the licence files next to the atlases. */
const FONTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools", "localeplugin", "fonts");
const fontText = (file) => { try { return [{ file: `tools/localeplugin/fonts/${file}`, text: fs.readFileSync(path.join(FONTS_DIR, file), "utf8") }]; } catch { return []; } };
export const FONT_DATA = [
  { name: "Forum (tools/localeplugin/fonts/title.lffont: the Ukrainian letters for Silksong's titles)", license: "OFL-1.1", texts: fontText("OFL-Forum.txt") },
  { name: "EB Garamond (tools/localeplugin/fonts/body.lffont: the Ukrainian letters for Silksong's body text)", license: "OFL-1.1", texts: fontText("OFL-EBGaramond.txt") },
];

/** Word data made from others' dictionaries that every build carries: src/qa/data/ru-hints-uk.tsv.gz (the Russianism
 *  check's dictionary hints, scripts/dev/ru-hints.py). The LGPL's text, for both sources, is the file next to it.
 *  dict_uk's other data files are CC BY-NC-SA: only its edition for LanguageTool may be used (DEF-276). */
const WORDS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "qa", "data");
const wordText = (file) => { try { return [{ file: `src/qa/data/${file}`, text: fs.readFileSync(path.join(WORDS_DIR, file), "utf8") }]; } catch { return []; } };
export const WORD_DATA = [
  { name: "LanguageTool's Ukrainian replace lists (src/qa/data/ru-hints-uk.tsv.gz — the Russianism check's dictionary hints)", license: "LGPL-2.1-or-later", texts: wordText("COPYING-LanguageTool.txt") },
  { name: "VESUM by Andriy Rysin and the dict_uk authors, morfologik-ukrainian-lt 6.8.7 (src/qa/data/ru-hints-uk.tsv.gz — its word forms)", license: "LGPL-2.1-or-later", texts: wordText("COPYING-LanguageTool.txt") },
];

/** Crates that publish no licence file: a crate of the same project (repository) with the same licence lends its own
 *  files; else an MIT (or MIT-dual) crate gets the standard MIT text with its authors — or, none named, "the authors
 *  of <repository>"; an MPL-2.0 one the licence's text, which is the same for every project (it carries no copyright
 *  line), as another crate ships it. What is still without stays listed by its SPDX licence. */
export function fillMissing(items) {
  const own = items.filter((o) => o.texts.length);                // only files a crate ships itself are lent
  const repo = (r) => String(r || "").replace(/\.git$/, "").replace(/\/+$/, "").toLowerCase();
  for (const it of items) {
    if (it.texts.length) continue;
    const kin = own.find((o) => o.license === it.license && repo(o.repository) && repo(o.repository) === repo(it.repository));
    if (kin) { it.texts = kin.texts.map((t) => ({ file: `${t.file} of ${kin.name}, the same project`, text: t.text })); continue; }
    if (/\bMIT\b/.test(it.license)) {
      const holders = it.authors.length ? it.authors.join(", ") : `the authors of ${it.repository || it.name}`;
      it.texts = [{ file: "the standard MIT text — the crate ships no licence file", text: MIT_TEXT(holders) }];
    } else if (/\bMPL-2\.0\b/.test(it.license)) {
      const mpl = own.flatMap((o) => o.texts).find((t) => /Mozilla Public License Version 2\.0/.test(t.text));
      if (mpl) it.texts = [{ file: "the MPL-2.0 text — the crate ships no licence file", text: mpl.text }];
    }
  }
  return items;
}

/** A crate's licence texts: the files it ships, or the one its Cargo.toml names (`license-file`). */
export function crateTexts(c) {
  const texts = licenseFiles(c.dir);
  if (c.licenseFile && !texts.some((t) => path.resolve(c.dir, t.file) === path.resolve(c.dir, c.licenseFile))) {
    try { texts.push({ file: path.basename(c.licenseFile), text: fs.readFileSync(path.resolve(c.dir, c.licenseFile), "utf8") }); } catch { /* listed without */ }
  }
  return texts;
}

const norm = (t) => t.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
const RULE = "=".repeat(78);

/** The notices file. `node` = { version } | null, `npm` / `crates` = lists with `texts` (null = that part isn't in this
 *  build), `ported` = the code copied into src/ (default PORTED: every build has it), `fonts` = the font data made
 *  from others' fonts (default FONT_DATA: every build has it), `words` = the word data (default WORD_DATA). Every licence text appears once, after the names it covers. */
export function render({ node, npm, crates, ported = PORTED, fonts = FONT_DATA, words = WORD_DATA }) {
  const out = [
    "LocaForge — third-party notices",
    "",
    "LocaForge is free software: you can redistribute it and/or modify it under the terms of the GNU General Public",
    "License, version 3 or (at your option) any later version — see LICENSE. It comes with NO WARRANTY.",
    "This build also carries parts made by others; each keeps its own licence, listed below.",
  ];
  const section = (title, items, label) => {
    out.push("", RULE, title, RULE, "");
    for (const it of items) out.push(`${label(it)} — ${it.license}${it.texts.length ? "" : " (ships no licence file)"}`);
    const byText = new Map();
    for (const it of items) for (const t of it.texts) {
      const k = norm(t.text);
      if (!byText.has(k)) byText.set(k, []);
      byText.get(k).push(`${label(it)} (${t.file})`);
    }
    for (const [text, who] of byText) out.push("", "-".repeat(78), `Applies to: ${who.join(", ")}`, "-".repeat(78), "", text);
  };
  if (node) {
    out.push("", RULE, "Node.js", RULE, "",
      `Node.js ${node.version} (runtime/node/node.exe) — MIT, and the licences of the parts Node.js bundles: runtime/node/LICENSE`);
  }
  if (npm?.length) section("The interface (gui/dist) — npm packages", npm, (p) => `${p.name} ${p.version}`);
  if (crates?.length) {
    section("The window (LocaForge.exe) — Rust crates (the source of each: https://crates.io/crates/<name>/<version>)", crates,
      (c) => `${c.name} ${c.version}`);
  }
  if (ported?.length) section("Code ported into LocaForge's own sources (src/)", ported, (p) => p.name);
  if (fonts?.length) section("Font data made from others' fonts (tools/localeplugin/fonts)", fonts, (p) => p.name);
  if (words?.length) section("Word data made from others' dictionaries (src/qa/data)", words, (p) => p.name);
  return out.join("\n") + "\n";
}

function cargoMeta(crateDir, cargo) {
  const json = execFileSync(cargo, ["metadata", "--format-version", "1", "--filter-platform", TRIPLE, "--manifest-path", path.join(crateDir, "Cargo.toml")],
    { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(json);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const outFile = args[0];
  if (!outFile || outFile.startsWith("--")) { console.error("usage: node scripts/notices.mjs <out file> [--gui dir] [--node version] [--crate dir] [--cargo path]"); process.exit(2); }
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const guiDist = path.resolve(opt("--gui") || path.join(repo, "gui", "dist"));
  const npm = npmPackages(guiDist, path.join(repo, "gui", "node_modules"));
  if (!npm) { console.error(`notices: ${path.join(guiDist, "bundled-packages.json")} is missing — build the interface first`); process.exit(1); }
  let crates = null;
  if (opt("--crate")) {
    crates = fillMissing(linkedCrates(cargoMeta(path.resolve(opt("--crate")), opt("--cargo") || "cargo")).map((c) => ({ ...c, texts: crateTexts(c) })));
  }
  const text = render({ node: opt("--node") ? { version: opt("--node") } : null, npm, crates });
  fs.writeFileSync(outFile, text);
  const without = [...npm, ...(crates || [])].filter((x) => !x.texts.length).map((x) => `${x.name} ${x.version}`);
  console.log(`notices: ${npm.length} npm package(s), ${crates ? crates.length : 0} crate(s), ${(text.length / 1024).toFixed(0)} KB → ${outFile}`);
  if (without.length) console.log(`  without a licence file of their own (listed by their SPDX licence): ${without.join(", ")}`);
}
