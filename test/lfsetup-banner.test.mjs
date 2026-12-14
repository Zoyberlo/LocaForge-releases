// The player installer's banner (the author's pick, 2026-12-12): the game's wide picture and logo come from the
// player's OWN Steam library cache — the package carries nothing of the game's — and the window has no banner when
// there is none. Rendered with /render= (the window drawn into a picture, invisibly) and /steam= (a stand-in Steam).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { findCsc } from "../src/unreal/csc.mjs";
import { setupExe } from "../src/package/installer.mjs";

const canBuildInstaller = process.platform === "win32" && !!findCsc();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** A one-colour RGBA PNG (GDI+ reads it whatever the file's name says, as it does Steam's .jpg). */
function png(w, h, rgba) {
  const row = Buffer.alloc(1 + w * 4);
  for (let x = 0; x < w; x++) Buffer.from(rgba).copy(row, 1 + x * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
const size = (file) => { const b = fs.readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

(canBuildInstaller ? test : test.skip)("the installer's banner: the game's art from the player's Steam (both cache layouts), none → no banner", () => {
  const pkg = tmp("lf-banner-pkg-"), out = tmp("lf-banner-out-");
  fs.copyFileSync(setupExe(), path.join(pkg, "setup.exe"));
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ format: "locaforge-package", version: 1,
    game: { name: "Banner Test", appid: "4242", check: ["Game.exe"] }, translation: { language: "uk", version: "1.0", machine: "unedited" },
    install: { files: [], groups: [] } }));
  const render = (name, steam) => {
    const file = path.join(out, name);
    const r = spawnSync(path.join(pkg, "setup.exe"), [`/render=${file}`, `/steam=${steam}`], { encoding: "utf8", timeout: 60000 });
    assert.equal(r.status, 2, `${name}: drawn, nothing done (${r.stderr})`);
    return size(file);
  };
  // Steam since 2024: librarycache\<appid>\<hash>\…; the newest picture wins
  const now = tmp("lf-banner-steam-"), cache = path.join(now, "appcache", "librarycache");
  put(path.join(cache, "4242", "old", "library_hero.jpg"), png(96, 31, [0, 255, 0, 255]));
  fs.utimesSync(path.join(cache, "4242", "old", "library_hero.jpg"), new Date(2020, 0, 1), new Date(2020, 0, 1));
  put(path.join(cache, "4242", "a1b2", "library_hero.jpg"), png(192, 62, [200, 40, 40, 255]));
  put(path.join(cache, "4242", "c3d4", "logo.png"), png(64, 32, [255, 255, 255, 180]));
  // before 2024: librarycache\<appid>_library_hero.jpg
  const before = tmp("lf-banner-steam-old-");
  put(path.join(before, "appcache", "librarycache", "4242_library_hero.jpg"), png(192, 62, [40, 40, 200, 255]));
  put(path.join(before, "appcache", "librarycache", "4242_logo.png"), png(64, 32, [255, 255, 255, 180]));
  const none = tmp("lf-banner-steam-none-");
  const art = render("art.png", now), old = render("old.png", before), plain = render("plain.png", none);
  assert.equal(art.w, plain.w, "the same width");
  assert.ok(art.h - plain.h >= 150, `the banner adds its height: ${art.h} vs ${plain.h}`);
  assert.deepEqual(old, art, "the older cache layout gives the same window");
  // a picture but no logo: the title names the game again (no logo to name it) — still a banner
  fs.rmSync(path.join(cache, "4242", "c3d4"), { recursive: true });
  const noLogo = render("nologo.png", now);
  assert.ok(noLogo.h - plain.h >= 150, "a picture without a logo still has the banner");
  for (const d of [pkg, out, now, before, none]) fs.rmSync(d, { recursive: true, force: true });
});
