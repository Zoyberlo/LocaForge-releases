// Package variants and the publishing tabs (docs/PLAN-PUBLISH-VARIANTS-2026-12.md): several zips in one build, the
// record game.json `package.built`, the freshness check, LBK's form values and the Steam guide's text — with a
// stand-in engine part shaped like Unity's (Doorstop's winhttp.dll, BepInEx, our plugin with forms.tsv when the
// separate locale is asked for). The installer zip needs tools/lfsetup.exe: Windows + csc only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { readZip } from "../src/package/zip.mjs";
import { findCsc } from "../src/unreal/csc.mjs";
import { createHost } from "../src/plugins/host.mjs";
import { registry } from "../src/plugins/registry.mjs";
import { handleRequest } from "../src/server/routes.mjs";
import { listenLoopback } from "../src/server/port.mjs";
import * as store from "../src/translate/store.mjs";
import { variantsFrom, keptVariant, buildVariants, freshness, publishInfo, linuxLaunch } from "../src/package/variants.mjs";
import { steamGuide, howOf, SECTION_LIMIT } from "../src/package/guide.mjs";
import { removeByHand } from "../src/package/build.mjs";

const canBuildInstaller = process.platform === "win32" && !!findCsc();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const APPID = "_test_pkg_variants_7171", ENGINE = "_TestVariants";
const seen = [];
function registerEngine() {
  createHost("_test-variants").registerInstaller(ENGINE, {
    install() { return { error: "not used here" }; },
    package(b, { stageDir }) {
      seen.push({ separateLocale: !!b.separateLocale, slot: b.slot });
      if (b.slot === "boom") return { error: "this variant can't be built" };
      const put = (rel, text) => { const p = path.join(stageDir, "files", ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
      put("winhttp.dll", "doorstop"); put("doorstop_config.ini", "[General]"); put("BepInEx/core/BepInEx.Core.dll", "core");
      if (b.separateLocale) { put("BepInEx/plugins/LocaForge.Locale/locale.tsv", "uk"); put("BepInEx/plugins/LocaForge.Locale/forms.tsv", "forms"); }
      else put("BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll", "xunity");
      return { count: 2, play: "auto", check: ["Game_Data"], warnings: ["antiCheat"], ...(b.separateLocale ? { separateLocale: { systems: ["ul"], lines: 2, tables: 1 } } : {}) };
    },
  });
}
const cleanup = () => {
  registry.installers.delete(ENGINE);
  for (const d of [store.paths(APPID).dir, path.join(path.dirname(store.paths(APPID).dir), "_backups", APPID)]) fs.rmSync(d, { recursive: true, force: true });
};
const project = () => {
  store.setSource(APPID, "Variants [Test]", { source: "en", locales: ["en"], files: [{ file: "Menus", entries: [{ key: "a", source: "Play" }, { key: "b", source: "Quit" }, { key: "c", source: "Back" }] }] });
  store.setEntries(APPID, "uk", [{ file: "Menus", key: "a", value: "Грати" }, { file: "Menus", key: "b", value: "Вийти" }]);
};
const analysis = (root) => ({ engine: { name: ENGINE }, root });

test("variantsFrom: one variant from the old fields; several get names of their own; the record keeps a follower's choices out", () => {
  assert.deepEqual(variantsFrom({ slot: "uk", lbk: true, separateLocale: true }),
    [{ name: "", follow: true, slot: "uk", fonts: [], separateLocale: true, archive: true, lbk: true }]);
  const vs = variantsFrom({ variants: [{ name: "" }, { name: "Окрема мова" }, { name: "окрема мова" }, { name: "a/b" }] });
  assert.deepEqual(vs.map((v) => v.name), ["варіант 1", "Окрема мова", "окрема мова 2", "a b"]);
  assert.equal(variantsFrom({ variants: Array.from({ length: 9 }, () => ({})) }).length, 6, "at most six");
  assert.deepEqual(keptVariant({ name: "x", follow: true, slot: "uk", fonts: ["f"], separateLocale: true, archive: true, lbk: false }),
    { name: "x", follow: true, archive: true, lbk: false });
  assert.deepEqual(keptVariant({ name: "y", follow: false, fonts: [], separateLocale: false, archive: false, lbk: true }),
    { name: "y", follow: false, archive: false, lbk: true, fonts: [], separateLocale: false });
  assert.equal(linuxLaunch(["winhttp"]), 'WINEDLLOVERRIDES="winhttp=n,b" %command%');
  assert.equal(linuxLaunch([]), "");
});

(canBuildInstaller ? test : test.skip)("two variants in one build: their zips by name, the LBK-only one without the installer zip, the record, freshness", async () => {
  registerEngine(); project(); seen.length = 0;
  const out = tmp("lf-pkg-var-");
  try {
    const variants = variantsFrom({ variants: [{ name: "окрема мова", separateLocale: true, archive: true, lbk: true }, { name: "поверх англійської", archive: false, lbk: true }] });
    const r = await buildVariants({ appid: APPID, name: "Variants [Test]", analysis: analysis(out), target: "uk", outDir: out, version: "1.0.1", machine: "unedited" }, variants);
    assert.deepEqual(seen, [{ separateLocale: true, slot: undefined }, { separateLocale: false, slot: undefined }]);
    assert.deepEqual(fs.readdirSync(out).sort(), ["Variants [Test] — українська 1.0.1 (окрема мова) (LBK).zip", "Variants [Test] — українська 1.0.1 (окрема мова).zip",
      "Variants [Test] — українська 1.0.1 (поверх англійської) (LBK).zip"].sort());
    assert.equal(r.variants.length, 2);
    assert.equal(r.variants[1].zip, null, "archive: false → no installer zip");
    const pj = JSON.parse(readZip(r.zip).find((e) => e.name === "package.json").data);
    assert.equal(pj.translation.variant, "окрема мова");
    const built = store.getGame(APPID).package.built;
    assert.deepEqual(built.map((b) => b.variant), ["окрема мова", "поверх англійської"]);
    assert.deepEqual(built[0].summary.proxies, ["winhttp"]);
    assert.equal(built[0].summary.fontsChanged, true, "forms.tsv → the fonts change");
    assert.equal(built[1].summary.fontsChanged, false);
    assert.equal(built[1].summary.overlay, true);
    assert.deepEqual(built[0].summary.remove, ["BepInEx", "doorstop_config.ini", "winhttp.dll"]);
    assert.deepEqual(freshness(built[1], APPID), { fresh: true, reasons: [] });
    // the translation saved after the build → stale; a zip gone → stale
    await new Promise((ok) => setTimeout(ok, 5));
    store.setEntries(APPID, "uk", [{ file: "Menus", key: "c", value: "Назад" }]);
    assert.deepEqual(freshness(built[1], APPID).reasons, ["text"]);
    fs.rmSync(built[1].lbkZip);
    assert.deepEqual(freshness(built[1], APPID).reasons, ["zip-missing", "text"]);
  } finally { cleanup(); fs.rmSync(out, { recursive: true, force: true }); }
});

(canBuildInstaller ? test : test.skip)("a variant that fails doesn't stop the others; all failing is the build's error", async () => {
  registerEngine(); project(); seen.length = 0;
  const out = tmp("lf-pkg-var-fail-");
  try {
    const o = { appid: APPID, name: "Variants [Test]", analysis: analysis(out), target: "uk", outDir: out };
    const r = await buildVariants(o, variantsFrom({ variants: [{ name: "a", slot: "boom" }, { name: "b" }] }));
    assert.match(r.variants[0].error, /can't be built/);
    assert.ok(fs.existsSync(r.variants[1].zip) && r.zip === r.variants[1].zip, "the first BUILT variant answers");
    await assert.rejects(buildVariants(o, variantsFrom({ variants: [{ name: "a", slot: "boom" }, { name: "b", slot: "boom" }] })), /can't be built/);
    await assert.rejects(buildVariants(o, variantsFrom({ slot: "boom" })), /can't be built/, "one variant: its error as before");
  } finally { cleanup(); fs.rmSync(out, { recursive: true, force: true }); }
});

test("taking the translation out by hand names only what the package added, never the game's own folder (DEF-284)", () => {
  const m = (play, paths, checkCreated = false) => ({ translation: { play }, install: { files: paths.map((path) => ({ path })), checkCreated } });
  assert.deepEqual(removeByHand(m("auto", ["BepInEx/core/a.dll", "BepInEx/plugins/b.dll", "dotnet/x.dll", "winhttp.dll"])), ["BepInEx", "dotnet", "winhttp.dll"]);
  assert.deepEqual(removeByHand(m("culture", ["RGame/Content/Paks/LocaForge_P.pak", "RGame/Content/Paks/LocaForge_P.utoc"])), ["RGame/Content/Paks/LocaForge_P.pak", "RGame/Content/Paks/LocaForge_P.utoc"]);
  assert.deepEqual(removeByHand(m("language", ["i18n/uk-UA/a.json", "i18n/uk-UA/sub/b.json", "Text/main_uk-UA.txt"], true), ["i18n/uk-UA"]), ["Text/main_uk-UA.txt", "i18n/uk-UA"]);
  assert.deepEqual(removeByHand(m("slot", ["Texts/gametexts_gal.txt"], true)), []);        // the game's own files, replaced
  const linux = (summary) => steamGuide({ name: "G", info: { built: [{ variant: "", zip: "a.zip", zipSize: 1, summary: { proxies: [], ...summary } }], numbers: {}, links: {} } }).sections.find((s) => s.key === "linux").body;
  assert.match(linux({ play: "language", remove: ["i18n/uk-UA"] }), /видаліть із теки гри: \[b\]i18n\/uk-UA\[\/b\]/);
  assert.match(linux({ play: "slot", remove: [] }), /перевірку цілісності файлів гри/);
  assert.doesNotMatch(linux({ play: "slot", top: ["RGame"] }), /видаліть|цілісності/);         // built before the fix: no advice, not the wrong one
  assert.match(linux({ play: "auto", proxies: ["winhttp"], top: ["BepInEx", "winhttp.dll"] }), /\[b\]BepInEx\[\/b\]/);
});

test("publishInfo + steamGuide: LBK's values and the guide's sections from a built record", () => {
  project();
  try {
    const g = store.getGame(APPID), at = Date.now() + 60000;
    const summary = { play: "auto", build: "123", lines: {}, warnings: ["antiCheat"], fontsReplaced: 0, fontsChanged: true, textures: 0,
      separateLocale: true, il2cpp: true, overlay: false, proxies: ["winhttp"], thirdParty: ["BepInEx"], patches: 0, top: ["BepInEx", "winhttp.dll"] };
    store.setGameMeta(APPID, { package: { ...(g.package || {}), version: "1.0.1", authors: "Команда [UA]", machine: "unedited",
      built: [{ variant: "окрема мова", at, text: at, zip: path.join(os.tmpdir(), "gone.zip"), zipSize: 3 * 1048576, lbkZip: null, summary },
        { variant: "поверх", at, text: at, zip: null, lbkZip: path.join(os.tmpdir(), "gone2.zip"), summary: { ...summary, separateLocale: false, overlay: true } }],
      links: { "окрема мова": "https://example.org/a.zip" } } });
    store.commentLine(APPID, "uk", "Menus", "a", { add: { text: "?", kind: "question", author: "t" } });
    const info = publishInfo(APPID);
    assert.equal(info.type, "ai-unedited");
    assert.equal(info.state, "early");
    assert.deepEqual(info.reasons, ["untranslated", "questions", "machine"].filter((k) => k !== "machine"), "no machine lines here: only these two");
    assert.deepEqual(info.progress, { translation: 66, editing: 66, fonts: true, textures: false });
    assert.equal(info.numbers.questions, 1);
    assert.equal(info.built[0].linux, 'WINEDLLOVERRIDES="winhttp=n,b" %command%');
    assert.deepEqual(info.built[0].reasons, ["zip-missing"]);
    assert.equal(info.runFile, false);
    const guide = steamGuide({ name: "Variants [Test]", info });
    assert.deepEqual(guide.variants, ["окрема мова"], "only variants with the installer zip are offered");
    const by = Object.fromEntries(guide.sections.map((s) => [s.key, s.body]));
    assert.match(by.about, /^\[h1\]\[noparse\]Variants \[Test\]\[\/noparse\] — українська локалізація\[\/h1\]/);
    assert.match(by.about, /Команда \[noparse\]|\[noparse\]Команда \[UA\]\[\/noparse\]/);
    assert.match(by.download, /\[url=https:\/\/example\.org\/a\.zip\]завантажити \(3,0 МБ\)\[\/url\]/);
    assert.match(by.linux, /\[code\]WINEDLLOVERRIDES="winhttp=n,b" %command%\[\/code\]/);
    assert.match(by.linux, /\[b\]BepInEx\[\/b\], \[b\]winhttp\.dll\[\/b\]/);
    assert.match(by.issues, /античитом/);
    assert.match(by.issues, /відкриті питання \(1\)/);
    assert.match(by.use, /Alt\+L/);
    assert.ok(guide.sections.every((s) => !s.long && s.body.length < SECTION_LIMIT));
    assert.equal(howOf({ play: "slot", slot: "de" }), "замість мови «німецька»");
  } finally { cleanup(); }
});

(canBuildInstaller ? test : test.skip)("routes: /api/package with variants, /api/package-publish, /api/package-links", async () => {
  registerEngine(); project(); seen.length = 0;
  const out = tmp("lf-pkg-var-http-");
  const server = http.createServer((req, res) => handleRequest(req, res, { version: "test", onBeat() {}, onQuit() {} }));
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    const r = await post("/api/package", { appid: APPID, analysis: analysis(out), target: "uk", outDir: out, version: "2.0",
      variants: [{ name: "A", follow: true, separateLocale: true, lbk: true }, { name: "B", follow: false, fonts: [], archive: true }] });
    assert.equal((await r.json()).packaging, true);
    let job;
    for (let i = 0; i < 300 && !job?.finished; i++) {
      job = await (await fetch(`${base}/api/package-progress?appid=${APPID}`)).json();
      if (!job.finished) await new Promise((ok) => setTimeout(ok, 50));
    }
    assert.equal(job.error, null);
    assert.equal(job.result.variants.length, 2);
    const pkg = store.getGame(APPID).package;
    assert.deepEqual(pkg.variants, [{ name: "A", follow: true, archive: true, lbk: true }, { name: "B", follow: false, archive: true, lbk: false, fonts: [], separateLocale: false }]);
    assert.equal(pkg.lbk, true, "the first variant's LBK tick stays where older pages read it");
    assert.equal((await post("/api/package-links", { appid: APPID, links: { A: "javascript:alert(1)" } })).status, 400);
    assert.deepEqual((await (await post("/api/package-links", { appid: APPID, links: { A: "https://example.org/a.zip" } })).json()).links, { A: "https://example.org/a.zip" });
    const pub = await (await fetch(`${base}/api/package-publish?appid=${APPID}`)).json();
    assert.deepEqual(pub.built.map((b) => [b.variant, b.fresh]), [["A", true], ["B", true]]);
    assert.deepEqual(pub.guide.variants, ["A", "B"]);
    assert.match(pub.guide.sections.find((s) => s.key === "download").body, /\[b\]A\[\/b\] — окрема мова.*\[url=https:\/\/example\.org\/a\.zip\]/);
    assert.equal((await fetch(`${base}/api/package-publish?appid=_nope_`)).status, 404);
  } finally { server.close(); cleanup(); fs.rmSync(out, { recursive: true, force: true }); }
});
