// Unpacking in a folder whose name the PC's ANSI code page lacks (DEF-287): Windows' tar gets no name of the folders above.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { unpackCall, systemTar } from "../src/unpack.mjs";
import { writeZip } from "../src/package/zip.mjs";

const win = process.platform === "win32";
const zipWith = (file) => writeZip(file, [{ name: "LocaForge/serve.mjs", data: Buffer.from("// new") }]);
const LETTERS = ["Моя тека", "游戏 テスト", "Ігри 游戏"];   // whatever the PC's page is, one of them isn't in it

test("an archive in the folder, and one beside it, are unpacked whatever the folder is called", { skip: !win && "Windows' tar reads a zip" }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "lf-unpack-"));
  try {
    for (const name of LETTERS) {
      const dir = path.join(base, name), stage = path.join(dir, "stage");
      fs.mkdirSync(stage, { recursive: true });
      for (const [zip, to] of [[path.join(dir, "beside.zip"), stage], [path.join(dir, "inside.zip"), dir]]) {
        zipWith(zip);
        const t = unpackCall(zip, to);
        assert.ok(!t.args.join(" ").includes(name), "the folder's name is not on tar's command line");
        execFileSync(t.cmd, t.args, { ...t.opts, stdio: "pipe" });
        assert.equal(fs.readFileSync(path.join(to, "LocaForge", "serve.mjs"), "utf8"), "// new", `${name}: ${path.basename(zip)}`);
      }
    }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("a name that starts with a dash is a file, not an option", () => {
  const dir = path.join(os.tmpdir(), "x");
  assert.deepEqual(unpackCall(path.join(dir, "-weird.zip"), dir).args, ["-xf", "./-weird.zip"]);
  assert.deepEqual(unpackCall(path.join(dir, "..", "a.zip"), dir).args, ["-xf", "../a.zip"]);
  assert.ok(!win || path.isAbsolute(systemTar()), "Windows' own tar by its full path: Git's comes earlier on PATH");
});

test("no other code starts tar by itself", () => {
  const src = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "src");
  const files = fs.readdirSync(decodeURIComponent(src), { recursive: true }).filter((f) => f.endsWith(".mjs") && path.basename(f) !== "unpack.mjs");
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(decodeURIComponent(src), f), "utf8"), /tar\.exe|["']-xf["']/, `${f}: use unpackCall`);
});
