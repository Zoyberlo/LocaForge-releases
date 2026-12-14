// Download a URL over https into a file — the on-demand installers (Ollama, the video tools) use it. Follows
// redirects, reports (received, total), writes "<dest>.part" and renames it only when complete, so a cancelled or
// broken download never looks finished. `signal` (AbortSignal) cancels it.
import fs from "node:fs";
import https from "node:https";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";

// plain http only from this machine to itself (the tests' stand-in servers) — never a redirect into it; the rest is https
const loopHttp = (u) => { const x = new URL(u); return x.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(x.hostname); };

/** `expect` = a pinned file (`src/pins.json`, DEF-186 — the author's call 2026-12-05): `{size?, sha256?, gitBlob?}` — the
 *  file is refused (`download-damaged`, nothing left under the name) unless it is exactly that one; `gitBlob` = git's
 *  SHA-1 of the file ("blob <size>\0" + bytes), what GitHub's API publishes for a file at a pinned commit; `md5` = what
 *  python.org's API publishes for an older release with no SHA-256 (the embeddable Python 3.12.8) — still a refusal of
 *  any other file: no second preimage of MD5 is known, only collisions of two files made together.
 *  A server's refusal carries its `status` (404: the pinned release is gone — the caller may fall back). */
export function downloadFile(url, dest, { onProgress, signal, expect = null, stallMs = 60000 } = {}) {
  const part = dest + ".part";
  let out = null, sha = null;
  // DEF-186, the part that needs no decision: the bytes a server said it would send, and the SHA-256 it published for
  // the file (Hugging Face's `x-linked-etag`, on the redirect before its CDN) — a cut-off or broken download is
  // refused; the same server, so not a swapped file
  const damaged = (why) => Object.assign(new Error(`the download of ${path.basename(dest)} is damaged (${why}) — try again`), { code: "download-damaged" });
  const get = (u, hops) => new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error("too many redirects"));
    const plain = loopHttp(u) && loopHttp(url);
    if (!plain && new URL(u).protocol !== "https:") return reject(new Error("refusing a download that is not https: " + u));
    const req = (plain ? http : https).get(u, { headers: { "User-Agent": "LocaForge" }, signal }, (res) => {
      const le = String(res.headers["x-linked-etag"] || "").replace(/^W\//, "").replace(/"/g, "").trim();
      if (/^[0-9a-f]{64}$/i.test(le)) sha = le.toLowerCase();
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).href, hops + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(Object.assign(new Error(`HTTP ${res.statusCode} for ${u}`), { status: res.statusCode })); }
      const total = parseInt(res.headers["content-length"] || "0", 10);
      let got = 0;
      out = fs.createWriteStream(part);
      res.on("data", (c) => { got += c.length; onProgress?.(got, total); });
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("download interrupted")));
      res.pipe(out);
      out.on("finish", () => out.close((e) => (e ? reject(e) : total && got !== total ? reject(damaged(`${got} of ${total} bytes`)) : resolve(got))));
      out.on("error", reject);
    });
    req.on("error", reject);
    // a server that goes silent: no byte for a minute ends the download (it waited forever without a signal; inventory 35)
    req.setTimeout(stallMs, () => req.destroy(Object.assign(new Error("the download stalled: nothing came for a minute"), { code: "STALLED" })));
  });
  return get(url, 0).then(
    async () => {
      // a pinned hash that isn't one is a broken pin: refused, not a download without a check (inventory 35)
      const badPin = [["sha256", 64], ["gitBlob", 40], ["md5", 32]].find(([k, n]) => expect?.[k] != null && !new RegExp(`^[0-9a-f]{${n}}$`, "i").test(String(expect[k])));
      if (badPin) { fs.rmSync(part, { force: true }); throw new Error(`a broken pin: ${badPin[0]} is not a hash`); }
      const pinSha = /^[0-9a-f]{64}$/i.test(expect?.sha256 || "") ? expect.sha256.toLowerCase() : null;
      const pinBlob = /^[0-9a-f]{40}$/i.test(expect?.gitBlob || "") ? expect.gitBlob.toLowerCase() : null;
      const pinMd5 = /^[0-9a-f]{32}$/i.test(expect?.md5 || "") ? expect.md5.toLowerCase() : null;
      const size = fs.statSync(part).size;
      if (expect?.size && size !== expect.size) { fs.rmSync(part, { force: true }); throw damaged(`${size} bytes, ${expect.size} pinned`); }
      if (sha || pinSha || pinBlob || pinMd5) {
        const h = crypto.createHash("sha256"), b = crypto.createHash("sha1").update(`blob ${size}\0`), m = crypto.createHash("md5");
        for await (const chunk of fs.createReadStream(part)) { h.update(chunk); b.update(chunk); m.update(chunk); }
        const hex = h.digest("hex"), blob = b.digest("hex"), md5 = m.digest("hex");
        if ((sha && hex !== sha) || (pinSha && hex !== pinSha) || (pinBlob && blob !== pinBlob) || (pinMd5 && md5 !== pinMd5)) {
          fs.rmSync(part, { force: true });
          throw damaged(pinSha || pinBlob || pinMd5 ? "not the pinned file" : "SHA-256 differs");
        }
      }
      fs.renameSync(part, dest); return dest;
    },
    (e) => { try { out?.destroy(); fs.rmSync(part, { force: true }); } catch { /* best effort */ } throw e; },
  );
}
