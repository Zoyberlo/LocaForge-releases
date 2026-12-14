// THIRD-PARTY-NOTICES.txt for the portable build (scripts/notices.mjs; LocaForge is GPL-3.0-or-later since 2026-10-11):
// the licence files a package ships, the npm packages the interface bundled, the Rust crates linked into the window
// (normal dependencies only, no proc-macros), what a crate without a licence file borrows, and every text printed once.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { licenseFiles, npmPackages, linkedCrates, fillMissing, render } from "../scripts/notices.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lf-notices-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (rel, text) => { const p = path.join(tmp, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

test("a package's licence files: LICENSE*, COPYING*, NOTICE — not its README", () => {
  put("pkg/LICENSE-MIT", "MIT here");
  put("pkg/COPYING.LESSER", "LGPL here");
  put("pkg/NOTICE", "notice");
  put("pkg/README.md", "readme");
  put("pkg/licensing.js", "code");
  assert.deepEqual(licenseFiles(path.join(tmp, "pkg")).map((t) => t.file), ["COPYING.LESSER", "LICENSE-MIT", "NOTICE"]);
  assert.deepEqual(licenseFiles(path.join(tmp, "nope")), []);
});

test("the interface's npm packages: the ones the build listed, with their version, licence and files", () => {
  put("dist/bundled-packages.json", JSON.stringify(["@fontsource/onest", "svelte"]));
  put("nm/@fontsource/onest/package.json", JSON.stringify({ version: "5.3.1", license: "OFL-1.1" }));
  put("nm/@fontsource/onest/LICENSE", "SIL Open Font License");
  put("nm/svelte/package.json", JSON.stringify({ version: "4.2.20", license: "MIT" }));
  put("nm/svelte/LICENSE.md", "MIT, svelte");
  const got = npmPackages(path.join(tmp, "dist"), path.join(tmp, "nm"));
  assert.deepEqual(got.map((p) => [p.name, p.version, p.license, p.texts.map((t) => t.file)]),
    [["@fontsource/onest", "5.3.1", "OFL-1.1", ["LICENSE"]], ["svelte", "4.2.20", "MIT", ["LICENSE.md"]]]);
  assert.equal(npmPackages(path.join(tmp, "nowhere"), path.join(tmp, "nm")), null, "no list: the interface wasn't built");
});

test("the crates linked into the window: normal dependencies from the root — no build / dev ones, no proc-macros", () => {
  const pkg = (name, kind = "lib") => ({ id: `${name} 1.0`, name, version: "1.0.0", license: "MIT", manifest_path: path.join(tmp, name, "Cargo.toml"),
    targets: [{ kind: [kind] }], authors: [`${name} authors <a@b.c>`], repository: `https://github.com/x/${name}` });
  const dep = (name, kind = null) => ({ pkg: `${name} 1.0`, dep_kinds: [{ kind, target: null }] });
  const meta = {
    packages: ["app", "a", "b", "c", "d", "e"].map((n) => pkg(n, n === "c" ? "proc-macro" : "lib")),
    resolve: { root: "app 1.0", nodes: [
      { id: "app 1.0", deps: [dep("a"), dep("b", "build"), dep("c"), dep("e", "dev")] },
      { id: "a 1.0", deps: [dep("d")] },
    ] },
  };
  const got = linkedCrates(meta);
  assert.deepEqual(got.map((c) => c.name), ["a", "d"]);
  assert.deepEqual(got[0].authors, ["a authors"], "an author's e-mail left out");
});

test("a crate without a licence file: its project's file, the standard MIT text, the MPL text; each text printed once", () => {
  const MPL = "Mozilla Public License Version 2.0\n==================================\n…";
  const items = fillMissing([
    { name: "stylo-a", version: "1", license: "MPL-2.0", repository: "https://github.com/servo/stylo", authors: [], texts: [{ file: "LICENSE", text: MPL }] },
    { name: "stylo-b", version: "1", license: "MPL-2.0", repository: "https://github.com/servo/stylo/", authors: [], texts: [] },
    { name: "selectors", version: "1", license: "MPL-2.0", repository: "https://github.com/servo/other", authors: [], texts: [] },
    { name: "unic-a", version: "1", license: "MIT/Apache-2.0", repository: "https://github.com/open-i18n/rust-unic", authors: ["The UNIC Project Developers"], texts: [] },
    { name: "unic-b", version: "1", license: "MIT/Apache-2.0", repository: "https://github.com/open-i18n/rust-unic", authors: ["The UNIC Project Developers"], texts: [] },
    { name: "webview", version: "1", license: "MIT", repository: "https://github.com/w/webview2-rs", authors: [], texts: [] },
    { name: "zlibbed", version: "1", license: "Zlib", repository: "", authors: [], texts: [] },
  ]);
  const by = Object.fromEntries(items.map((i) => [i.name, i]));
  assert.match(by["stylo-b"].texts[0].file, /of stylo-a, the same project/);
  assert.match(by.selectors.texts[0].file, /the MPL-2\.0 text/);
  assert.match(by["unic-a"].texts[0].text, /^MIT License\n\nCopyright \(c\) The UNIC Project Developers\n/);
  assert.match(by.webview.texts[0].text, /Copyright \(c\) the authors of https:\/\/github\.com\/w\/webview2-rs/);
  assert.deepEqual(by.zlibbed.texts, [], "nothing to borrow: listed by its SPDX licence");
  const text = render({ node: { version: "24.14.0" }, npm: [], crates: items });
  assert.match(text, /GNU General Public\nLicense, version 3 or \(at your option\) any later version/);
  assert.match(text, /Node\.js 24\.14\.0 \(runtime\/node\/node\.exe\) — MIT, and the licences of the parts Node\.js bundles: runtime\/node\/LICENSE/);
  assert.equal(text.split("Mozilla Public License Version 2.0").length - 1, 1, "the MPL text once, for all three");
  assert.equal(text.split("Copyright (c) The UNIC Project Developers").length - 1, 1, "the UNIC crates share one MIT text");
  assert.match(text, /zlibbed 1 — Zlib \(ships no licence file\)/);
});
