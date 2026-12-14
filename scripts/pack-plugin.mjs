// Pack a plugin folder into one .lfplugin (roadmap D2) — for a plugin you develop outside the app's plugins/ (an example,
// your own repository). In the app, Settings → Plugins → "Save as .lfplugin" does the same for an installed plugin.
//   node scripts/pack-plugin.mjs <plugin folder> [out folder, default dist/plugins]
import fs from "node:fs";
import path from "node:path";
import { packPlugin } from "../src/plugins/pack.mjs";
import { ROOT } from "../src/root.mjs";

const folder = process.argv[2];
if (!folder) { console.error("usage: node scripts/pack-plugin.mjs <plugin folder> [out folder]"); process.exit(1); }
const abs = path.resolve(folder);
const out = path.resolve(process.argv[3] || path.join(ROOT, "dist", "plugins"));
const p = packPlugin(path.basename(abs), { dir: path.dirname(abs) });
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, p.name), p.data);
console.log(`${path.join(out, p.name)} (${p.data.length} bytes) — drop it onto the LocaForge window to install`);
