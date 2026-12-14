// Donor fonts: a free font that replaces a game font which can't show Ukrainian (the author's call, 2026-10-05: an
// OFL font over the game's look — every letter shows, and the font may ship in a player package). Noto Sans, static
// hinted TTFs pinned to a commit of notofonts.github.io; downloaded on first use into _fontcache/donors/ and checked
// against their SHA-256. The OFL text travels with every package that carries one (licence: no Reserved Font Name).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "../root.mjs";

const COMMIT = "86eb2ddc3a2e97cb9747fd9069ee5d47880e3305";
const BASE = `https://raw.githubusercontent.com/notofonts/notofonts.github.io/${COMMIT}/fonts/NotoSans/hinted/ttf/`;
export const DONOR = {
  family: "Noto Sans",
  license: { name: "SIL Open Font License 1.1", file: "OFL.txt",
    url: "https://raw.githubusercontent.com/notofonts/latin-greek-cyrillic/NotoSans-v2.015/OFL.txt",
    sha256: "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a" },
  // weight → file (upright); italics exist for 400 and 700 only — others take the nearer of the two
  upright: {
    100: ["NotoSans-Thin.ttf", "ebcc5796482176cca93418db799297554fa9f739489e81fb707990d9300841cb"],
    200: ["NotoSans-ExtraLight.ttf", "92eec20dd0a8ca60e0b783d4215f66a02ab34852723cb627179c503de2721292"],
    300: ["NotoSans-Light.ttf", "8bf10e8d399c5b70554eb76fe2629899a1098f1a8acb599804b76c619845ce0c"],
    400: ["NotoSans-Regular.ttf", "478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823"],
    500: ["NotoSans-Medium.ttf", "635d93d1131d791f2576de90b3bb0f7cdf61929906e8420a61b5f7f8e76420bb"],
    600: ["NotoSans-SemiBold.ttf", "a4e91fd530ac2b4ef5367240144ff37d7d65d66cf76f2e9a2187b93c676f92d0"],
    700: ["NotoSans-Bold.ttf", "1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913"],
    800: ["NotoSans-ExtraBold.ttf", "9f8776ead0801ab77a3d8b372df8a57a4405ea2caf945f9a66007d6b71448a60"],
    900: ["NotoSans-Black.ttf", "5d4d9e0ded710a4603e10afebfce2c2d56fa0d216890e8915511d2a53a004c1c"],
  },
  italic: {
    400: ["NotoSans-Italic.ttf", "467e3f89eeca4108bb8710a2b9e0cf2281ac56d5b0609211a83776d0505eecb5"],
    700: ["NotoSans-BoldItalic.ttf", "1b602a9d6353be42c91df097a4857b69fa2696f26703d7a33b54a15d87c2622c"],
  },
};
const CACHE = path.join(ROOT, "_fontcache", "donors");

/** The donor file for a game font of this weight / slant: [name, sha256]. */
export function donorFor({ weight = 400, italic = false } = {}) {
  const set = italic ? DONOR.italic : DONOR.upright;
  const w = Object.keys(set).map(Number).reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a));
  return set[w];
}

const DOWNLOAD_MS = 120000;
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** The bytes of a donor file (or the licence): from the cache, else downloaded (https) and checked. */
export async function donorBytes(name, hash, url = BASE + name) {
  const f = path.join(CACHE, name);
  try { const b = fs.readFileSync(f); if (sha256(b) === hash) return b; } catch { /* not cached */ }
  // a time limit over the request AND the body: a connection that stalls held the install / package job forever (a
  // donor is ≤ 1 MB — two minutes is a very slow line)
  let b;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok) throw new Error(`could not download the font ${name} (${res.status})`);
    b = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new Error(`could not download the font ${name} (no answer in ${DOWNLOAD_MS / 1000} s)`);
    throw e;
  }
  if (sha256(b) !== hash) throw new Error(`the downloaded ${name} is not the expected file`);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(f, b);
  return b;
}

/** The OFL text for a package that carries a donor font. */
export function donorLicense() { return donorBytes(DONOR.license.file, DONOR.license.sha256, DONOR.license.url); }
