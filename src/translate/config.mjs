// Extraction config "plugins". Resolution order:
//   1. configs/plugins/games/<appid>.json  (game-specific, highest priority — written by ⚙ diagnose)
//   2. configs/plugins/*.json              (general rules; match by {system|engine|backend})
//   3. none → extractor uses its built-in auto strategies
// A plugin file IS a valid extractor config: { match?, files?, strategies?, useGenerator? } (match is ignored by the extractor).
import fs from "node:fs";
import path from "node:path";
import { safeSeg } from "./store.mjs";
import { ROOT } from "../root.mjs";

const PLUGINS = path.join(ROOT, "configs", "plugins");
const GAMES = path.join(PLUGINS, "games");

const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; } };

// safeSeg strips separators/`..` so an appid can never escape configs/plugins/games/ — this file feeds
// arbitrary-write (save-config) and rm (clear) sinks in serve.mjs, so the guard must match store.paths().
export function gameConfigPath(appid) { return path.join(GAMES, `${safeSeg(appid)}.json`); }

export function resolveConfigPath(appid, analysis) {
  const g = gameConfigPath(appid);
  if (fs.existsSync(g)) return g;
  let files = [];
  try { files = fs.readdirSync(PLUGINS).filter((f) => f.endsWith(".json")).sort(); } catch { /* none */ }
  const sys = (analysis?.localization?.system || "").toLowerCase();
  const eng = (analysis?.engine?.name || "").toLowerCase();
  const be = (analysis?.unity?.scriptingBackend || "").toLowerCase();
  for (const f of files) {
    const cfg = readJSON(path.join(PLUGINS, f));
    // a file that doesn't read (a BOM from Notepad, broken JSON) is no rule — as {} it matched every game (inventory 36)
    if (!cfg || typeof cfg !== "object") continue;
    const m = cfg.match || {};
    if (m.system && !sys.includes(String(m.system).toLowerCase())) continue;
    if (m.engine && eng !== String(m.engine).toLowerCase()) continue;
    if (m.backend && be !== String(m.backend).toLowerCase()) continue;
    return path.join(PLUGINS, f);
  }
  return "";
}
