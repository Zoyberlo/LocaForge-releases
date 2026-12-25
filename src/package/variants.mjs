// Package variants and the publishing pages (docs/PLAN-PUBLISH-VARIANTS-2026-12.md, 2026-12-17).
//   A variant = one way the same translation goes into the game (a slot, the separate locale or the overlay, the fonts)
//   and which zips it gets (`archive`: the installer zip; `lbk`: the copy-mode zip). One build makes every variant,
//   one after another (`buildVariants`); a failed one doesn't stop the rest. What each built zip is goes into game.json
//   `package.built` — the LBK tab (`publishInfo`) and the Steam guide (./guide.mjs) read it, with a freshness check.
// Nothing here branches on the engine: a variant's choices are the ones the engine part's `installer.package` takes.
import fs from "node:fs";
import path from "node:path";
import * as store from "../translate/store.mjs";
import { buildPackage } from "./build.mjs";
import { NEED_PYTHON } from "../server/util.mjs";
import { ROOT } from "../root.mjs";
import { gameImages } from "../detect/steam.mjs";

export const MAX_VARIANTS = 6;
const appVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; } catch { return "?"; } };
const str = (v, n) => String(v ?? "").trim().slice(0, n);

/** A request's variants: `b.variants` [{name, follow, slot, fonts, separateLocale, archive, lbk}] (at most
 *  MAX_VARIANTS), else one from the request's own fields (the CLI, an old page) — today's single package. With several,
 *  every variant gets a name of its own (its file names tell them apart): an empty one → «варіант N», a repeat → «… 2». */
export function variantsFrom(b = {}) {
  const raw = Array.isArray(b.variants) && b.variants.length ? b.variants.slice(0, MAX_VARIANTS)
    : [{ name: "", follow: true, slot: b.slot, fonts: b.fonts, separateLocale: !!b.separateLocale, archive: true, lbk: !!b.lbk }];
  const seen = new Set();
  return raw.map((v, i) => {
    let name = str(v?.name, 60).replace(/[\\/:*?"<>|]+/g, " ").trim();
    if (raw.length > 1) {
      if (!name) name = `варіант ${i + 1}`;
      let n = name, k = 2;
      while (seen.has(n.toLowerCase())) n = `${name} ${k++}`;
      name = n; seen.add(n.toLowerCase());
    }
    return { name, follow: !!v?.follow, ...(v?.slot ? { slot: str(v.slot, 40) } : {}),
      fonts: Array.isArray(v?.fonts) ? v.fonts.slice(0, 1000).map(String) : [], separateLocale: !!v?.separateLocale,
      archive: v?.archive !== false, lbk: !!v?.lbk };
  });
}

/** What game.json keeps of a variant: one that follows the work page's «Гра» tab keeps no choices of its own. */
export const keptVariant = (v) => ({ name: v.name, follow: v.follow, archive: v.archive, lbk: v.lbk,
  ...(v.follow ? {} : { ...(v.slot ? { slot: v.slot } : {}), fonts: v.fonts, separateLocale: v.separateLocale }) });

/** Build every variant into `o.outDir` (`o` = buildPackage's options without the variant's). → the first built
 *  variant's result (as one build answered before) + `variants: [{name, zip, lbkZip, …} | {name, error}]`, and the
 *  built ones are kept in game.json `package.built`. Python missing stops at once (the page installs it and builds
 *  again); another failure stops only its variant, unless none was built. */
export async function buildVariants(o, variants, onP) {
  const many = variants.length > 1, out = [];
  for (const [i, v] of variants.entries()) {
    const tick = (d, t) => onP?.(Math.round(((i + (t ? d / t : 0)) / variants.length) * 1000), 1000);
    try {
      const { manifest: _m, ...r } = await buildPackage({ ...o, slot: v.slot, fonts: v.fonts, ...(v.separateLocale ? { separateLocale: true } : {}),
        lbk: v.lbk, archive: v.archive, variant: many ? v.name : "" }, tick);
      out.push({ name: v.name, ...r });
    } catch (e) {
      if (!many || e?.message === NEED_PYTHON) throw e;
      out.push({ name: v.name, error: e?.message || String(e) });
    }
  }
  const ok = out.filter((r) => !r.error);
  if (!ok.length) throw new Error(out[0].error);
  const at = Date.now(), text = store.getLocale(o.appid, o.target || "uk")?.meta?.updated || 0;
  const size = (p) => { try { return p ? fs.statSync(p).size : 0; } catch { return 0; } };
  const built = ok.map((r) => ({ variant: r.name, at, tool: appVersion(), text, zip: r.zip, zipSize: size(r.zip),
    lbkZip: r.lbkZip, lbkSize: size(r.lbkZip), summary: r.summary }));
  const g = store.getGame(o.appid);
  if (g) store.setGameMeta(o.appid, { package: { ...(g.package || {}), built } });
  return { ...ok[0], variants: out.map(({ summary: _s, ...r }) => r) };
}

/** The newest change time of LocaForge's own plugin (its sources and builds, tools/localeplugin/) — a package with
 *  the separate locale built before it carries the old plugin (the Windblown v1.0.0 slip, 2026-12-15). */
function pluginTime(dir = path.join(ROOT, "tools", "localeplugin"), depth = 3) {
  let t = 0, entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (e.name === "obj" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) t = Math.max(t, pluginTime(p, depth - 1)); }
    else if (/\.(cs|dll|tsv|ttf|otf)$/i.test(e.name)) { try { t = Math.max(t, fs.statSync(p).mtimeMs); } catch { /* gone */ } }
  }
  return t;
}

