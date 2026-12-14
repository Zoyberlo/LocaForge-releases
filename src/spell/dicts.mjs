// Spelling dictionaries (roadmap B2): Hunspell builds pinned to a release (URL + SHA-256), downloaded on first use,
// unpacked into _spellcache/<id>/ and served to the editor's spelling worker (gui/src/lib/spell.worker.js), which does
// the checking — the core only fetches, keeps and serves files. Ukrainian only for now: dict_uk's own Hunspell build
// (GPL 3+ / LGPL 2.1+ / MPL 1.1, taken from its GitHub releases — decisions.md → "Spelling: Hunspell in a worker").
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "../root.mjs";
import { downloadFile } from "../download.mjs";
import { readZip } from "../package/zip.mjs";

export const DICTS = {
  uk: {
    id: "uk_UA-6.8.6", name: "dict_uk 6.8.6", version: "6.8.6",
    url: "https://github.com/brown-uk/dict_uk/releases/download/v6.8.6/hunspell-uk_UA_6.8.6.zip",
    sha256: "043ae50d3a30beda0d4aa67562fdbee576e2f862eb6120357c1e5ae5ed3d5e9e", size: 1579902,
    aff: "uk_UA.aff", dic: "uk_UA.dic",
    license: "MPL 1.1 / LGPL 2.1+ / GPL 3.0+", home: "https://github.com/brown-uk/dict_uk",
  },
};
export const SPELL_CACHE = path.join(ROOT, "_spellcache");

/** The dictionary for a target language ("uk", "uk-UA", "uk_UA" → uk), or null. */
export function dictFor(lang) {
  const k = String(lang || "").toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(DICTS, k) ? DICTS[k] : null;            // "constructor" is no language (inventory 17 #7)
}
const dirOf = (d) => path.join(SPELL_CACHE, d.id);

/** Both files of the language's dictionary are unpacked. */
export function dictReady(lang) {
  const d = dictFor(lang);
  return !!d && [d.aff, d.dic].every((f) => fs.existsSync(path.join(dirOf(d), f)));
}

/** The unpacked `.aff` / `.dic` file, or null while it isn't there. */
export function dictFile(lang, part) {
  const d = dictFor(lang);
  if (!d || !dictReady(lang)) return null;
  return path.join(dirOf(d), part === "aff" ? d.aff : d.dic);
}

/** What the editor shows about a language's dictionary. */
export function dictInfo(lang) {
  const d = dictFor(lang);
  if (!d) return { lang, supported: false };
  return { lang, supported: true, ready: dictReady(lang), id: d.id, name: d.name, size: d.size, license: d.license, home: d.home };
}

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** Download, check and unpack the language's dictionary (a no-op when it is there). `onProgress(got, total)`. */
export async function downloadDict(lang, { onProgress, signal } = {}) {
  const d = dictFor(lang);
  if (!d) throw new Error(`no spelling dictionary for "${lang}"`);
  if (dictReady(lang)) return dictInfo(lang);
  fs.mkdirSync(SPELL_CACHE, { recursive: true });
  const zip = path.join(SPELL_CACHE, `${d.id}.zip`);
  const part = dirOf(d) + ".part";
  try {
    await downloadFile(d.url, zip, { onProgress, signal });
    if (sha256(fs.readFileSync(zip)) !== d.sha256) throw new Error("the downloaded dictionary is not the expected file");
    const files = readZip(zip);
    fs.rmSync(part, { recursive: true, force: true });
    fs.mkdirSync(part, { recursive: true });
    for (const name of [d.aff, d.dic]) {
      const f = files.find((x) => x.name === name || x.name.endsWith("/" + name));
      if (!f) throw new Error(`the dictionary archive has no ${name}`);
      fs.writeFileSync(path.join(part, name), f.data);
    }
    fs.writeFileSync(path.join(part, "SOURCE.txt"), `${d.name}\n${d.url}\nSHA-256 ${d.sha256}\nLicence: ${d.license}\n${d.home}\n`);
    fs.rmSync(dirOf(d), { recursive: true, force: true });
    fs.renameSync(part, dirOf(d));
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(part, { recursive: true, force: true });
  }
  return dictInfo(lang);
}
