// The pinned downloads (DEF-186 — the author's call, 2026-12-05): the files LocaForge fetches for the video tools and
// the embedded Python are checked against a list kept in the repo, `src/pins.json`, written by `scripts/pins.mjs` (run
// it to move to newer builds; read the diff before committing it):
//   models.<name> / vad   a Hugging Face file at a pinned COMMIT: { url, size, sha256 } (the LFS SHA-256 of that commit)
//   whisper / ffmpeg      a GitHub release: { repo, tag, assets: { <file name>: { size, sha256 } } } (the API's digest)
//   getPip                get-pip.py at a pinned pypa/get-pip commit: { url, size, gitBlob } (git's SHA-1 of the file —
//                         GitHub publishes no SHA-256 for a file, and hashing it ourselves would need a download)
//   python                the embeddable Python zip (src/server/python.mjs PY_VERSION): { version, url, size, sha256 | md5 }
//                         from python.org's API — it gives only MD5 for 3.12.8 (no second preimage of MD5 is known)
// A pinned file that arrives different is refused (`download-damaged`), never swapped for another. Only a pinned GitHub
// release that is GONE (404 — BtbN prunes its daily ffmpeg builds) falls back to the newest one, checked against the
// digest its own release publishes; the result says `pinned: false` and the window tells the user.
import fs from "node:fs";

let cache;
/** The pinned list (a missing or broken file = none: the downloads then work as before, with the server's own checks). */
export function pins() {
  if (cache === undefined) {
    try { cache = JSON.parse(fs.readFileSync(new URL("./pins.json", import.meta.url), "utf8")) || {}; } catch { cache = {}; }
  }
  return cache;
}
/** Tests only: put a list in place of the file's (null = read the file again). */
export function setPins(p) { cache = p === null ? undefined : p; }

/** A server's answer that the file is no longer there. */
export const gone = (e) => e?.status === 404 || e?.status === 410;

/** The pinned release asset of `pin` whose name `re` matches, as a GitHub API asset ({ name, size, digest,
 *  browser_download_url }) — `installArchive` / `checkAsset` take it as they take the API's — or null. */
export function pinnedAsset(pin, re) {
  const name = Object.keys(pin?.assets || {}).find((n) => re.test(n));
  if (!name || !pin.repo || !pin.tag) return null;
  const a = pin.assets[name];
  return { name, size: a.size, digest: a.sha256 ? `sha256:${a.sha256}` : undefined, tag: pin.tag,
    browser_download_url: `https://github.com/${pin.repo}/releases/download/${encodeURIComponent(pin.tag)}/${encodeURIComponent(name)}` };
}

/** The pinned install first; only when its file is gone (404 / 410), the newest — `pinned: false` in the result. A pinned
 *  download that arrives damaged or different throws: that is never a reason to take another file. */
export async function pinnedFirst(pinned, newest) {
  if (pinned) {
    try { return { ...(await pinned()), pinned: true }; }
    catch (e) { if (!gone(e)) throw e; }
  }
  return { ...(await newest()), pinned: false };
}