/** Is a built zip still what LocaForge would build now? → { fresh, reasons: ["zip-missing" | "zip-changed" |
 *  "text" | "plugin" | "app"] } — the zip gone or rewritten, the translation saved after it, our plugin newer, another
 *  LocaForge version. */
export function freshness(b, appid, target = "uk") {
  const reasons = [];
  for (const [p, n] of [[b.zip, b.zipSize], [b.lbkZip, b.lbkSize]]) {
    if (!p) continue;
    let st = null; try { st = fs.statSync(p); } catch { /* gone */ }
    if (!st) { if (!reasons.includes("zip-missing")) reasons.push("zip-missing"); }
    else if (n && st.size !== n && !reasons.includes("zip-changed")) reasons.push("zip-changed");
  }
  const text = store.getLocale(appid, target)?.meta?.updated || 0;
  if (text > (b.text || 0) && text > b.at) reasons.push("text");
  if (b.summary?.separateLocale && pluginTime() > b.at) reasons.push("plugin");
  if (b.tool && b.tool !== appVersion()) reasons.push("app");
  return { fresh: !reasons.length, reasons };
}

/** The open questions on the translation's lines (the editor's «Питання»). */
export function openQuestions(appid, target = "uk") {
  let n = 0;
  for (const th of Object.values(store.getComments(appid, target))) {
    if (Array.isArray(th)) n += th.filter((c) => c && c.kind === "question" && !c.resolved).length;
  }
  return n;
}

/** Linux / Steam Deck under Proton: the launch parameter a package with Doorstop's proxy DLL needs, else "". */
export const linuxLaunch = (proxies) => proxies?.length ? `WINEDLLOVERRIDES="${proxies.map((p) => `${p}=n,b`).join(";")}" %command%` : "";

/** What LBK's form asks for (docs/PLAN-LBK-PUBLISH-2026-12.md), from the project and the last build:
 *  { type, state, reasons, progress: {translation, editing, fonts, textures}, numbers, version, authors, notes,
 *    built: [{variant, zip, lbkZip, at, fresh, reasons, linux, …}], images, runFile: false }. */
export function publishInfo(appid, target = "uk") {
  const g = store.getGame(appid) || {}, pkg = g.package || {}, prog = store.progress(appid, target) || {};
  const total = prog.total || 0, translated = prog.translated || 0, machine = prog.machine || 0;
  const questions = openQuestions(appid, target);
  const pct = (n) => (total ? Math.floor((n * 100) / total) : 0);          // floor: 99.6 % isn't done
  const kind = ["none", "edited", "unedited"].includes(pkg.machine) ? pkg.machine : machine ? "unedited" : "none";
  const reasons = [...translated < total ? ["untranslated"] : [], ...questions ? ["questions"] : [],
    ...kind === "unedited" && machine ? ["machine"] : []];
  const built = (Array.isArray(pkg.built) ? pkg.built : []).map((b) => ({ ...b, ...freshness(b, appid, target), linux: linuxLaunch(b.summary?.proxies) }));
  return {
    type: { none: "manual", edited: "ai-edited", unedited: "ai-unedited" }[kind],
    state: translated >= total && !questions ? "done" : "early", reasons,
    progress: { translation: pct(translated), editing: pct(translated - machine),
      fonts: built.some((b) => b.summary?.fontsChanged || b.summary?.fontsReplaced), textures: built.some((b) => b.summary?.textures) },
    numbers: { total, translated, machine, questions },
    version: pkg.version || "1.0", authors: pkg.authors || "", notes: pkg.notes || "",
    built, images: gameImages(appid), runFile: false,
    links: pkg.links && typeof pkg.links === "object" ? pkg.links : {},
  };
}
